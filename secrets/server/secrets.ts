import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { SecretRequest } from "../shared/secrets";

// tmpfs on Linux (XDG_RUNTIME_DIR), the per-user temp dir elsewhere. Never on the persistent disk if avoidable.
const DIR = join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "paseo-secrets");

type Pending = SecretRequest & { agentId: string; answer(value: string | null): void };
const pending = new Map<string, Pending>();
const watchers = new Set<() => void>();
const timers = new Set<NodeJS.Timeout>();

export function pendingFor(agentId: string): SecretRequest[] {
  return [...pending.values()]
    .filter((p) => p.agentId === agentId)
    .map(({ id, label, minutes }) => ({ id, label, minutes }));
}

/** Calls `onChange` whenever the pending list changes. Returns the unsubscribe. */
export function watchPending(onChange: () => void): () => void {
  watchers.add(onChange);
  return () => watchers.delete(onChange);
}

export function answerSecret(id: string, value: string | null): boolean {
  const request = pending.get(id);
  request?.answer(value);
  return request !== undefined;
}

/** Shows the user a secret box under the agent's chat and waits for the answer. */
function askUser(agentId: string, label: string, minutes: number, signal: AbortSignal) {
  return new Promise<string | null>((resolve) => {
    const id = randomUUID();
    const settle = (value: string | null) => {
      if (!pending.delete(id)) return;
      signal.removeEventListener("abort", onAbort);
      watchers.forEach((w) => w());
      resolve(value);
    };
    const onAbort = () => settle(null);
    signal.addEventListener("abort", onAbort);
    pending.set(id, { id, label, minutes, agentId, answer: settle });
    watchers.forEach((w) => w());
  });
}

/** Writes the secret to a private file and deletes it after `minutes`. Returns the path. */
async function storeSecret(value: string, minutes: number): Promise<string> {
  await mkdir(DIR, { recursive: true, mode: 0o700 });
  const path = join(DIR, randomUUID());
  await writeFile(path, value, { mode: 0o600, flag: "wx" });
  const timer = setTimeout(() => {
    timers.delete(timer);
    void rm(path, { force: true });
  }, minutes * 60_000);
  timers.add(timer);
  return path;
}

/** Deletes every stored secret, including ones left by a crashed run. */
export async function wipeSecrets(): Promise<void> {
  pending.forEach((p) => p.answer(null));
  timers.forEach(clearTimeout);
  timers.clear();
  await rm(DIR, { recursive: true, force: true });
}

export const requestSecretTool = defineAgentTool({
  name: "request_secret",
  title: "Request secret",
  description:
    "Ask the user for a secret (API key, password, token) through a masked input box. The value never enters the chat: " +
    "you get a file path that holds it, and the file is deleted after `minutes`. Use it only inside commands, " +
    'e.g. `curl -H "Authorization: Bearer $(cat PATH)"` or `export TOKEN="$(cat PATH)"`. ' +
    "Never print, echo, cat, or log the value itself: any output you read lands in the chat log.",
  input: z.object({
    label: z.string().describe("What you need, shown to the user, e.g. 'Stripe test API key'"),
    minutes: z.number().int().min(1).max(24 * 60).default(15).describe("How long the file lives"),
  }),
  async execute({ label, minutes }, { agent, notifications, signal }) {
    void notifications.send({
      title: "Secret requested",
      body: label,
      open: { type: "agent", agentId: agent.id },
    });
    const value = await askUser(agent.id, label, minutes, signal);
    if (!value) return { text: "The user declined to enter the secret." };
    const path = await storeSecret(value, minutes);
    const until = new Date(Date.now() + minutes * 60_000).toLocaleTimeString();
    return {
      text: `Secret saved to ${path} until ${until} (${minutes} min), then deleted. Read it only inside commands as "$(cat ${path})"; never print it.`,
    };
  },
});
