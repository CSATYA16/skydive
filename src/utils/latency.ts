export interface VadStateTransition {
  speechStarted: boolean;
  speechEnded: boolean;
}

/**
 * Pure client-side voice activity & end-of-speech detector synced to the
 * Gemini Live server VAD settings (start/end sensitivity + silence duration).
 */
export class SpeechActivityTracker {
  private readonly startThreshold: number;
  private readonly endThreshold: number;
  private readonly minStartFrames: number;
  private readonly silenceDurationMs: number;

  private speaking = false;
  private consecutiveLoudFrames = 0;
  private lastVoiceMs: number | null = null;
  private speechEndReported = true;

  constructor(options?: {
    startThreshold?: number;
    endThreshold?: number;
    minStartFrames?: number;
    silenceDurationMs?: number;
  }) {
    this.startThreshold = options?.startThreshold ?? 0.12;
    this.endThreshold = options?.endThreshold ?? 0.06;
    this.minStartFrames = options?.minStartFrames ?? 2;
    this.silenceDurationMs = options?.silenceDurationMs ?? 400;
  }

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public getLastVoiceMs(): number | null {
    return this.lastVoiceMs;
  }

  public processLevel(rmsLevel: number, nowMs: number): VadStateTransition {
    let speechStarted = false;
    let speechEnded = false;

    if (!this.speaking) {
      if (rmsLevel >= this.startThreshold) {
        this.consecutiveLoudFrames += 1;
        if (this.consecutiveLoudFrames >= this.minStartFrames) {
          this.speaking = true;
          this.speechEndReported = false;
          this.lastVoiceMs = nowMs;
          speechStarted = true;
        }
      } else {
        this.consecutiveLoudFrames = 0;
      }
      return { speechStarted, speechEnded };
    }

    // Currently speaking.
    if (rmsLevel >= this.endThreshold) {
      this.lastVoiceMs = nowMs;
    } else if (
      this.lastVoiceMs !== null &&
      nowMs - this.lastVoiceMs >= this.silenceDurationMs &&
      !this.speechEndReported
    ) {
      this.speaking = false;
      this.consecutiveLoudFrames = 0;
      this.speechEndReported = true;
      speechEnded = true;
    }

    return { speechStarted, speechEnded };
  }

  public reset(): void {
    this.speaking = false;
    this.consecutiveLoudFrames = 0;
    this.lastVoiceMs = null;
    this.speechEndReported = true;
  }
}

/**
 * Pure turn round-trip time (RTT) tracker measuring time from end-of-speech
 * (or submitted text prompt) until the very first 24 kHz assistant audio byte arrives.
 */
export class TurnLatencyTracker {
  private pendingStartMs: number | null = null;
  private lastRttMs: number | null = null;

  public markEndOfSpeech(endOfSpeechMs: number): void {
    this.pendingStartMs = endOfSpeechMs;
  }

  public markTextPromptSent(nowMs: number): void {
    this.pendingStartMs = nowMs;
  }

  /**
   * Clear any pending timer (e.g. on turnComplete, interrupted, or new speech start)
   * so idle silence never inflates the next turn's RTT.
   */
  public clearPending(): void {
    this.pendingStartMs = null;
  }

  public recordFirstResponse(nowMs: number): number | null {
    if (this.pendingStartMs === null) {
      return null;
    }
    const rtt = Math.max(0, Math.round(nowMs - this.pendingStartMs));
    this.pendingStartMs = null;
    this.lastRttMs = rtt;
    return rtt;
  }

  public recordFirstAudioByte(nowMs: number): number | null {
    return this.recordFirstResponse(nowMs);
  }

  public getLastRttMs(): number | null {
    return this.lastRttMs;
  }

  public reset(): void {
    this.pendingStartMs = null;
    this.lastRttMs = null;
  }
}

export function formatRttLabel(rttMs: number | null): string {
  if (rttMs === null || !Number.isFinite(rttMs)) {
    return "RTT: — ms";
  }
  return `RTT: ${Math.round(rttMs)} ms`;
}

export function formatFrameSizeLabel(frameKb: number | null): string {
  if (frameKb === null || !Number.isFinite(frameKb)) {
    return "Frame: — KB";
  }
  return `Frame: ${frameKb.toFixed(1)} KB`;
}
