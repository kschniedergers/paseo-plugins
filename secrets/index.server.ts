import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  answerSecret,
  pendingFor,
  requestSecretTool,
  watchPending,
  wipeSecrets,
} from "./server/secrets";
import { answerSecretRpc, pendingSecretsSub } from "./shared/secrets";

export default function contribute(server: PluginServerContext) {
  void wipeSecrets();
  server.addHook("agent.open.before", async ({ request }) =>
    request.capabilities.tools ? { ...request, tools: [...request.tools, requestSecretTool] } : undefined,
  );
  server.handle(pendingSecretsSub, ({ agentId }, { push }) => {
    const send = () => void push(pendingFor(agentId));
    send();
    return watchPending(send);
  });
  server.handle(answerSecretRpc, async ({ id, value }) => ({ ok: await answerSecret(id, value) }));
  return wipeSecrets;
}
