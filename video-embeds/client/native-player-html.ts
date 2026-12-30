import { MAX_VIDEO_BASE64_CHARS } from "../shared/video";

export const VIDEO_CHUNK_CHARS = 1_500_000;
const MAX_VIDEO_CHUNKS = Math.ceil(MAX_VIDEO_BASE64_CHARS / VIDEO_CHUNK_CHARS) + 4;
const DATA_FALLBACK_MAX_CHARS = 2 * 1024 * 1024;

export function splitBase64Chunks(base64: string, chunkSize = VIDEO_CHUNK_CHARS): string[] {
  if (base64.length === 0) {
    return [];
  }
  const chunks: string[] = [];
  for (let offset = 0; offset < base64.length; offset += chunkSize) {
    chunks.push(base64.slice(offset, offset + chunkSize));
  }
  return chunks;
}

export const VIDEO_PLAYER_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #000;
  }
  body {
    display: flex;
    align-items: center;
    justify-content: center;
  }
  video {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    background: #000;
  }
</style>
</head>
<body>
<video id="player" controls playsinline webkit-playsinline preload="metadata"></video>
<script>
(function () {
  var MAX_BASE64_CHARS = ${MAX_VIDEO_BASE64_CHARS};
  var MAX_CHUNKS = ${MAX_VIDEO_CHUNKS};
  var DATA_FALLBACK_MAX_CHARS = ${DATA_FALLBACK_MAX_CHARS};
  var video = document.getElementById("player");
  var byteParts = [];
  var tailChunks = null;
  var fallbackChunks = [];
  var receivedChars = 0;
  var expectedChunks = MAX_CHUNKS;
  var mime = "video/mp4";
  var fallbackBase64 = "";
  var blobUrl = null;
  var hasMedia = false;
  var overflowed = false;
  var triedDataFallback = false;

  function post(payload) {
    if (window.parent && typeof window.parent.postMessage === "function") {
      window.parent.postMessage(payload, "*");
    }
  }

  function revokeBlob() {
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;
    }
  }

  function clearStaging() {
    byteParts = [];
    tailChunks = null;
    fallbackChunks = [];
    receivedChars = 0;
  }

  function releaseFallback() {
    fallbackChunks = [];
    fallbackBase64 = "";
  }

  function decodeBase64(data) {
    var bin = atob(data);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  video.addEventListener("loadedmetadata", function () {
    releaseFallback();
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      post({ type: "metadata", width: video.videoWidth, height: video.videoHeight });
    }
  });

  video.addEventListener("loadeddata", releaseFallback);
  video.addEventListener("canplay", releaseFallback);

  video.addEventListener("error", function () {
    if (!hasMedia) return;
    if (!triedDataFallback && fallbackBase64) {
      triedDataFallback = true;
      revokeBlob();
      var fallbackUrl = "data:" + mime + ";base64," + fallbackBase64;
      fallbackBase64 = "";
      video.src = fallbackUrl;
      video.load();
      return;
    }
    revokeBlob();
    hasMedia = false;
    releaseFallback();
    post({ type: "video-error", message: "Video playback failed on this device." });
  });

  window.addEventListener("pagehide", revokeBlob);
  window.addEventListener("unload", revokeBlob);

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "init") {
      revokeBlob();
      clearStaging();
      releaseFallback();
      hasMedia = false;
      overflowed = false;
      triedDataFallback = false;
      expectedChunks =
        typeof msg.totalChunks === "number" &&
        Number.isInteger(msg.totalChunks) &&
        msg.totalChunks >= 0 &&
        msg.totalChunks <= MAX_CHUNKS
          ? msg.totalChunks
          : MAX_CHUNKS;
      mime = typeof msg.mime === "string" ? msg.mime : "video/mp4";
      if (typeof msg.label === "string" && msg.label) {
        video.setAttribute("aria-label", msg.label);
      }
      return;
    }
    if (
      msg.type === "chunk" &&
      !overflowed &&
      typeof msg.index === "number" &&
      Number.isInteger(msg.index) &&
      msg.index >= 0 &&
      msg.index < expectedChunks &&
      typeof msg.data === "string"
    ) {
      if (receivedChars + msg.data.length > MAX_BASE64_CHARS) {
        overflowed = true;
        clearStaging();
        releaseFallback();
        post({ type: "video-error", message: "Video exceeds the 30 MB embed limit." });
        return;
      }
      receivedChars += msg.data.length;
      if (receivedChars <= DATA_FALLBACK_MAX_CHARS && !tailChunks) {
        fallbackChunks.push(msg.data);
      } else {
        fallbackChunks = [];
      }
      if (
        !tailChunks &&
        msg.index === byteParts.length &&
        msg.data.length % 4 === 0 &&
        msg.data.indexOf("=") === -1
      ) {
        try {
          byteParts.push(decodeBase64(msg.data));
        } catch (_decodeErr) {
          overflowed = true;
          clearStaging();
          releaseFallback();
          post({ type: "video-error", message: "Video playback failed on this device." });
        }
        return;
      }
      if (!tailChunks) {
        tailChunks = [];
      }
      tailChunks[msg.index] = msg.data;
      return;
    }
    if (msg.type === "done") {
      if (overflowed) {
        clearStaging();
        return;
      }
      var totalFallback =
        !tailChunks && receivedChars <= DATA_FALLBACK_MAX_CHARS ? fallbackChunks.join("") : "";
      try {
        if (tailChunks) {
          var joinedTail = "";
          for (var i = 0; i < tailChunks.length; i += 1) {
            if (tailChunks[i]) {
              joinedTail += tailChunks[i];
            }
          }
          if (joinedTail) {
            byteParts.push(decodeBase64(joinedTail));
          }
        }
        var blob = new Blob(byteParts, { type: mime });
        clearStaging();
        fallbackBase64 = totalFallback;
        blobUrl = URL.createObjectURL(blob);
        hasMedia = true;
        video.src = blobUrl;
        video.load();
      } catch (_err) {
        clearStaging();
        if (totalFallback) {
          triedDataFallback = true;
          hasMedia = true;
          video.src = "data:" + mime + ";base64," + totalFallback;
          video.load();
        } else {
          hasMedia = false;
          post({ type: "video-error", message: "Video playback failed on this device." });
        }
      }
    }
  });

  post({ type: "player-ready" });
})();
</script>
</body>
</html>`;
