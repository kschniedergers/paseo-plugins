function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Pure-JS base64 encoder so mobile React Native / Hermes does not depend on
 * Node Buffer or global btoa when forwarding Relay fallback chunks to HtmlFrame.
 */
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  let output = "";
  const length = bytes.length;
  for (let index = 0; index < length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = index + 1 < length ? (bytes[index + 1] ?? 0) : 0;
    const c = index + 2 < length ? (bytes[index + 2] ?? 0) : 0;
    const triple = (a << 16) | (b << 8) | c;
    output += BASE64_ALPHABET[(triple >> 18) & 63];
    output += BASE64_ALPHABET[(triple >> 12) & 63];
    output += index + 1 < length ? BASE64_ALPHABET[(triple >> 6) & 63] : "=";
    output += index + 2 < length ? BASE64_ALPHABET[triple & 63] : "=";
  }
  return output;
}

export function buildMobilePlayerHtml(input: {
  streamUrl: string | null;
  label: string;
}): string {
  const labelAttr = escapeHtmlAttribute(input.label);
  const initialSrcJson = JSON.stringify(input.streamUrl ?? "");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #000;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .stage {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #000;
  }
  video {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    background: #000;
  }
  #status {
    position: absolute;
    inset: 0;
    display: none;
    align-items: center;
    justify-content: center;
    padding: 16px;
    text-align: center;
    color: #d1d5db;
    font-size: 13px;
    background: rgba(0, 0, 0, 0.72);
    pointer-events: none;
  }
</style>
</head>
<body>
  <div class="stage">
    <video id="v" controls playsinline webkit-playsinline preload="metadata" aria-label="${labelAttr}"></video>
    <div id="status"></div>
  </div>
  <script>
    (function () {
      var video = document.getElementById("v");
      var statusEl = document.getElementById("status");
      var initialSrc = ${initialSrcJson};
      var mode = initialSrc ? "stream" : "relay";
      var blobParts = [];
      var blobMime = "video/mp4";
      var currentBlobUrl = null;

      function post(msg) {
        try { window.parent.postMessage(msg, "*"); } catch (e) {}
      }

      function showStatus(text) {
        if (!text) {
          statusEl.style.display = "none";
          statusEl.textContent = "";
          return;
        }
        statusEl.textContent = text;
        statusEl.style.display = "flex";
      }

      function decodeBase64(b64) {
        var binary = atob(b64);
        var len = binary.length;
        var bytes = new Uint8Array(len);
        for (var i = 0; i < len; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      }

      video.addEventListener("loadedmetadata", function () {
        showStatus("");
        post({
          type: "meta",
          width: video.videoWidth || 0,
          height: video.videoHeight || 0,
          duration: Number.isFinite(video.duration) ? video.duration : 0
        });
      });

      video.addEventListener("error", function () {
        var code = video.error ? video.error.code : 0;
        if (mode === "stream") {
          mode = "relay";
          showStatus("Switching to relay stream…");
          post({ type: "stream-error", code: code });
        } else {
          showStatus("Unable to play video.");
          post({ type: "fatal-error", code: code });
        }
      });

      window.addEventListener("message", function (event) {
        var msg = event && event.data;
        if (!msg || typeof msg !== "object") {
          return;
        }
        if (msg.type === "status") {
          showStatus(typeof msg.text === "string" ? msg.text : "");
          return;
        }
        if (msg.type === "blob-start") {
          mode = "relay";
          blobParts = [];
          blobMime = typeof msg.mime === "string" ? msg.mime : "video/mp4";
          showStatus("Loading video…");
          return;
        }
        if (msg.type === "blob-chunk" && typeof msg.base64 === "string") {
          blobParts.push(decodeBase64(msg.base64));
          if (typeof msg.progress === "number") {
            showStatus("Loading video… " + Math.round(msg.progress * 100) + "%");
          }
          return;
        }
        if (msg.type === "blob-end") {
          try {
            if (currentBlobUrl) {
              URL.revokeObjectURL(currentBlobUrl);
            }
            var blob = new Blob(blobParts, { type: blobMime });
            blobParts = [];
            currentBlobUrl = URL.createObjectURL(blob);
            video.src = currentBlobUrl;
            video.load();
            showStatus("");
          } catch (err) {
            showStatus("Unable to decode video.");
            post({ type: "fatal-error", code: -1 });
          }
        }
      });

      window.addEventListener("beforeunload", function () {
        if (currentBlobUrl) {
          URL.revokeObjectURL(currentBlobUrl);
        }
      });

      if (initialSrc) {
        video.src = initialSrc;
      }
      post({ type: "ready" });
    })();
  </script>
</body>
</html>`;
}
