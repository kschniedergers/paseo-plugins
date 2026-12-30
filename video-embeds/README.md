# video-embeds

Renders `![clip](/path/to/file.mp4)` in assistant messages as an inline video player with
controls — mp4, webm, and mov — across desktop, web, iOS, and Android (`HtmlFrame` on mobile).
Agents can show you a screen recording or demo clip in the chat instead of leaving a file path.

![Inline player in a Paseo chat](images/inline-player.png)

## Install

```bash
paseo plugin add kschniedergers/paseo-plugins --path video-embeds
```

Requires Paseo 0.8.0 or newer.

## Teach your agents to use it

Nothing in Paseo tells agents to embed images or videos; models write `![](path)` for screenshots
out of habit, and they will not do it for a `.mp4` unless told. This plugin ships a skill that does
the telling — link it where your agent runtime discovers skills:

```bash
ln -s "$PASEO_HOME/plugins/<checkout>/video-embeds/skills/paseo-video-embeds" ~/.claude/skills/paseo-video-embeds
```

Or drop one line into your global agent instructions (for example `~/.claude/CLAUDE.md`):

> When you have a screen recording or demo clip, embed it as a markdown image with the absolute
> path: `![clip](/abs/path/demo.mp4)` (mp4/webm/mov, under 30 MB).

## How it works

- A timeline transformer matches `assistant_message` items containing video markdown and splits
  them into prose and video segments. Messages that also embed non-video images are left to the
  host, because a transformer can only replace a whole item with plugin items.
- The renderer fetches bytes over plugin RPC. The daemon-side handler reads the file, resolves
  relative paths against the agent's working directory, expands `~`, enforces a 30 MiB
  (`31,457,280` bytes) cap, and checks the container's magic bytes. It reads files inside the
  agent's workspace/project roots, plus any absolute or `~/` path that agent's own
  `assistant_message` embedded (checked against its last 2,000 timeline entries; user messages
  and tool output do not count). Failures render as "Video preview unavailable."
- The client caches each `(hostId, agentId, cwd, path)` lookup forever (`staleTime: Infinity`,
  `retry: false`), so a path that failed once stays unavailable until re-embedded under a new
  filename or the app is reloaded.
- Audio tracks play. Prose inside a transformed message renders with Paseo Markdown when supported,
  falling back to plain text on older apps.

## Limits

- Mobile playback requires a Paseo mobile app release that includes `HtmlFrame`; older mobile apps
  show a placeholder card asking to update.
- At most 4 video embeds per message; only the first unique video auto-loads (others wait behind a
  `Load video` button).
- Files over 30 MiB (`31,457,280` bytes; `<= 28 MiB` recommended headroom) are refused; re-encode
  first:
  `ffmpeg -i in.mov -c:v libx264 -crf 28 -pix_fmt yuv420p -c:a aac out.mp4`

## Develop

```bash
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-plugins/video-embeds   # directory source
paseo plugin reload video-embeds                                    # after edits
```
