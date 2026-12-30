import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_VIDEO_BYTES } from "../shared/video";
import { readVideo } from "./read-video";

const MP4_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
const WEBM_BYTES = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);

function makeContext(opts: {
  agentCwd: string;
  workspaceDir?: string;
  projectRoot?: string;
  agentId?: string;
}): PluginHandlerContext {
  const agentId = opts.agentId ?? "agent-1";
  const workspaceDir = opts.workspaceDir ?? opts.agentCwd;
  const projectRoot = opts.projectRoot ?? workspaceDir;
  const agentRecord = {
    id: agentId,
    cwd: opts.agentCwd,
    workspaceId: "ws-1",
  };
  const workspaceRecord = {
    id: "ws-1",
    workspaceDirectory: workspaceDir,
    projectRootPath: projectRoot,
  };
  const paseo = {
    agents: {
      ref: (id: string) => ({
        refresh: async () => (id === agentId ? { agent: agentRecord, project: null } : null),
      }),
      list: async () => ({ entries: [{ agent: agentRecord }] }),
    },
    workspaces: {
      ref: (id: string) => ({
        refresh: async () => (id === "ws-1" ? workspaceRecord : null),
      }),
      list: async () => ({ entries: [workspaceRecord] }),
    },
    projects: {
      list: async () => ({ projects: [{ projectRootPath: projectRoot }] }),
    },
  };
  return { paseo } as unknown as PluginHandlerContext;
}

describe("readVideo", () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let siblingDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "video-embeds-test-"));
    workspaceDir = path.join(tmpRoot, "workspace");
    siblingDir = path.join(tmpRoot, "workspace-evil");
    outsideDir = path.join(tmpRoot, "outside");
    await fs.mkdir(path.join(workspaceDir, "clips"), { recursive: true });
    await fs.mkdir(siblingDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("reads valid mp4 and webm files inside verified workspace roots", async () => {
    const mp4Path = path.join(workspaceDir, "clips", "demo.mp4");
    const webmPath = path.join(workspaceDir, "clips", "demo.webm");
    await fs.writeFile(mp4Path, MP4_BYTES);
    await fs.writeFile(webmPath, WEBM_BYTES);

    const context = makeContext({ agentCwd: workspaceDir });
    const rel = await readVideo({ path: "clips/demo.mp4", agentId: "agent-1" }, context);
    expect(rel).toEqual({
      ok: true,
      base64: MP4_BYTES.toString("base64"),
      mime: "video/mp4",
    });

    const fileUri = await readVideo({ path: pathToFileURL(webmPath).href, agentId: "agent-1" }, context);
    expect(fileUri).toEqual({
      ok: true,
      base64: WEBM_BYTES.toString("base64"),
      mime: "video/webm",
    });

    const localhostUri = await readVideo(
      { path: `file://localhost${mp4Path}`, agentId: "agent-1" },
      context,
    );
    expect(localhostUri).toEqual({
      ok: true,
      base64: MP4_BYTES.toString("base64"),
      mime: "video/mp4",
    });
  });

  it("blocks files outside verified roots and ignores untrusted caller cwd", async () => {
    const outsideVideo = path.join(outsideDir, "secret.mp4");
    const siblingVideo = path.join(siblingDir, "secret.mp4");
    await fs.writeFile(outsideVideo, MP4_BYTES);
    await fs.writeFile(siblingVideo, MP4_BYTES);

    const context = makeContext({ agentCwd: workspaceDir });

    expect(
      await readVideo({ path: outsideVideo, agentId: "agent-1" }, context),
    ).toEqual({ ok: false, reason: "unreadable" });

    expect(
      await readVideo({ path: siblingVideo, agentId: "agent-1" }, context),
    ).toEqual({ ok: false, reason: "unreadable" });

    expect(
      await readVideo({ path: "../outside/secret.mp4", agentId: "agent-1" }, context),
    ).toEqual({ ok: false, reason: "unreadable" });

    expect(
      await readVideo({ path: "secret.mp4", cwd: outsideDir }, context),
    ).toEqual({ ok: false, reason: "unreadable" });

    expect(
      await readVideo({ path: "secret.mp4", cwd: outsideDir, agentId: "agent-1" }, context),
    ).toEqual({ ok: false, reason: "unreadable" });
  });

  it("blocks symlinks escaping the workspace while permitting in-workspace symlinks", async () => {
    const insideTarget = path.join(workspaceDir, "clips", "target.mp4");
    const insideLink = path.join(workspaceDir, "alias.mp4");
    const outsideTarget = path.join(outsideDir, "secret.mp4");
    const escapeLink = path.join(workspaceDir, "escape.mp4");

    await fs.writeFile(insideTarget, MP4_BYTES);
    await fs.writeFile(outsideTarget, MP4_BYTES);
    await fs.symlink(insideTarget, insideLink);
    await fs.symlink(outsideTarget, escapeLink);

    const context = makeContext({ agentCwd: workspaceDir });

    expect(await readVideo({ path: insideLink, agentId: "agent-1" }, context)).toEqual({
      ok: true,
      base64: MP4_BYTES.toString("base64"),
      mime: "video/mp4",
    });

    expect(await readVideo({ path: escapeLink, agentId: "agent-1" }, context)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("blocks UNC paths, remote file:// hosts, and malformed file:// URIs without throwing", async () => {
    const context = makeContext({ agentCwd: workspaceDir });
    const badInputs = [
      "//attacker/share/clip.mp4",
      "\\\\attacker\\share\\clip.mp4",
      "/\\attacker\\share\\clip.mp4",
      "file://attacker/share/clip.mp4",
      "file://127.0.0.1/share/clip.mp4",
      "file:///%5C%5Cattacker%5Cshare%5Cclip.mp4",
      "file://bad%zz.mp4",
      "https://example.com/clip.mp4",
      "smb://attacker/share/clip.mp4",
    ];
    for (const badPath of badInputs) {
      await expect(readVideo({ path: badPath, agentId: "agent-1" }, context)).resolves.toEqual({
        ok: false,
        reason: "unreadable",
      });
    }
  });

  it("fails closed when server context is missing or agentId is unknown", async () => {
    const insideVideo = path.join(workspaceDir, "clips", "demo.mp4");
    await fs.writeFile(insideVideo, MP4_BYTES);
    const context = makeContext({ agentCwd: workspaceDir });

    expect(await readVideo({ path: insideVideo })).toEqual({ ok: false, reason: "unreadable" });
    expect(await readVideo({ path: insideVideo, agentId: "unknown-agent" }, context)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("reads a video outside the roots only when this agent's own reply embedded that exact path", async () => {
    const postedVideo = path.join(outsideDir, "posted.mp4");
    const unpostedVideo = path.join(outsideDir, "secret.mp4");
    await fs.writeFile(postedVideo, MP4_BYTES);
    await fs.writeFile(unpostedVideo, MP4_BYTES);
    const context = makeContext({ agentCwd: workspaceDir });
    const pages = [
      {
        entries: [{ item: { type: "assistant_message", text: `Clip:\n\n![clip](${postedVideo})` } }],
        hasOlder: true,
        startCursor: { epoch: "e", seq: 5 },
      },
      {
        entries: [{ item: { type: "user_message", text: `![clip](${unpostedVideo})` } }],
        hasOlder: false,
        startCursor: null,
      },
    ];
    const requests: unknown[] = [];
    const agents = (context as unknown as { paseo: { agents: { ref: (id: string) => object } } }).paseo.agents;
    const baseRef = agents.ref;
    agents.ref = (id: string) => ({
      ...baseRef(id),
      timeline: {
        refetch: async (options: unknown) => {
          requests.push(options);
          return pages[requests.length - 1] ?? pages[pages.length - 1];
        },
      },
    });

    expect(await readVideo({ path: postedVideo, agentId: "agent-1" }, context)).toEqual({
      ok: true,
      base64: MP4_BYTES.toString("base64"),
      mime: "video/mp4",
    });
    requests.length = 0;
    expect(await readVideo({ path: unpostedVideo, agentId: "agent-1" }, context)).toEqual({
      ok: false,
      reason: "unreadable",
    });
    expect(requests).toEqual([
      { direction: "tail", limit: 200 },
      { direction: "before", cursor: { epoch: "e", seq: 5 }, limit: 200 },
    ]);
    expect(await readVideo({ path: postedVideo }, context)).toEqual({ ok: false, reason: "unreadable" });
  });

  it("rejects non-video payloads and oversized files", async () => {
    const fakeVideo = path.join(workspaceDir, "clips", "fake.mp4");
    const hugeVideo = path.join(workspaceDir, "clips", "huge.mp4");
    await fs.writeFile(fakeVideo, Buffer.from("not-a-real-mp4-header-payload"));
    const handle = await fs.open(hugeVideo, "w");
    await handle.truncate(MAX_VIDEO_BYTES + 1);
    await handle.close();

    const context = makeContext({ agentCwd: workspaceDir });

    expect(await readVideo({ path: fakeVideo, agentId: "agent-1" }, context)).toEqual({
      ok: false,
      reason: "not_video",
    });
    expect(await readVideo({ path: hugeVideo, agentId: "agent-1" }, context)).toEqual({
      ok: false,
      reason: "too_large",
    });
  });
});
