import {
  Activity,
  Ear,
  MonitorUp,
  MonitorX,
  Play,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import type { WakeEngineState } from "../services/actionBridge";
import type { SessionStatus } from "../types/skydive";

interface ControlDockProps {
  sessionStatus: SessionStatus;
  isScreenSharing: boolean;
  wakeEnabled: boolean;
  wakeState: WakeEngineState;
  wakeDetail?: string;
  macBridgeConnected: boolean;
  activityOpen: boolean;
  isStopped: boolean;
  onToggleSession: () => void;
  onToggleScreenShare: () => void;
  onToggleWake: () => void;
  onOpenTriggers: () => void;
  onToggleActivity: () => void;
}

const WAKE_LABELS: Record<WakeEngineState, string> = {
  off: "Off",
  rearming: "Rearming",
  listening: "Listening",
  live: "Live",
  error: "Error",
};

export function ControlDock({
  sessionStatus,
  isScreenSharing,
  wakeEnabled,
  wakeState,
  wakeDetail,
  macBridgeConnected,
  activityOpen,
  isStopped,
  onToggleSession,
  onToggleScreenShare,
  onToggleWake,
  onOpenTriggers,
  onToggleActivity,
}: ControlDockProps) {
  const isLive = sessionStatus === "connected" || sessionStatus === "connecting";

  return (
    <div
      role="toolbar"
      aria-label="Skydive control dock"
      className="mac-glass mx-auto flex w-fit max-w-full items-center gap-1 rounded-full px-1.5 py-1.5 transition-all duration-300 mac-spring"
    >
      {/* 1. Primary Start / Stop Live Pill */}
      <button
        type="button"
        onClick={onToggleSession}
        disabled={isStopped}
        className={`inline-flex h-9 items-center gap-2 rounded-full px-4.5 text-[12.5px] font-semibold tracking-[-0.01em] transition-all duration-200 mac-spring whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
          isLive
            ? "bg-rose-500/90 text-white shadow-[0_0_24px_rgba(244,63,94,0.38)] hover:bg-rose-500"
            : "bg-gradient-to-b from-sky-300 to-cyan-400 text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.28)] hover:brightness-105"
        }`}
      >
        {isLive ? (
          <>
            <Square className="h-3.5 w-3.5 fill-current" />
            <span>{sessionStatus === "connecting" ? "Connecting…" : "Stop Live"}</span>
          </>
        ) : (
          <>
            <Play className="h-3.5 w-3.5 fill-current" />
            <span>Start Live</span>
          </>
        )}
      </button>

      <div aria-hidden="true" className="mx-0.5 h-5 w-px bg-white/[0.08]" />

      {/* 2. Native Wake Word Toggle + Daemon-Driven Indicator */}
      <div className="inline-flex h-9 items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onToggleWake}
          disabled={!macBridgeConnected}
          aria-label={wakeEnabled ? "Disable wake word" : "Enable wake word"}
          aria-pressed={wakeEnabled}
          title={
            !macBridgeConnected
              ? "Mac Bridge offline — run ./start_skydive.sh to enable native wake word"
              : wakeEnabled
                ? 'Native wake word ON ("Skydive back to work")'
                : "Enable native wake word"
          }
          className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-all duration-200 mac-spring whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            wakeEnabled && macBridgeConnected
              ? "bg-cyan-400/15 text-cyan-100 ring-1 ring-inset ring-cyan-300/30 hover:bg-cyan-400/22"
              : "text-slate-300 hover:bg-white/[0.07] hover:text-white"
          }`}
        >
          <Ear className="h-4 w-4" />
          <span className="hidden sm:inline">Wake</span>
        </button>

        {macBridgeConnected && (
          <span
            data-testid="wake-state-indicator"
            title={wakeDetail ? `${WAKE_LABELS[wakeState]}: ${wakeDetail}` : WAKE_LABELS[wakeState]}
            className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 font-mono text-[10px] font-medium uppercase tracking-wide text-slate-300 whitespace-nowrap"
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${
                wakeState === "listening"
                  ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                  : wakeState === "live"
                    ? "bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.8)]"
                    : wakeState === "rearming"
                      ? "bg-amber-400 animate-pulse"
                      : wakeState === "error"
                        ? "bg-rose-400"
                        : "bg-slate-500"
              }`}
            />
            <span className="hidden md:inline">{WAKE_LABELS[wakeState]}</span>
          </span>
        )}
      </div>

      {/* 3. Screen Share Toggle */}
      <button
        type="button"
        onClick={onToggleScreenShare}
        aria-label={isScreenSharing ? "Stop sharing screen" : "Share screen"}
        title={isScreenSharing ? "Stop sharing screen" : "Share screen"}
        className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-all duration-200 mac-spring whitespace-nowrap shrink-0 cursor-pointer ${
          isScreenSharing
            ? "bg-sky-400/18 text-sky-100 ring-1 ring-inset ring-sky-300/35 hover:bg-sky-400/25"
            : "text-slate-300 hover:bg-white/[0.07] hover:text-white"
        }`}
      >
        {isScreenSharing ? (
          <>
            <MonitorX className="h-4 w-4" />
            <span className="hidden sm:inline">Sharing</span>
          </>
        ) : (
          <>
            <MonitorUp className="h-4 w-4" />
            <span className="hidden sm:inline">Share</span>
          </>
        )}
      </button>

      {/* 4. Profiles & Triggers */}
      <button
        type="button"
        onClick={onOpenTriggers}
        data-testid="triggers-button"
        aria-label="Open Triggers and Profiles"
        title="Triggers & Voice Profiles"
        className="inline-flex h-9 w-9 items-center justify-center rounded-full text-slate-300 transition-all duration-200 mac-spring hover:bg-white/[0.08] hover:text-white cursor-pointer shrink-0"
      >
        <SlidersHorizontal className="h-4 w-4" />
      </button>

      {/* 5. Debug / Activity Drawer Toggle */}
      <button
        type="button"
        onClick={onToggleActivity}
        aria-label={activityOpen ? "Close Activity drawer" : "Open Activity drawer"}
        aria-expanded={activityOpen}
        title="Activity, Transcript & Controls"
        className={`inline-flex h-9 w-9 items-center justify-center rounded-full transition-all duration-200 mac-spring cursor-pointer shrink-0 ${
          activityOpen
            ? "bg-white/[0.14] text-white"
            : "text-slate-300 hover:bg-white/[0.08] hover:text-white"
        }`}
      >
        <Activity className="h-4 w-4" />
      </button>
    </div>
  );
}
