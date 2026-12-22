import { readFile, stat } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import { answerSecret, pendingFor, requestSecretTool, wipeSecrets } from "./secrets";

const sent: string[] = [];
const paseo = { agents: { ref: () => ({ send: async (text: string) => void sent.push(text) }) } };
const context = {
  agent: { id: "a1", workspaceId: null, parentAgentId: null, provider: "x", cwd: "/", title: null, background: false, metadata: {} },
  paseo,
  notifications: { send: async () => ({ status: "deduplicated" }) },
  signal: new AbortController().signal,
} as unknown as AgentToolContext; // test double: only agents.ref().send is used

afterEach(async () => {
  vi.useRealTimers();
  sent.length = 0;
  await wipeSecrets();
});

it("stores the answer in a private file that expires, and messages only the path", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await requestSecretTool.execute({ label: "Key", minutes: 2 }, context);
  const [request] = pendingFor("a1");
  expect(request).toMatchObject({ label: "Key", minutes: 2 });
  expect(await answerSecret(request.id, "hunter2")).toBe(true);
  expect(pendingFor("a1")).toEqual([]);
  expect(sent[0]).not.toContain("hunter2");
  const path = sent[0].match(/It is in (\S+)/)![1];
  expect(await readFile(path, "utf8")).toBe("hunter2");
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  await vi.waitFor(() => expect(stat(path)).rejects.toThrow());
});

it("tells the agent when the user declines", async () => {
  await requestSecretTool.execute({ label: "Key", minutes: 1 }, context);
  await answerSecret(pendingFor("a1")[0].id, null);
  expect(sent[0]).toContain("declined");
  expect(await answerSecret("nope", "x")).toBe(false);
});
