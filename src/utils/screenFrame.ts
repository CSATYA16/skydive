export interface VideoTrackLike {
  readyState: string;
  muted?: boolean;
  enabled?: boolean;
}

export interface ScreenStreamLike {
  active: boolean;
  getVideoTracks: () => VideoTrackLike[];
}

/**
 * Returns true when the stream has an active, enabled, live video track
 * (even if briefly muted during macOS capture warmup).
 */
export function hasLiveVideoTrack(
  stream: ScreenStreamLike | null | undefined,
): boolean {
  if (!stream || !stream.active) {
    return false;
  }
  const tracks = stream.getVideoTracks();
  return tracks.some(
    (track) => track.readyState === "live" && track.enabled !== false,
  );
}

/**
 * Returns true only when a live, enabled, unmuted display-capture video track is active.
 */
export function isRealScreenShareStream(
  stream: ScreenStreamLike | null | undefined,
): boolean {
  if (!stream || !stream.active) {
    return false;
  }
  const tracks = stream.getVideoTracks();
  return tracks.some(
    (track) =>
      track.readyState === "live" &&
      track.enabled !== false &&
      track.muted !== true,
  );
}

/**
 * Produce a clear, actionable user-facing message when getDisplayMedia fails
 * (including iframe permissions-policy blocks and macOS Screen Recording denials).
 */
export function classifyScreenShareError(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : String(err ?? "");
  const lower = message.toLowerCase();

  if (
    lower.includes("permissions policy") ||
    lower.includes("disallowed") ||
    lower.includes("feature policy")
  ) {
    return "Screen sharing is blocked inside this embedded preview iframe. Open the app in its own browser tab (use the Open in New Tab button in the preview bar) and click Share Screen there.";
  }

  if (lower.includes("by system") || lower.includes("screen recording")) {
    return "macOS blocked screen capture. Enable Screen Recording for your browser in System Settings → Privacy & Security → Screen Recording, then restart the browser and try again.";
  }

  if (name === "NotAllowedError") {
    return "Screen share permission was cancelled or denied. Click Share Screen again and choose a window, tab, or display to share.";
  }

  if (name === "NotFoundError") {
    return "No shareable screen, window, or browser tab was found.";
  }

  if (name === "AbortError") {
    return "Screen sharing was aborted before capture started. Please try again.";
  }

  if (name === "NotSupportedError" || lower.includes("not supported")) {
    return "Screen sharing is not supported in this preview or browser. Open the app in a desktop tab (Chrome, Arc, Safari, or Edge) and click Share Screen.";
  }

  return message || "Unable to start screen sharing in this browser.";
}

/**
 * Compare two equal-sized RGBA thumbnail buffers to skip sending nearly identical
 * screen frames. Returns true when there is no previous frame or enough pixels changed.
 */
export function hasMeaningfulFrameChange(
  prevRgba: Uint8ClampedArray | null | undefined,
  nextRgba: Uint8ClampedArray,
  options?: {
    pixelDeltaThreshold?: number;
    minChangedRatio?: number;
    minMeanDiff?: number;
  },
): boolean {
  if (!prevRgba || prevRgba.length !== nextRgba.length || nextRgba.length < 4) {
    return true;
  }

  const pixelDeltaThreshold = options?.pixelDeltaThreshold ?? 12;
  const minChangedRatio = options?.minChangedRatio ?? 0.015;
  const minMeanDiff = options?.minMeanDiff ?? 2.5;

  const pixelCount = Math.floor(nextRgba.length / 4);
  let changedPixels = 0;
  let totalChannelDiff = 0;

  for (let i = 0; i < pixelCount; i += 1) {
    const offset = i * 4;
    const dr = Math.abs((nextRgba[offset] ?? 0) - (prevRgba[offset] ?? 0));
    const dg = Math.abs((nextRgba[offset + 1] ?? 0) - (prevRgba[offset + 1] ?? 0));
    const db = Math.abs((nextRgba[offset + 2] ?? 0) - (prevRgba[offset + 2] ?? 0));
    const avgPixelDiff = (dr + dg + db) / 3;
    totalChannelDiff += avgPixelDiff;
    if (avgPixelDiff >= pixelDeltaThreshold) {
      changedPixels += 1;
    }
  }

  const meanDiff = totalChannelDiff / pixelCount;
  const changedRatio = changedPixels / pixelCount;
  return changedRatio >= minChangedRatio || meanDiff >= minMeanDiff;
}

/**
 * Threshold above which outgoing video frames are dropped so queued video never delays
 * realtime microphone PCM audio packets on the WebSocket (64 KB).
 */
export const MAX_VIDEO_BUFFERED_BYTES = 64 * 1024;

export function shouldDropVideoFrame(bufferedAmount: number): boolean {
  return bufferedAmount > MAX_VIDEO_BUFFERED_BYTES;
}

/**
 * Compute a compact grayscale luma array from an RGBA thumbnail buffer (e.g. 16x9 = 144 bytes).
 */
export function extractLumaThumbnail(rgba: Uint8ClampedArray): Uint8Array {
  const pixelCount = Math.floor(rgba.length / 4);
  const luma = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    const o = i * 4;
    luma[i] = Math.round(
      0.299 * (rgba[o] ?? 0) + 0.587 * (rgba[o + 1] ?? 0) + 0.114 * (rgba[o + 2] ?? 0),
    );
  }
  return luma;
}

/**
 * Fast 16x9 luma change check to skip identical static screen frames.
 */
export function hasMeaningfulLumaChange(
  prevLuma: Uint8Array | null | undefined,
  nextLuma: Uint8Array,
  options?: { minMeanDiff?: number; minChangedRatio?: number; pixelThreshold?: number },
): boolean {
  if (!prevLuma || prevLuma.length !== nextLuma.length || nextLuma.length === 0) {
    return true;
  }
  const minMeanDiff = options?.minMeanDiff ?? 2.2;
  const minChangedRatio = options?.minChangedRatio ?? 0.025;
  const pixelThreshold = options?.pixelThreshold ?? 10;

  let totalDiff = 0;
  let changed = 0;
  for (let i = 0; i < nextLuma.length; i += 1) {
    const d = Math.abs((nextLuma[i] ?? 0) - (prevLuma[i] ?? 0));
    totalDiff += d;
    if (d >= pixelThreshold) changed += 1;
  }
  const meanDiff = totalDiff / nextLuma.length;
  const changedRatio = changed / nextLuma.length;
  return meanDiff >= minMeanDiff || changedRatio >= minChangedRatio;
}

/**
 * Inspect RGBA pixel data to reject blank (fully transparent or all-black) frames
 * before encoding and streaming them to Gemini Live.
 */
export function isFrameBlank(rgba: Uint8ClampedArray): boolean {
  if (rgba.length < 4) {
    return true;
  }

  const pixelCount = Math.floor(rgba.length / 4);
  const step = Math.max(1, Math.floor(pixelCount / 256));

  for (let i = 0; i < pixelCount; i += step) {
    const offset = i * 4;
    const r = rgba[offset] ?? 0;
    const g = rgba[offset + 1] ?? 0;
    const b = rgba[offset + 2] ?? 0;
    const a = rgba[offset + 3] ?? 0;

    if (a > 0 && (r >= 4 || g >= 4 || b >= 4)) {
      return false;
    }
  }

  return true;
}
