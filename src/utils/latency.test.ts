import test from "node:test";
import assert from "node:assert/strict";
import {
  SpeechActivityTracker,
  TurnLatencyTracker,
  formatFrameSizeLabel,
  formatRttLabel,
} from "./latency";

test("SpeechActivityTracker detects speech start after consecutive loud frames and end after silenceDurationMs", () => {
  const vad = new SpeechActivityTracker({
    startThreshold: 0.12,
    endThreshold: 0.06,
    minStartFrames: 2,
    silenceDurationMs: 400,
  });

  // Single spike should not trip speech start.
  assert.deepEqual(vad.processLevel(0.2, 100), { speechStarted: false, speechEnded: false });
  assert.deepEqual(vad.processLevel(0.01, 130), { speechStarted: false, speechEnded: false });

  // Two consecutive loud frames start speech.
  assert.deepEqual(vad.processLevel(0.2, 160), { speechStarted: false, speechEnded: false });
  assert.deepEqual(vad.processLevel(0.22, 190), { speechStarted: true, speechEnded: false });
  assert.equal(vad.isSpeaking(), true);

  // Brief pause under 400ms keeps speaking active.
  assert.deepEqual(vad.processLevel(0.02, 400), { speechStarted: false, speechEnded: false });
  // Silence >= 400ms after last voice frame (190ms) triggers speech end.
  assert.deepEqual(vad.processLevel(0.01, 595), { speechStarted: false, speechEnded: true });
  assert.equal(vad.isSpeaking(), false);
  assert.equal(vad.getLastVoiceMs(), 190);
});

test("TurnLatencyTracker reports RTT only once per turn on the first audio chunk", () => {
  const tracker = new TurnLatencyTracker();
  assert.equal(tracker.recordFirstAudioByte(1000), null);

  tracker.markEndOfSpeech(1000);
  assert.equal(tracker.recordFirstAudioByte(1485), 485);
  assert.equal(tracker.getLastRttMs(), 485);

  // Subsequent chunks in the same assistant turn should not overwrite RTT.
  assert.equal(tracker.recordFirstAudioByte(1550), null);
  assert.equal(tracker.getLastRttMs(), 485);
});

test("formatRttLabel formats pending and measured RTT cleanly", () => {
  assert.equal(formatRttLabel(null), "RTT: — ms");
  assert.equal(formatRttLabel(412), "RTT: 412 ms");
});

test("formatFrameSizeLabel formats pending and measured JPEG frame size cleanly", () => {
  assert.equal(formatFrameSizeLabel(null), "Frame: — KB");
  assert.equal(formatFrameSizeLabel(18.46), "Frame: 18.5 KB");
});
