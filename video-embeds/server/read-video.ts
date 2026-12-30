import type { RpcInput } from "@getpaseo/plugin";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RPC_CHUNK_BYTES, VIDEO_MIME_BY_EXTENSION, type readVideoChunkRpc } from "../shared/video";

const HEADER_PROBE_BYTES = 64;
const QUICKTIME_ATOM_TYPES = new Set(["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"]);

export interface InspectedVideo {
  filePath: string;
  ext: string;
  mime: string;
  size: number;
  mtimeMs: number;
  fileName: string;
}

export type InspectVideoResult =
  | { ok: true; video: InspectedVideo }
  | { ok: false; reason: "not_video" | "unreadable" };

export function resolveVideoPath(rawPath: string, cwd?: string): string | null {
  if (!rawPath || rawPath.includes("\0")) {
    return null;
  }
  let cleaned = rawPath.trim();
  if (cleaned.startsWith("file://")) {
    try {
      const parsed = new URL(cleaned);
      if (parsed.hostname && parsed.hostname !== "localhost") {
        return null;
      }
      cleaned = decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
  }
  // Reject UNC network paths.
  if (cleaned.startsWith("\\\\") || cleaned.startsWith("//")) {
    return null;
  }
  const expanded = cleaned.startsWith("~/")
    ? path.join(os.homedir(), cleaned.slice(2))
    : cleaned;
  return path.isAbsolute(expanded) ? expanded : path.resolve(cwd ?? os.homedir(), expanded);
}

export function hasVideoMagicBytes(buffer: Buffer, ext: string): boolean {
  if (ext === ".webm") {
    return buffer.length >= 4 && buffer.readUInt32BE(0) === 0x1a45dfa3;
  }
  if (buffer.length < 8) {
    return false;
  }
  const boxType = buffer.toString("latin1", 4, 8);
  if (ext === ".mov") {
    return QUICKTIME_ATOM_TYPES.has(boxType);
  }
  return boxType === "ftyp";
}

/**
 * Validates a video file by stat + reading only the first 64 header bytes.
 * Never loads the full file into memory, so arbitrarily large videos work cleanly.
 */
export async function inspectVideoFile(input: {
  path: string;
  cwd?: string;
}): Promise<InspectVideoResult> {
  const resolved = resolveVideoPath(input.path, input.cwd);
  if (!resolved) {
    return { ok: false, reason: "unreadable" };
  }
  const ext = path.extname(resolved).toLowerCase();
  const mime = VIDEO_MIME_BY_EXTENSION[ext];
  if (!mime) {
    return { ok: false, reason: "not_video" };
  }

  let realPath: string;
  let stats;
  try {
    realPath = await fs.realpath(resolved);
    stats = await fs.stat(realPath);
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (!stats.isFile() || stats.size <= 0) {
    return { ok: false, reason: "unreadable" };
  }

  const header = Buffer.alloc(Math.min(HEADER_PROBE_BYTES, stats.size));
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(realPath, "r");
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (!hasVideoMagicBytes(header.subarray(0, bytesRead), ext)) {
      return { ok: false, reason: "not_video" };
    }
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    await handle?.close();
  }

  return {
    ok: true,
    video: {
      filePath: realPath,
      ext,
      mime,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      fileName: path.basename(resolved),
    },
  };
}

export async function readVideoChunk(
  input: RpcInput<typeof readVideoChunkRpc>,
): Promise<Uint8Array> {
  const inspected = await inspectVideoFile({ path: input.path, cwd: input.cwd });
  if (!inspected.ok) {
    throw new Error(`Video unavailable: ${inspected.reason}`);
  }
  const { filePath, size } = inspected.video;
  if (input.offset >= size) {
    return new Uint8Array(0);
  }
  const toRead = Math.min(input.length, RPC_CHUNK_BYTES, size - input.offset);
  const buffer = Buffer.allocUnsafe(toRead);
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, "r");
    const { bytesRead } = await handle.read(buffer, 0, toRead, input.offset);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
  } finally {
    await handle?.close();
  }
}
