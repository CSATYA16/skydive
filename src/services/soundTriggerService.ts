import { DEFAULT_OTHER_SOUND_THRESHOLD, DEFAULT_SNAP_THRESHOLD } from "../utils/triggers";

export type SoundTriggerStatus = "off" | "loading" | "ready" | "error";

export interface SoundMonitorInfo {
  rms: number;
  top3: Array<{ name: string; score: number }>;
}

export interface SoundTriggerCallbacks {
  onSoundDetected: (sound: string, score: number) => void;
  onStatusChange: (status: SoundTriggerStatus, error?: string) => void;
  onMonitorUpdate?: (info: SoundMonitorInfo) => void;
}

// ~120ms batches at 16 kHz transferred via zero-copy ArrayBuffer so the main thread stays light.
const BATCH_SAMPLES_16K = 1920;

/**
 * Manages the on-device YAMNet Web Worker for local sound triggers using a
 * dedicated raw mic stream (noiseSuppression: false, autoGainControl: false)
 * so sharp finger snaps and claps are never stripped by Chrome WebRTC NS.
 */
export class SoundTriggerService {
  private worker: Worker | null = null;
  private status: SoundTriggerStatus = "off";
  private callbacks: SoundTriggerCallbacks;
  private ownStream: MediaStream | null = null;
  private ownCtx: AudioContext | null = null;
  private ownSource: MediaStreamAudioSourceNode | null = null;
  private ownProcessor: ScriptProcessorNode | null = null;
  private ownGain: GainNode | null = null;
  private batchBuf = new Float32Array(BATCH_SAMPLES_16K);
  private batchOffset = 0;
  private enabled = false;
  private threshold = DEFAULT_OTHER_SOUND_THRESHOLD;
  private snapThreshold = DEFAULT_SNAP_THRESHOLD;
  private cooldownMs = 1500;

  constructor(callbacks: SoundTriggerCallbacks) {
    this.callbacks = callbacks;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public updateConfig(threshold: number, cooldownMs: number, snapThreshold?: number): void {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
    if (typeof snapThreshold === "number") {
      this.snapThreshold = snapThreshold;
    } else {
      // Derive snap threshold smoothly below general threshold so crisp snaps stay responsive.
      this.snapThreshold = Math.max(0.1, Math.min(DEFAULT_SNAP_THRESHOLD, threshold * 0.72));
    }
    this.worker?.postMessage({
      type: "config",
      threshold: this.threshold,
      snapThreshold: this.snapThreshold,
      cooldownMs: this.cooldownMs,
    });
  }

  public setPaused(paused: boolean): void {
    this.worker?.postMessage({ type: "pause", paused });
  }

  public async enable(): Promise<void> {
    this.enabled = true;
    this.batchOffset = 0;
    this.ensureWorker();
    this.worker?.postMessage({
      type: "config",
      threshold: this.threshold,
      snapThreshold: this.snapThreshold,
      cooldownMs: this.cooldownMs,
    });
    await this.startOwnMicCapture();
  }

  public disable(): void {
    this.enabled = false;
    this.batchOffset = 0;
    this.stopOwnMicCapture();
    if (this.worker) {
      this.worker.postMessage({ type: "dispose" });
      this.worker.terminate();
      this.worker = null;
    }
    this.setStatus("off");
    this.callbacks.onMonitorUpdate?.({ rms: 0, top3: [] });
  }

  public dispose(): void {
    this.disable();
  }

  private setStatus(status: SoundTriggerStatus, error?: string): void {
    this.status = status;
    this.callbacks.onStatusChange(status, error);
  }

  private ensureWorker(): void {
    if (this.worker) return;
    this.setStatus("loading");
    const worker = new Worker(new URL("../workers/soundTriggerWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (
      event: MessageEvent<{
        type: string;
        sound?: string;
        score?: number;
        message?: string;
        rms?: number;
        top3?: Array<{ name: string; score: number }>;
      }>,
    ) => {
      const msg = event.data;
      if (msg.type === "ready") {
        this.setStatus("ready");
      } else if (msg.type === "error") {
        this.setStatus("error", msg.message ?? "Unable to initialize sound classifier");
      } else if (msg.type === "sound" && msg.sound) {
        this.callbacks.onSoundDetected(msg.sound, msg.score ?? 0);
      } else if (msg.type === "monitor" && msg.top3) {
        this.callbacks.onMonitorUpdate?.({
          rms: typeof msg.rms === "number" ? msg.rms : 0,
          top3: msg.top3,
        });
      }
    };
    worker.onerror = (err) => {
      this.setStatus("error", err.message || "Sound trigger worker error");
    };
    worker.postMessage({
      type: "init",
      wasmBaseUrl: "/mediapipe-wasm",
      modelUrl: "/mediapipe-wasm/yamnet.tflite",
    });
    this.worker = worker;
  }

  private flushBatch(sampleRate: number): void {
    if (!this.worker || this.batchOffset === 0) return;
    const payload = this.batchBuf.slice(0, this.batchOffset);
    this.batchOffset = 0;
    this.worker.postMessage(
      { type: "audio", samples: payload, sampleRate },
      [payload.buffer],
    );
  }

  private async startOwnMicCapture(): Promise<void> {
    if (this.ownStream) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setStatus("error", "Microphone unavailable for sound triggers.");
      return;
    }
    try {
      // Raw mic capture: disable noiseSuppression & autoGainControl so sharp finger snaps survive.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (!this.enabled) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      const ctx = new AudioContext({ sampleRate: 16000 });
      if (ctx.state === "suspended") await ctx.resume();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(1024, 1, 1);
      const silence = ctx.createGain();
      silence.gain.value = 0;

      processor.onaudioprocess = (event) => {
        if (!this.enabled || !this.worker) return;
        const ch = event.inputBuffer.getChannelData(0);
        let readIdx = 0;
        while (readIdx < ch.length) {
          const remaining = BATCH_SAMPLES_16K - this.batchOffset;
          const take = Math.min(remaining, ch.length - readIdx);
          this.batchBuf.set(ch.subarray(readIdx, readIdx + take), this.batchOffset);
          this.batchOffset += take;
          readIdx += take;
          if (this.batchOffset >= BATCH_SAMPLES_16K) {
            this.flushBatch(ctx.sampleRate);
          }
        }
      };

      source.connect(processor);
      processor.connect(silence);
      silence.connect(ctx.destination);

      this.ownStream = stream;
      this.ownCtx = ctx;
      this.ownSource = source;
      this.ownProcessor = processor;
      this.ownGain = silence;
    } catch (err) {
      this.setStatus(
        "error",
        err instanceof Error ? err.message : "Microphone denied for sound triggers.",
      );
    }
  }

  private stopOwnMicCapture(): void {
    if (this.ownProcessor) {
      this.ownProcessor.onaudioprocess = null;
      this.ownProcessor.disconnect();
      this.ownProcessor = null;
    }
    if (this.ownGain) {
      this.ownGain.disconnect();
      this.ownGain = null;
    }
    if (this.ownSource) {
      this.ownSource.disconnect();
      this.ownSource = null;
    }
    if (this.ownStream) {
      for (const t of this.ownStream.getTracks()) t.stop();
      this.ownStream = null;
    }
    if (this.ownCtx) {
      void this.ownCtx.close();
      this.ownCtx = null;
    }
    void this.status;
  }
}
