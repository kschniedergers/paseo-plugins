import { readFile, stat } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import { answerSecret, pendingFor, requestSecretTool, wipeSecrets } from "./secrets";

const context = (signal = new AbortController().signal): AgentToolContext => ({
  agent: { id: "a1", workspaceId: null, parentAgentId: null, provider: "x", cwd: "/", title: null, background: false, metadata: {} },
  paseo: {} as AgentToolContext["paseo"],
  notifications: { send: async () => ({ status: "deduplicated" }) },
  signal,
});

afterEach(async () => {
  vi.useRealTimers();
  await wipeSecrets();
});

it("stores the answer in a private file that expires", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const result = requestSecretTool.execute({ label: "Key", minutes: 2 }, context());
  const [request] = pendingFor("a1");
  expect(request).toMatchObject({ label: "Key", minutes: 2 });
  expect(answerSecret(request.id, "hunter2")).toBe(true);
  const { text } = await result;
  expect(text).not.toContain("hunter2");
  const path = text!.match(/saved to (\S+)/)![1];
  expect(await readFile(path, "utf8")).toBe("hunter2");
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  await vi.waitFor(() => expect(stat(path)).rejects.toThrow());
  expect(pendingFor("a1")).toEqual([]);
});

it("declines when the user declines or the tool call aborts", async () => {
  const declined = requestSecretTool.execute({ label: "Key", minutes: 1 }, context());
  answerSecret(pendingFor("a1")[0].id, null);
  expect((await declined).text).toContain("declined");
  const abort = new AbortController();
  const aborted = requestSecretTool.execute({ label: "Key", minutes: 1 }, context(abort.signal));
  abort.abort();
  expect((await aborted).text).toContain("declined");
});
