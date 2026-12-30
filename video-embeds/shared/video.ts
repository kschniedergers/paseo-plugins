import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const VIDEO_EMBED_KIND = "video-embed";

export const VIDEO_MIME_BY_EXTENSION: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

// 4 MiB binary RPC chunks stay well below Paseo's 32 MiB relay WebSocket cap
// and avoid the 33% base64 wire overhead.
export const RPC_CHUNK_BYTES = 4 * 1024 * 1024;

// Fallback limits only apply when Tailscale HTTP Range streaming is unreachable
// (e.g. over Relay). Direct HTTP Range streaming has no size limit.
export const MAX_WEB_RPC_FALLBACK_BYTES = 512 * 1024 * 1024;
export const MAX_MOBILE_RPC_FALLBACK_BYTES = 64 * 1024 * 1024;

export const prepareVideoRpc = defineRpc({
  name: "video.prepare",
  input: z.object({
    path: z.string(),
    cwd: z.string().optional(),
    label: z.string().optional(),
  }),
  output: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      token: z.string(),
      mime: z.string(),
      size: z.number(),
      fileName: z.string(),
      streamUrl: z.string().nullable(),
      playUrl: z.string().nullable(),
      streamOrigin: z.string().nullable(),
      chunkSize: z.number(),
    }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(["not_video", "unreadable"]),
    }),
  ]),
});

export const readVideoChunkRpc = defineRpc({
  name: "video.chunk",
  input: z.object({
    path: z.string(),
    cwd: z.string().optional(),
    offset: z.number().int().min(0),
    length: z.number().int().min(1).max(RPC_CHUNK_BYTES),
  }),
  output: z.instanceof(Uint8Array),
});

const segmentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("video"), path: z.string(), label: z.string() }),
]);

export const videoEmbedSchema = z.object({ segments: z.array(segmentSchema) });

export type VideoEmbedData = z.output<typeof videoEmbedSchema>;
export type VideoEmbedSegment = VideoEmbedData["segments"][number];

const MARKDOWN_IMAGE_PATTERN = /!\[([^\]]*)]\((<[^>]+>|[^)\n]+)\)/g;
const VIDEO_EXTENSION_PATTERN = /\.(mp4|m4v|webm|mov)$/i;

function imageSource(token: string): string {
  const withoutTitle = /^(.*?)(?:\s+(['"]).*?\2)?$/.exec(token.trim());
  let source = withoutTitle?.[1]?.trim() ?? token.trim();
  if (source.startsWith("<") && source.endsWith(">")) {
    source = source.slice(1, -1).trim();
  }
  return source;
}

export function isVideoSource(source: string): boolean {
  const withoutQuery = source.split(/[?#]/, 1)[0] ?? "";
  return VIDEO_EXTENSION_PATTERN.test(withoutQuery);
}

/**
 * Splits an assistant message into prose and video segments. Returns undefined
 * when the message embeds no videos, or when it also embeds non-video images —
 * a plugin replacement can only emit plugin items, so those messages stay with
 * the host's image rendering.
 */
export function parseVideoSegments(text: string): VideoEmbedSegment[] | undefined {
  const segments: VideoEmbedSegment[] = [];
  let videoCount = 0;
  let cursor = 0;

  for (const match of text.matchAll(MARKDOWN_IMAGE_PATTERN)) {
    const source = imageSource(match[2] ?? "");
    if (!isVideoSource(source)) {
      return undefined;
    }
    const prose = text.slice(cursor, match.index).trim();
    if (prose) {
      segments.push({ kind: "text", text: prose });
    }
    segments.push({ kind: "video", path: source, label: (match[1] ?? "").trim() });
    videoCount += 1;
    cursor = (match.index ?? 0) + match[0].length;
  }

  if (videoCount === 0) {
    return undefined;
  }
  const trailing = text.slice(cursor).trim();
  if (trailing) {
    segments.push({ kind: "text", text: trailing });
  }
  return segments;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}
