import { useEffect, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Download,
  ExternalLink,
  Film,
  KeyRound,
  Loader2,
  Lock,
  Mic,
  Monitor,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  MacPermissionHealth,
  VaultKeyStatus,
  VoiceLockStatus,
} from "../services/actionBridge";
import { formatFrameSizeLabel, formatRttLabel } from "../utils/latency";
import {
  downloadSafeRoutinePack,
  type RoutineStep,
  type SkydiveRoutine,
} from "../utils/routines";

interface RoutinesPanelProps {
  routines: SkydiveRoutine[];
  onRunRoutine: (routine: SkydiveRoutine) => void;
  onAddRoutine: (routine: SkydiveRoutine) => void;
  onDeleteRoutine: (id: string) => void;
}

export function RoutinesPanel({
  routines,
  onRunRoutine,
  onAddRoutine,
  onDeleteRoutine,
}: RoutinesPanelProps) {
  const [name, setName] = useState("");
  const [targetsRaw, setTargetsRaw] = useState("");

  const handleCreate = () => {
    const cleanName = name.trim();
    const rawItems = targetsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!cleanName || rawItems.length === 0) return;

    const steps: RoutineStep[] = rawItems.map((item, idx) => {
      const isUrl = /^https?:\/\//i.test(item) || /\.(com|org|io|dev|net|app)\b/i.test(item);
      return {
        id: `st_${Date.now()}_${idx}`,
        type: isUrl ? "url" : "app",
        target: isUrl && !/^https?:\/\//i.test(item) ? `https://${item}` : item,
        label: item.replace(/^https?:\/\//i, "").slice(0, 26),
      };
    });

    onAddRoutine({
      id: `rt_${Date.now()}`,
      name: cleanName,
      description: steps.map((s) => s.label).join(" + "),
      icon: "sparkles",
      accentColor: "#38bdf8",
      steps,
    });
    setName("");
    setTargetsRaw("");
  };

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 px-4 py-6">
      <div>
        <h2 className="text-[22px] font-semibold tracking-[-0.025em] text-white">
          Voice Routines
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          Say <span className="text-cyan-200">“Skydive, start Editing Mode”</span> or click Run to launch multi-app workspaces.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {routines.map((rt) => {
          const Icon = rt.icon === "film" ? Film : rt.icon === "book" ? BookOpen : Sparkles;
          return (
            <div
              key={rt.id}
              className="liquid-glass flex flex-col justify-between rounded-2xl p-4"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div
                      className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/[0.08]"
                      style={{ color: rt.accentColor }}
                    >
                      <Icon className="h-4.5 w-4.5" />
                    </div>
                    <div>
                      <h3 className="text-[14px] font-semibold text-white">{rt.name}</h3>
                      <p className="text-[11px] text-slate-400">
                        {rt.steps.length} {rt.steps.length === 1 ? "step" : "steps"}
                      </p>
                    </div>
                  </div>
                  {!rt.builtIn && (
                    <button
                      type="button"
                      onClick={() => onDeleteRoutine(rt.id)}
                      aria-label={`Delete ${rt.name}`}
                      className="flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-white/[0.08] hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {rt.steps.map((s) => (
                    <span
                      key={s.id}
                      className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-0.5 text-[11px] text-slate-300"
                    >
                      {s.label}
                    </span>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() => onRunRoutine(rt)}
                className="mt-4 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-full bg-white/[0.1] text-xs font-medium text-white transition-colors hover:bg-cyan-400/25 hover:text-cyan-100 cursor-pointer"
              >
                <Play className="h-3 w-3 fill-current" />
                Run {rt.name}
              </button>
            </div>
          );
        })}
      </div>

      {/* Add Custom Routine */}
      <div className="liquid-glass rounded-2xl p-4 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Create Routine
        </h3>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Routine name (e.g. Coding Mode)"
            className="h-9 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none"
          />
          <input
            type="text"
            value={targetsRaw}
            onChange={(e) => setTargetsRaw(e.target.value)}
            placeholder="Apps or URLs, comma-separated"
            className="h-9 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={handleCreate}
          disabled={!name.trim() || !targetsRaw.trim()}
          className="inline-flex h-8 items-center gap-1.5 rounded-full bg-cyan-400/20 px-4 text-xs font-medium text-cyan-100 transition-colors hover:bg-cyan-400/32 disabled:opacity-40 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Routine
        </button>
      </div>
    </div>
  );
}

async function recordClip16kBase64(durationMs = 2500): Promise<string> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const ctx = new AudioContext();
  try {
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    processor.onaudioprocess = (ev) => {
      chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
    };
    source.connect(processor);
    processor.connect(ctx.destination);
    await new Promise((resolve) => setTimeout(resolve, durationMs));
    source.disconnect();
    processor.disconnect();

    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }

    // Downsample cleanly to 16 kHz mono PCM16.
    const srcRate = ctx.sampleRate;
    const dstRate = 16000;
    const dstLen = Math.max(1, Math.round((merged.length * dstRate) / srcRate));
    const pcm16 = new Int16Array(dstLen);
    for (let i = 0; i < dstLen; i++) {
      const idx = Math.min(merged.length - 1, Math.floor((i * srcRate) / dstRate));
      const s = Math.max(-1, Math.min(1, merged[idx]));
      pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const bytes = new Uint8Array(pcm16.buffer);
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(binary);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => undefined);
  }
}

interface HealthSetupPanelProps {
  macBridgeConnected: boolean;
  rttMs: number | null;
  lastFrameKb: number | null;
  permissions: MacPermissionHealth | null;
  keyStatus: VaultKeyStatus | null;
  voiceLockStatus: VoiceLockStatus | null;
  speakerStatus: "owner" | "guest" | "unenrolled" | null;
  serverEnvConfigured: boolean;
  onRefreshHealth: () => void;
  onOpenPermissionSettings: (pane: "accessibility" | "microphone" | "screen_recording") => void;
  onOpenOnboarding: () => void;
  onDeleteKey: () => void;
  onEnrollVoice: (samplesBase64: string[]) => Promise<void>;
  onToggleVoiceLock: (enabled: boolean) => Promise<void>;
  onSetVoiceLockThreshold: (threshold: number) => Promise<void>;
  onClearVoiceLock: () => Promise<void>;
}

export function HealthSetupPanel({
  macBridgeConnected,
  rttMs,
  lastFrameKb,
  permissions,
  keyStatus,
  voiceLockStatus,
  speakerStatus,
  serverEnvConfigured,
  onRefreshHealth,
  onOpenPermissionSettings,
  onOpenOnboarding,
  onDeleteKey,
  onEnrollVoice,
  onToggleVoiceLock,
  onSetVoiceLockThreshold,
  onClearVoiceLock,
}: HealthSetupPanelProps) {
  const [enrolling, setEnrolling] = useState(false);
  const [clipIndex, setClipIndex] = useState(0);
  const [enrollError, setEnrollError] = useState<string | null>(null);
  const [nativeBridgeError, setNativeBridgeError] = useState<string | null>(null);

  const checkNativeBridge = async () => {
    try {
      const status = await window.skydiveBridge?.getStatus();
      setNativeBridgeError(status?.error ?? null);
    } catch {
      setNativeBridgeError(null);
    }
  };

  useEffect(() => {
    if (!macBridgeConnected) {
      void checkNativeBridge();
    } else {
      setNativeBridgeError(null);
    }
  }, [macBridgeConnected]);

  const handleEnrollVoice = async () => {
    setEnrollError(null);
    setEnrolling(true);
    setClipIndex(0);
    try {
      const clips: string[] = [];
      for (let i = 1; i <= 3; i++) {
        setClipIndex(i);
        const clip = await recordClip16kBase64(2500);
        clips.push(clip);
        if (i < 3) {
          await new Promise((r) => setTimeout(r, 350));
        }
      }
      await onEnrollVoice(clips);
      setClipIndex(0);
    } catch (err) {
      setEnrollError(
        err instanceof Error ? err.message : "Voice enrollment failed. Check Microphone permission.",
      );
      setClipIndex(0);
    } finally {
      setEnrolling(false);
    }
  };
  const permItems: Array<{
    key: "microphone" | "accessibility" | "screen_recording";
    label: string;
    ok: boolean;
    icon: typeof Mic;
  }> = [
    { key: "microphone", label: "Microphone", ok: Boolean(permissions?.microphone), icon: Mic },
    { key: "accessibility", label: "Accessibility", ok: Boolean(permissions?.accessibility), icon: ShieldCheck },
    { key: "screen_recording", label: "Screen Recording", ok: Boolean(permissions?.screen_recording), icon: Monitor },
  ];

  return (
    <div className="mx-auto w-full max-w-2xl space-y-5 px-4 py-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-semibold tracking-[-0.025em] text-white">
            Health &amp; Setup
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Live Mac Bridge, latency, macOS privacy permissions &amp; Keychain vault.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            onRefreshHealth();
            void checkNativeBridge();
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.05] px-3 text-xs font-medium text-slate-200 hover:bg-white/[0.1] cursor-pointer"
        >
          <RefreshCw className="h-3 w-3" />
          Re-check
        </button>
      </div>

      {!macBridgeConnected && nativeBridgeError && (
        <div
          role="status"
          className="rounded-2xl border border-amber-400/35 bg-amber-500/12 px-4 py-2.5 text-xs text-amber-100"
        >
          <span className="font-semibold text-amber-300">Bridge Diagnostic: </span>
          <span className="font-mono text-[11px]">{nativeBridgeError}</span>
        </div>
      )}

      {/* Metrics Strip */}
      <div className="grid grid-cols-3 gap-3">
        <div className="liquid-glass rounded-2xl p-3.5">
          <p className="text-[10px] uppercase tracking-wider text-slate-400">Mac Bridge</p>
          <p className={`mt-1 text-sm font-semibold ${macBridgeConnected ? "text-emerald-300" : "text-amber-300"}`}>
            {macBridgeConnected ? "Connected" : "Offline"}
          </p>
        </div>
        <div className="liquid-glass rounded-2xl p-3.5">
          <p className="text-[10px] uppercase tracking-wider text-slate-400">Turn RTT</p>
          <p className="mt-1 font-mono text-sm font-semibold text-white tabular-nums">
            {formatRttLabel(rttMs)}
          </p>
        </div>
        <div className="liquid-glass rounded-2xl p-3.5">
          <p className="text-[10px] uppercase tracking-wider text-slate-400">Frame Size</p>
          <p className="mt-1 font-mono text-sm font-semibold text-sky-300 tabular-nums">
            {formatFrameSizeLabel(lastFrameKb)}
          </p>
        </div>
      </div>

      {/* Keychain API Key Vault */}
      <div className="liquid-glass rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-4.5 w-4.5 text-emerald-300" />
            <div>
              <h3 className="text-sm font-semibold text-white">Gemini API Key Vault</h3>
              <p className="text-[11px] text-slate-400">
                {keyStatus?.configured
                  ? `Stored in macOS Keychain (${keyStatus.masked ?? "configured"})`
                  : serverEnvConfigured
                    ? "Using local server .env fallback"
                    : "No API key configured yet"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {keyStatus?.configured && (
              <button
                type="button"
                onClick={onDeleteKey}
                className="h-8 rounded-full border border-rose-400/25 bg-rose-500/10 px-3 text-[11px] font-medium text-rose-200 hover:bg-rose-500/20 cursor-pointer"
              >
                Remove
              </button>
            )}
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="h-8 rounded-full bg-white/[0.1] px-3.5 text-[11px] font-medium text-white hover:bg-white/[0.16] cursor-pointer"
            >
              {keyStatus?.configured ? "Update Key" : "Add Key"}
            </button>
          </div>
        </div>
      </div>

      {/* Owner Lock Voice Biometrics Card */}
      <div className="liquid-glass rounded-2xl p-4 space-y-3" data-testid="owner-lock-card">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                voiceLockStatus?.enabled
                  ? "bg-emerald-500/18 text-emerald-300"
                  : voiceLockStatus?.enrolled
                    ? "bg-cyan-500/15 text-cyan-300"
                    : "bg-white/[0.06] text-slate-400"
              }`}
            >
              {voiceLockStatus?.enabled ? (
                <Lock className="h-4.5 w-4.5" />
              ) : (
                <ShieldAlert className="h-4.5 w-4.5" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-white">Owner Lock (Voice Biometrics)</h3>
                <span
                  data-testid="owner-lock-status-badge"
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    !voiceLockStatus?.enrolled
                      ? "bg-white/[0.08] text-slate-300"
                      : voiceLockStatus.enabled && speakerStatus === "guest"
                        ? "bg-amber-500/20 text-amber-200 ring-1 ring-inset ring-amber-400/35"
                        : voiceLockStatus.enabled
                          ? "bg-emerald-500/18 text-emerald-200 ring-1 ring-inset ring-emerald-400/30"
                          : "bg-cyan-500/15 text-cyan-200"
                  }`}
                >
                  {!voiceLockStatus?.enrolled
                    ? "Not Enrolled"
                    : voiceLockStatus.enabled && speakerStatus === "guest"
                      ? "Guest · Guide Only"
                      : voiceLockStatus.enabled
                        ? "Active · Owner Verified"
                        : "Enrolled · Lock OFF"}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-400">
                {voiceLockStatus?.enrolled
                  ? `Local voiceprint saved (${voiceLockStatus.sample_count} clips) · Never uploaded`
                  : "Enroll 3 short phrases to restrict sensitive actions to your voice."}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={!macBridgeConnected || !voiceLockStatus?.enrolled}
            onClick={() => void onToggleVoiceLock(!voiceLockStatus?.enabled)}
            aria-pressed={Boolean(voiceLockStatus?.enabled)}
            className={`h-8 shrink-0 rounded-full px-3.5 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              voiceLockStatus?.enabled
                ? "bg-emerald-400/20 text-emerald-200 ring-1 ring-inset ring-emerald-400/35 hover:bg-emerald-400/30"
                : "bg-white/[0.08] text-slate-300 hover:bg-white/[0.14]"
            }`}
          >
            {voiceLockStatus?.enabled ? "Lock ON" : "Lock OFF"}
          </button>
        </div>

        {/* Live 3-Clip Enrollment Progress Dots */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-2.5">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1.5">
              {[1, 2, 3].map((n) => (
                <span
                  key={n}
                  className={`h-2.5 w-2.5 rounded-full transition-all ${
                    enrolling && clipIndex === n
                      ? "bg-cyan-300 animate-pulse shadow-[0_0_8px_rgba(56,189,248,0.9)]"
                      : (enrolling && clipIndex > n) ||
                          (!enrolling && (voiceLockStatus?.sample_count ?? 0) >= n)
                        ? "bg-emerald-400"
                        : "bg-white/[0.16]"
                  }`}
                />
              ))}
            </div>
            <span className="text-[11px] text-slate-300">
              {enrolling
                ? `Recording ${clipIndex}/3 — say “Skydive back to work”`
                : voiceLockStatus?.enrolled
                  ? "Ready to verify on wake"
                  : "Local Speakernet embedding (~120 ms)"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {voiceLockStatus?.enrolled && (
              <button
                type="button"
                disabled={enrolling || !macBridgeConnected}
                onClick={() => void onClearVoiceLock()}
                className="h-7 rounded-full border border-rose-400/25 bg-rose-500/10 px-2.5 text-[11px] font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-40 cursor-pointer"
              >
                Reset Voiceprint
              </button>
            )}
            <button
              type="button"
              disabled={enrolling || !macBridgeConnected}
              onClick={() => void handleEnrollVoice()}
              className="inline-flex h-7 items-center gap-1.5 rounded-full bg-cyan-400/20 px-3 text-[11px] font-semibold text-cyan-100 hover:bg-cyan-400/32 disabled:opacity-40 cursor-pointer"
            >
              {enrolling && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>{voiceLockStatus?.enrolled ? "Re-enroll" : "Enroll My Voice"}</span>
            </button>
          </div>
        </div>

        {/* Similarity Threshold Slider (default 0.65) */}
        <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2">
          <div className="min-w-0">
            <span className="text-[11px] font-medium text-slate-300">
              Similarity Threshold
            </span>
            <p className="text-[10px] text-slate-500">
              Higher = stricter owner matching (default 0.65)
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <input
              type="range"
              min="0.45"
              max="0.85"
              step="0.01"
              disabled={!macBridgeConnected}
              value={voiceLockStatus?.threshold ?? 0.65}
              onChange={(e) => void onSetVoiceLockThreshold(Number(e.target.value))}
              aria-label="Voice lock similarity threshold"
              className="w-24 accent-cyan-400 cursor-pointer disabled:opacity-40"
            />
            <span className="w-9 text-right font-mono text-[11px] font-semibold text-cyan-200 tabular-nums">
              {(voiceLockStatus?.threshold ?? 0.65).toFixed(2)}
            </span>
          </div>
        </div>

        {enrollError && (
          <p className="rounded-xl border border-rose-400/30 bg-rose-500/12 px-3 py-2 text-[11px] text-rose-200">
            {enrollError}
          </p>
        )}
      </div>

      {/* macOS Permissions */}
      <div className="liquid-glass rounded-2xl p-4 space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          macOS Permissions
        </h3>
        {permItems.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.key}
              className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2.5"
            >
              <div className="flex items-center gap-2.5">
                <Icon className={`h-4 w-4 ${item.ok ? "text-emerald-300" : "text-amber-300"}`} />
                <span className="text-xs font-medium text-white">{item.label}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    item.ok
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {item.ok ? "Granted" : "Needs Access"}
                </span>
              </div>
              <button
                type="button"
                disabled={!macBridgeConnected}
                onClick={() => onOpenPermissionSettings(item.key)}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-white/[0.1] bg-white/[0.05] px-2.5 text-[11px] text-slate-200 hover:bg-white/[0.1] disabled:opacity-40 cursor-pointer"
              >
                Open
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface ShareSkydivePanelProps {
  routines: SkydiveRoutine[];
}

export function ShareSkydivePanel({ routines }: ShareSkydivePanelProps) {
  const [exported, setExported] = useState(false);

  const handleExport = () => {
    downloadSafeRoutinePack(routines);
    setExported(true);
    setTimeout(() => setExported(false), 2400);
  };

  const steps = [
    "Run ./start_skydive.sh on macOS (starts daemon, notch overlay, and web UI).",
    "Sign in with Email or Google (or continue in Local Dev Mode).",
    "Paste your own Gemini API key into macOS Keychain during onboarding.",
    "Grant Microphone, Accessibility, and Screen Recording permissions.",
    "Import the safe Routine Pack below — zero keys or tokens are ever included.",
  ];

  return (
    <div className="mx-auto w-full max-w-2xl space-y-5 px-4 py-6">
      <div>
        <h2 className="text-[22px] font-semibold tracking-[-0.025em] text-white">
          Share Skydive
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          Get friends up and running safely without sharing your API key or account.
        </p>
      </div>

      <div className="liquid-glass rounded-2xl p-5 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Friend Onboarding Checklist
        </h3>
        <ol className="space-y-2.5 text-xs text-slate-200">
          {steps.map((text, idx) => (
            <li key={idx} className="flex items-start gap-2.5">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-400/18 text-[10px] font-semibold text-cyan-200">
                {idx + 1}
              </span>
              <span className="leading-relaxed">{text}</span>
            </li>
          ))}
        </ol>
      </div>

      <div className="liquid-glass flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
        <div>
          <h3 className="text-sm font-semibold text-white">Safe Routine Pack (.json)</h3>
          <p className="mt-0.5 text-xs text-slate-400">
            Recursively strips all API keys, OAuth tokens, secrets &amp; voiceprints before export.
          </p>
        </div>
        <button
          type="button"
          onClick={handleExport}
          className="inline-flex h-10 items-center gap-2 rounded-full bg-gradient-to-b from-sky-300 to-cyan-400 px-5 text-xs font-semibold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.25)] hover:brightness-105 cursor-pointer"
        >
          {exported ? (
            <>
              <CheckCircle2 className="h-4 w-4" />
              Exported!
            </>
          ) : (
            <>
              <Download className="h-4 w-4" />
              Export Safe Routine Pack (.json)
            </>
          )}
        </button>
      </div>
    </div>
  );
}
