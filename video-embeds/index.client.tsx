import type { PluginClientContext } from "@getpaseo/plugin/client";
import { VideoEmbed, VideoFilePanel } from "./client/video-embed";
import { parseVideoSegments, VIDEO_EMBED_KIND, videoEmbedSchema } from "./shared/video";

export default function contribute(client: PluginClientContext) {
  client.addTimelineTransformer({
    id: "video-embeds",
    query: { itemType: "assistant_message" },
    transform({ item }) {
      const segments = parseVideoSegments(item.text);
      if (!segments) {
        return undefined;
      }
      return {
        items: [{ type: "plugin", kind: VIDEO_EMBED_KIND, version: 1, data: { segments } }],
      };
    },
  });
  client.addTimelineRenderer({
    kind: VIDEO_EMBED_KIND,
    version: 1,
    schema: videoEmbedSchema,
    Component: VideoEmbed,
  });
  if (typeof client.addFilePanel === "function") {
    client.addFilePanel({
      id: "video-file-preview",
      title: "Video",
      icon: "film",
      files: {
        extensions: ["mp4", "m4v", "webm", "mov"],
      },
      Component: VideoFilePanel,
    });
  }
  return () => {};
}
