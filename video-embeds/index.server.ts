import type { PluginServerContext } from "@getpaseo/plugin/server";
import { inspectVideoFile, readVideoChunk } from "./server/read-video";
import { VideoStreamServer } from "./server/stream-server";
import { prepareVideoRpc, readVideoChunkRpc, RPC_CHUNK_BYTES } from "./shared/video";

export default async function contribute(server: PluginServerContext) {
  const streamServer = new VideoStreamServer();
  try {
    await streamServer.start();
    console.info(
      `[video-embeds] HTTP Range stream server listening on 127.0.0.1:${streamServer.addressPort} (origin=${streamServer.publicOrigin ?? "none"})`,
    );
  } catch (error) {
    console.warn(
      `[video-embeds] HTTP Range stream server unavailable, using chunked RPC fallback only: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  server.handle(prepareVideoRpc, async (input) => {
    const inspected = await inspectVideoFile({ path: input.path, cwd: input.cwd });
    if (!inspected.ok) {
      return inspected;
    }
    const { video } = inspected;
    const registration = streamServer.register(video, input.label);
    return {
      ok: true as const,
      token: registration.token,
      mime: video.mime,
      size: video.size,
      fileName: video.fileName,
      streamUrl: registration.streamUrl,
      playUrl: registration.playUrl,
      streamOrigin: registration.streamOrigin,
      chunkSize: RPC_CHUNK_BYTES,
    };
  });

  server.handle(readVideoChunkRpc, readVideoChunk);

  return async () => {
    await streamServer.stop();
  };
}
