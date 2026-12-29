import {
  base64PcmToFloat32,
  computeRmsLevel,
  float32ToInt16Pcm,
  pcmToBase64,
} from "../utils/audio";
import { SpeechActivityTracker } from "../utils/latency";

// 320 samples at 16 kHz = 20 ms raw PCM16 packets for minimal capture latency.
const CHUNK_SAMPLES_16K = 320;

const WORKLET_PROCESSOR_SOURCE = `
class SkydivePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunkSize = ${CHUNK_SAMPLES_16K};
    this.buffer = new Int16Array(this.chunkSize);
    this.offset = 0;
    this.sumSq = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) {
      return true;
    }
    const channel = input[0];
    for (let i = 0; i < channel.length; i += 1) {
      const sample = Math.max(-1, Math.min(1, channel[i]));
      this.sumSq += sample * sample;
      this.buffer[this.offset] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      this.offset += 1;

      if (this.offset >= this.chunkSize) {
        const rms = Math.min(1, Math.max(0, Math.sqrt(this.sumSq / this.chunkSize) * 2.8));
        const out = this.buffer;
        this.port.postMessage({ pcm: out.buffer, rms }, [out.buffer]);
        this.buffer = new Int16Array(this.chunkSize);
        this.offset = 0;
        this.sumSq = 0;
      }
    }
    return true;
  }
}

registerProcessor("skydive-pcm-processor", SkydivePcmProcessor);
`;

export interface CaptureCallbacks {
  onPcmBase64: (base64: string) => void;
  onRawPcm16?: (pcm16: Int16Array) => void;
  onSpeechStart?: (nowMs: number) => void;
  onSpeechEnd?: (endOfSpeechMs: number) => void;
}

export class LiveAudioEngine {
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletBlobUrl: string | null = null;
  private fallbackProcessor: ScriptProcessorNode | null = null;
  private silenceGainNode: GainNode | null = null;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private muted = false;
  private speakerMuted = false;
  private captureGeneration = 0;
  private vadTracker = new SpeechActivityTracker({
    startThreshold: 0.12,
    endThreshold: 0.06,
    minStartFrames: 2,
    silenceDurationMs: 380,
  });

  // Exposed numeric refs read at 60fps by the waveform canvas without triggering React re-renders.
  public inputLevel = 0;
  public outputLevel = 0;
  private outputDecayTimer: ReturnType<typeof setInterval> | null = null;
  private lastInputClosePromise: Promise<void> = Promise.resolve();

  public getOutputContext(): AudioContext | null {
    return this.outputCtx;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.inputLevel = 0;
      this.vadTracker.reset();
    }
  }

  public setSpeakerMuted(muted: boolean): void {
    this.speakerMuted = muted;
    if (muted) {
      this.interruptPlayback();
    }
  }

  public isPlayingAssistantAudio(): boolean {
    return this.activeSources.size > 0;
  }

  public ensureInputContext(): AudioContext {
    if (!this.inputCtx || this.inputCtx.state === "closed") {
      this.inputCtx = new AudioContext({ sampleRate: 16000, latencyHint: "interactive" });
    }
    if (this.inputCtx.state === "suspended") {
      void this.inputCtx.resume();
    }
    return this.inputCtx;
  }

  public async startCapture(callbacks: CaptureCallbacks): Promise<void> {
    this.stopCapture({ keepContext: true });
    const generation = this.captureGeneration;

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone capture is not supported in this browser.");
    }

    const inputCtx = this.ensureInputContext();

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    // If stopCapture() ran while waiting for mic permission, release tracks immediately.
    if (generation !== this.captureGeneration) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }

    this.micStream = stream;
    if (inputCtx.state === "suspended") {
      await inputCtx.resume();
    }
    if (generation !== this.captureGeneration) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
      return;
    }
    this.inputCtx = inputCtx;

    const source = inputCtx.createMediaStreamSource(stream);
    const silenceGain = inputCtx.createGain();
    silenceGain.gain.value = 0;
    this.sourceNode = source;
    this.silenceGainNode = silenceGain;

    const handleFrame = (pcm16: Int16Array, rms: number) => {
      // Feed raw mic frames to on-device sound triggers even when mic-to-Gemini is muted.
      callbacks.onRawPcm16?.(pcm16);

      if (this.muted) {
        this.inputLevel = 0;
        return;
      }

      // Soft playback echo gate: suppress faint speaker feedback when unmuted so Gemini
      // doesn't hallucinate foreign speech from echo, while loud speech still barges in.
      if (this.activeSources.size > 0 && !this.speakerMuted && rms < 0.28) {
        this.inputLevel = 0;
        return;
      }

      this.inputLevel = rms;
      const nowMs = performance.now();
      const transition = this.vadTracker.processLevel(rms, nowMs);

      if (transition.speechStarted) {
        // Instant local barge-in: cut playing assistant audio as soon as the user starts speaking.
        if (this.activeSources.size > 0) {
          this.interruptPlayback();
        }
        callbacks.onSpeechStart?.(nowMs);
      }

      if (transition.speechEnded) {
        callbacks.onSpeechEnd?.(this.vadTracker.getLastVoiceMs() ?? nowMs);
      }

      callbacks.onPcmBase64(pcmToBase64(pcm16));
    };

    // Prefer low-latency AudioWorklet sending 30ms (480-sample) 16 kHz PCM chunks immediately.
    if (inputCtx.audioWorklet && typeof AudioWorkletNode === "function") {
      try {
        const blob = new Blob([WORKLET_PROCESSOR_SOURCE], { type: "application/javascript" });
        const blobUrl = URL.createObjectURL(blob);
        this.workletBlobUrl = blobUrl;
        await inputCtx.audioWorklet.addModule(blobUrl);
        if (generation !== this.captureGeneration) {
          URL.revokeObjectURL(blobUrl);
          this.workletBlobUrl = null;
          return;
        }

        const workletNode = new AudioWorkletNode(inputCtx, "skydive-pcm-processor", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        workletNode.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
          const { pcm, rms } = event.data;
          handleFrame(new Int16Array(pcm), rms);
        };

        source.connect(workletNode);
        workletNode.connect(silenceGain);
        silenceGain.connect(inputCtx.destination);
        this.workletNode = workletNode;
        return;
      } catch {
        if (this.workletBlobUrl) {
          URL.revokeObjectURL(this.workletBlobUrl);
          this.workletBlobUrl = null;
        }
        // Fall through to small-buffer ScriptProcessorNode fallback below.
      }
    }

    // Minimal fallback buffer (256 samples = 16ms at 16 kHz) if AudioWorklet is unsupported.
    const processor = inputCtx.createScriptProcessor(256, 1, 1);
    processor.onaudioprocess = (event) => {
      const floatSamples = event.inputBuffer.getChannelData(0);
      const rms = computeRmsLevel(floatSamples);
      const pcm16 = float32ToInt16Pcm(floatSamples);
      handleFrame(pcm16, rms);
    };

    source.connect(processor);
    processor.connect(silenceGain);
    silenceGain.connect(inputCtx.destination);
    this.fallbackProcessor = processor;
  }

  public ensureOutputContext(): AudioContext {
    if (!this.outputCtx || this.outputCtx.state === "closed") {
      this.outputCtx = new AudioContext({ sampleRate: 24000, latencyHint: "interactive" });
      this.nextStartTime = this.outputCtx.currentTime;
    }
    if (this.outputCtx.state === "suspended") {
      void this.outputCtx.resume();
    }
    if (!this.outputDecayTimer) {
      this.outputDecayTimer = setInterval(() => {
        if (this.activeSources.size === 0) {
          this.outputLevel = Math.max(0, this.outputLevel * 0.72);
        }
      }, 60);
    }
    return this.outputCtx;
  }

  /**
   * Stream incoming 24 kHz PCM chunks seamlessly back-to-back into Web Audio playback.
   * - First chunk of a turn (or after an underrun) gets a tiny 20 ms jitter cushion.
   * - Subsequent bursting chunks chain strictly at nextStartTime so they never overlap.
   */
  public playPcm24k(base64: string): void {
    if (this.speakerMuted) return;
    const ctx = this.ensureOutputContext();
    const floatSamples = base64PcmToFloat32(base64);
    if (floatSamples.length === 0) return;

    this.outputLevel = Math.max(this.outputLevel * 0.5, computeRmsLevel(floatSamples));

    const audioBuffer = ctx.createBuffer(1, floatSamples.length, 24000);
    audioBuffer.copyToChannel(new Float32Array(floatSamples), 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const isFreshTurn = this.activeSources.size === 0 || this.nextStartTime < now;
    const startAt = isFreshTurn ? now + 0.02 : this.nextStartTime;
    this.nextStartTime = startAt + audioBuffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0 && this.outputCtx) {
        this.nextStartTime = this.outputCtx.currentTime;
      }
    };

    source.start(startAt);
  }

  /**
   * Reset the playback queue cleanly before a new Live session or turn.
   */
  public resetPlaybackQueue(): void {
    this.interruptPlayback();
  }

  /**
   * Immediately flush and stop all queued/playing assistant audio on barge-in or kill switch.
   */
  public interruptPlayback(): void {
    for (const source of this.activeSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Ignore nodes that have already stopped.
      }
    }
    this.activeSources.clear();
    if (this.outputCtx) {
      this.nextStartTime = this.outputCtx.currentTime;
    }
    this.outputLevel = 0;
  }

  public stopCapture(options?: { keepContext?: boolean }): void {
    this.captureGeneration += 1;
    this.vadTracker.reset();
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }
    if (this.fallbackProcessor) {
      this.fallbackProcessor.onaudioprocess = null;
      this.fallbackProcessor.disconnect();
      this.fallbackProcessor = null;
    }
    if (this.silenceGainNode) {
      this.silenceGainNode.disconnect();
      this.silenceGainNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
    if (!options?.keepContext && this.inputCtx) {
      const ctx = this.inputCtx;
      this.inputCtx = null;
      this.lastInputClosePromise = Promise.race([
        ctx.close().catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 800)),
      ]);
    }
    this.inputLevel = 0;
  }

  /**
   * Stop capture, stop every mic track, and await AudioContext close so Chrome
   * releases the hardware microphone before SpeechRecognition re-arms.
   */
  public async stopCaptureAndWait(options?: { keepContext?: boolean }): Promise<void> {
    this.stopCapture(options);
    await this.lastInputClosePromise;
  }

  public dispose(): void {
    this.stopCapture();
    this.interruptPlayback();
    if (this.outputDecayTimer) {
      clearInterval(this.outputDecayTimer);
      this.outputDecayTimer = null;
    }
    if (this.outputCtx) {
      void this.outputCtx.close();
      this.outputCtx = null;
    }
  }
}
