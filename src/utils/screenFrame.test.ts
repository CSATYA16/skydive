import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_VIDEO_BUFFERED_BYTES,
  classifyScreenShareError,
  extractLumaThumbnail,
  hasLiveVideoTrack,
  hasMeaningfulFrameChange,
  hasMeaningfulLumaChange,
  isFrameBlank,
  isRealScreenShareStream,
  shouldDropVideoFrame,
} from "./screenFrame";

test("hasLiveVideoTrack allows brief warmup mute while rejecting ended or inactive streams", () => {
  assert.equal(hasLiveVideoTrack(null), false);
  assert.equal(
    hasLiveVideoTrack({
      active: true,
      getVideoTracks: () => [{ readyState: "live", muted: true, enabled: true }],
    }),
    true,
  );
  assert.equal(
    hasLiveVideoTrack({
      active: true,
      getVideoTracks: () => [{ readyState: "ended", muted: false, enabled: true }],
    }),
    false,
  );
});

test("isRealScreenShareStream requires an active stream with a live unmuted video track", () => {
  assert.equal(isRealScreenShareStream(null), false);
  assert.equal(isRealScreenShareStream(undefined), false);
  assert.equal(
    isRealScreenShareStream({
      active: false,
      getVideoTracks: () => [{ readyState: "live", muted: false, enabled: true }],
    }),
    false,
  );
  assert.equal(
    isRealScreenShareStream({
      active: true,
      getVideoTracks: () => [{ readyState: "ended", muted: false, enabled: true }],
    }),
    false,
  );
  assert.equal(
    isRealScreenShareStream({
      active: true,
      getVideoTracks: () => [{ readyState: "live", muted: true, enabled: true }],
    }),
    false,
  );
  assert.equal(
    isRealScreenShareStream({
      active: true,
      getVideoTracks: () => [{ readyState: "live", muted: false, enabled: false }],
    }),
    false,
  );
  assert.equal(
    isRealScreenShareStream({
      active: true,
      getVideoTracks: () => [{ readyState: "live", muted: false, enabled: true }],
    }),
    true,
  );
});

test("classifyScreenShareError returns actionable messages for iframe policy, macOS system block, and cancel", () => {
  const policyErr = new DOMException(
    'Access to the feature "display-capture" is disallowed by permissions policy.',
    "NotAllowedError",
  );
  assert.match(classifyScreenShareError(policyErr), /embedded preview iframe/i);

  const macErr = new DOMException("Permission denied by system", "NotAllowedError");
  assert.match(classifyScreenShareError(macErr), /System Settings/i);

  const cancelErr = new DOMException("Permission denied", "NotAllowedError");
  assert.match(classifyScreenShareError(cancelErr), /cancelled or denied/i);
});

test("isFrameBlank rejects empty, transparent, and all-black buffers while allowing real content", () => {
  assert.equal(isFrameBlank(new Uint8ClampedArray(0)), true);

  const transparent = new Uint8ClampedArray(16 * 4);
  assert.equal(isFrameBlank(transparent), true);

  const solidBlack = new Uint8ClampedArray(16 * 4);
  for (let i = 0; i < 16; i += 1) {
    solidBlack[i * 4 + 3] = 255;
  }
  assert.equal(isFrameBlank(solidBlack), true);

  const realFrame = new Uint8ClampedArray(16 * 4);
  for (let i = 0; i < 16; i += 1) {
    realFrame[i * 4] = 18;
    realFrame[i * 4 + 1] = 24;
    realFrame[i * 4 + 2] = 36;
    realFrame[i * 4 + 3] = 255;
  }
  assert.equal(isFrameBlank(realFrame), false);
});

test("hasMeaningfulFrameChange skips identical frames and detects meaningful visual changes", () => {
  const frameA = new Uint8ClampedArray(64 * 4);
  for (let i = 0; i < 64; i += 1) {
    frameA[i * 4] = 40;
    frameA[i * 4 + 1] = 50;
    frameA[i * 4 + 2] = 60;
    frameA[i * 4 + 3] = 255;
  }

  // First frame always sends.
  assert.equal(hasMeaningfulFrameChange(null, frameA), true);

  // Identical frame is skipped.
  assert.equal(hasMeaningfulFrameChange(frameA, new Uint8ClampedArray(frameA)), false);

  // Sub-threshold noise is skipped.
  const tinyJitter = new Uint8ClampedArray(frameA);
  tinyJitter[0] = 42;
  assert.equal(hasMeaningfulFrameChange(frameA, tinyJitter), false);

  // Meaningful change triggers send.
  const changed = new Uint8ClampedArray(frameA);
  for (let i = 0; i < 8; i += 1) {
    changed[i * 4] = 200;
    changed[i * 4 + 1] = 210;
    changed[i * 4 + 2] = 220;
  }
  assert.equal(hasMeaningfulFrameChange(frameA, changed), true);
});

test("shouldDropVideoFrame drops frames only when WebSocket bufferedAmount exceeds 64KB", () => {
  assert.equal(MAX_VIDEO_BUFFERED_BYTES, 64 * 1024);
  assert.equal(shouldDropVideoFrame(0), false);
  assert.equal(shouldDropVideoFrame(MAX_VIDEO_BUFFERED_BYTES), false);
  assert.equal(shouldDropVideoFrame(MAX_VIDEO_BUFFERED_BYTES + 1), true);
});

test("extractLumaThumbnail and hasMeaningfulLumaChange skip static 16x9 frames", () => {
  const staticRgba = new Uint8ClampedArray(16 * 9 * 4);
  for (let i = 0; i < 16 * 9; i += 1) {
    staticRgba[i * 4] = 50;
    staticRgba[i * 4 + 1] = 60;
    staticRgba[i * 4 + 2] = 70;
    staticRgba[i * 4 + 3] = 255;
  }
  const lumaA = extractLumaThumbnail(staticRgba);
  assert.equal(lumaA.length, 16 * 9);
  assert.equal(hasMeaningfulLumaChange(null, lumaA), true);
  assert.equal(hasMeaningfulLumaChange(lumaA, new Uint8Array(lumaA)), false);

  const lumaB = new Uint8Array(lumaA);
  for (let i = 0; i < 12; i += 1) lumaB[i] = 220;
  assert.equal(hasMeaningfulLumaChange(lumaA, lumaB), true);
});
