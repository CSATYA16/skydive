export type TriggerType = "gesture" | "sound" | "phrase";

export type GestureName =
  | "swipe_up"
  | "swipe_down"
  | "swipe_left"
  | "swipe_right"
  | "l_shape"
  | "circle"
  | "double_tap_option";

export type SoundName =
  | "Finger snapping"
  | "Double finger snap"
  | "Clapping"
  | "Whistling"
  | "Knock";

export type SkydiveControlAction = "toggle_mic" | "clear_annotations" | "kill_switch";

export type TriggerAction =
  | { type: "open_app"; app_name: string }
  | { type: "open_url"; url: string; browser?: string }
  | { type: "press_hotkey"; keys: string[] }
  | { type: "send_prompt"; text: string }
  | { type: "skydive_control"; control: SkydiveControlAction }
  | { type: "macro"; steps: Exclude<TriggerAction, { type: "macro" }>[] };

export interface TriggerBinding {
  id: string;
  label: string;
  type: TriggerType;
  /** gesture name, sound name, or comma-separated phrase aliases */
  pattern: string;
  enabled: boolean;
  action: TriggerAction;
  isSensitive?: boolean;
}

export interface StrokePoint {
  x: number; // 0..1000
  y: number; // 0..1000
}

export const GESTURE_OPTIONS: Array<{ value: GestureName; label: string }> = [
  { value: "swipe_up", label: "Option + Drag Up" },
  { value: "swipe_down", label: "Option + Drag Down" },
  { value: "swipe_left", label: "Option + Drag Left" },
  { value: "swipe_right", label: "Option + Drag Right" },
  { value: "l_shape", label: "Option + L-Shape" },
  { value: "circle", label: "Option + Circle" },
  { value: "double_tap_option", label: "Double-tap Option (⌥)" },
];

export const SOUND_OPTIONS: Array<{ value: SoundName; label: string }> = [
  { value: "Finger snapping", label: "Finger snap" },
  { value: "Double finger snap", label: "Double snap (within 700ms)" },
  { value: "Clapping", label: "Clapping" },
  { value: "Whistling", label: "Whistling" },
  { value: "Knock", label: "Knock" },
];

export const DEFAULT_TRIGGERS: TriggerBinding[] = [
  {
    id: "trg_gesture_opt_double",
    label: "Spotlight via Double-Option",
    type: "gesture",
    pattern: "double_tap_option",
    enabled: true,
    action: { type: "press_hotkey", keys: ["command", "space"] },
  },
  {
    id: "trg_gesture_swipe_right",
    label: "Open Google Chrome",
    type: "gesture",
    pattern: "swipe_right",
    enabled: true,
    action: { type: "open_app", app_name: "Google Chrome" },
  },
  {
    id: "trg_gesture_swipe_left",
    label: "Open Safari",
    type: "gesture",
    pattern: "swipe_left",
    enabled: true,
    action: { type: "open_app", app_name: "Safari" },
  },
  {
    id: "trg_gesture_l_shape",
    label: "Open Calculator",
    type: "gesture",
    pattern: "l_shape",
    enabled: true,
    action: { type: "open_app", app_name: "Calculator" },
  },
  {
    id: "trg_gesture_circle",
    label: "Clear Overlays",
    type: "gesture",
    pattern: "circle",
    enabled: true,
    action: { type: "skydive_control", control: "clear_annotations" },
  },
  {
    id: "trg_sound_double_snap",
    label: "Toggle Mic on Double Snap",
    type: "sound",
    pattern: "Double finger snap",
    enabled: true,
    action: { type: "skydive_control", control: "toggle_mic" },
  },
  {
    id: "trg_sound_clap",
    label: "Open Notes on Clap",
    type: "sound",
    pattern: "Clapping",
    enabled: false,
    action: { type: "open_app", app_name: "Notes" },
  },
  {
    id: "trg_phrase_work_mode",
    label: "Work Mode Macro",
    type: "phrase",
    pattern: "work mode, kaam shuru, pani mode",
    enabled: true,
    action: {
      type: "macro",
      steps: [
        { type: "open_app", app_name: "Visual Studio Code" },
        { type: "open_app", app_name: "Google Chrome" },
      ],
    },
  },
];

/**
 * Pure normalized (0..1000) trackpad/mouse stroke classifier.
 * Detects swipe_up, swipe_down, swipe_left, swipe_right, l_shape, and circle.
 * Mirrors the Python implementation in mac_bridge/daemon.py.
 */
export function recognizeStrokeGesture(
  points: StrokePoint[],
  options?: { minDistance?: number },
): GestureName | null {
  if (points.length < 3) return null;
  const minDistance = options?.minDistance ?? 90;

  let pathLen = 0;
  let minX = points[0].x;
  let maxX = points[0].x;
  let minY = points[0].y;
  let maxY = points[0].y;

  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    pathLen += Math.hypot(curr.x - prev.x, curr.y - prev.y);
    if (curr.x < minX) minX = curr.x;
    if (curr.x > maxX) maxX = curr.x;
    if (curr.y < minY) minY = curr.y;
    if (curr.y > maxY) maxY = curr.y;
  }

  if (pathLen < minDistance) return null;

  const start = points[0];
  const end = points[points.length - 1];
  const startEndDist = Math.hypot(end.x - start.x, end.y - start.y);
  const bboxW = maxX - minX;
  const bboxH = maxY - minY;
  const bboxSize = Math.max(bboxW, bboxH);

  // Circle: closed loop with substantial bounding box in both dimensions and path >> chord.
  if (
    pathLen >= minDistance * 2.2 &&
    bboxW >= minDistance * 0.45 &&
    bboxH >= minDistance * 0.45 &&
    startEndDist <= Math.max(bboxSize * 0.52, pathLen * 0.28)
  ) {
    return "circle";
  }

  // L-shape: roughly vertical first leg followed by horizontal right leg (or sharp ~90deg turn).
  if (points.length >= 6 && bboxW >= minDistance * 0.45 && bboxH >= minDistance * 0.45) {
    const midIdx = Math.floor(points.length * 0.55);
    let cornerIdx = midIdx;
    let bestCornerScore = -1;

    for (let i = Math.floor(points.length * 0.25); i < Math.floor(points.length * 0.8); i += 1) {
      const p = points[i];
      const leg1X = p.x - start.x;
      const leg1Y = p.y - start.y;
      const leg2X = end.x - p.x;
      const leg2Y = end.y - p.y;
      const l1 = Math.hypot(leg1X, leg1Y);
      const l2 = Math.hypot(leg2X, leg2Y);
      if (l1 < minDistance * 0.35 || l2 < minDistance * 0.35) continue;
      // Dot product near 0 indicates ~90-degree bend.
      const cosAngle = Math.abs((leg1X * leg2X + leg1Y * leg2Y) / (l1 * l2));
      if (cosAngle < 0.45) {
        const score = (l1 + l2) * (1 - cosAngle);
        if (score > bestCornerScore) {
          bestCornerScore = score;
          cornerIdx = i;
        }
      }
    }

    if (bestCornerScore > 0) {
      const corner = points[cornerIdx];
      const v1 = Math.abs(corner.y - start.y) > Math.abs(corner.x - start.x) * 1.4;
      const h2 = Math.abs(end.x - corner.x) > Math.abs(end.y - corner.y) * 1.4;
      if (v1 && h2 && corner.y > start.y && end.x > corner.x) {
        return "l_shape";
      }
    }
  }

  // Straight directional swipe.
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const directDist = Math.hypot(dx, dy);
  if (directDist < minDistance * 0.85 || directDist / pathLen < 0.65) {
    return null;
  }

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx > 0 ? "swipe_right" : "swipe_left";
  }
  return dy > 0 ? "swipe_down" : "swipe_up";
}

/**
 * Pure timing tracker distinguishing single finger snap vs double finger snap (within windowMs).
 */
export class DoubleSnapTracker {
  private lastSnapMs: number | null = null;
  private readonly windowMs: number;
  private readonly debounceMs: number;

  constructor(windowMs = 700, debounceMs = 150) {
    this.windowMs = windowMs;
    this.debounceMs = debounceMs;
  }

  /**
   * Register a finger snap detection timestamp. Returns the emitted sound event:
   * - null if debounced (same snap overlapping window)
   * - "Double finger snap" if a second snap arrives within windowMs
   * - "Finger snapping" otherwise
   */
  registerSnap(nowMs: number): "Finger snapping" | "Double finger snap" | null {
    if (this.lastSnapMs !== null) {
      const delta = nowMs - this.lastSnapMs;
      if (delta < 0) return null;
      if (delta < this.debounceMs) return null;
      if (delta <= this.windowMs) {
        this.lastSnapMs = null;
        return "Double finger snap";
      }
    }
    this.lastSnapMs = nowMs;
    return "Finger snapping";
  }

  reset(): void {
    this.lastSnapMs = null;
  }
}

export const YAMNET_WINDOW_SAMPLES = 15600;
export const YAMNET_HOP_MS = 280;
export const DEFAULT_SNAP_THRESHOLD = 0.18;
export const DEFAULT_OTHER_SOUND_THRESHOLD = 0.25;

/**
 * Normalize transcript or alias text for robust multilingual phrase matching:
 * lowercase, strip common punctuation, and collapse whitespace.
 */
export function normalizePhraseText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[.,!?;:"'“”‘’()[\]{}]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Lightweight high-frequency transient detector to catch crisp close-range
 * finger snaps even when YAMNet scores them modestly.
 */
export function detectSnapTransient(
  samples: Float32Array,
  prevRms: number,
): { detected: boolean; rms: number; crest: number; hfRatio: number; score: number } {
  if (samples.length < 16) {
    return { detected: false, rms: 0, crest: 0, hfRatio: 0, score: 0 };
  }
  let sumSq = 0;
  let peak = 0;
  let diffEnergy = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    sumSq += v * v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
    if (i > 0) {
      const d = v - samples[i - 1];
      diffEnergy += d * d;
    }
  }
  const rms = Math.sqrt(sumSq / samples.length);
  const crest = rms > 1e-5 ? peak / rms : 0;
  const hfRatio = sumSq > 1e-7 ? diffEnergy / sumSq : 0;

  // Finger snap signature: sharp spike (peak >= 0.28), high crest factor, sudden jump vs ambient, high-freq energy.
  const spikeJump = rms > Math.max(0.015, prevRms * 1.8);
  const detected = peak >= 0.28 && crest >= 5.5 && hfRatio >= 0.45 && spikeJump;
  const score = detected ? Math.min(0.95, Math.max(0.22, (peak * crest) / 14)) : 0;
  return { detected, rms, crest, hfRatio, score };
}

/**
 * Case-insensitive multilingual phrase matcher with per-turn deduplication so
 * partial streaming transcript chunks only trigger each binding once per turn.
 */
export class PhraseMatcher {
  private firedInTurn = new Set<string>();

  public match(text: string, bindings: TriggerBinding[]): TriggerBinding[] {
    const normalized = normalizePhraseText(text);
    if (!normalized) return [];

    const matches: TriggerBinding[] = [];
    for (const binding of bindings) {
      if (!binding.enabled || binding.type !== "phrase") continue;
      if (this.firedInTurn.has(binding.id)) continue;

      const aliases = binding.pattern
        .split(",")
        .map((s) => normalizePhraseText(s))
        .filter((s) => s.length > 0);

      if (aliases.some((alias) => normalized.includes(alias))) {
        this.firedInTurn.add(binding.id);
        matches.push(binding);
      }
    }
    return matches;
  }

  public resetTurn(): void {
    this.firedInTurn.clear();
  }
}

export function formatActionSummary(action: TriggerAction): string {
  switch (action.type) {
    case "open_app":
      return `Open ${action.app_name}`;
    case "open_url":
      return `Open URL ${action.url}`;
    case "press_hotkey":
      return `Hotkey ${action.keys.join("+")}`;
    case "send_prompt":
      return `Prompt: "${action.text.slice(0, 32)}${action.text.length > 32 ? "…" : ""}"`;
    case "skydive_control":
      return action.control === "toggle_mic"
        ? "Toggle Mic"
        : action.control === "clear_annotations"
          ? "Clear Annotations"
          : "Emergency Kill Switch";
    case "macro":
      return `Macro (${action.steps.length} steps)`;
  }
}
