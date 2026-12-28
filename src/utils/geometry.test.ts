import test from "node:test";
import assert from "node:assert/strict";
import {
  clampNormalized,
  computeContainedRect,
  computeScaledFrameSize,
  normalizedToPixel,
} from "./geometry";

test("clampNormalized restricts out-of-range and non-finite inputs", () => {
  assert.equal(clampNormalized(-25), 0);
  assert.equal(clampNormalized(1500), 1000);
  assert.equal(clampNormalized(420), 420);
  assert.equal(clampNormalized(Number.NaN), 500);
});

test("computeContainedRect letterboxes wider 16:9 media inside a square container", () => {
  const rect = computeContainedRect(1000, 1000, 1600, 900);
  assert.equal(rect.x, 0);
  assert.equal(rect.width, 1000);
  assert.equal(Math.round(rect.height), 563);
  assert.equal(Math.round(rect.y), 219);
});

test("computeContainedRect pillarboxes taller media inside a wide container", () => {
  const rect = computeContainedRect(1600, 900, 900, 900);
  assert.equal(rect.y, 0);
  assert.equal(rect.height, 900);
  assert.equal(rect.width, 900);
  assert.equal(rect.x, 350);
});

test("normalizedToPixel maps 0-1000 accurately inside letterboxed media rect", () => {
  const rect = { x: 100, y: 50, width: 800, height: 400 };
  assert.deepEqual(normalizedToPixel(0, 0, rect), { x: 100, y: 50 });
  assert.deepEqual(normalizedToPixel(500, 500, rect), { x: 500, y: 250 });
  assert.deepEqual(normalizedToPixel(1000, 1000, rect), { x: 900, y: 450 });
});

test("computeScaledFrameSize caps frames at 1280x720 without upscaling small frames", () => {
  assert.deepEqual(computeScaledFrameSize(2560, 1440), { width: 1280, height: 720 });
  assert.deepEqual(computeScaledFrameSize(3024, 1964), { width: 1109, height: 720 });
  assert.deepEqual(computeScaledFrameSize(800, 600), { width: 800, height: 600 });
  // Verify exact proportional scaling for 1408x881 display in Fast (768x432) and Deeper (1024x576) modes
  assert.deepEqual(computeScaledFrameSize(1408, 881, 768, 432), { width: 690, height: 432 });
  assert.deepEqual(computeScaledFrameSize(1408, 881, 1024, 576), { width: 921, height: 576 });
});
