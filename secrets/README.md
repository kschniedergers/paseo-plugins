# secrets

Masked secret entry for Paseo agents. The value never enters the chat transcript.

1. The agent calls `request_secret({ label, minutes })`. It returns at once (plugin tool calls time out, so it cannot wait).
2. A password box appears at the bottom of that agent's chat (plus a notification).
3. On Send, the value is written to `$XDG_RUNTIME_DIR/paseo-secrets/<uuid>` (mode 600, tmpfs on Linux).
4. The plugin messages the agent (queued behind its turn) with only the path; the agent uses it as `"$(cat PATH)"` inside commands.
5. The file is deleted after `minutes` (default 15). All files are wiped when the plugin stops or starts.

| File | Role |
| --- | --- |
| `server/secrets.ts` | The tool, pending requests, file write and expiry |
| `client/secret-box.tsx` | The chat footer input box |
| `shared/secrets.ts` | Subscription (pending requests) and answer RPC |

Limit: it keeps the value out of the transcript, but an agent that prints it anyway (or a command that echoes it) puts it in the log.

`npm install && npm run typecheck && npm test`
