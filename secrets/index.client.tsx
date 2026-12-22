import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SecretBoxes } from "./client/secret-box";

export default function contribute(client: PluginClientContext) {
  return client.addChatFooterItem({ id: "secret-box", Component: SecretBoxes });
}
