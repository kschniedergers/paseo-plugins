import { createElement, type ReactElement } from "react";
import { Platform } from "react-native";

// This plugin typechecks without the DOM library. Declare only what this module uses.
declare const Blob: new (parts: Uint8Array[], options: { type: string }) => object;
declare const URL: { createObjectURL(blob: object): string; revokeObjectURL(url: string): void };

export const isWeb = Platform.OS === "web";

/** Binary video chunks -> object URL a <video> can play. Null off the web. */
export function createBlobUrl(chunks: Uint8Array[], mime: string): string | null {
  if (!isWeb) {
    return null;
  }
  return URL.createObjectURL(new Blob(chunks, { type: mime }));
}

export function revokeMediaUrl(url: string): void {
  if (isWeb) {
    URL.revokeObjectURL(url);
  }
}

/** Native <video> with controls (no autoplay). Only rendered on the web. */
export function renderVideoElement(input: {
  src: string;
  label: string;
  onError?: () => void;
}): ReactElement | null {
  if (!isWeb) {
    return null;
  }
  return createElement("video", {
    src: input.src,
    controls: true,
    playsInline: true,
    preload: "metadata",
    "aria-label": input.label,
    onError: input.onError,
    style: {
      width: "100%",
      maxHeight: "70vh",
      display: "block",
      backgroundColor: "black",
    },
  });
}
