import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspectVideoFile, readVideoChunk, resolveVideoPath } from "./read-video";
import { parseByteRange, VideoStreamServer } from "./stream-server";

describe("resolveVideoPath", () => {
  it("resolves file:// URLs and rejects null bytes and UNC paths", () => {
    expect(resolveVideoPath("file:///tmp/demo%20clip.mp4")).toBe("/tmp/demo clip.mp4");
    expect(resolveVideoPath("/tmp/bad\0.mp4")).toBeNull();
    expect(resolveVideoPath("\\\\server\\share\\clip.mp4")).toBeNull();
    expect(resolveVideoPath("//server/share/clip.mp4")).toBeNull();
    expect(resolveVideoPath("file://remote-host/share/clip.mp4")).toBeNull();
  });
});

describe("parseByteRange", () => {
  it("parses explicit, open-ended, and suffix ranges", () => {
    expect(parseByteRange("bytes=0-1023", 5000)).toEqual({ ok: true, start: 0, end: 1023 });
    expect(parseByteRange("bytes=4000-", 5000)).toEqual({ ok: true, start: 4000, end: 4999 });
    expect(parseByteRange("bytes=-500", 5000)).toEqual({ ok: true, start: 4500, end: 4999 });
    expect(parseByteRange("bytes=0-99999", 5000)).toEqual({ ok: true, start: 0, end: 4999 });
  });

  it("rejects invalid or unsatisfiable ranges", () => {
    expect(parseByteRange("bytes=5000-5001", 5000)).toEqual({ ok: false });
    expect(parseByteRange("bytes=100-50", 5000)).toEqual({ ok: false });
    expect(parseByteRange("bytes=0-10, 20-30", 5000)).toEqual({ ok: false });
    expect(parseByteRange("items=0-10", 5000)).toEqual({ ok: false });
  });
});

describe("large video (>35 MB) inspection, chunked RPC, and HTTP 206 streaming", () => {
  let tmpDir: string;
  let largeMp4Path: string;
  let server: VideoStreamServer;
  const totalBytes = 36 * 1024 * 1024 + 123; // > 35 MB (exceeds old 30 MB cap)

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "paseo-video-embeds-test-"));
    largeMp4Path = path.join(tmpDir, "big-demo.mp4");

    // Write sparse-backed >35 MB MP4 with valid ISO BMFF ftyp header + marker tail.
    const handle = await fs.open(largeMp4Path, "w");
    try {
      const header = Buffer.from([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // size + "ftyp"
        0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, // "isom"
        0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31, // compatible brands
      ]);
      const tail = Buffer.from("END-MARKER-BYTES-0123456789");
      await handle.write(header, 0, header.length, 0);
      await handle.write(tail, 0, tail.length, totalBytes - tail.length);
    } finally {
      await handle.close();
    }

    server = new VideoStreamServer({ port: 0, origin: "https://example.tail.ts.net:6769" });
    await server.start();
  });

  afterAll(async () => {
    await server.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("inspects >35 MB mp4 via header probe without size cap and reads exact binary chunks", async () => {
    const inspected = await inspectVideoFile({ path: largeMp4Path });
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) {
      return;
    }
    expect(inspected.video.size).toBe(totalBytes);
    expect(inspected.video.mime).toBe("video/mp4");

    const headChunk = await readVideoChunk({ path: largeMp4Path, offset: 0, length: 16 });
    expect(Buffer.from(headChunk).subarray(4, 8).toString("latin1")).toBe("ftyp");

    const tailChunk = await readVideoChunk({
      path: largeMp4Path,
      offset: totalBytes - 27,
      length: 64,
    });
    expect(Buffer.from(tailChunk).toString("utf8")).toBe("END-MARKER-BYTES-0123456789");
  });

  it("serves HTTP 206 Partial Content, HEAD, CORS/PNA headers, and /play HTML page", async () => {
    const inspected = await inspectVideoFile({ path: largeMp4Path });
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) {
      return;
    }
    const reg = server.register(inspected.video, "Big Demo <test>");
    expect(reg.streamUrl).toBe(`https://example.tail.ts.net:6769/media/${reg.token}.mp4`);
    expect(reg.playUrl).toBe(`https://example.tail.ts.net:6769/play/${reg.token}`);

    const base = `http://127.0.0.1:${server.addressPort}`;

    // Health check
    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(200);

    // Range request at start
    const r1 = await fetch(`${base}/media/${reg.token}.mp4`, {
      headers: { Range: "bytes=0-23" },
    });
    expect(r1.status).toBe(206);
    expect(r1.headers.get("accept-ranges")).toBe("bytes");
    expect(r1.headers.get("content-range")).toBe(`bytes 0-23/${totalBytes}`);
    expect(r1.headers.get("access-control-allow-origin")).toBe("*");
    expect(r1.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(r1.headers.get("access-control-allow-private-network")).toBe("true");
    const r1Bytes = Buffer.from(await r1.arrayBuffer());
    expect(r1Bytes.length).toBe(24);
    expect(r1Bytes.subarray(4, 8).toString("latin1")).toBe("ftyp");

    // Suffix range request at end of >35 MB file
    const r2 = await fetch(`${base}/media/${reg.token}.mp4`, {
      headers: { Range: "bytes=-27" },
    });
    expect(r2.status).toBe(206);
    expect(await r2.text()).toBe("END-MARKER-BYTES-0123456789");

    // Unsatisfiable range -> 416
    const r3 = await fetch(`${base}/media/${reg.token}.mp4`, {
      headers: { Range: `bytes=${totalBytes + 100}-` },
    });
    expect(r3.status).toBe(416);

    // HEAD request
    const head = await fetch(`${base}/media/${reg.token}.mp4`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(totalBytes));

    // /play page escapes HTML and links media
    const play = await fetch(`${base}/play/${reg.token}`);
    expect(play.status).toBe(200);
    const html = await play.text();
    expect(html).toContain("Big Demo &lt;test&gt;");
    expect(html).toContain(`/media/${reg.token}.mp4`);

    // Unknown token -> 404
    const missing = await fetch(`${base}/media/nonexistent.mp4`);
    expect(missing.status).toBe(404);
  });
});
