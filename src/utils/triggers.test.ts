import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SNAP_THRESHOLD,
  DEFAULT_TRIGGERS,
  DoubleSnapTracker,
  PhraseMatcher,
  YAMNET_HOP_MS,
  YAMNET_WINDOW_SAMPLES,
  detectSnapTransient,
  normalizePhraseText,
  recognizeStrokeGesture,
  type StrokePoint,
  type TriggerBinding,
} from "./triggers";
import { TriggerEngine } from "../services/triggerEngine";

function linePoints(x1: number, y1: number, x2: number, y2: number, steps = 10): StrokePoint[] {
  const pts: StrokePoint[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    pts.push({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t });
  }
  return pts;
}

test("recognizeStrokeGesture classifies directional swipes and rejects tiny accidental taps", () => {
  assert.equal(recognizeStrokeGesture(linePoints(100, 100, 120, 110)), null); // too short
  assert.equal(recognizeStrokeGesture(linePoints(200, 500, 450, 500)), "swipe_right");
  assert.equal(recognizeStrokeGesture(linePoints(500, 500, 220, 510)), "swipe_left");
  assert.equal(recognizeStrokeGesture(linePoints(500, 600, 505, 350)), "swipe_up");
  assert.equal(recognizeStrokeGesture(linePoints(500, 300, 495, 580)), "swipe_down");
});

test("recognizeStrokeGesture classifies L-shape and circle strokes accurately", () => {
  const lShape: StrokePoint[] = [
    ...linePoints(300, 200, 300, 420, 6),
    ...linePoints(300, 420, 520, 420, 6).slice(1),
  ];
  assert.equal(recognizeStrokeGesture(lShape), "l_shape");

  const circle: StrokePoint[] = [];
  for (let i = 0; i <= 24; i += 1) {
    const a = (i / 24) * Math.PI * 2;
    circle.push({ x: 500 + Math.cos(a) * 90, y: 500 + Math.sin(a) * 90 });
  }
  assert.equal(recognizeStrokeGesture(circle), "circle");
});

test("DoubleSnapTracker distinguishes single snap, debounce, and double snap within 700ms", () => {
  const tracker = new DoubleSnapTracker(700, 150);
  assert.equal(tracker.registerSnap(1000), "Finger snapping");
  assert.equal(tracker.registerSnap(1080), null); // debounced duplicate frame
  assert.equal(tracker.registerSnap(1450), "Double finger snap"); // 450ms apart
  assert.equal(tracker.registerSnap(2500), "Finger snapping"); // fresh single snap after reset
  assert.equal(tracker.registerSnap(3300), "Finger snapping"); // >700ms apart
});

test("PhraseMatcher supports multilingual aliases and deduplicates within a turn", () => {
  const matcher = new PhraseMatcher();
  const bindings = DEFAULT_TRIGGERS;

  const first = matcher.match("hey skydive kaam", bindings);
  assert.equal(first.length, 0);

  const second = matcher.match("hey skydive kaam shuru karo", bindings);
  assert.equal(second.length, 1);
  assert.equal(second[0].id, "trg_phrase_work_mode");

  // Same turn streaming update should NOT re-fire.
  assert.equal(matcher.match("hey skydive kaam shuru karo please", bindings).length, 0);

  // After turn reset, phrase can fire again.
  matcher.resetTurn();
  const nextTurn = matcher.match("Work Mode!", bindings);
  assert.equal(nextTurn.length, 1);
  assert.equal(nextTurn[0].id, "trg_phrase_work_mode");
});

test("normalizePhraseText strips punctuation and collapses spaces for multi-chunk phrases", () => {
  assert.equal(normalizePhraseText("  Hello,   Open   Chrome!! "), "hello open chrome");
  const matcher = new PhraseMatcher();
  const bindings: TriggerBinding[] = [
    {
      id: "dyn_1",
      label: "Open Notes",
      type: "phrase",
      pattern: "open   notes,  take note!",
      enabled: true,
      action: { type: "open_app", app_name: "Notes" },
    },
  ];
  assert.equal(matcher.match("please, open notes.", bindings).length, 1);
  assert.equal(matcher.match("please open notes again", bindings).length, 0);
});

test("TriggerEngine immediately recognizes newly added phrases without reload", () => {
  const fired: string[] = [];
  const engine = new TriggerEngine(
    DEFAULT_TRIGGERS,
    { soundThreshold: 0.25, cooldownMs: 1500 },
    {
      onExecuteAction: () => undefined,
      onTriggerFired: (evt) => fired.push(evt.binding.id),
    },
  );

  // Dynamically add a brand-new phrase binding after construction
  const custom: TriggerBinding = {
    id: "trg_new_phrase",
    label: "Launch Calculator",
    type: "phrase",
    pattern: "math time, hisab karo",
    enabled: true,
    action: { type: "open_app", app_name: "Calculator" },
  };
  engine.updateBindings([...DEFAULT_TRIGGERS, custom]);

  // Simulate multi-chunk accumulated speech
  engine.handlePhrase("hey");
  engine.handlePhrase("hey math");
  engine.handlePhrase("hey math time!");
  engine.handlePhrase("hey math time please");
  assert.deepEqual(fired, ["trg_new_phrase"]);

  // After turn reset, the same phrase fires again
  engine.resetPhraseTurn();
  engine.handlePhrase("Hisab karo.");
  assert.deepEqual(fired, ["trg_new_phrase", "trg_new_phrase"]);
});

test("YAMNet constants and detectSnapTransient validate window, hop, and crisp impulse snaps", () => {
  assert.equal(YAMNET_WINDOW_SAMPLES, 15600);
  assert.ok(YAMNET_HOP_MS >= 250 && YAMNET_HOP_MS <= 300);
  assert.equal(DEFAULT_SNAP_THRESHOLD, 0.18);

  // Steady quiet signal should NOT trigger
  const quiet = new Float32Array(1920);
  assert.equal(detectSnapTransient(quiet, 0.01).detected, false);

  // Sharp high-frequency alternating impulse spike mimicking a crisp finger snap
  const snap = new Float32Array(1920);
  snap[500] = 0.72;
  snap[501] = -0.68;
  snap[502] = 0.55;
  snap[503] = -0.45;
  snap[504] = 0.3;
  snap[505] = -0.22;
  const res = detectSnapTransient(snap, 0.01);
  assert.equal(res.detected, true);
  assert.ok(res.score >= 0.22);
});
