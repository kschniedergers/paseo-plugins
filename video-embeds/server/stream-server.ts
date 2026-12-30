import crypto from "node:crypto";
import fsSync, { promises as fs } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { formatBytes } from "../shared/video";
import type { InspectedVideo } from "./read-video";

export const DEFAULT_STREAM_PORT = 6769;
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TOKENS = 2000;
const BIND_RETRIES = 8;
const BIND_RETRY_DELAY_MS = 250;
const HEALTH_PROBE_TIMEOUT_MS = 1500;
const HEALTH_REPROBE_INTERVAL_MS = 60_000;

interface TokenEntry {
  token: string;
  filePath: string;
  ext: string;
  mime: string;
  fileName: string;
  label: string;
  expiresAt: number;
}

export type ParsedRange =
  | { ok: true; start: number; end: number }
  | { ok: false };

export function parseByteRange(rangeHeader: string, totalSize: number): ParsedRange {
  if (totalSize <= 0) {
    return { ok: false };
  }
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) {
    return { ok: false };
  }
  const spec = trimmed.slice(6).trim();
  // Multi-range requests are rare for video players; treat as invalid single range.
  if (!spec || spec.includes(",")) {
    return { ok: false };
  }
  const dashIndex = spec.indexOf("-");
  if (dashIndex === -1) {
    return { ok: false };
  }
  const startText = spec.slice(0, dashIndex).trim();
  const endText = spec.slice(dashIndex + 1).trim();

  if (!startText && !endText) {
    return { ok: false };
  }

  if (!startText) {
    const suffixLength = Number.parseInt(endText, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0 || String(suffixLength) !== endText) {
      return { ok: false };
    }
    const start = Math.max(0, totalSize - suffixLength);
    return { ok: true, start, end: totalSize - 1 };
  }

  const start = Number.parseInt(startText, 10);
  if (!Number.isFinite(start) || start < 0 || String(start) !== startText || start >= totalSize) {
    return { ok: false };
  }

  if (!endText) {
    return { ok: true, start, end: totalSize - 1 };
  }

  const parsedEnd = Number.parseInt(endText, 10);
  if (!Number.isFinite(parsedEnd) || parsedEnd < start || String(parsedEnd) !== endText) {
    return { ok: false };
  }
  return { ok: true, start, end: Math.min(parsedEnd, totalSize - 1) };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildPlayPageHtml(entry: TokenEntry, size: number): string {
  const title = escapeHtml(entry.label || entry.fileName);
  const fileName = escapeHtml(entry.fileName);
  const sizeLabel = escapeHtml(formatBytes(size));
  const mediaPath = `/media/${encodeURIComponent(entry.token)}${entry.ext}`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${title}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: #0b0d10;
      color: #eef2f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .wrap {
      max-width: 1100px;
      margin: 0 auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-height: 100dvh;
      justify-content: center;
    }
    .player-box {
      background: #000;
      border-radius: 12px;
      overflow: hidden;
      border: 1px solid rgba(255,255,255,0.12);
    }
    video {
      width: 100%;
      max-height: 78dvh;
      display: block;
      background: #000;
    }
    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      font-size: 14px;
      color: #a9b4c2;
    }
    .title {
      color: #eef2f6;
      font-weight: 600;
      word-break: break-all;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      padding: 8px 14px;
      border-radius: 8px;
      background: #1f2937;
      color: #f9fafb;
      text-decoration: none;
      border: 1px solid rgba(255,255,255,0.14);
      font-size: 13px;
      font-weight: 500;
    }
  </style>
</head>
<body>
  <main class="wrap">
    <div class="player-box">
      <video controls playsinline webkit-playsinline preload="metadata" src="${mediaPath}"></video>
    </div>
    <div class="bar">
      <div>
        <div class="title">${title}</div>
        <div>${fileName} · ${sizeLabel}</div>
      </div>
      <a class="btn" href="${mediaPath}" download="${fileName}">Download</a>
    </div>
  </main>
</body>
</html>`;
}

export function discoverStreamOrigin(port: number, configPath?: string): string | null {
  const explicit = process.env.PASEO_VIDEO_STREAM_ORIGIN?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, "");
  }
  const paseoHome = process.env.PASEO_HOME?.trim() || path.join(os.homedir(), ".paseo");
  const resolvedConfigPath = configPath ?? path.join(paseoHome, "config.json");
  try {
    const raw = fsSync.readFileSync(resolvedConfigPath, "utf8");
    const parsed = JSON.parse(raw) as { daemon?: { hostnames?: unknown } };
    const hostnames = parsed.daemon?.hostnames;
    if (Array.isArray(hostnames)) {
      const firstHost = hostnames.find(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      );
      if (firstHost) {
        return `https://${firstHost.trim()}:${port}`;
      }
    }
  } catch {
    // No hostname configured; clients will fall back to chunked binary RPC.
  }
  return null;
}

export async function probeStreamOrigin(origin: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`${origin}/healthz`, { signal: controller.signal });
    if (!res.ok) {
      return false;
    }
    const body = (await res.json()) as { ok?: unknown };
    return body?.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export class VideoStreamServer {
  private readonly host: string;
  private readonly port: number;
  private readonly originOverride?: string | null;
  private readonly tokens = new Map<string, TokenEntry>();
  private readonly pathToToken = new Map<string, string>();
  private server: http.Server | null = null;
  private boundPort: number | null = null;
  private streamOrigin: string | null = null;
  private candidateOrigin: string | null = null;
  private lastProbeAt = 0;
  private probeInFlight = false;

  constructor(options?: { host?: string; port?: number; origin?: string | null }) {
    this.host = options?.host ?? "127.0.0.1";
    const envPort = Number.parseInt(process.env.PASEO_VIDEO_STREAM_PORT ?? "", 10);
    this.port =
      options?.port ??
      (Number.isFinite(envPort) && envPort >= 0 && envPort <= 65535 ? envPort : DEFAULT_STREAM_PORT);
    this.originOverride = options?.origin;
  }

  get isRunning(): boolean {
    return this.server !== null && this.boundPort !== null;
  }

  get addressPort(): number | null {
    return this.boundPort;
  }

  get publicOrigin(): string | null {
    return this.isRunning ? this.streamOrigin : null;
  }

  async start(): Promise<void> {
    if (this.server) {
      return;
    }
    let lastError: unknown;
    for (let attempt = 0; attempt < BIND_RETRIES; attempt += 1) {
      const server = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: NodeJS.ErrnoException) => {
            server.off("listening", onListening);
            reject(error);
          };
          const onListening = () => {
            server.off("error", onError);
            resolve();
          };
          server.once("error", onError);
          server.once("listening", onListening);
          server.listen(this.port, this.host);
        });
        this.server = server;
        const addr = server.address();
        this.boundPort = typeof addr === "object" && addr ? addr.port : this.port;
        if (this.originOverride !== undefined) {
          this.streamOrigin = this.originOverride;
        } else if (process.env.PASEO_VIDEO_STREAM_ORIGIN?.trim()) {
          this.streamOrigin = process.env.PASEO_VIDEO_STREAM_ORIGIN.trim().replace(/\/+$/, "");
        } else {
          this.candidateOrigin = discoverStreamOrigin(this.boundPort);
          this.lastProbeAt = Date.now();
          this.streamOrigin =
            this.candidateOrigin && (await probeStreamOrigin(this.candidateOrigin))
              ? this.candidateOrigin
              : null;
        }
        return;
      } catch (error) {
        lastError = error;
        server.close();
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code !== "EADDRINUSE" || attempt === BIND_RETRIES - 1) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, BIND_RETRY_DELAY_MS));
      }
    }
    throw lastError;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.boundPort = null;
    this.tokens.clear();
    this.pathToToken.clear();
    if (!server) {
      return;
    }
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  register(
    video: InspectedVideo,
    label?: string,
  ): {
    token: string;
    streamUrl: string | null;
    playUrl: string | null;
    streamOrigin: string | null;
  } {
    this.pruneExpired();
    const now = Date.now();
    const existingToken = this.pathToToken.get(video.filePath);
    let entry = existingToken ? this.tokens.get(existingToken) : undefined;
    if (entry) {
      entry.expiresAt = now + TOKEN_TTL_MS;
      if (label && label.trim()) {
        entry.label = label.trim();
      }
    } else {
      if (this.tokens.size >= MAX_TOKENS) {
        const oldestKey = this.tokens.keys().next().value;
        if (oldestKey) {
          const removed = this.tokens.get(oldestKey);
          this.tokens.delete(oldestKey);
          if (removed) {
            this.pathToToken.delete(removed.filePath);
          }
        }
      }
      const token = crypto.randomBytes(24).toString("base64url");
      entry = {
        token,
        filePath: video.filePath,
        ext: video.ext,
        mime: video.mime,
        fileName: video.fileName,
        label: label?.trim() || video.fileName,
        expiresAt: now + TOKEN_TTL_MS,
      };
      this.tokens.set(token, entry);
      this.pathToToken.set(video.filePath, token);
    }

    const origin = this.publicOrigin;
    if (!origin && this.candidateOrigin && !this.probeInFlight) {
      if (now - this.lastProbeAt >= HEALTH_REPROBE_INTERVAL_MS) {
        this.lastProbeAt = now;
        this.probeInFlight = true;
        const candidate = this.candidateOrigin;
        void probeStreamOrigin(candidate)
          .then((ok) => {
            if (ok && this.isRunning) {
              this.streamOrigin = candidate;
            }
          })
          .finally(() => {
            this.probeInFlight = false;
          });
      }
    }
    return {
      token: entry.token,
      streamOrigin: origin,
      streamUrl: origin ? `${origin}/media/${entry.token}${entry.ext}` : null,
      playUrl: origin ? `${origin}/play/${entry.token}` : null,
    };
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [token, entry] of this.tokens) {
      if (entry.expiresAt <= now) {
        this.tokens.delete(token);
        this.pathToToken.delete(entry.filePath);
      }
    }
  }

  private setCorsHeaders(res: ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range, If-Range");
    res.setHeader("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = url.pathname;

      if (pathname === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, tokens: this.tokens.size }));
        return;
      }

      if (method === "OPTIONS") {
        this.setCorsHeaders(res);
        res.writeHead(204);
        res.end();
        return;
      }

      if (method !== "GET" && method !== "HEAD") {
        res.writeHead(405, { Allow: "GET, HEAD, OPTIONS" });
        res.end("Method Not Allowed");
        return;
      }

      const playMatch = /^\/play\/([A-Za-z0-9_-]+)$/.exec(pathname);
      if (playMatch) {
        const entry = this.lookupToken(playMatch[1] ?? "");
        if (!entry) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Video link expired or not found.");
          return;
        }
        let stats;
        try {
          stats = await fs.stat(entry.filePath);
        } catch {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Video file no longer exists.");
          return;
        }
        const html = buildPlayPageHtml(entry, stats.size);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Length": Buffer.byteLength(html, "utf8"),
        });
        if (method === "HEAD") {
          res.end();
          return;
        }
        res.end(html);
        return;
      }

      const mediaMatch = /^\/media\/([A-Za-z0-9_-]+)(?:\.[A-Za-z0-9]+)?$/.exec(pathname);
      if (!mediaMatch) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      this.setCorsHeaders(res);
      const entry = this.lookupToken(mediaMatch[1] ?? "");
      if (!entry) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      let stats;
      try {
        stats = await fs.stat(entry.filePath);
      } catch {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      if (!stats.isFile() || stats.size <= 0) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      const totalSize = stats.size;
      const etag = `"${totalSize.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}"`;
      const rangeHeader = req.headers.range;

      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", entry.mime);
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.setHeader("ETag", etag);
      res.setHeader("Last-Modified", stats.mtime.toUTCString());

      let start = 0;
      let end = totalSize - 1;
      let statusCode = 200;

      if (typeof rangeHeader === "string" && rangeHeader.trim().length > 0) {
        const parsed = parseByteRange(rangeHeader, totalSize);
        if (!parsed.ok) {
          res.setHeader("Content-Range", `bytes */${totalSize}`);
          res.writeHead(416);
          res.end();
          return;
        }
        start = parsed.start;
        end = parsed.end;
        statusCode = 206;
        res.setHeader("Content-Range", `bytes ${start}-${end}/${totalSize}`);
      }

      const contentLength = end - start + 1;
      res.setHeader("Content-Length", contentLength);
      res.writeHead(statusCode);

      if (method === "HEAD") {
        res.end();
        return;
      }

      const stream = fsSync.createReadStream(entry.filePath, { start, end });
      const cleanup = () => {
        if (!stream.destroyed) {
          stream.destroy();
        }
      };
      res.once("close", cleanup);
      stream.once("error", () => {
        if (!res.headersSent) {
          res.writeHead(500);
        }
        res.end();
      });
      stream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end("Internal Server Error");
    }
  }

  private lookupToken(token: string): TokenEntry | null {
    const entry = this.tokens.get(token);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt <= Date.now()) {
      this.tokens.delete(token);
      this.pathToToken.delete(entry.filePath);
      return null;
    }
    return entry;
  }
}
