import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineAgentTool, type AgentToolContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { SecretRequest } from "../shared/secrets";

// tmpfs on Linux (XDG_RUNTIME_DIR), the per-user temp dir elsewhere.
const DIR = join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "paseo-secrets");

type Pending = SecretRequest & { agentId: string; paseo: AgentToolContext["paseo"] };
const pending = new Map<string, Pending>();
const watchers = new Set<() => void>();
const timers = new Set<NodeJS.Timeout>();
const changed = () => watchers.forEach((w) => w());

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

/**
 * Answers a request from the secret box: stores the value (null = declined) and tells the agent,
 * queued behind its current turn. The value itself never goes into the message.
 */
export async function answerSecret(id: string, value: string | null): Promise<boolean> {
  const request = pending.get(id);
  if (!request) return false;
  pending.delete(id);
  changed();
  const message = value
    ? `[secrets] The user entered "${request.label}". ${await storeSecret(value, request.minutes)}`
    : `[secrets] The user declined to enter "${request.label}".`;
  await request.paseo.agents.ref(request.agentId).send(message, { activeTurnBehavior: "queue" });
  return true;
}

/** Writes the secret to a private file, deletes it after `minutes`, and says how to use it. */
async function storeSecret(value: string, minutes: number): Promise<string> {
  await mkdir(DIR, { recursive: true, mode: 0o700 });
  const path = join(DIR, randomUUID());
  await writeFile(path, value, { mode: 0o600, flag: "wx" });
  const timer = setTimeout(() => {
    timers.delete(timer);
    void rm(path, { force: true });
  }, minutes * 60_000);
  timers.add(timer);
  const until = new Date(Date.now() + minutes * 60_000).toLocaleTimeString();
  return `It is in ${path} until ${until} (${minutes} min), then deleted. Read it only inside commands as "$(cat ${path})"; never print it.`;
}

/** Deletes every stored secret and drops pending requests, including leftovers from a crashed run. */
export async function wipeSecrets(): Promise<void> {
  pending.clear();
  changed();
  timers.forEach(clearTimeout);
  timers.clear();
  await rm(DIR, { recursive: true, force: true });
}

export const requestSecretTool = defineAgentTool({
  name: "request_secret",
  title: "Request secret",
  description:
    "Ask the user for a secret (API key, password, token) through a masked input box under the chat. " +
    "Returns at once; the answer arrives later as a user message starting with [secrets], holding a file path " +
    "(never the value). The file is deleted after `minutes`. Use it only inside commands, e.g. " +
    '`curl -H "Authorization: Bearer $(cat PATH)"`. Never print, echo, cat, or log the value: any output you read lands in the chat log.',
  input: z.object({
    label: z.string().describe("What you need, shown to the user, e.g. 'Stripe test API key'"),
    minutes: z.number().int().min(1).max(24 * 60).default(15).describe("How long the file lives"),
  }),
  async execute({ label, minutes }, { agent, paseo, notifications }) {
    const id = randomUUID();
    pending.set(id, { id, label, minutes, agentId: agent.id, paseo });
    changed();
    void notifications.send({ title: "Secret requested", body: label, open: { type: "agent", agentId: agent.id } });
    return {
      text: "A secret box is now shown to the user. End your turn and wait: the answer arrives as a [secrets] message.",
    };
  },
});
