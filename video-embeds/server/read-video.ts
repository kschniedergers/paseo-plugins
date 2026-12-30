import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { constants as fsConstants, promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_VIDEO_BYTES,
  parseVideoSegments,
  validateLocalVideoInput,
  VIDEO_MIME_BY_EXTENSION,
  type readVideoRpc,
} from "../shared/video";

type Input = RpcInput<typeof readVideoRpc>;
type Output = RpcOutput<typeof readVideoRpc>;

const UNC_OR_NET_PREFIX_PATTERN = /^[\\/]{2}/;
const TIMELINE_PAGE_LIMIT = 200;
const TIMELINE_MAX_PAGES = 10;

async function agentEmbeddedVideo(
  context: PluginHandlerContext | undefined,
  agentId: string,
  requested: string,
): Promise<boolean> {
  const timeline = context?.paseo?.agents.ref(agentId).timeline;
  if (!timeline) {
    return false;
  }
  let cursor: { epoch: string; seq: number } | null = null;
  for (let page = 0; page < TIMELINE_MAX_PAGES; page += 1) {
    const result: Awaited<ReturnType<typeof timeline.refetch>> | null = await timeline
      .refetch(
        cursor
          ? { direction: "before", cursor, limit: TIMELINE_PAGE_LIMIT }
          : { direction: "tail", limit: TIMELINE_PAGE_LIMIT },
      )
      .catch(() => null);
    if (!result) {
      return false;
    }
    for (const { item } of result.entries) {
      if (
        item.type === "assistant_message" &&
        parseVideoSegments(item.text)?.some((segment) => segment.kind === "video" && segment.path === requested)
      ) {
        return true;
      }
    }
    if (!result.hasOlder || !result.startCursor) {
      return false;
    }
    cursor = result.startCursor;
  }
  return false;
}

function parseLocalVideoPath(rawInput: string): string | null {
  const validated = validateLocalVideoInput(rawInput);
  if (!validated) {
    return null;
  }
  let resolved: string;
  if (validated.kind === "file") {
    try {
      resolved = fileURLToPath(validated.url);
    } catch {
      return null;
    }
    if (!resolved || resolved.includes("\0") || UNC_OR_NET_PREFIX_PATTERN.test(resolved)) {
      return null;
    }
  } else {
    resolved = validated.path;
  }
  if (resolved === "~") {
    return null;
  }
  if (resolved.startsWith("~/") || resolved.startsWith("~\\")) {
    return path.join(os.homedir(), resolved.slice(2));
  }
  return resolved;
}

async function safeRealpath(targetPath: string): Promise<string | null> {
  try {
    return await fs.realpath(targetPath);
  } catch {
    return null;
  }
}

function isPathWithinRoot(realTarget: string, realRoot: string, allowEqual = false): boolean {
  const rel = path.relative(realRoot, realTarget);
  if (rel === "") {
    return allowEqual;
  }
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

function isPathInAnyRoot(realTarget: string, realRoots: readonly string[], allowEqual = false): boolean {
  return realRoots.some((root) => isPathWithinRoot(realTarget, root, allowEqual));
}

async function canonicalizeRoots(candidates: Iterable<string | null | undefined>): Promise<string[]> {
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const real = await safeRealpath(candidate);
    if (!real || real === path.parse(real).root || seen.has(real)) {
      continue;
    }
    seen.add(real);
    roots.push(real);
  }
  return roots;
}

async function resolveAllowedRoots(
  context: PluginHandlerContext | undefined,
  agentId: string | undefined,
): Promise<{ allowedRoots: string[]; relativeBases: string[] }> {
  const paseo = context?.paseo;
  if (!paseo) {
    return { allowedRoots: [], relativeBases: [] };
  }

  const rootCandidates = new Set<string>();
  const baseCandidates = new Set<string>();

  if (agentId) {
    const fetched = await paseo.agents.ref(agentId).refresh().catch(() => null);
    if (!fetched?.agent) {
      return { allowedRoots: [], relativeBases: [] };
    }
    baseCandidates.add(fetched.agent.cwd);
    rootCandidates.add(fetched.agent.cwd);
    if (fetched.project?.checkout) {
      rootCandidates.add(fetched.project.checkout.cwd);
      if (fetched.project.checkout.worktreeRoot) {
        rootCandidates.add(fetched.project.checkout.worktreeRoot);
      }
    }
    if (fetched.agent.workspaceId) {
      const workspace = await paseo.workspaces
        .ref(fetched.agent.workspaceId)
        .refresh()
        .catch(() => null);
      if (workspace?.workspaceDirectory) {
        rootCandidates.add(workspace.workspaceDirectory);
      }
      if (workspace?.projectRootPath) {
        rootCandidates.add(workspace.projectRootPath);
      }
    }
  } else {
    const [workspaces, projects, agents] = await Promise.all([
      paseo.workspaces.list({ includeBackground: true }).catch(() => null),
      paseo.projects.list().catch(() => null),
      paseo.agents.list().catch(() => null),
    ]);
    for (const workspace of workspaces?.entries ?? []) {
      if (workspace.workspaceDirectory) {
        rootCandidates.add(workspace.workspaceDirectory);
        baseCandidates.add(workspace.workspaceDirectory);
      }
      if (workspace.projectRootPath) {
        rootCandidates.add(workspace.projectRootPath);
      }
    }
    for (const project of projects?.projects ?? []) {
      if (project.projectRootPath) {
        rootCandidates.add(project.projectRootPath);
      }
    }
    for (const entry of agents?.entries ?? []) {
      if (entry.agent.cwd) {
        rootCandidates.add(entry.agent.cwd);
        baseCandidates.add(entry.agent.cwd);
      }
    }
  }

  const [allowedRoots, relativeBases] = await Promise.all([
    canonicalizeRoots(rootCandidates),
    canonicalizeRoots(baseCandidates),
  ]);
  return { allowedRoots, relativeBases };
}

function hasVideoMagicBytes(buffer: Buffer, ext: string): boolean {
  if (ext === ".webm") {
    // EBML header shared by WebM/Matroska.
    return buffer.length >= 4 && buffer.readUInt32BE(0) === 0x1a45dfa3;
  }
  // mp4/mov are ISO BMFF: the first box is "ftyp" at offset 4.
  return buffer.length >= 8 && buffer.toString("latin1", 4, 8) === "ftyp";
}

export async function readVideo(
  input: Input,
  context?: PluginHandlerContext,
): Promise<Output> {
  const parsedPath = parseLocalVideoPath(input.path);
  if (!parsedPath) {
    return { ok: false, reason: "unreadable" };
  }
  const declaredExt = path.extname(parsedPath).toLowerCase();
  if (!VIDEO_MIME_BY_EXTENSION[declaredExt]) {
    return { ok: false, reason: "not_video" };
  }

  const { allowedRoots, relativeBases } = await resolveAllowedRoots(context, input.agentId);
  if (allowedRoots.length === 0) {
    return { ok: false, reason: "unreadable" };
  }

  let candidatePaths: string[];
  if (path.isAbsolute(parsedPath)) {
    candidatePaths = [parsedPath];
  } else if (input.agentId) {
    candidatePaths = relativeBases.map((base) => path.resolve(base, parsedPath));
  } else {
    const trustedCwd = input.cwd ? await safeRealpath(input.cwd) : null;
    const bases =
      trustedCwd && isPathInAnyRoot(trustedCwd, allowedRoots, true)
        ? [trustedCwd]
        : relativeBases;
    candidatePaths = bases.map((base) => path.resolve(base, parsedPath));
  }

  let realFilePath: string | null = null;
  for (const candidate of candidatePaths) {
    const resolved = await safeRealpath(candidate);
    if (resolved && isPathInAnyRoot(resolved, allowedRoots, false)) {
      realFilePath = resolved;
      break;
    }
  }
  if (
    !realFilePath &&
    input.agentId &&
    path.isAbsolute(parsedPath) &&
    (await agentEmbeddedVideo(context, input.agentId, input.path))
  ) {
    realFilePath = await safeRealpath(parsedPath);
  }
  if (!realFilePath) {
    return { ok: false, reason: "unreadable" };
  }

  const ext = path.extname(realFilePath).toLowerCase();
  const mime = VIDEO_MIME_BY_EXTENSION[ext];
  if (!mime) {
    return { ok: false, reason: "not_video" };
  }

  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(realFilePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile()) {
      return { ok: false, reason: "unreadable" };
    }
    if (stats.size > MAX_VIDEO_BYTES) {
      return { ok: false, reason: "too_large" };
    }

    const header = Buffer.alloc(8);
    const { bytesRead } = await handle.read(header, 0, 8, 0);
    if (!hasVideoMagicBytes(header.subarray(0, bytesRead), ext)) {
      return { ok: false, reason: "not_video" };
    }

    const bytes = await handle.readFile();
    if (bytes.length > MAX_VIDEO_BYTES) {
      return { ok: false, reason: "too_large" };
    }
    return { ok: true, base64: bytes.toString("base64"), mime };
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
