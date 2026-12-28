import test from "node:test";
import assert from "node:assert/strict";
import { base64PcmToFloat32, computeRmsLevel, float32ToInt16Pcm, pcmToBase64 } from "./audio";

test("PCM16 encode and decode round-trips accurately", () => {
  const input = new Float32Array([-1, -0.5, 0, 0.25, 0.5, 1]);
  const pcm16 = float32ToInt16Pcm(input);
  assert.equal(pcm16[0], -32768);
  assert.equal(pcm16[2], 0);
  assert.equal(pcm16[5], 32767);

  const b64 = pcmToBase64(pcm16);
  const decoded = base64PcmToFloat32(b64);
  assert.equal(decoded.length, input.length);
  for (let i = 0; i < input.length; i += 1) {
    assert.ok(Math.abs(decoded[i] - input[i]) < 0.0005, `Sample ${i} mismatch`);
  }
});

test("computeRmsLevel returns 0 for silence and stays bounded within [0, 1]", () => {
  assert.equal(computeRmsLevel(new Float32Array(0)), 0);
  assert.equal(computeRmsLevel(new Float32Array([0, 0, 0, 0])), 0);
  const loud = computeRmsLevel(new Float32Array([1, -1, 1, -1]));
  assert.equal(loud, 1);
  const quiet = computeRmsLevel(new Float32Array([0.1, -0.1, 0.1, -0.1]));
  assert.ok(quiet > 0.2 && quiet < 0.4);
});
