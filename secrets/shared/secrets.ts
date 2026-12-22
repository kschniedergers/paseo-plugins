import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const secretRequest = z.object({ id: z.string(), label: z.string(), minutes: z.number() });
export type SecretRequest = z.infer<typeof secretRequest>;

/** The secret requests waiting on one agent. Sends the full list on every change. */
export const pendingSecretsSub = defineSubscription({
  name: "secrets.pending",
  input: z.object({ agentId: z.string() }),
  event: z.array(secretRequest),
});

/** Answers a request. `value: null` means the user declined. */
export const answerSecretRpc = defineRpc({
  name: "secrets.answer",
  input: z.object({ id: z.string(), value: z.string().nullable() }),
  output: z.object({ ok: z.boolean() }),
});
