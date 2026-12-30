import { describe, expect, it } from "vitest";
import { buildMobilePlayerHtml, bytesToBase64 } from "../client/html-player";
import { formatBytes, parseVideoSegments } from "./video";

describe("parseVideoSegments", () => {
  it("turns a pure video message into a single video segment", () => {
    expect(parseVideoSegments("![clip](/tmp/demo/clip.mp4)")).toEqual([
      { kind: "video", path: "/tmp/demo/clip.mp4", label: "clip" },
    ]);
  });

  it("keeps surrounding prose as text segments", () => {
    expect(
      parseVideoSegments(
        "Here is the recorded clip:\n\n![clip](/tmp/demo/clip.mp4)\n\nLet me know what you think.",
      ),
    ).toEqual([
      { kind: "text", text: "Here is the recorded clip:" },
      { kind: "video", path: "/tmp/demo/clip.mp4", label: "clip" },
      { kind: "text", text: "Let me know what you think." },
    ]);
  });

  it("handles multiple videos, m4v, relative paths, and markdown titles", () => {
    expect(
      parseVideoSegments(
        '![a](screenshots/one.webm)\n![b](</tmp/with space/two.MOV> "title")\n![c](/tmp/three.m4v)',
      ),
    ).toEqual([
      { kind: "video", path: "screenshots/one.webm", label: "a" },
      { kind: "video", path: "/tmp/with space/two.MOV", label: "b" },
      { kind: "video", path: "/tmp/three.m4v", label: "c" },
    ]);
  });

  it("leaves messages without video embeds alone", () => {
    expect(parseVideoSegments("just some text")).toBeUndefined();
    expect(parseVideoSegments("![shot](/tmp/screen.png)")).toBeUndefined();
  });

  it("leaves messages mixing video and non-video images alone", () => {
    expect(parseVideoSegments("![shot](/tmp/screen.png)\n![clip](/tmp/clip.mp4)")).toBeUndefined();
  });
});

describe("formatBytes & client helpers", () => {
  it("formats byte sizes cleanly", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(45 * 1024 * 1024)).toBe("45.0 MB");
    expect(formatBytes(250 * 1024 * 1024)).toBe("250 MB");
  });

  it("encodes Uint8Array to base64 matching Node Buffer", () => {
    const samples = [
      new Uint8Array([]),
      new Uint8Array([1]),
      new Uint8Array([1, 2]),
      new Uint8Array([1, 2, 3, 255, 0, 127, 128, 65]),
    ];
    for (const sample of samples) {
      expect(bytesToBase64(sample)).toBe(Buffer.from(sample).toString("base64"));
    }
  });

  it("builds mobile HtmlFrame player HTML with playsinline and escaped label", () => {
    const html = buildMobilePlayerHtml({
      streamUrl: "https://host.tail.ts.net:6769/media/abc.mp4",
      label: 'Demo <"clip">',
    });
    expect(html).toContain("playsinline");
    expect(html).toContain("webkit-playsinline");
    expect(html).toContain('aria-label="Demo &lt;&quot;clip&quot;&gt;"');
    expect(html).toContain("https://host.tail.ts.net:6769/media/abc.mp4");
  });
});
