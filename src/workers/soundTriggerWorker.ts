/// <reference lib="webworker" />
import { AudioClassifier, FilesetResolver } from "@mediapipe/tasks-audio";
import {
  DEFAULT_OTHER_SOUND_THRESHOLD,
  DEFAULT_SNAP_THRESHOLD,
  YAMNET_HOP_MS,
  YAMNET_WINDOW_SAMPLES,
  detectSnapTransient,
} from "../utils/triggers";

const LOCAL_YAMNET_MODEL_URL = "/mediapipe-wasm/yamnet.tflite";
const SAMPLE_RATE = 16000;

type WorkerCommand =
  | { type: "init"; wasmBaseUrl?: string; modelUrl?: string }
  | { type: "audio"; samples: Float32Array; sampleRate?: number }
  | { type: "config"; threshold?: number; snapThreshold?: number; cooldownMs?: number }
  | { type: "pause"; paused: boolean }
  | { type: "dispose" };

type MappedSound = "Finger snapping" | "Clapping" | "Whistling" | "Knock";

function mapCategoryToSound(categoryName: string): MappedSound | null {
  const lower = categoryName.toLowerCase();
  if (lower.includes("finger snap") || lower === "snap") return "Finger snapping";
  if (lower.includes("clapping") || lower.includes("applause") || lower === "clap") {
    return "Clapping";
  }
  if (lower.includes("whistl")) return "Whistling";
  if (lower.includes("knock") || lower === "door knock") return "Knock";
  return null;
}

let classifier: AudioClassifier | null = null;
let isInitializing = false;
let isPaused = false;
let otherThreshold = DEFAULT_OTHER_SOUND_THRESHOLD;
let snapThreshold = DEFAULT_SNAP_THRESHOLD;
let cooldownMs = 1500;
let lastClassifyAt = 0;
let prevChunkRms = 0;

const ring = new Float32Array(YAMNET_WINDOW_SAMPLES);
let ringWrite = 0;
let totalWritten = 0;

const lastSoundEmitAt = new Map<MappedSound, number>();

function pushSamples(samples: Float32Array): number {
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    sumSq += clamped * clamped;
    ring[ringWrite] = clamped;
    ringWrite = (ringWrite + 1) % YAMNET_WINDOW_SAMPLES;
  }
  totalWritten += samples.length;
  return samples.length > 0 ? Math.sqrt(sumSq / samples.length) : 0;
}

function readWindow(): Float32Array {
  const out = new Float32Array(YAMNET_WINDOW_SAMPLES);
  const firstLen = YAMNET_WINDOW_SAMPLES - ringWrite;
  out.set(ring.subarray(ringWrite, YAMNET_WINDOW_SAMPLES), 0);
  out.set(ring.subarray(0, ringWrite), firstLen);
  return out;
}

function emitSound(sound: MappedSound, score: number, now: number): boolean {
  // Tight debounce for snaps so the main engine can catch Double finger snap (700ms).
  const perSoundCooldown = sound === "Finger snapping" ? 180 : cooldownMs;
  const lastEmit = lastSoundEmitAt.get(sound) ?? 0;
  if (now - lastEmit < perSoundCooldown) return false;
  lastSoundEmitAt.set(sound, now);
  self.postMessage({ type: "sound", sound, score });
  return true;
}

async function initClassifier(wasmBaseUrl?: string, modelUrl?: string): Promise<void> {
  if (classifier || isInitializing) return;
  isInitializing = true;
  try {
    const resolvedWasmBase =
      wasmBaseUrl && /^https?:\/\//.test(wasmBaseUrl)
        ? wasmBaseUrl
        : new URL(wasmBaseUrl ?? "/mediapipe-wasm", self.location.origin).href;
    const resolvedModelUrl =
      modelUrl && /^https?:\/\//.test(modelUrl)
        ? modelUrl
        : new URL(modelUrl ?? LOCAL_YAMNET_MODEL_URL, self.location.origin).href;

    // useModule=true loads audio_wasm_module_internal.js cleanly inside an ES module Web Worker.
    const wasmFileset = await FilesetResolver.forAudioTasks(resolvedWasmBase, true);
    classifier = await AudioClassifier.createFromOptions(wasmFileset, {
      baseOptions: {
        modelAssetPath: resolvedModelUrl,
      },
      maxResults: 6,
      scoreThreshold: 0.08,
    });
    self.postMessage({ type: "ready" });
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  } finally {
    isInitializing = false;
  }
}

self.onmessage = (event: MessageEvent<WorkerCommand>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "init") {
    void initClassifier(msg.wasmBaseUrl, msg.modelUrl);
    return;
  }

  if (msg.type === "config") {
    if (typeof msg.threshold === "number" && Number.isFinite(msg.threshold)) {
      otherThreshold = Math.max(0.1, Math.min(0.95, msg.threshold));
    }
    if (typeof msg.snapThreshold === "number" && Number.isFinite(msg.snapThreshold)) {
      snapThreshold = Math.max(0.08, Math.min(0.9, msg.snapThreshold));
    }
    if (typeof msg.cooldownMs === "number" && Number.isFinite(msg.cooldownMs)) {
      cooldownMs = Math.max(300, Math.min(10_000, msg.cooldownMs));
    }
    return;
  }

  if (msg.type === "pause") {
    isPaused = msg.paused;
    return;
  }

  if (msg.type === "dispose") {
    if (classifier) {
      classifier.close();
      classifier = null;
    }
    return;
  }

  if (msg.type === "audio") {
    const chunkRms = pushSamples(msg.samples);
    const now = performance.now();

    // Lightweight high-frequency transient check on the fresh 120ms chunk for crisp snaps.
    if (!isPaused) {
      const transient = detectSnapTransient(msg.samples, prevChunkRms);
      if (transient.detected) {
        emitSound("Finger snapping", transient.score, now);
      }
    }
    prevChunkRms = prevChunkRms * 0.65 + chunkRms * 0.35;

    if (!classifier || totalWritten < SAMPLE_RATE * 0.5) return;
    if (now - lastClassifyAt < YAMNET_HOP_MS) return;
    lastClassifyAt = now;

    try {
      const results = classifier.classify(readWindow(), msg.sampleRate ?? SAMPLE_RATE);
      const categories = results?.[0]?.classifications?.[0]?.categories ?? [];

      const top3 = categories.slice(0, 3).map((cat) => ({
        name: cat.categoryName ?? "Unknown",
        score: cat.score ?? 0,
      }));
      self.postMessage({
        type: "monitor",
        rms: Math.min(1, chunkRms * 3.2),
        top3,
      });

      if (isPaused) return;

      for (const cat of categories) {
        const mapped = mapCategoryToSound(cat.categoryName ?? "");
        if (!mapped) continue;
        const score = cat.score ?? 0;
        const minScore = mapped === "Finger snapping" ? snapThreshold : otherThreshold;
        if (score < minScore) continue;
        if (emitSound(mapped, score, now)) {
          break;
        }
      }
    } catch {
      // Skip occasional runtime classify hiccup without stopping worker.
    }
  }
};
