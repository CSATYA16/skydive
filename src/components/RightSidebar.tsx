import { useState, type FormEvent } from "react";
import {
  AudioLines,
  Brain,
  CheckCircle2,
  Eye,
  Mic,
  MicOff,
  MousePointerClick,
  Play,
  Send,
  ShieldAlert,
  ShieldBan,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from "lucide-react";
import type { LiveAudioEngine } from "../services/audioEngine";
import type {
  ActionLogEntry,
  ActionStatus,
  BridgeMode,
  ControlMode,
  SessionStatus,
  ThinkingPreset,
  TranscriptEntry,
} from "../types/skydive";
import { formatFrameSizeLabel, formatRttLabel } from "../utils/latency";
import { AudioWaveform } from "./AudioWaveform";

type SidebarTab = "all" | "transcript" | "actions" | "controls";

export type SkydiveVoiceName = "Aoede" | "Kore" | "Leda" | "Zephyr";
export const SKYDIVE_VOICE_OPTIONS: ReadonlyArray<{ value: SkydiveVoiceName; label: string }> = [
  { value: "Aoede", label: "Aoede" },
  { value: "Kore", label: "Kore" },
  { value: "Leda", label: "Leda" },
  { value: "Zephyr", label: "Zephyr" },
];

interface RightSidebarProps {
  open: boolean;
  onClose: () => void;
  transcripts: TranscriptEntry[];
  actions: ActionLogEntry[];
  sessionStatus: SessionStatus;
  isLiveConnected: boolean;
  isLiveConnecting: boolean;
  isStopped: boolean;
  isMicMuted: boolean;
  isSpeakerMuted: boolean;
  soundTriggersEnabled: boolean;
  controlMode: ControlMode;
  bridgeMode: BridgeMode;
  thinkingLevel: ThinkingPreset;
  voiceName: SkydiveVoiceName;
  proactiveVideo: boolean;
  rttMs: number | null;
  lastFrameKb: number | null;
  audioEngine: LiveAudioEngine;
  onToggleMicMute: () => void;
  onToggleSpeakerMute: () => void;
  onToggleSoundTriggers: () => void;
  onChangeControlMode: (mode: ControlMode) => void;
  onChangeBridgeMode: (mode: BridgeMode) => void;
  onChangeThinkingLevel: (level: ThinkingPreset) => void;
  onChangeVoiceName: (voice: SkydiveVoiceName) => void;
  onToggleProactiveVideo: () => void;
  onSendText: (text: string) => void;
  onClearLogs: () => void;
  onPreviewSimulator: () => void;
  onPreviewSensitiveGate: () => void;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function getStatusMeta(status: ActionStatus): { label: string; className: string } {
  switch (status) {
    case "executed_simulated":
      return { label: "Simulated", className: "text-sky-300" };
    case "executed":
      return { label: "Executed", className: "text-emerald-300" };
    case "pending_approval":
      return { label: "Approval", className: "text-amber-300" };
    case "executing":
      return { label: "Running", className: "text-slate-300" };
    case "blocked_guide_mode":
      return { label: "Guide Only", className: "text-slate-400" };
    case "denied":
      return { label: "Denied", className: "text-amber-400" };
    case "stopped":
      return { label: "Stopped", className: "text-rose-400" };
    case "error":
      return { label: "Error", className: "text-rose-400" };
    default:
      return { label: status, className: "text-slate-400" };
  }
}

export function RightSidebar({
  open,
  onClose,
  transcripts,
  actions,
  sessionStatus,
  isLiveConnected,
  isLiveConnecting,
  isStopped,
  isMicMuted,
  isSpeakerMuted,
  soundTriggersEnabled,
  controlMode,
  bridgeMode,
  thinkingLevel,
  voiceName,
  proactiveVideo,
  rttMs,
  lastFrameKb,
  audioEngine,
  onToggleMicMute,
  onToggleSpeakerMute,
  onToggleSoundTriggers,
  onChangeControlMode,
  onChangeBridgeMode,
  onChangeThinkingLevel,
  onChangeVoiceName,
  onToggleProactiveVideo,
  onSendText,
  onClearLogs,
  onPreviewSimulator,
  onPreviewSensitiveGate,
}: RightSidebarProps) {
  const [tab, setTab] = useState<SidebarTab>("all");
  const [draft, setDraft] = useState("");

  if (!open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSendText(trimmed);
    setDraft("");
  };

  const showTranscript = tab === "all" || tab === "transcript";
  const showActions = tab === "all" || tab === "actions";
  const showControls = tab === "controls";

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      {/* Subtle scrim */}
      <button
        type="button"
        aria-label="Close Activity drawer"
        onClick={onClose}
        className="absolute inset-0 bg-black/30 backdrop-blur-[2px] transition-opacity duration-300 cursor-default"
      />

      <aside
        aria-label="Activity drawer"
        className="mac-glass-panel skydive-float-in relative flex h-full w-full max-w-[392px] flex-col border-l shadow-[0_0_60px_rgba(0,0,0,0.65)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
          <div>
            <h2 className="text-[14px] font-semibold tracking-[-0.015em] text-white">
              Activity
            </h2>
            <p className="text-[11px] text-slate-400">
              Transcript, diagnostics &amp; session controls
            </p>
          </div>
          <div className="flex items-center gap-1">
            {(transcripts.length > 0 || actions.length > 0) && (
              <button
                type="button"
                onClick={onClearLogs}
                aria-label="Clear transcript and action log"
                className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-white/[0.08] hover:text-white cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Activity"
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-white/[0.08] hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Segmented Tab Bar + Live Metrics Strip */}
        <div className="space-y-2.5 border-b border-white/[0.08] px-4 py-2.5">
          <div
            role="tablist"
            aria-label="Activity panels"
            className="grid grid-cols-4 gap-1 rounded-xl bg-white/[0.04] p-0.5 ring-1 ring-inset ring-white/[0.06]"
          >
            {(
              [
                { id: "all", label: "All" },
                { id: "transcript", label: "Chat" },
                { id: "actions", label: "Actions" },
                { id: "controls", label: "Controls" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={`rounded-lg px-2 py-1.5 text-[11px] font-medium transition-all duration-200 mac-spring whitespace-nowrap cursor-pointer ${
                  tab === item.id
                    ? "bg-white/[0.12] text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div
            data-testid="debug-metrics"
            className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-1.5 ring-1 ring-inset ring-white/[0.06]"
          >
            <AudioWaveform
              audioEngine={audioEngine}
              isLive={sessionStatus === "connected"}
              isMuted={isMicMuted}
            />
            <div className="flex items-center gap-1.5 font-mono text-[10px] font-medium tabular-nums">
              <span
                data-testid="frame-size-meter"
                className={lastFrameKb === null ? "text-slate-400" : "text-sky-300"}
              >
                {formatFrameSizeLabel(lastFrameKb)}
              </span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span
                data-testid="rtt-meter"
                className={
                  rttMs === null
                    ? "text-slate-400"
                    : rttMs <= 800
                      ? "text-emerald-300"
                      : rttMs <= 1500
                        ? "text-amber-300"
                        : "text-rose-300"
                }
              >
                {formatRttLabel(rttMs)}
              </span>
            </div>
          </div>
        </div>

        {/* Content Panels */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {showControls && (
            <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4 text-xs">
              {/* Audio Toggles */}
              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Audio
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={onToggleMicMute}
                    aria-pressed={isMicMuted}
                    className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3 text-[11px] font-medium transition-colors cursor-pointer ${
                      isMicMuted
                        ? "border-rose-400/30 bg-rose-500/12 text-rose-200"
                        : "border-white/[0.08] bg-white/[0.03] text-slate-200 hover:bg-white/[0.07]"
                    }`}
                  >
                    {isMicMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                    <span>{isMicMuted ? "Mic Off" : "Mic On"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onToggleSpeakerMute}
                    aria-pressed={isSpeakerMuted}
                    className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3 text-[11px] font-medium transition-colors cursor-pointer ${
                      isSpeakerMuted
                        ? "border-amber-400/30 bg-amber-500/12 text-amber-200"
                        : "border-white/[0.08] bg-white/[0.03] text-slate-200 hover:bg-white/[0.07]"
                    }`}
                  >
                    {isSpeakerMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                    <span>{isSpeakerMuted ? "Muted" : "Speaker"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onToggleSoundTriggers}
                    aria-pressed={soundTriggersEnabled}
                    className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3 text-[11px] font-medium transition-colors cursor-pointer ${
                      soundTriggersEnabled
                        ? "border-emerald-400/30 bg-emerald-500/12 text-emerald-200"
                        : "border-white/[0.08] bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]"
                    }`}
                  >
                    <AudioLines className="h-4 w-4" />
                    <span>Sounds</span>
                  </button>
                </div>
              </div>

              {/* Control & Bridge Mode */}
              <div className="space-y-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Control &amp; Bridge
                </p>
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/[0.04] p-1 ring-1 ring-inset ring-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => onChangeControlMode("guide")}
                    aria-pressed={controlMode === "guide"}
                    className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      controlMode === "guide" ? "bg-white/[0.14] text-white" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Guide Only
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeControlMode("act")}
                    aria-pressed={controlMode === "act"}
                    className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      controlMode === "act" ? "bg-sky-500/25 text-sky-100" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <MousePointerClick className="h-3.5 w-3.5" />
                    Full Control
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/[0.04] p-1 ring-1 ring-inset ring-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => onChangeBridgeMode("SIMULATOR")}
                    aria-pressed={bridgeMode === "SIMULATOR"}
                    className={`inline-flex h-8 items-center justify-center rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      bridgeMode === "SIMULATOR" ? "bg-white/[0.14] text-white" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Simulator
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeBridgeMode("MAC_BRIDGE")}
                    aria-pressed={bridgeMode === "MAC_BRIDGE"}
                    className={`inline-flex h-8 items-center justify-center rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      bridgeMode === "MAC_BRIDGE" ? "bg-emerald-500/25 text-emerald-100" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Mac Bridge
                  </button>
                </div>
              </div>

              {/* Reasoning, Voice & Vision */}
              <div className="space-y-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Voice &amp; Model
                </p>
                <div
                  role="radiogroup"
                  aria-label="Gemini Live voice"
                  className="grid grid-cols-4 gap-1 rounded-xl bg-white/[0.04] p-1 ring-1 ring-inset ring-white/[0.06]"
                >
                  {SKYDIVE_VOICE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={voiceName === opt.value}
                      onClick={() => onChangeVoiceName(opt.value)}
                      className={`inline-flex h-8 items-center justify-center rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                        voiceName === opt.value
                          ? "bg-cyan-400/22 text-cyan-100 ring-1 ring-inset ring-cyan-300/35"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/[0.04] p-1 ring-1 ring-inset ring-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => onChangeThinkingLevel("MINIMAL")}
                    aria-pressed={thinkingLevel === "MINIMAL"}
                    className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      thinkingLevel === "MINIMAL" ? "bg-white/[0.14] text-white" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Fast
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeThinkingLevel("LOW")}
                    aria-pressed={thinkingLevel === "LOW"}
                    className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      thinkingLevel === "LOW" ? "bg-white/[0.14] text-white" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Brain className="h-3.5 w-3.5" />
                    Deeper
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onToggleProactiveVideo}
                  aria-pressed={proactiveVideo}
                  className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-[12px] font-medium transition-colors cursor-pointer ${
                    proactiveVideo
                      ? "border-sky-400/30 bg-sky-500/12 text-sky-100"
                      : "border-white/[0.08] bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]"
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Eye className="h-3.5 w-3.5" />
                    Proactive Video
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-wider opacity-80">
                    {proactiveVideo ? "On" : "Off"}
                  </span>
                </button>
              </div>

              {/* Diagnostics & Simulator Previews */}
              <div className="space-y-2.5 border-t border-white/[0.08] pt-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Diagnostics
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onPreviewSimulator}
                    className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/10 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20 cursor-pointer"
                  >
                    <Play className="h-3 w-3" />
                    Test Overlay
                  </button>
                  <button
                    type="button"
                    onClick={onPreviewSensitiveGate}
                    className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl border border-amber-400/25 bg-amber-500/10 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                  >
                    <ShieldAlert className="h-3 w-3" />
                    Test Gate
                  </button>
                </div>
                <div className="space-y-1.5 rounded-xl bg-white/[0.025] px-3 py-2.5 font-mono text-[10px] text-slate-400 ring-1 ring-inset ring-white/[0.06]">
                  <div className="flex justify-between">
                    <span>Kill Switch</span>
                    <span className="text-slate-200">Esc ×2</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Approve Action</span>
                    <span className="text-slate-200">⌘⇧Return</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {showTranscript && (
            <section
              aria-label="Live transcript"
              className={`flex min-h-0 flex-col ${
                showActions ? "h-[45%] border-b border-white/[0.08]" : "flex-1"
              }`}
            >
              <div className="flex items-center justify-between px-4 py-2 text-[11px] text-slate-400">
                <span className="font-medium text-slate-200">Transcript</span>
                <span className="font-mono tabular-nums">{transcripts.length}</span>
              </div>

              <div className="flex-1 space-y-2.5 overflow-y-auto px-4 pb-3">
                {transcripts.length === 0 ? (
                  <p className="pt-8 text-center text-xs leading-relaxed text-slate-500">
                    Start a live session or type a command below.
                  </p>
                ) : (
                  transcripts.map((entry) => (
                    <div key={entry.id} className="space-y-0.5 text-xs">
                      <div className="flex items-center justify-between text-[11px]">
                        <span
                          className={
                            entry.role === "assistant"
                              ? "font-semibold text-cyan-300"
                              : "font-semibold text-emerald-300"
                          }
                        >
                          {entry.role === "assistant" ? "Skydive" : "You"}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                          {formatTime(entry.timestamp)}
                        </span>
                      </div>
                      <p className="leading-relaxed text-slate-200">{entry.text}</p>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}

          {showActions && (
            <section aria-label="Action log" className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between px-4 py-2 text-[11px] text-slate-400">
                <span className="font-medium text-slate-200">Action Log</span>
                <span className="font-mono tabular-nums">{actions.length}</span>
              </div>

              <div className="flex-1 divide-y divide-white/[0.06] overflow-y-auto px-4 pb-3">
                {actions.length === 0 ? (
                  <div className="flex flex-col items-center gap-3 pt-8 text-center">
                    <p className="max-w-[240px] text-xs leading-relaxed text-slate-500">
                      Tool calls, AX/OCR targeting details, coordinates, and latency appear here.
                    </p>
                    <button
                      type="button"
                      onClick={onPreviewSimulator}
                      className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/25 bg-sky-500/10 px-3.5 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/20 cursor-pointer"
                    >
                      <Play className="h-3 w-3" />
                      Preview Simulator
                    </button>
                  </div>
                ) : (
                  actions.map((item) => {
                    const statusMeta = getStatusMeta(item.status);
                    const StatusIcon =
                      item.status === "executed" || item.status === "executed_simulated"
                        ? CheckCircle2
                        : item.status === "pending_approval"
                          ? ShieldAlert
                          : item.status === "blocked_guide_mode"
                            ? Eye
                            : item.status === "stopped" || item.status === "error"
                              ? XCircle
                              : ShieldBan;
                    const stepsList = Array.isArray((item.args as { steps?: unknown })?.steps)
                      ? ((item.args as { steps: string[] }).steps)
                      : null;

                    return (
                      <div key={item.id} className="py-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono font-semibold text-slate-100">
                            {item.tool}
                          </span>
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 text-[11px] font-medium ${statusMeta.className}`}
                          >
                            <StatusIcon className="h-3 w-3" />
                            {statusMeta.label}
                          </span>
                        </div>

                        {item.reason && (
                          <p className="mt-1 truncate text-[11px] text-slate-300">
                            {item.reason}
                          </p>
                        )}

                        {item.error && (
                          <p className="mt-1 text-[11px] leading-snug text-rose-300">
                            {item.error}
                          </p>
                        )}

                        {stepsList && stepsList.length > 0 && (
                          <ul className="mt-1.5 space-y-0.5 rounded-lg bg-white/[0.03] px-2.5 py-1.5 font-mono text-[10px] text-slate-400">
                            {stepsList.map((st, idx) => (
                              <li key={idx} className="truncate">
                                {idx + 1}. {st}
                              </li>
                            ))}
                          </ul>
                        )}

                        <div className="mt-1 flex items-center gap-2 font-mono text-[10px] text-slate-500 tabular-nums">
                          {item.coords ? (
                            <span>
                              ({item.coords.x}, {item.coords.y})
                            </span>
                          ) : (
                            <span>—</span>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>
                            {typeof item.latencyMs === "number" ? `${item.latencyMs}ms` : "pending"}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatTime(item.timestamp)}</span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          )}
        </div>

        {/* Persistent dark-glass chat input bar pinned to bottom of drawer */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-white/[0.08] px-3.5 py-3"
        >
          <div className="flex items-center gap-2 rounded-full border border-white/[0.1] bg-white/[0.04] px-3.5 py-1.5 focus-within:border-cyan-400/50 focus-within:bg-white/[0.06] transition-colors">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={isStopped}
              placeholder={
                isStopped
                  ? "Resume session to send…"
                  : isLiveConnecting
                    ? "Connecting… queue a command"
                    : isLiveConnected
                      ? "Message Skydive…"
                      : "Type a command (starts muted)…"
              }
              aria-label="Send text prompt to Skydive"
              className="min-w-0 flex-1 bg-transparent py-0.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={isStopped || !draft.trim()}
              aria-label="Send prompt"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cyan-400/20 text-cyan-200 transition-colors hover:bg-cyan-400/35 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      </aside>
    </div>
  );
}
