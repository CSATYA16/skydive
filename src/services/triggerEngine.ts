import {
  DEFAULT_TRIGGERS,
  DoubleSnapTracker,
  PhraseMatcher,
  type TriggerAction,
  type TriggerBinding,
} from "../utils/triggers";

const STORAGE_KEY = "skydive_triggers_v1";
const SETTINGS_KEY = "skydive_trigger_settings_v1";

export interface TriggerSettings {
  soundThreshold: number;
  cooldownMs: number;
}

export const DEFAULT_TRIGGER_SETTINGS: TriggerSettings = {
  soundThreshold: 0.25,
  cooldownMs: 1500,
};

export interface TriggerFiredEvent {
  binding: TriggerBinding;
  source: "gesture" | "sound" | "phrase" | "test";
  detail: string;
  timestamp: number;
}

export interface TriggerEngineHandlers {
  onExecuteAction: (action: TriggerAction, binding: TriggerBinding) => Promise<void> | void;
  onTriggerFired: (event: TriggerFiredEvent) => void;
  isAssistantSpeaking?: () => boolean;
}

export function loadTriggers(): TriggerBinding[] {
  if (typeof window === "undefined") return DEFAULT_TRIGGERS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_TRIGGERS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as TriggerBinding[];
    }
  } catch {
    // Fallback to defaults if storage is corrupted.
  }
  return DEFAULT_TRIGGERS;
}

export function saveTriggers(bindings: TriggerBinding[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    // Ignore storage quota errors.
  }
}

export function loadTriggerSettings(): TriggerSettings {
  if (typeof window === "undefined") return DEFAULT_TRIGGER_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_TRIGGER_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<TriggerSettings>;
    return {
      soundThreshold:
        typeof parsed.soundThreshold === "number"
          ? Math.max(0.1, Math.min(0.95, parsed.soundThreshold))
          : DEFAULT_TRIGGER_SETTINGS.soundThreshold,
      cooldownMs:
        typeof parsed.cooldownMs === "number"
          ? Math.max(300, Math.min(10_000, parsed.cooldownMs))
          : DEFAULT_TRIGGER_SETTINGS.cooldownMs,
    };
  } catch {
    return DEFAULT_TRIGGER_SETTINGS;
  }
}

export function saveTriggerSettings(settings: TriggerSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors.
  }
}

export class TriggerEngine {
  private bindings: TriggerBinding[];
  private settings: TriggerSettings;
  private handlers: TriggerEngineHandlers;
  private doubleSnapTracker = new DoubleSnapTracker(700, 150);
  private phraseMatcher = new PhraseMatcher();
  private lastFiredByBinding = new Map<string, number>();

  constructor(
    bindings: TriggerBinding[],
    settings: TriggerSettings,
    handlers: TriggerEngineHandlers,
  ) {
    this.bindings = bindings;
    this.settings = settings;
    this.handlers = handlers;
  }

  public updateBindings(bindings: TriggerBinding[]): void {
    this.bindings = bindings;
  }

  public updateSettings(settings: TriggerSettings): void {
    this.settings = settings;
  }

  public updateHandlers(handlers: TriggerEngineHandlers): void {
    this.handlers = handlers;
  }

  public resetPhraseTurn(): void {
    this.phraseMatcher.resetTurn();
  }

  public handleGesture(gesture: string, nowMs = Date.now()): void {
    const matched = this.bindings.filter(
      (b) => b.enabled && b.type === "gesture" && b.pattern === gesture,
    );
    for (const binding of matched) {
      if (this.isCoolingDown(binding.id, nowMs, 600)) continue;
      this.fire(binding, "gesture", gesture, nowMs);
    }
  }

  public handleSound(rawSound: string, score: number, nowMs = Date.now()): void {
    // Suppress false triggers while Skydive is speaking out loud.
    if (this.handlers.isAssistantSpeaking?.()) return;

    let effectiveSound = rawSound;
    if (rawSound === "Finger snapping") {
      const snapped = this.doubleSnapTracker.registerSnap(nowMs);
      if (!snapped) return;
      effectiveSound = snapped;
    }

    const matched = this.bindings.filter(
      (b) => b.enabled && b.type === "sound" && b.pattern === effectiveSound,
    );
    // If Double finger snap fires and there is no double-snap binding, also allow single snap? No—keep exact!
    for (const binding of matched) {
      if (this.isCoolingDown(binding.id, nowMs, this.settings.cooldownMs)) continue;
      this.fire(binding, "sound", `${effectiveSound} (${Math.round(score * 100)}%)`, nowMs);
    }
  }

  public handlePhrase(text: string, nowMs = Date.now()): void {
    const matched = this.phraseMatcher.match(text, this.bindings);
    for (const binding of matched) {
      this.fire(binding, "phrase", text.trim().slice(0, 48), nowMs);
    }
  }

  public testBinding(binding: TriggerBinding): void {
    this.fire(binding, "test", "Manual test", Date.now());
  }

  private isCoolingDown(bindingId: string, nowMs: number, cooldownMs: number): boolean {
    const last = this.lastFiredByBinding.get(bindingId);
    return last !== undefined && nowMs - last < cooldownMs;
  }

  private fire(
    binding: TriggerBinding,
    source: TriggerFiredEvent["source"],
    detail: string,
    nowMs: number,
  ): void {
    this.lastFiredByBinding.set(binding.id, nowMs);
    this.handlers.onTriggerFired({
      binding,
      source,
      detail,
      timestamp: nowMs,
    });
    void this.handlers.onExecuteAction(binding.action, binding);
  }
}
