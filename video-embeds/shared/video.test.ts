import { describe, expect, it } from "vitest";
import { isVideoSource, MAX_VIDEO_EMBEDS_PER_MESSAGE, parseVideoSegments } from "./video";

describe("isVideoSource", () => {
  it("accepts local paths and local file:// URIs", () => {
    expect(isVideoSource("/tmp/demo/clip.mp4")).toBe(true);
    expect(isVideoSource("screenshots/one.webm")).toBe(true);
    expect(isVideoSource("C:\\clips\\demo.mov")).toBe(true);
    expect(isVideoSource("file:///tmp/demo/clip.mp4")).toBe(true);
    expect(isVideoSource("file://localhost/tmp/demo/clip.mp4")).toBe(true);
  });

  it("rejects UNC paths, remote schemes, and remote or malformed file:// URIs", () => {
    expect(isVideoSource("//evil/share/clip.mp4")).toBe(false);
    expect(isVideoSource("\\\\evil\\share\\clip.mp4")).toBe(false);
    expect(isVideoSource("/\\evil\\share\\clip.mp4")).toBe(false);
    expect(isVideoSource("https://example.com/clip.mp4")).toBe(false);
    expect(isVideoSource("smb://evil/share/clip.mp4")).toBe(false);
    expect(isVideoSource("file://evil/share/clip.mp4")).toBe(false);
    expect(isVideoSource("file://127.0.0.1/share/clip.mp4")).toBe(false);
    expect(isVideoSource("file:///%5C%5Cevil%5Cshare%5Cclip.mp4")).toBe(false);
    expect(isVideoSource("file://bad%zz.mp4")).toBe(false);
  });
});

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

  it("handles multiple videos, relative paths, and markdown titles", () => {
    expect(
      parseVideoSegments('![a](screenshots/one.webm)\n![b](</tmp/with space/two.MOV> "title")'),
    ).toEqual([
      { kind: "video", path: "screenshots/one.webm", label: "a" },
      { kind: "video", path: "/tmp/with space/two.MOV", label: "b" },
    ]);
  });

  it("leaves messages without video embeds alone", () => {
    expect(parseVideoSegments("just some text")).toBeUndefined();
    expect(parseVideoSegments("![shot](/tmp/screen.png)")).toBeUndefined();
  });

  it("leaves messages mixing video and non-video images alone", () => {
    expect(parseVideoSegments("![shot](/tmp/screen.png)\n![clip](/tmp/clip.mp4)")).toBeUndefined();
  });

  it("ignores messages containing remote or UNC video URLs", () => {
    expect(parseVideoSegments("![clip](file://evil/share/clip.mp4)")).toBeUndefined();
    expect(parseVideoSegments("![clip](\\\\evil\\share\\clip.mp4)")).toBeUndefined();
    expect(parseVideoSegments("![clip](https://example.com/clip.mp4)")).toBeUndefined();
  });

  it("caps video segments per message and keeps excess embeds as text", () => {
    const embeds = Array.from(
      { length: MAX_VIDEO_EMBEDS_PER_MESSAGE + 3 },
      (_, index) => `![v${index}](/tmp/v${index}.mp4)`,
    ).join("\n");
    const parsed = parseVideoSegments(embeds);
    expect(parsed).toBeDefined();
    const videos = parsed?.filter((segment) => segment.kind === "video") ?? [];
    const texts = parsed?.filter((segment) => segment.kind === "text") ?? [];
    expect(videos).toHaveLength(MAX_VIDEO_EMBEDS_PER_MESSAGE);
    expect(texts).toHaveLength(1);
    expect(texts[0]?.text).toContain(`v${MAX_VIDEO_EMBEDS_PER_MESSAGE}`);
  });
});
