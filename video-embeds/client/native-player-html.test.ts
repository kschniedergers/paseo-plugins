import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { MAX_VIDEO_BASE64_CHARS } from "../shared/video";
import { splitBase64Chunks, VIDEO_PLAYER_HTML } from "./native-player-html";

function extractScriptBody(html: string): string {
  const start = html.indexOf("<script>");
  const end = html.lastIndexOf("</script>");
  return html.slice(start + "<script>".length, end);
}

function createPlayerHarness() {
  const posted: unknown[] = [];
  const videoListeners = new Map<string, Array<() => void>>();
  const windowListeners = new Map<string, Array<(event: { source: unknown; data: unknown }) => void>>();
  const revokedUrls: string[] = [];
  let createdBlobCount = 0;

  const videoEl = {
    src: "",
    videoWidth: 1280,
    videoHeight: 720,
    setAttribute: () => {},
    load: () => {},
    addEventListener: (name: string, fn: () => void) => {
      const list = videoListeners.get(name) ?? [];
      list.push(fn);
      videoListeners.set(name, list);
    },
  };

  const parentObj = {
    postMessage: (payload: unknown) => {
      posted.push(payload);
    },
  };

  const windowObj = {
    parent: parentObj,
    addEventListener: (
      name: string,
      fn: (event: { source: unknown; data: unknown }) => void,
    ) => {
      const list = windowListeners.get(name) ?? [];
      list.push(fn);
      windowListeners.set(name, list);
    },
  };

  const context = vm.createContext({
    document: { getElementById: () => videoEl },
    window: windowObj,
    atob: (data: string) => Buffer.from(data, "base64").toString("binary"),
    Uint8Array,
    Blob: class FakeBlob {
      constructor(
        public parts: unknown[],
        public options: { type: string },
      ) {}
    },
    URL: {
      createObjectURL: () => `blob:test-${++createdBlobCount}`,
      revokeObjectURL: (url: string) => {
        revokedUrls.push(url);
      },
    },
  });

  vm.runInContext(extractScriptBody(VIDEO_PLAYER_HTML), context);

  return {
    posted,
    videoEl,
    revokedUrls,
    sendMessage: (data: unknown) => {
      for (const listener of windowListeners.get("message") ?? []) {
        listener({ source: parentObj, data });
      }
    },
    emitVideoEvent: (name: string) => {
      for (const listener of videoListeners.get(name) ?? []) {
        listener();
      }
    },
  };
}

describe("splitBase64Chunks", () => {
  it("splits base64 payloads without exceeding the chunk limit", () => {
    expect(splitBase64Chunks("", 4)).toEqual([]);
    expect(splitBase64Chunks("abcdefg", 3)).toEqual(["abc", "def", "g"]);
  });
});

describe("VIDEO_PLAYER_HTML", () => {
  it("configures inline mobile playback without closing script tags inside JS", () => {
    expect(VIDEO_PLAYER_HTML).toContain("playsinline");
    expect(VIDEO_PLAYER_HTML).toContain("webkit-playsinline");
    expect(VIDEO_PLAYER_HTML).toContain("player-ready");
    expect(extractScriptBody(VIDEO_PLAYER_HTML)).not.toContain("</script>");
  });

  it("drops data URL fallback for multi-MB videos and clears fallback after playback starts", () => {
    const small = createPlayerHarness();
    const smallPayload = Buffer.alloc(12, 0x41).toString("base64");
    small.sendMessage({ type: "init", mime: "video/mp4", label: "small", totalChunks: 1 });
    small.sendMessage({ type: "chunk", index: 0, data: smallPayload });
    small.sendMessage({ type: "done" });
    expect(small.videoEl.src).toBe("blob:test-1");
    small.emitVideoEvent("loadedmetadata");
    small.emitVideoEvent("error");
    expect(small.videoEl.src).toBe("blob:test-1");
    expect(small.posted).toContainEqual({
      type: "video-error",
      message: "Video playback failed on this device.",
    });

    const large = createPlayerHarness();
    const threeMbChars = 3 * 1024 * 1024;
    const chunkA = "AAAA".repeat(threeMbChars / 4);
    large.sendMessage({ type: "init", mime: "video/mp4", label: "large", totalChunks: 2 });
    large.sendMessage({ type: "chunk", index: 0, data: chunkA });
    large.sendMessage({ type: "chunk", index: 1, data: "AAAA" });
    large.sendMessage({ type: "done" });
    expect(large.videoEl.src).toBe("blob:test-1");
    large.emitVideoEvent("error");
    expect(large.videoEl.src).not.toMatch(/^data:/);
    expect(large.posted).toContainEqual({
      type: "video-error",
      message: "Video playback failed on this device.",
    });
  });

  it("rejects chunk streams exceeding MAX_VIDEO_BASE64_CHARS", () => {
    const harness = createPlayerHarness();
    harness.sendMessage({ type: "init", mime: "video/mp4", label: "too-big", totalChunks: 2 });
    harness.sendMessage({
      type: "chunk",
      index: 0,
      data: "A".repeat(MAX_VIDEO_BASE64_CHARS + 4),
    });
    expect(harness.posted).toContainEqual({
      type: "video-error",
      message: "Video exceeds the 30 MB embed limit.",
    });
  });
});
