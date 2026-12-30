---
name: paseo-video-embeds
description: Show the user a video or screen recording inline in Paseo chat (mp4, webm, mov). Use whenever you have produced or found a recording — browser/Playwright session recordings, simulator or emulator captures, demo clips, proof-of-work videos — so the user can watch it in the chat instead of opening a file.
---

Paseo renders a markdown image whose path ends in `.mp4`, `.webm`, or `.mov` as an inline video player with controls (the video-embeds plugin). Write it on its own line with the absolute path:

```markdown
Here is the recording of the checkout flow:

![checkout flow](/absolute/path/to/checkout.mp4)
```

Rules that make it actually play:

- Use an absolute path (`~` is fine) and make sure the file already exists before sending. Paths relative to your working directory also resolve. Files outside your workspace (for example `~/.local/state/...` or `/tmp`) play only through that exact absolute/`~/` path written in your own reply within the last 2,000 timeline entries (`10 × 200`); user messages and tool output do not count.
- Never reuse a filename that already failed once in the current app session — the client caches `(hostId, agentId, cwd, path)` results forever with no retry. Copy/rename it to a new filename or ask the user to reload the app.
- Keep the file under 30 MiB (`31,457,280` bytes; `<= 28 MiB` recommended headroom), or the embed shows "Video preview unavailable." Re-encode large captures first: `ffmpeg -i in.mov -c:v libx264 -crf 28 -pix_fmt yuv420p -c:a aac out.mp4`
- The file must really be mp4/webm/mov (the daemon checks the header). Audio tracks are kept.
- Send 1 video per standalone message (max 4; only the first unique video auto-loads). Don't put images and videos in the same message — a message that mixes them falls back to image rendering. Send images in a separate message.
- Text around the video renders with Paseo Markdown when supported (falling back to plain text on older apps).
- Playback works in the desktop, web, iOS, and Android apps (older mobile apps without `HtmlFrame` show a placeholder card).
