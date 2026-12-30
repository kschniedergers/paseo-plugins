import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle, Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, Pressable, Text, View } from "react-native";
import {
  MAX_VIDEO_BASE64_CHARS,
  MAX_VIDEO_EMBEDS_PER_MESSAGE,
  readVideoRpc,
  type VideoEmbedData,
} from "../shared/video";
import { VIDEO_CHUNK_CHARS, VIDEO_PLAYER_HTML } from "./native-player-html";
import { createMediaUrl, isWeb, renderVideoElement, revokeMediaUrl } from "./web";

const hasHtmlFrame = Boolean(HtmlFrame);
const hasMarkdown = Boolean(Markdown);
const DEFAULT_ASPECT_RATIO = 16 / 9;
const MIN_ASPECT_RATIO = 0.5;
const MAX_ASPECT_RATIO = 2.5;
const CHUNK_BATCH_SIZE = 2;

let streamQueue: Promise<void> = Promise.resolve();

function enqueueFrameStream(task: () => Promise<void>): void {
  streamQueue = streamQueue.then(task, task);
}

export function VideoEmbed({ item, theme, host, agentId }: PluginTimelineItemProps<VideoEmbedData>) {
  const agent = useAgent(agentId, ({ cwd }) => ({ cwd }));
  const styles = useMemo(
    () => ({
      container: { gap: 12 },
      prose: { color: theme.colors.foreground, fontSize: 15, lineHeight: 22 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 14 },
    }),
    [theme],
  );

  let videoCount = 0;
  const seenPaths = new Set<string>();

  return (
    <View style={styles.container}>
      {item.data.segments.map((segment, index) => {
        if (segment.kind === "text") {
          return hasMarkdown ? (
            <Markdown key={`text-${index}`}>{segment.text}</Markdown>
          ) : (
            <Text key={`text-${index}`} style={styles.prose}>
              {segment.text}
            </Text>
          );
        }
        const currentVideoIndex = videoCount;
        videoCount += 1;
        if (currentVideoIndex >= MAX_VIDEO_EMBEDS_PER_MESSAGE) {
          return (
            <Text key={`video-cap-${index}`} style={styles.muted}>
              {segment.label || segment.path}
            </Text>
          );
        }
        const isDuplicate = seenPaths.has(segment.path);
        seenPaths.add(segment.path);
        return (
          <VideoSegment
            key={`video-${index}`}
            path={segment.path}
            label={segment.label}
            agentId={agentId}
            cwd={agent?.cwd}
            hostId={host.id}
            autoLoad={currentVideoIndex === 0 && !isDuplicate}
            theme={theme}
          />
        );
      })}
    </View>
  );
}

function VideoSegment({
  path,
  label,
  agentId,
  cwd,
  hostId,
  autoLoad,
  theme,
}: {
  path: string;
  label: string;
  agentId: string;
  cwd: string | undefined;
  hostId: string;
  autoLoad: boolean;
  theme: PluginTimelineItemProps["theme"];
}) {
  const readVideo = useRpc(readVideoRpc);
  const canRender = isWeb || hasHtmlFrame;
  const [requested, setRequested] = useState(autoLoad);
  useEffect(() => {
    if (autoLoad) {
      setRequested(true);
    }
  }, [autoLoad]);
  const query = useQuery({
    queryKey: ["video-embed", hostId, agentId, cwd ?? null, path],
    queryFn: () => readVideo({ path, agentId }),
    enabled: canRender && requested,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

  const media = query.data?.ok ? query.data : null;
  const withinClientLimit = media !== null && media.base64.length <= MAX_VIDEO_BASE64_CHARS;
  const mediaUrl = useMemo(
    () => (media && withinClientLimit && isWeb ? createMediaUrl(media.base64, media.mime) : null),
    [media, withinClientLimit],
  );
  useEffect(() => {
    return () => {
      if (mediaUrl) {
        revokeMediaUrl(mediaUrl);
      }
    };
  }, [mediaUrl]);

  const styles = useMemo(
    () => ({
      frame: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        overflow: "hidden" as const,
        backgroundColor: theme.colors.surface1,
      },
      state: { padding: 16 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 14 },
    }),
    [theme],
  );
  const fileName = path.split(/[\\/]/).pop() ?? path;

  if (canRender && !requested) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setRequested(true)}
        style={[styles.frame, styles.state]}
      >
        <Text style={styles.muted}>▶ Load video — {label || fileName}</Text>
      </Pressable>
    );
  }

  let message: string | null = null;
  if (!canRender) {
    message = `▶ ${label || fileName} — update the Paseo mobile app to play video embeds.`;
  } else if (query.isPending) {
    message = "Loading video…";
  } else if (!media) {
    message =
      query.data && !query.data.ok && query.data.reason === "too_large"
        ? "Video exceeds the 30 MB embed limit."
        : "Video preview unavailable.";
  } else if (!withinClientLimit) {
    message = "Video exceeds the 30 MB embed limit.";
  } else if (isWeb && !mediaUrl) {
    message = "Video preview unavailable.";
  }

  if (message || !media) {
    return (
      <View style={[styles.frame, styles.state]}>
        <Text style={styles.muted}>{message ?? "Video preview unavailable."}</Text>
      </View>
    );
  }

  if (isWeb) {
    return (
      <View style={styles.frame}>
        {renderVideoElement({ src: mediaUrl ?? "", label: label || fileName })}
      </View>
    );
  }

  return (
    <NativeVideoPlayer
      base64={media.base64}
      mime={media.mime}
      label={label || fileName}
      theme={theme}
    />
  );
}

function NativeVideoPlayer({
  base64,
  mime,
  label,
  theme,
}: {
  base64: string;
  mime: string;
  label: string;
  theme: PluginTimelineItemProps["theme"];
}) {
  const frameRef = useRef<HtmlFrameHandle>(null);
  const [readyCount, setReadyCount] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [aspectRatio, setAspectRatio] = useState(DEFAULT_ASPECT_RATIO);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const sentKeyRef = useRef<string | null>(null);

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const nextWidth = Math.round(event.nativeEvent.layout.width);
    if (nextWidth > 0) {
      setContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    }
  }, []);

  const onMessage = useCallback((message: unknown) => {
    if (!message || typeof message !== "object") return;
    const payload = message as Record<string, unknown>;
    if (payload.type === "player-ready") {
      sentKeyRef.current = null;
      setReadyCount((count) => count + 1);
      return;
    }
    if (
      payload.type === "metadata" &&
      typeof payload.width === "number" &&
      typeof payload.height === "number" &&
      payload.width > 0 &&
      payload.height > 0
    ) {
      const clamped = Math.min(
        MAX_ASPECT_RATIO,
        Math.max(MIN_ASPECT_RATIO, payload.width / payload.height),
      );
      setAspectRatio(clamped);
      return;
    }
    if (payload.type === "video-error") {
      setErrorMessage(
        typeof payload.message === "string"
          ? payload.message
          : "Video playback failed on this device.",
      );
    }
  }, []);

  const onError = useCallback((event: { type: string; message: string }) => {
    if (event.type === "load") {
      setErrorMessage(event.message);
    }
  }, []);

  useEffect(() => {
    if (readyCount === 0 || !frameRef.current) return;
    const mediaKey = `${readyCount}:${mime}:${base64.length}:${base64.slice(0, 32)}`;
    if (sentKeyRef.current === mediaKey) return;
    sentKeyRef.current = mediaKey;
    setErrorMessage(null);

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let resolveDelay: (() => void) | null = null;

    enqueueFrameStream(async () => {
      if (cancelled || !frameRef.current) return;
      const totalChunks = Math.ceil(base64.length / VIDEO_CHUNK_CHARS);
      frameRef.current.postMessage({
        type: "init",
        mime,
        label,
        totalChunks,
      });

      for (let offset = 0, index = 0; offset < base64.length; ) {
        if (cancelled || !frameRef.current) return;
        for (let batch = 0; batch < CHUNK_BATCH_SIZE && offset < base64.length; batch += 1) {
          const nextOffset = Math.min(base64.length, offset + VIDEO_CHUNK_CHARS);
          frameRef.current.postMessage({
            type: "chunk",
            index,
            data: base64.slice(offset, nextOffset),
          });
          offset = nextOffset;
          index += 1;
        }
        if (offset < base64.length) {
          await new Promise<void>((resolve) => {
            resolveDelay = resolve;
            timer = setTimeout(() => {
              timer = null;
              resolveDelay = null;
              resolve();
            }, 0);
          });
        }
      }

      if (cancelled || !frameRef.current) return;
      frameRef.current.postMessage({ type: "done" });
    });

    return () => {
      cancelled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      resolveDelay?.();
      resolveDelay = null;
    };
  }, [readyCount, base64, mime, label]);

  const styles = useMemo(
    () => ({
      frame: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        overflow: "hidden" as const,
        backgroundColor: "#000",
      },
      state: { padding: 16, backgroundColor: theme.colors.surface1 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 14 },
    }),
    [theme],
  );

  if (errorMessage) {
    return (
      <View style={[styles.frame, styles.state]}>
        <Text style={styles.muted}>{errorMessage}</Text>
      </View>
    );
  }

  const frameHeight = containerWidth > 0 ? Math.round(containerWidth / aspectRatio) : 200;

  return (
    <View style={styles.frame} onLayout={onLayout}>
      <HtmlFrame
        ref={frameRef}
        html={VIDEO_PLAYER_HTML}
        height={frameHeight}
        autoHeight={false}
        scrollEnabled={false}
        onMessage={onMessage}
        onError={onError}
        testID="video-embed-frame"
      />
    </View>
  );
}
