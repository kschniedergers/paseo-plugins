Lets an agent ask you for a secret, such as an API key or password, without the value ever entering the chat.

When an agent needs one, it calls the `request_secret` tool. A masked input box appears at the bottom of that agent's chat, with a notification. You paste the secret and press Send, or Decline.

The secret is written to a private file (mode 600) in `$XDG_RUNTIME_DIR/paseo-secrets/`, which is in memory on most Linux systems, or the per-user temp folder elsewhere. The agent then gets a message holding only the file path, and uses it inside commands, such as `"$(cat PATH)"`. The file is deleted after the number of minutes the agent asked for (15 by default, at most 24 hours), and every file is wiped when the plugin stops or restarts.

Limits: the plugin keeps the secret out of the transcript, but the agent can still print it if it disobeys the instructions, and any command output that includes it is logged like other output. Works with agents whose provider supports plugin tools.
