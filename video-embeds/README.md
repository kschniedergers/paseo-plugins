# video-embeds

Renders `![clip](/path/to/file.mp4)` in assistant messages as an inline video player with
controls — `.mp4`, `.m4v`, `.webm`, and `.mov` — across Desktop, Web, and Mobile (iOS/Android),
and adds video preview directly in Paseo's **Files** panel.

![Inline player in a Paseo chat](images/inline-player.png)

## Install

```bash
paseo plugin add kschniedergers/paseo-plugins --path video-embeds
```

Requires Paseo 0.23.0 or newer (for `HtmlFrame`, `addFilePanel`, and binary `Uint8Array` RPC frames).

## Teach your agents to use it

Nothing in Paseo tells agents to embed images or videos; models write `![](path)` for screenshots
out of habit, and they will not do it for a `.mp4` unless told. This plugin ships a skill that does
the telling — link it where your agent runtime discovers skills:

```bash
ln -s "$PASEO_HOME/plugins/<checkout>/video-embeds/skills/paseo-video-embeds" ~/.claude/skills/paseo-video-embeds
```

Or drop one line into your global agent instructions (for example `~/.claude/CLAUDE.md`):

> When you have a screen recording or demo clip, embed it as a markdown image with the absolute
> path: `![clip](/abs/path/demo.mp4)` (mp4/m4v/webm/mov).

## How it works

- A timeline transformer matches `assistant_message` items containing video markdown and splits
  them into prose and video segments. Messages that also embed non-video images are left to the
  host, because a transformer can only replace a whole item with plugin items.
- A file panel (`addFilePanel`) registers `.mp4`, `.m4v`, `.webm`, and `.mov` so opening video
  files from the workspace file browser plays them directly instead of showing "Binary preview
  unavailable".
- **No 30 MB cap**: the daemon validates files by reading only the first 64 header bytes (magic
  bytes check for ISO BMFF `ftyp`/QuickTime atoms or WebM EBML) without loading the file into RAM.
  - **Zero-config chunked binary RPC**: streams files in 4 MiB `Uint8Array` chunks (`video.chunk`,
    no base64 wire overhead, well below Paseo's 32 MiB relay WebSocket limit) — up to 512 MB on
    Desktop/Web and 64 MB on Mobile.
  - **Optional HTTP 206 Range streaming (unlimited size & instant seeking)**: the plugin runs a
    localhost-only HTTP Range server (`127.0.0.1:6769`) using unguessable per-file tokens. If
    exposed over HTTPS (for example via Tailscale Serve) and its `/healthz` probe succeeds, players
    automatically stream directly over HTTP 206 and show an **Open in browser** button (`/play/<token>`).
    If not exposed, clients go straight to chunked binary RPC with zero connection delay.
- **Mobile (iOS/Android)**: renders `<video controls playsinline>` inside Paseo's `HtmlFrame`
  (auto-sizing to the video's aspect ratio), falling back to chunked RPC over Relay and offering
  an **Open in browser** action via `openExternalUrl`.
- Audio tracks play. Prose around videos renders with Paseo's `Markdown` component.

## Optional: Enable HTTP 206 Range streaming over Tailscale

Works out of the box with chunked binary RPC. To enable unlimited file sizes and instant scrubbing
over your tailnet:

```bash
tailscale serve --bg --https=6769 http://127.0.0.1:6769
```

Optional environment variables:

- `PASEO_VIDEO_STREAM_PORT` — local bind port (default `6769`)
- `PASEO_VIDEO_STREAM_ORIGIN` — explicit HTTPS origin (otherwise auto-discovered from
  `~/.paseo/config.json` `daemon.hostnames[0]` and verified via `/healthz`)

## Develop

```bash
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-plugins/video-embeds   # directory source
paseo plugin reload video-embeds                                    # after edits
```
