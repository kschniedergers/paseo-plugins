---
name: paseo-video-embeds
description: Show the user a video or screen recording inline in Paseo chat (mp4, m4v, webm, mov). Use whenever you have produced or found a recording — browser/Playwright session recordings, simulator or emulator captures, demo clips, proof-of-work videos — so the user can watch it in the chat instead of opening a file.
---

Paseo renders a markdown image whose path ends in `.mp4`, `.m4v`, `.webm`, or `.mov` as an inline video player with controls (the upgraded `video-embeds` plugin). Write it on its own line with the absolute path:

```markdown
Here is the recording of the checkout flow:

![checkout flow](/absolute/path/to/checkout.mp4)
```

Rules that make it actually play:

- Use an absolute path (`~` is fine). Paths relative to your working directory also resolve.
- **No 30 MB limit**: videos stream directly over Tailscale HTTPS with HTTP 206 Range requests (instant start and scrubbing even for large multi-hundred-MB videos), with automatic chunked binary RPC fallback when connected via Relay.
- The file must really be mp4/m4v/webm/mov (the daemon checks the header bytes without loading the full file into memory). Audio tracks are kept.
- **Works on Desktop, Web, AND Mobile (iOS/Android)**: renders inline on all platforms, plus an "Open in browser" button for native fullscreen or download.
- Don't put images and videos in the same message — a message that mixes them falls back to image rendering. Send images in a separate message.
