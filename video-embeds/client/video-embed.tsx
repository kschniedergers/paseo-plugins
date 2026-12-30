import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import {
  openExternalUrl,
  useAgent,
  useRpc,
  type PluginFilePanelProps,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import * as PaseoUi from "@getpaseo/plugin/client/ui";
import type { HtmlFrameErrorEvent, HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Linking, Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import {
  formatBytes,
  MAX_MOBILE_RPC_FALLBACK_BYTES,
  MAX_WEB_RPC_FALLBACK_BYTES,
  prepareVideoRpc,
  readVideoChunkRpc,
  type VideoEmbedData,
} from "../shared/video";
import { buildMobilePlayerHtml, bytesToBase64 } from "./html-player";
import { createBlobUrl, isWeb, renderVideoElement, revokeMediaUrl } from "./web";

const MOBILE_POST_MESSAGE_SLICE_BYTES = 1_572_864; // 1.5 MiB -> ~2.1 MB base64 (< 4 MB HtmlFrame cap)
const DEFAULT_MOBILE_HEIGHT = 220;
const MIN_MOBILE_HEIGHT = 180;
const MAX_MOBILE_HEIGHT = 460;

const HtmlFrameComponent = PaseoUi.HtmlFrame;
const MarkdownComponent = PaseoUi.Markdown;

async function openPlayLink(url: string): Promise<void> {
  try {
    if (typeof openExternalUrl === "function") {
      await openExternalUrl(url);
      return;
    }
  } catch {
    // Fall through to React Native Linking.
  }
  try {
    await Linking.openURL(url);
  } catch {
    // Ignore if platform blocks external links.
  }
}

export function VideoEmbed({ item, theme, host, agentId }: PluginTimelineItemProps<VideoEmbedData>) {
  const agent = useAgent(agentId, ({ cwd }) => ({ cwd }));
  const styles = useMemo(
    () => ({
      container: { gap: 12 },
      prose: { color: theme.colors.foreground, fontSize: 15, lineHeight: 22 },
    }),
    [theme],
  );

  return (
    <View style={styles.container}>
      {item.data.segments.map((segment, index) =>
        segment.kind === "text" ? (
          MarkdownComponent ? (
            <MarkdownComponent key={`text-${index}`}>{segment.text}</MarkdownComponent>
          ) : (
            <Text key={`text-${index}`} style={styles.prose}>
              {segment.text}
            </Text>
          )
        ) : (
          <VideoSegment
            key={`video-${index}`}
            path={segment.path}
            label={segment.label}
            cwd={agent?.cwd}
            hostId={host.id}
            theme={theme}
          />
        ),
      )}
    </View>
  );
}

export function VideoFilePanel({ file, theme, host }: PluginFilePanelProps) {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!file || typeof file.watch !== "function") {
      return;
    }
    return file.watch((event) => {
      if (event.type === "changed") {
        setVersion((prev) => prev + 1);
      }
    });
  }, [file]);

  const containerStyle = useMemo(
    () => ({
      flex: 1,
      padding: 16,
      justifyContent: "center" as const,
      backgroundColor: theme.colors.surface0 ?? theme.colors.surface1,
    }),
    [theme],
  );

  return (
    <View style={containerStyle}>
      <VideoSegment
        path={file.path}
        label={file.name}
        cwd={undefined}
        hostId={host.id}
        theme={theme}
        cacheBust={version}
      />
    </View>
  );
}

type PreparedVideo = Extract<RpcOutput<typeof prepareVideoRpc>, { ok: true }>;
type ReadVideoChunkFn = (input: RpcInput<typeof readVideoChunkRpc>) => Promise<Uint8Array>;

function VideoSegment({
  path,
  label,
  cwd,
  hostId,
  theme,
  cacheBust = 0,
}: {
  path: string;
  label: string;
  cwd: string | undefined;
  hostId: string;
  theme: PluginTimelineItemProps["theme"];
  cacheBust?: number;
}) {
  const prepareVideo = useRpc(prepareVideoRpc);
  const readVideoChunk = useRpc(readVideoChunkRpc);
  const query = useQuery({
    queryKey: ["video-embed-v2", hostId, cwd ?? null, path, label, cacheBust],
    queryFn: () => prepareVideo({ path, cwd, label }),
    staleTime: 10 * 60 * 1000,
    retry: false,
  });

  const prepared: PreparedVideo | null = query.data?.ok ? query.data : null;
  const fileName = prepared?.fileName ?? path.split("/").pop() ?? path;
  const displayLabel = label || fileName;

  const styles = useMemo(
    () => ({
      frame: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        overflow: "hidden" as const,
        backgroundColor: theme.colors.surface1,
      },
      state: { padding: 14, gap: 8 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      footer: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      },
      footerMeta: {
        flex: 1,
        color: theme.colors.foregroundMuted,
        fontSize: 12,
      },
      actionButton: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2 ?? theme.colors.surface1,
      },
      actionText: {
        color: theme.colors.foreground,
        fontSize: 12,
        fontWeight: "500" as const,
      },
    }),
    [theme],
  );

  if (query.isPending) {
    return (
      <View style={[styles.frame, styles.state]}>
        <Text style={styles.muted}>Preparing video…</Text>
      </View>
    );
  }

  if (!prepared) {
    const reason = query.data && !query.data.ok ? query.data.reason : "unreadable";
    return (
      <View style={[styles.frame, styles.state]}>
        <Text style={styles.muted}>
          {reason === "not_video"
            ? `Video preview unavailable (${fileName} is not a supported mp4/webm/mov file).`
            : `Video preview unavailable (${fileName} could not be read).`}
        </Text>
      </View>
    );
  }

  return isWeb ? (
    <WebVideoPlayer
      prepared={prepared}
      path={path}
      cwd={cwd}
      displayLabel={displayLabel}
      readVideoChunk={readVideoChunk}
      styles={styles}
    />
  ) : (
    <MobileVideoPlayer
      prepared={prepared}
      path={path}
      cwd={cwd}
      displayLabel={displayLabel}
      readVideoChunk={readVideoChunk}
      styles={styles}
    />
  );
}

type SharedStyles = {
  frame: object;
  state: object;
  muted: object;
  title: object;
  footer: object;
  footerMeta: object;
  actionButton: object;
  actionText: object;
};

function WebVideoPlayer({
  prepared,
  path,
  cwd,
  displayLabel,
  readVideoChunk,
  styles,
}: {
  prepared: PreparedVideo;
  path: string;
  cwd: string | undefined;
  displayLabel: string;
  readVideoChunk: ReadVideoChunkFn;
  styles: SharedStyles;
}) {
  const [useRpcFallback, setUseRpcFallback] = useState(!prepared.streamUrl);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [progress, setProgress] = useState<number>(0);
  const [fallbackError, setFallbackError] = useState<string | null>(null);

  useEffect(() => {
    setUseRpcFallback(!prepared.streamUrl);
    setBlobUrl(null);
    setProgress(0);
    setFallbackError(null);
  }, [prepared.token, prepared.streamUrl]);

  useEffect(() => {
    if (!useRpcFallback) {
      return;
    }
    if (prepared.size > MAX_WEB_RPC_FALLBACK_BYTES) {
      setFallbackError(
        `Video is ${formatBytes(prepared.size)} — connect over Tailscale to stream files over ${formatBytes(MAX_WEB_RPC_FALLBACK_BYTES)}.`,
      );
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;

    void (async () => {
      try {
        const chunks: Uint8Array[] = [];
        let offset = 0;
        while (offset < prepared.size) {
          if (cancelled) {
            return;
          }
          const length = Math.min(prepared.chunkSize, prepared.size - offset);
          const chunk = await readVideoChunk({ path, cwd, offset, length });
          if (cancelled) {
            return;
          }
          if (chunk.byteLength === 0) {
            break;
          }
          chunks.push(chunk);
          offset += chunk.byteLength;
          setProgress(Math.min(1, offset / prepared.size));
        }
        createdUrl = createBlobUrl(chunks, prepared.mime);
        if (!cancelled) {
          setBlobUrl(createdUrl);
        } else if (createdUrl) {
          revokeMediaUrl(createdUrl);
        }
      } catch {
        if (!cancelled) {
          setFallbackError("Failed to load video chunks.");
        }
      }
    })();

    return () => {
      cancelled = true;
      if (createdUrl) {
        revokeMediaUrl(createdUrl);
      }
    };
  }, [useRpcFallback, prepared, path, cwd, readVideoChunk]);

  const activeSrc = useRpcFallback ? blobUrl : prepared.streamUrl;

  return (
    <View style={styles.frame}>
      {fallbackError ? (
        <View style={styles.state}>
          <Text style={styles.muted}>{fallbackError}</Text>
        </View>
      ) : activeSrc ? (
        renderVideoElement({
          src: activeSrc,
          label: displayLabel,
          onError: () => {
            if (!useRpcFallback) {
              setUseRpcFallback(true);
            } else {
              setFallbackError("Video playback failed in this browser.");
            }
          },
        })
      ) : (
        <View style={styles.state}>
          <Text style={styles.muted}>
            {`Loading video via relay… ${Math.round(progress * 100)}% (${formatBytes(
              Math.round(progress * prepared.size),
            )} / ${formatBytes(prepared.size)})`}
          </Text>
        </View>
      )}
      <View style={styles.footer}>
        <Text style={styles.footerMeta} numberOfLines={1}>
          {`${displayLabel} · ${formatBytes(prepared.size)}`}
        </Text>
        {prepared.playUrl ? (
          <Pressable
            style={styles.actionButton}
            onPress={() => {
              if (prepared.playUrl) {
                void openPlayLink(prepared.playUrl);
              }
            }}
          >
            <Text style={styles.actionText}>Open in browser</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function MobileVideoPlayer({
  prepared,
  path,
  cwd,
  displayLabel,
  readVideoChunk,
  styles,
}: {
  prepared: PreparedVideo;
  path: string;
  cwd: string | undefined;
  displayLabel: string;
  readVideoChunk: ReadVideoChunkFn;
  styles: SharedStyles;
}) {
  const frameRef = useRef<HtmlFrameHandle | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(340);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [frameReady, setFrameReady] = useState(false);
  const [useRpcFallback, setUseRpcFallback] = useState(!prepared.streamUrl);
  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number>(0);
  const relayStartedRef = useRef(false);

  useEffect(() => {
    setAspectRatio(null);
    setFrameReady(false);
    setUseRpcFallback(!prepared.streamUrl);
    setFallbackError(null);
    setProgress(0);
    relayStartedRef.current = false;
  }, [prepared.token, prepared.streamUrl]);

  const mobileHtml = useMemo(
    () =>
      buildMobilePlayerHtml({
        streamUrl: prepared.streamUrl,
        label: displayLabel,
      }),
    [prepared.streamUrl, displayLabel],
  );

  const frameCsp = useMemo(
    () =>
      prepared.streamOrigin
        ? { resourceDomains: [prepared.streamOrigin] }
        : undefined,
    [prepared.streamOrigin],
  );

  useEffect(() => {
    if (!useRpcFallback || !frameReady || relayStartedRef.current || !HtmlFrameComponent) {
      return;
    }
    if (prepared.size > MAX_MOBILE_RPC_FALLBACK_BYTES) {
      const message = `Video is ${formatBytes(prepared.size)} — connect to Tailscale to stream large videos on mobile.`;
      setFallbackError(message);
      frameRef.current?.postMessage({ type: "status", text: message });
      return;
    }

    relayStartedRef.current = true;
    let cancelled = false;

    void (async () => {
      try {
        frameRef.current?.postMessage({ type: "blob-start", mime: prepared.mime });
        let offset = 0;
        while (offset < prepared.size) {
          if (cancelled) {
            return;
          }
          const length = Math.min(prepared.chunkSize, prepared.size - offset);
          const chunk = await readVideoChunk({ path, cwd, offset, length });
          if (cancelled) {
            return;
          }
          if (chunk.byteLength === 0) {
            break;
          }
          for (let start = 0; start < chunk.byteLength; start += MOBILE_POST_MESSAGE_SLICE_BYTES) {
            const slice = chunk.subarray(
              start,
              Math.min(chunk.byteLength, start + MOBILE_POST_MESSAGE_SLICE_BYTES),
            );
            const loaded = offset + start + slice.byteLength;
            const ratio = Math.min(1, loaded / prepared.size);
            setProgress(ratio);
            frameRef.current?.postMessage({
              type: "blob-chunk",
              base64: bytesToBase64(slice),
              progress: ratio,
            });
          }
          offset += chunk.byteLength;
        }
        if (!cancelled) {
          frameRef.current?.postMessage({ type: "blob-end" });
        }
      } catch {
        if (!cancelled) {
          setFallbackError("Failed to load video over relay.");
          frameRef.current?.postMessage({
            type: "status",
            text: "Failed to load video over relay.",
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [useRpcFallback, frameReady, prepared, path, cwd, readVideoChunk]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const nextWidth = event.nativeEvent.layout.width;
    if (nextWidth > 0) {
      setContainerWidth(nextWidth);
    }
  }, []);

  const handleFrameMessage = useCallback((message: unknown) => {
    if (!message || typeof message !== "object") {
      return;
    }
    const record = message as Record<string, unknown>;
    if (record.type === "ready") {
      setFrameReady(true);
      return;
    }
    if (
      record.type === "meta" &&
      typeof record.width === "number" &&
      typeof record.height === "number" &&
      record.width > 0 &&
      record.height > 0
    ) {
      setAspectRatio(record.height / record.width);
      return;
    }
    if (record.type === "stream-error") {
      setUseRpcFallback(true);
      return;
    }
    if (record.type === "fatal-error") {
      setFallbackError("Unable to play inline. Try opening in browser.");
    }
  }, []);

  const handleFrameError = useCallback((event: HtmlFrameErrorEvent) => {
    if (event.type === "csp" || event.type === "load") {
      setUseRpcFallback(true);
    }
  }, []);

  const frameHeight = useMemo(() => {
    if (!aspectRatio) {
      return DEFAULT_MOBILE_HEIGHT;
    }
    const raw = Math.round(containerWidth * aspectRatio);
    return Math.max(MIN_MOBILE_HEIGHT, Math.min(MAX_MOBILE_HEIGHT, raw));
  }, [aspectRatio, containerWidth]);

  if (!HtmlFrameComponent) {
    return (
      <View style={[styles.frame, styles.state]}>
        <Text style={styles.title}>{`▶ ${displayLabel}`}</Text>
        <Text style={styles.muted}>{formatBytes(prepared.size)}</Text>
        {prepared.playUrl ? (
          <Pressable
            style={styles.actionButton}
            onPress={() => {
              if (prepared.playUrl) {
                void openPlayLink(prepared.playUrl);
              }
            }}
          >
            <Text style={styles.actionText}>Play video in browser</Text>
          </Pressable>
        ) : (
          <Text style={styles.muted}>Update Paseo mobile app for inline video playback.</Text>
        )}
      </View>
    );
  }

  return (
    <View style={styles.frame} onLayout={handleLayout}>
      <HtmlFrameComponent
        ref={frameRef}
        html={mobileHtml}
        csp={frameCsp}
        height={frameHeight}
        scrollEnabled={false}
        onMessage={handleFrameMessage}
        onError={handleFrameError}
      />
      {fallbackError ? (
        <View style={styles.state}>
          <Text style={styles.muted}>{fallbackError}</Text>
        </View>
      ) : useRpcFallback && progress > 0 && progress < 1 ? (
        <View style={styles.state}>
          <Text style={styles.muted}>{`Loading via relay… ${Math.round(progress * 100)}%`}</Text>
        </View>
      ) : null}
      <View style={styles.footer}>
        <Text style={styles.footerMeta} numberOfLines={1}>
          {`${displayLabel} · ${formatBytes(prepared.size)}`}
        </Text>
        {prepared.playUrl ? (
          <Pressable
            style={styles.actionButton}
            onPress={() => {
              if (prepared.playUrl) {
                void openPlayLink(prepared.playUrl);
              }
            }}
          >
            <Text style={styles.actionText}>Open in browser</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
