import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertOctagon,
  BatteryCharging,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Eye,
  Globe,
  HeartPulse,
  KeyRound,
  Layers,
  LogOut,
  Mail,
  Play,
  Radio,
  RefreshCw,
  Settings,
  Share2,
  ShieldAlert,
  X,
  Zap,
} from "lucide-react";
import { AuthGlassModal } from "./components/AuthGlassModal";
import { ControlDock } from "./components/ControlDock";
import { OnboardingWizard } from "./components/OnboardingWizard";
import {
  RightSidebar,
  type SkydiveVoiceName,
} from "./components/RightSidebar";
import { SkydiveOverlay } from "./components/SkydiveOverlay";
import { TriggersDrawer } from "./components/TriggersDrawer";
import {
  HealthSetupPanel,
  RoutinesPanel,
  ShareSkydivePanel,
} from "./components/WorkspacePanels";
import {
  ActionBridge,
  type MacPermissionHealth,
  type SpeakerVerificationResult,
  type VaultKeyStatus,
  type VoiceLockStatus,
  type WakeEngineState,
} from "./services/actionBridge";
import {
  fetchSkydiveProfile,
  getAuthModeStatus,
  getSupabaseClient,
  loadLocalAccountProfile,
  saveLocalAccountProfile,
  signOutAccount,
  upsertSkydiveProfile,
  type SkydiveUserProfile,
} from "./services/authService";
import { LiveAudioEngine } from "./services/audioEngine";
import {
  SoundTriggerService,
  type SoundMonitorInfo,
  type SoundTriggerStatus,
} from "./services/soundTriggerService";
import {
  TriggerEngine,
  loadTriggerSettings,
  loadTriggers,
  saveTriggerSettings,
  saveTriggers,
  type TriggerFiredEvent,
  type TriggerSettings,
} from "./services/triggerEngine";
import type {
  ActionLogEntry,
  BridgeConnectionStatus,
  BridgeMode,
  ContainedRect,
  ControlMode,
  OverlayAnnotation,
  PendingSensitiveAction,
  SessionStatus,
  ThinkingPreset,
  TranscriptEntry,
  VirtualCursorEvent,
} from "./types/skydive";
import {
  computeContainedRect,
  computeScaledFrameSize,
  drawCoordinateRuler,
} from "./utils/geometry";
import {
  LANGUAGE_OPTIONS,
  detectLanguageTag,
  formatLanguagePillLabel,
  type LanguagePreference,
} from "./utils/language";
import { TurnLatencyTracker } from "./utils/latency";
import {
  classifyScreenShareError,
  extractLumaThumbnail,
  hasLiveVideoTrack,
  hasMeaningfulLumaChange,
  isFrameBlank,
  isRealScreenShareStream,
  shouldDropVideoFrame,
} from "./utils/screenFrame";
import {
  DoubleEscTracker,
  detectSensitiveAction,
  detectVoiceApproval,
  extractCoords,
  isControlTool,
  isGuestBlockedTool,
} from "./utils/safety";
import type { TriggerAction, TriggerBinding } from "./utils/triggers";
import {
  findRoutineByName,
  loadRoutines,
  saveRoutines,
  type SkydiveRoutine,
} from "./utils/routines";
import {
  canProfileUseFullControl,
  loadActiveProfileId,
  loadOwnerOnlyLock,
  loadVoiceProfiles,
  saveActiveProfileId,
  saveOwnerOnlyLock,
  saveVoiceProfiles,
  type VoiceProfile,
} from "./utils/voiceProfiles";

const SLEEP_PHRASES = [
  "back to standby",
  "take a break",
  "skydive sleep",
  "go to standby",
];

function matchesSleepPhrase(text: string): string | null {
  const norm = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const phrase of SLEEP_PHRASES) {
    if (norm.includes(phrase)) return phrase;
  }
  return null;
}

function playWakeChime(existingCtx?: AudioContext | null): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!existingCtx && !AudioCtx) return;
    const ownsCtx = !existingCtx || existingCtx.state === "closed";
    const ctx = ownsCtx ? new AudioCtx() : existingCtx;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    const now = ctx.currentTime;
    [587.33, 880.0].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.085 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + 0.18);
    });
    if (ownsCtx) {
      setTimeout(() => void ctx.close().catch(() => undefined), 500);
    }
  } catch {
    // Ignore audio context autoplay errors.
  }
}

interface ServerWsMessage {
  type:
    | "status"
    | "audio"
    | "interrupted"
    | "turn_complete"
    | "transcript"
    | "interaction_status"
    | "tool_call"
    | "tool_call_cancelled";
  status?: string;
  message?: string;
  data?: string;
  role?: "user" | "assistant";
  text?: string;
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
  ids?: string[];
}

function getBridgeStatusLabel(status: BridgeConnectionStatus): string {
  switch (status) {
    case "simulated":
      return "Simulated";
    case "connected":
      return "Mac Bridge Connected";
    case "connecting":
      return "Connecting…";
    case "disconnected":
      return "Disconnected";
  }
}

interface UpdateInfo {
  configured: boolean;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  downloadUrl: string | null;
  releaseUrl: string | null;
  releaseName: string | null;
  error?: string;
}

declare global {
  interface Window {
    skydiveUpdater?: {
      check: () => Promise<UpdateInfo>;
      downloadAndInstall: (downloadUrl?: string | null) => Promise<{ started: boolean; sizeBytes: number }>;
      onUpdateAvailable: (cb: (info: UpdateInfo) => void) => () => void;
      onProgress: (cb: (pct: number) => void) => () => void;
    };
    skydiveBridge?: {
      getStatus: () => Promise<{ state: string; error: string | null; running: boolean }>;
    };
  }
}

export default function App() {
  const [sessionStatus, setSessionStatus] = useState<SessionStatus>("idle");
  const [statusError, setStatusError] = useState<string | null>(null);
  const [interactionStatus, setInteractionStatus] = useState<"IN_PROGRESS" | "IDLE">("IDLE");

  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isSpeakerMuted, setIsSpeakerMuted] = useState(false);
  const [controlMode, setControlMode] = useState<ControlMode>("guide");
  const [bridgeMode, setBridgeMode] = useState<BridgeMode>("MAC_BRIDGE");
  const [bridgeStatus, setBridgeStatus] = useState<BridgeConnectionStatus>("connecting");
  const [bridgeError, setBridgeError] = useState<string | null>(null);

  const [proactiveVideo, setProactiveVideo] = useState(false);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingPreset>("MINIMAL");
  const [voiceName, setVoiceName] = useState<SkydiveVoiceName>(() => {
    try {
      const saved = window.localStorage.getItem("skydive_voice_name_v1");
      if (saved === "Aoede" || saved === "Kore" || saved === "Leda" || saved === "Zephyr") {
        return saved;
      }
    } catch {
      // Ignore storage access errors.
    }
    return "Aoede";
  });
  const [languagePref, setLanguagePref] = useState<LanguagePreference>("en-IN");
  const [detectedLangTag, setDetectedLangTag] = useState<string | null>(null);
  const [triggersOpen, setTriggersOpen] = useState(false);
  const [triggerBindings, setTriggerBindings] = useState<TriggerBinding[]>(() => loadTriggers());
  const [triggerSettings, setTriggerSettings] = useState<TriggerSettings>(() =>
    loadTriggerSettings(),
  );
  const [soundTriggersEnabled, setSoundTriggersEnabled] = useState(false);
  const [soundStatus, setSoundStatus] = useState<SoundTriggerStatus>("off");
  const [soundError, setSoundError] = useState<string | null>(null);
  const [soundMonitor, setSoundMonitor] = useState<SoundMonitorInfo>({ rms: 0, top3: [] });
  const [wakeEnabled, setWakeEnabled] = useState(false);
  const [wakeState, setWakeState] = useState<WakeEngineState>("off");
  const [wakeDetail, setWakeDetail] = useState<string | undefined>(undefined);
  const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfile[]>(() => loadVoiceProfiles());
  const [activeProfileId, setActiveProfileId] = useState<string>(() => loadActiveProfileId());
  const [ownerOnlyLock, setOwnerOnlyLock] = useState<boolean>(() => loadOwnerOnlyLock());
  const [peekPreview, setPeekPreview] = useState(false);
  const [triggerToast, setTriggerToast] = useState<TriggerFiredEvent | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [activeView, setActiveView] = useState<"stage" | "routines" | "health" | "share">("stage");
  const [railCollapsed, setRailCollapsed] = useState(true);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [accountProfile, setAccountProfile] = useState<SkydiveUserProfile>(() =>
    loadLocalAccountProfile(),
  );
  const [authSignedIn, setAuthSignedIn] = useState(false);
  const [keyStatus, setKeyStatus] = useState<VaultKeyStatus | null>(null);
  const [voiceLockStatus, setVoiceLockStatus] = useState<VoiceLockStatus | null>(null);
  const [speakerVerification, setSpeakerVerification] =
    useState<SpeakerVerificationResult | null>(null);
  const [serverEnvConfigured, setServerEnvConfigured] = useState(false);
  const [macPermissions, setMacPermissions] = useState<MacPermissionHealth | null>(null);
  const [routines, setRoutines] = useState<SkydiveRoutine[]>(() => loadRoutines());
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [updateDownloading, setUpdateDownloading] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [isStopped, setIsStopped] = useState(false);
  const [orbVisualState, setOrbVisualState] = useState<
    "ready" | "sleeping" | "listening" | "working" | "speaking" | "stopped"
  >("ready");
  const [orbToolLabel, setOrbToolLabel] = useState<string | null>(null);

  const [annotations, setAnnotations] = useState<OverlayAnnotation[]>([]);
  const [cursorEvents, setCursorEvents] = useState<VirtualCursorEvent[]>([]);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [actions, setActions] = useState<ActionLogEntry[]>([]);
  const [pendingSensitive, setPendingSensitive] = useState<PendingSensitiveAction | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [lastFrameKb, setLastFrameKb] = useState<number | null>(null);

  const [stageRect, setStageRect] = useState<ContainedRect>({
    x: 0,
    y: 0,
    width: 960,
    height: 540,
  });

  // Mutable refs for fresh state inside WebSocket, audio, frame-capture, and key listeners.
  const wsRef = useRef<WebSocket | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const frameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const thumbCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevThumbRef = useRef<Uint8Array | null>(null);
  const lastFrameSentAtRef = useRef<number>(0);
  const lastFrameKbRef = useRef<number | null>(null);
  const isUserSpeakingRef = useRef<boolean>(false);
  const captureFrameRef = useRef<((opts?: { force?: boolean }) => void) | null>(null);
  const encodingFrameRef = useRef(false);
  const loggedCaptureSizeRef = useRef(false);
  const frameTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const audioEngineRef = useRef<LiveAudioEngine | null>(null);
  const actionBridgeRef = useRef<ActionBridge | null>(null);
  const triggerEngineRef = useRef<TriggerEngine | null>(null);
  const soundServiceRef = useRef<SoundTriggerService | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const escTrackerRef = useRef(new DoubleEscTracker(500));
  const latencyTrackerRef = useRef(new TurnLatencyTracker());

  const controlModeRef = useRef<ControlMode>(controlMode);
  const isStoppedRef = useRef<boolean>(isStopped);
  const sessionStatusRef = useRef<SessionStatus>(sessionStatus);
  const proactiveVideoRef = useRef<boolean>(proactiveVideo);
  const thinkingLevelRef = useRef<ThinkingPreset>(thinkingLevel);
  const voiceNameRef = useRef<SkydiveVoiceName>(voiceName);
  const languagePrefRef = useRef<LanguagePreference>(languagePref);
  const isScreenSharingRef = useRef<boolean>(isScreenSharing);
  const pendingSensitiveRef = useRef<PendingSensitiveAction | null>(pendingSensitive);
  const isLocalPreviewSeqRef = useRef(0);
  const startSessionSeqRef = useRef(0);
  const captureActiveRef = useRef(false);
  const isMicMutedRef = useRef(isMicMuted);
  const pendingTextQueueRef = useRef<string[]>([]);
  const activeAssistantIdRef = useRef<string | null>(null);
  const activeAssistantTextRef = useRef<string>("");
  const activeUserIdRef = useRef<string | null>(null);
  const accumulatedUserTextRef = useRef<string>("");
  const pendingTranscriptFlushRef = useRef<{
    assistant?: { id: string; text: string; timestamp: number };
    user?: { id: string; text: string; timestamp: number };
  }>({});
  const transcriptFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userSilenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeEnabledRef = useRef(wakeEnabled);
  const wakeTriggerHandlerRef = useRef<
    (phrase: string, speaker?: SpeakerVerificationResult) => void
  >(() => undefined);
  const tabClientIdRef = useRef<string>(
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  );
  const lastSentOrbStateRef = useRef<string | null>(null);
  const activeProfileRef = useRef<VoiceProfile | null>(null);
  const ownerOnlyLockRef = useRef<boolean>(ownerOnlyLock);
  const activeOrbToolRef = useRef<string | null>(null);
  const voiceLockStatusRef = useRef<VoiceLockStatus | null>(voiceLockStatus);
  const speakerVerificationRef = useRef<SpeakerVerificationResult | null>(speakerVerification);
  const routinesRef = useRef<SkydiveRoutine[]>(routines);
  const accountProfileRef = useRef<SkydiveUserProfile>(accountProfile);
  const authMode = getAuthModeStatus();
  const seenToolCallIdsRef = useRef<Set<string>>(new Set());
  const triggerKillSwitchRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    controlModeRef.current = controlMode;
  }, [controlMode]);
  useEffect(() => {
    isStoppedRef.current = isStopped;
  }, [isStopped]);
  useEffect(() => {
    sessionStatusRef.current = sessionStatus;
  }, [sessionStatus]);
  useEffect(() => {
    proactiveVideoRef.current = proactiveVideo;
  }, [proactiveVideo]);
  useEffect(() => {
    thinkingLevelRef.current = thinkingLevel;
  }, [thinkingLevel]);
  useEffect(() => {
    voiceNameRef.current = voiceName;
    try {
      window.localStorage.setItem("skydive_voice_name_v1", voiceName);
    } catch {
      // Ignore storage quota errors.
    }
  }, [voiceName]);
  useEffect(() => {
    languagePrefRef.current = languagePref;
  }, [languagePref]);
  useEffect(() => {
    saveTriggers(triggerBindings);
    triggerEngineRef.current?.updateBindings(triggerBindings);
  }, [triggerBindings]);
  useEffect(() => {
    saveTriggerSettings(triggerSettings);
    triggerEngineRef.current?.updateSettings(triggerSettings);
    soundServiceRef.current?.updateConfig(
      triggerSettings.soundThreshold,
      triggerSettings.cooldownMs,
    );
  }, [triggerSettings]);
  useEffect(() => {
    wakeEnabledRef.current = wakeEnabled;
  }, [wakeEnabled]);
  useEffect(() => {
    saveVoiceProfiles(voiceProfiles);
    const active = voiceProfiles.find((p) => p.id === activeProfileId) ?? voiceProfiles[0] ?? null;
    activeProfileRef.current = active;
    if (active && !canProfileUseFullControl(active, ownerOnlyLock) && controlModeRef.current === "act") {
      controlModeRef.current = "guide";
      setControlMode("guide");
    }
  }, [voiceProfiles, activeProfileId, ownerOnlyLock]);
  useEffect(() => {
    saveActiveProfileId(activeProfileId);
  }, [activeProfileId]);
  useEffect(() => {
    ownerOnlyLockRef.current = ownerOnlyLock;
    saveOwnerOnlyLock(ownerOnlyLock);
  }, [ownerOnlyLock]);
  useEffect(() => {
    routinesRef.current = routines;
    saveRoutines(routines);
  }, [routines]);
  useEffect(() => {
    voiceLockStatusRef.current = voiceLockStatus;
  }, [voiceLockStatus]);
  useEffect(() => {
    speakerVerificationRef.current = speakerVerification;
  }, [speakerVerification]);
  useEffect(() => {
    accountProfileRef.current = accountProfile;
    saveLocalAccountProfile(accountProfile);
  }, [accountProfile]);

  // Listen for background GitHub Releases update notifications inside Electron.
  useEffect(() => {
    const updater = window.skydiveUpdater;
    if (!updater) return;
    const offAvail = updater.onUpdateAvailable((info) => {
      if (info?.updateAvailable) setAvailableUpdate(info);
    });
    const offProg = updater.onProgress((pct) => {
      setUpdateProgress(pct);
    });
    return () => {
      offAvail();
      offProg();
    };
  }, []);

  // Check server .env fallback status once on mount.
  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((data: { keyConfigured?: boolean }) => {
        setServerEnvConfigured(Boolean(data.keyConfigured));
      })
      .catch(() => undefined);
  }, []);

  // Subscribe to Supabase Auth state when configured (otherwise stay cleanly in Local Dev Mode).
  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) return;

    const applySessionUser = async (user: import("@supabase/supabase-js").User | null) => {
      if (!user) {
        setAuthSignedIn(false);
        return;
      }
      setAuthSignedIn(true);
      const remote = await fetchSkydiveProfile(user);
      if (remote) {
        setAccountProfile(remote);
        if (remote.language_pref === "en-IN" || remote.language_pref === "en-US" || remote.language_pref === "auto") {
          setLanguagePref(remote.language_pref);
        }
        if (remote.routines && remote.routines.length > 0) {
          setRoutines(remote.routines);
        }
      } else {
        const fallback: SkydiveUserProfile = {
          id: user.id,
          email: user.email ?? "",
          display_name: String(
            user.user_metadata?.full_name ||
              user.user_metadata?.display_name ||
              user.email?.split("@")[0] ||
              "Friend",
          ),
          avatar_color: "#38bdf8",
          language_pref: languagePrefRef.current,
          onboarding_completed: false,
        };
        setAccountProfile(fallback);
      }
    };

    void client.auth.getSession().then(({ data }) => {
      void applySessionUser(data.session?.user ?? null);
    });
    const { data: sub } = client.auth.onAuthStateChange((_event, session) => {
      void applySessionUser(session?.user ?? null);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  const refreshBridgeHealth = useCallback(async () => {
    const bridge = actionBridgeRef.current;
    if (!bridge || bridge.getStatus() !== "connected") return;
    const [ks, perms, vl] = await Promise.all([
      bridge.vaultGetKeyStatus(accountProfileRef.current.id),
      bridge.getPermissionHealth(),
      bridge.voiceLockStatus(),
    ]);
    if (ks) setKeyStatus(ks);
    if (perms) setMacPermissions(perms);
    if (vl) setVoiceLockStatus(vl);
  }, []);

  useEffect(() => {
    if (bridgeStatus === "connected") {
      void refreshBridgeHealth();
    }
  }, [bridgeStatus, refreshBridgeHealth, accountProfile.id]);
  useEffect(() => {
    isScreenSharingRef.current = isScreenSharing;
  }, [isScreenSharing]);
  useEffect(() => {
    pendingSensitiveRef.current = pendingSensitive;
    const bridge = actionBridgeRef.current;
    if (!pendingSensitive) {
      bridge?.notifyPendingApproval(null);
      return;
    }

    const args = pendingSensitive.args;
    const summary =
      pendingSensitive.tool === "send_message"
        ? `Send "${String(args.message ?? "").slice(0, 48)}"${args.recipient ? ` to ${String(args.recipient)}` : ""}`
        : pendingSensitive.reason;
    bridge?.notifyPendingApproval({
      active: true,
      tool: pendingSensitive.tool,
      summary,
      app: typeof args.app_name === "string" ? args.app_name : "",
    });

    // Auto-expire stale pending approvals after 25s so actions never hang forever.
    const expiryTimer = setTimeout(() => {
      if (pendingSensitiveRef.current?.id === pendingSensitive.id) {
        handleDenyRef.current();
      }
    }, 25_000);

    return () => clearTimeout(expiryTimer);
  }, [pendingSensitive]);
  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);

  // Lazily create stable audio engine singleton.
  if (!audioEngineRef.current) {
    audioEngineRef.current = new LiveAudioEngine();
  }

  const pushActionLog = useCallback((entry: ActionLogEntry) => {
    setActions((prev) => [entry, ...prev].slice(0, 100));
  }, []);

  const updateActionLog = useCallback(
    (id: string, patch: Partial<ActionLogEntry>) => {
      setActions((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    },
    [],
  );

  const sendWsPayload = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const sendToolResult = useCallback(
    (id: string, name: string, response: Record<string, unknown>) => {
      if (id.startsWith("local_sim_")) return;
      sendWsPayload({
        type: "tool_response",
        id,
        name,
        response,
      });
    },
    [sendWsPayload],
  );

  const addAnnotation = useCallback((ann: OverlayAnnotation) => {
    setAnnotations((prev) => [...prev.filter((item) => item.id !== ann.id), ann].slice(-12));
  }, []);

  const addCursorEvent = useCallback((evt: VirtualCursorEvent) => {
    setCursorEvents((prev) => [...prev, evt].slice(-8));
    setTimeout(() => {
      setCursorEvents((prev) => prev.filter((item) => item.id !== evt.id));
    }, 1800);
  }, []);

  const triggerActionRunnerRef = useRef<
    (action: TriggerAction, binding: TriggerBinding) => Promise<void>
  >(async () => undefined);
  const handleApproveRef = useRef<() => void>(() => undefined);
  const handleDenyRef = useRef<() => void>(() => undefined);

  // Initialize two-mode ActionBridge singleton.
  useEffect(() => {
    const bridge = new ActionBridge({
      onStatusChange: (status, err) => {
        setBridgeStatus(status);
        setBridgeError(err ?? null);
        if (status !== "connected") {
          setWakeState("off");
          setWakeDetail(undefined);
        }
      },
      onSimulateAnnotation: addAnnotation,
      onClearAnnotations: () => setAnnotations([]),
      onSimulateCursorEvent: addCursorEvent,
      onKillSwitch: () => triggerKillSwitchRef.current(),
      onGestureEvent: (gesture) => triggerEngineRef.current?.handleGesture(gesture),
      onApprovalDecision: (approved) => {
        if (approved) handleApproveRef.current();
        else handleDenyRef.current();
      },
      onWakeState: (st, detail) => {
        setWakeState(st);
        setWakeDetail(detail);
      },
      onWakeTriggered: (phrase, speaker) => {
        wakeTriggerHandlerRef.current(phrase, speaker);
      },
    });
    actionBridgeRef.current = bridge;
    // Probe the native Mac Bridge on startup so Wake & Keychain connect automatically when running.
    bridge.setMode("MAC_BRIDGE");

    return () => {
      bridge.dispose();
      actionBridgeRef.current = null;
    };
  }, [addAnnotation, addCursorEvent]);

  // Initialize unified TriggerEngine and on-device YAMNet SoundTriggerService.
  useEffect(() => {
    const showToast = (evt: TriggerFiredEvent) => {
      setTriggerToast(evt);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => setTriggerToast(null), 2600);
    };

    const engine = new TriggerEngine(triggerBindings, triggerSettings, {
      onExecuteAction: (action, binding) => triggerActionRunnerRef.current(action, binding),
      onTriggerFired: showToast,
      isAssistantSpeaking: () => audioEngineRef.current?.isPlayingAssistantAudio() ?? false,
    });
    triggerEngineRef.current = engine;

    const soundSvc = new SoundTriggerService({
      onSoundDetected: (sound, score) => {
        triggerEngineRef.current?.handleSound(sound, score);
      },
      onStatusChange: (status, err) => {
        setSoundStatus(status);
        setSoundError(err ?? null);
      },
      onMonitorUpdate: (info) => {
        setSoundMonitor(info);
      },
    });
    soundServiceRef.current = soundSvc;

    return () => {
      soundSvc.dispose();
      soundServiceRef.current = null;
      triggerEngineRef.current = null;
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (userSilenceTimerRef.current) clearTimeout(userSilenceTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Periodically prune expired annotations.
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      setAnnotations((prev) => {
        const next = prev.filter((ann) => !ann.expiresAt || ann.expiresAt > now);
        return next.length === prev.length ? prev : next;
      });
    }, 400);
    return () => clearInterval(timer);
  }, []);

  // Synchronize SVG/DOM overlay rectangle accurately to video or preview stage bounds.
  const measureStage = useCallback(() => {
    const container = stageContainerRef.current;
    if (!container) return;
    const cw = container.clientWidth;
    const ch = container.clientHeight;
    if (cw <= 0 || ch <= 0) return;

    const video = videoRef.current;
    if (isScreenSharingRef.current && video && video.videoWidth > 0 && video.videoHeight > 0) {
      setStageRect(computeContainedRect(cw, ch, video.videoWidth, video.videoHeight));
    } else {
      setStageRect({ x: 0, y: 0, width: cw, height: ch });
    }
  }, []);

  useEffect(() => {
    measureStage();
    const container = stageContainerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(measureStage);
    observer.observe(container);
    window.addEventListener("resize", measureStage);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measureStage);
    };
  }, [measureStage, sidebarOpen, isScreenSharing]);

  const emitSkydiveState = useCallback(
    (
      state: "hidden" | "sleeping" | "listening" | "working" | "speaking" | "stopped",
      label?: string,
      speakerName?: string,
      options?: { force?: boolean },
    ) => {
      const bridge = actionBridgeRef.current;
      if (!bridge || bridge.getStatus() !== "connected") return;
      const cleanLabel = label?.trim() || "";
      const cleanSpeaker = speakerName?.trim() || "";
      const key = `${state}|${cleanLabel}|${cleanSpeaker}`;
      if (!options?.force && lastSentOrbStateRef.current === key) return;
      lastSentOrbStateRef.current = key;
      bridge.sendSkydiveState(
        state,
        cleanLabel || undefined,
        cleanSpeaker || undefined,
        tabClientIdRef.current,
      );
    },
    [],
  );

  const flushPendingTranscripts = useCallback(() => {
    if (transcriptFlushTimerRef.current) {
      clearTimeout(transcriptFlushTimerRef.current);
      transcriptFlushTimerRef.current = null;
    }
    const batch = pendingTranscriptFlushRef.current;
    const assistantPatch = batch.assistant;
    const userPatch = batch.user;
    if (!assistantPatch && !userPatch) return;
    pendingTranscriptFlushRef.current = {};

    setTranscripts((prev) => {
      let next = prev;
      const upsert = (entry: { id: string; role: "assistant" | "user"; text: string; timestamp: number }) => {
        const idx = next.findIndex((item) => item.id === entry.id);
        if (idx === -1) {
          next = [...next, entry].slice(-120);
        } else {
          const copy = next === prev ? [...next] : next;
          copy[idx] = { ...copy[idx], text: entry.text, timestamp: entry.timestamp };
          next = copy;
        }
      };
      if (userPatch) upsert({ ...userPatch, role: "user" });
      if (assistantPatch) upsert({ ...assistantPatch, role: "assistant" });
      return next;
    });
  }, []);

  const scheduleTranscriptFlush = useCallback(() => {
    if (transcriptFlushTimerRef.current) return;
    transcriptFlushTimerRef.current = setTimeout(() => {
      transcriptFlushTimerRef.current = null;
      flushPendingTranscripts();
    }, 50);
  }, [flushPendingTranscripts]);

  // Resend the current orb state once whenever Bridge WebSocket connects/reconnects.
  useEffect(() => {
    if (bridgeStatus !== "connected") return;
    lastSentOrbStateRef.current = null;
    const speaker = accountProfileRef.current.display_name?.trim() || undefined;
    const toolName = activeOrbToolRef.current;
    if (isStoppedRef.current) return;
    if (toolName) {
      emitSkydiveState("working", toolName.replace(/_/g, " "), speaker, { force: true });
    } else if (audioEngineRef.current?.isPlayingAssistantAudio()) {
      emitSkydiveState("speaking", undefined, speaker, { force: true });
    } else if (sessionStatusRef.current === "connected") {
      emitSkydiveState("listening", undefined, speaker, { force: true });
    } else {
      emitSkydiveState("hidden", undefined, undefined, { force: true });
    }
  }, [bridgeStatus, emitSkydiveState]);

  const executeToolCall = useCallback(
    async (id: string, tool: string, args: Record<string, unknown>) => {
      const bridge = actionBridgeRef.current;
      if (!bridge) return;

      updateActionLog(id, { status: "executing" });
      if (
        tool === "annotate" ||
        tool === "click" ||
        tool === "click_ui_element" ||
        tool === "get_desktop_state" ||
        tool === "get_ui_elements"
      ) {
        captureFrameRef.current?.({ force: true });
      }
      activeOrbToolRef.current = tool;
      emitSkydiveState(
        "working",
        tool.replace(/_/g, " "),
        accountProfileRef.current.display_name?.trim() || undefined,
      );
      const result = await bridge.executeTool(id, tool, args);
      if (activeOrbToolRef.current === tool) {
        activeOrbToolRef.current = null;
      }

      if (tool === "confirm_send_email" && !result.error && result.status !== "stopped") {
        const toLabel = typeof args.to === "string" && args.to ? ` to ${args.to}` : "";
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: "text",
              text: `[SYSTEM NOTE: Email was just sent${toLabel}. Confirm aloud briefly: "Email sent."]`,
            }),
          );
        }
      }

      const finalStatus =
        result.status === "executed_simulated"
          ? "executed_simulated"
          : result.status === "stopped"
            ? "stopped"
            : result.error
              ? "error"
              : "executed";

      const resolvedCoords =
        result.data &&
        typeof result.data.x === "number" &&
        typeof result.data.y === "number"
          ? { x: Math.round(result.data.x), y: Math.round(result.data.y) }
          : undefined;
      const stepsLabel =
        result.data && Array.isArray(result.data.steps) && result.data.steps.length > 0
          ? result.data.steps.map(String).join(" → ")
          : undefined;
      const matchedLabel =
        result.data && typeof result.data.matched_text === "string"
          ? `${result.data.matched_text} [${String(result.data.source ?? "ax")}]`
          : stepsLabel;

      updateActionLog(id, {
        status: finalStatus,
        latencyMs: result.latencyMs,
        error: result.error,
        ...(resolvedCoords ? { coords: resolvedCoords } : {}),
        ...(matchedLabel ? { reason: matchedLabel } : {}),
      });

      sendToolResult(id, tool, {
        status: result.status,
        ...(result.data ?? {}),
        ...(result.error ? { error: result.error } : {}),
      });
    },
    [sendToolResult, updateActionLog],
  );

  const handleIncomingToolCall = useCallback(
    (id: string, tool: string, args: Record<string, unknown>) => {
      // Guardrail 0: Never execute the same tool call ID twice.
      if (seenToolCallIdsRef.current.has(id)) {
        return;
      }
      seenToolCallIdsRef.current.add(id);

      const coords = extractCoords(args);
      const reason =
        typeof args.reason === "string"
          ? args.reason
          : typeof args.label === "string"
            ? args.label
            : typeof args.app_name === "string"
              ? `Open ${args.app_name}`
              : typeof args.text === "string"
                ? `Type "${args.text.slice(0, 32)}"`
                : Array.isArray(args.keys)
                  ? `Hotkey ${args.keys.join("+")}`
                  : undefined;

      // Guardrail 1: Double-Esc Kill Switch active.
      if (isStoppedRef.current) {
        pushActionLog({
          id,
          tool,
          args,
          coords,
          reason,
          status: "stopped",
          latencyMs: 0,
          timestamp: Date.now(),
        });
        sendToolResult(id, tool, {
          status: "stopped",
          message: "Agent halted by Double-Esc kill switch.",
        });
        return;
      }

      // Guardrail 1b: Owner Lock Voice Biometrics restricts guest speakers to Guide Only mode.
      const isGuestLockedNow =
        Boolean(voiceLockStatusRef.current?.enabled) &&
        speakerVerificationRef.current?.status === "guest";
      if (isGuestLockedNow && isGuestBlockedTool(tool)) {
        pushActionLog({
          id,
          tool,
          args,
          coords,
          reason: reason ? `[Guest blocked] ${reason}` : "[Guest blocked]",
          status: "blocked_guide_mode",
          latencyMs: 0,
          timestamp: Date.now(),
        });
        sendToolResult(id, tool, {
          status: "blocked_guide_mode",
          message:
            "Owner Lock is active and the speaker was not verified as the owner. Only Guide Mode (annotate/Q&A) is allowed.",
        });
        return;
      }

      // Guardrail 2: Guide Only mode (or Owner-Only Full Control Lock) blocks mouse/keyboard tools.
      const fullControlAllowed = canProfileUseFullControl(
        activeProfileRef.current,
        ownerOnlyLockRef.current,
      );
      if ((controlModeRef.current === "guide" || !fullControlAllowed) && isControlTool(tool)) {
        pushActionLog({
          id,
          tool,
          args,
          coords,
          reason,
          status: "blocked_guide_mode",
          latencyMs: 0,
          timestamp: Date.now(),
        });
        sendToolResult(id, tool, {
          status: "blocked_guide_mode",
          message: "User is in Guide Only mode. Use annotate to point on screen instead.",
        });
        return;
      }

      // Special handler for run_routine: resolve steps from saved routines before forwarding to daemon.
      if (tool === "run_routine") {
        const rawName = typeof args.name === "string" ? args.name : "";
        const matched = findRoutineByName(routinesRef.current, rawName);
        if (!matched) {
          pushActionLog({
            id,
            tool,
            args,
            reason: `Routine "${rawName}" not found`,
            status: "error",
            latencyMs: 0,
            timestamp: Date.now(),
          });
          sendToolResult(id, tool, {
            status: "error",
            error: `No saved routine matches "${rawName}". Available: ${routinesRef.current.map((r) => r.name).join(", ")}.`,
          });
          return;
        }
        const routineArgs = {
          name: matched.name,
          steps: matched.steps.map((s) => ({
            type: s.type,
            target: s.target,
            label: s.label,
            ...(s.browser ? { browser: s.browser } : {}),
          })),
        };
        pushActionLog({
          id,
          tool,
          args: routineArgs,
          reason: `Run ${matched.name} (${matched.steps.length} steps)`,
          status: "executing",
          timestamp: Date.now(),
        });
        void executeToolCall(id, "run_routine", routineArgs);
        return;
      }

      // Special two-phase workflow for send_email:
      // Phase 1 opens the pre-filled Gmail draft in Chrome immediately;
      // Phase 2 (confirm_send_email) pauses behind the Approval Gate when auto_send !== false.
      if (tool === "send_email") {
        const bridge = actionBridgeRef.current;
        if (!bridge) return;
        const toRaw = typeof args.to === "string" ? args.to : "";
        const subjectRaw = typeof args.subject === "string" ? args.subject : "";
        const browserRaw = typeof args.browser === "string" && args.browser.trim() ? args.browser.trim() : "Google Chrome";
        const shouldAutoSend = args.auto_send !== false;

        pushActionLog({
          id,
          tool,
          args,
          reason: `Draft email to ${toRaw}${subjectRaw ? ` — "${subjectRaw}"` : ""}`,
          status: "executing",
          timestamp: Date.now(),
        });
        activeOrbToolRef.current = "send_email";
        emitSkydiveState("working", "drafting email", accountProfileRef.current.display_name?.trim() || undefined);

        void (async () => {
          const p1 = await bridge.executeTool(id, "send_email", args);
          if (activeOrbToolRef.current === "send_email") {
            activeOrbToolRef.current = null;
          }
          if (p1.error || p1.status === "stopped") {
            updateActionLog(id, {
              status: p1.status === "stopped" ? "stopped" : "error",
              latencyMs: p1.latencyMs,
              error: p1.error,
            });
            sendToolResult(id, tool, {
              status: p1.status === "stopped" ? "stopped" : "error",
              message: p1.error ?? "Failed to open Gmail compose draft.",
            });
            return;
          }

          const finalTo = typeof p1.data?.to === "string" ? p1.data.to : toRaw;
          const finalSubject = typeof p1.data?.subject === "string" ? p1.data.subject : subjectRaw;
          updateActionLog(id, {
            status: p1.status === "executed_simulated" ? "executed_simulated" : "executed",
            latencyMs: p1.latencyMs,
          });

          if (!shouldAutoSend) {
            sendToolResult(id, tool, {
              status: "drafted",
              step: "composed",
              to: finalTo,
              subject: finalSubject,
              browser: browserRaw,
              message: "Email draft opened in Chrome. Tell the user it is ready to review.",
            });
            return;
          }

          // Tell Gemini to read back recipient + subject and ask "Should I send it?".
          sendToolResult(id, tool, {
            status: "awaiting_approval",
            step: "composed",
            to: finalTo,
            subject: finalSubject,
            browser: browserRaw,
            message: `Draft opened in ${browserRaw} to ${finalTo} with subject "${finalSubject}". Briefly read back the recipient and subject and ask: "Should I send it?"`,
          });

          // Queue Phase 2 behind Skydive's Approval Gate (banner + Cmd+Shift+Return + voice).
          const p2Id = `email_send_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const summary = `Send email to ${finalTo} — Subject: "${finalSubject}"`;
          const p2Args: Record<string, unknown> = {
            to: finalTo,
            subject: finalSubject,
            browser: browserRaw,
            reason: summary,
          };
          pushActionLog({
            id: p2Id,
            tool: "confirm_send_email",
            args: p2Args,
            reason: summary,
            status: "pending_approval",
            sensitiveReason: "send email",
            timestamp: Date.now(),
          });
          setPendingSensitive({
            id: p2Id,
            tool: "confirm_send_email",
            args: p2Args,
            reason: summary,
            trigger: "send email",
            createdAt: Date.now(),
          });
        })();
        return;
      }

      // Guardrail 3: Sensitive Action Gate pauses execution until Approve / Deny.
      const sensitivity = detectSensitiveAction(tool, args);
      if (sensitivity.sensitive) {
        pushActionLog({
          id,
          tool,
          args,
          coords,
          reason,
          status: "pending_approval",
          sensitiveReason: sensitivity.trigger,
          timestamp: Date.now(),
        });
        setPendingSensitive({
          id,
          tool,
          args,
          reason: reason || `Execute ${tool}`,
          trigger: sensitivity.trigger,
          coords,
          createdAt: Date.now(),
        });
        return;
      }

      // Standard execution through ActionBridge.
      pushActionLog({
        id,
        tool,
        args,
        coords,
        reason,
        status: "executing",
        timestamp: Date.now(),
      });
      void executeToolCall(id, tool, args);
    },
    [executeToolCall, pushActionLog, sendToolResult],
  );

  const handleApproveSensitive = useCallback(() => {
    const pending = pendingSensitiveRef.current;
    if (!pending) return;
    setPendingSensitive(null);
    if (isStoppedRef.current) {
      updateActionLog(pending.id, { status: "stopped" });
      if (pending.tool !== "confirm_send_email") {
        sendToolResult(pending.id, pending.tool, { status: "stopped" });
      }
      return;
    }
    if (pending.tool === "confirm_send_email") {
      void (async () => {
        const bridge = actionBridgeRef.current;
        if (!bridge) return;
        updateActionLog(pending.id, { status: "executing" });
        activeOrbToolRef.current = "confirm_send_email";
        const res = await bridge.executeTool(pending.id, "confirm_send_email", pending.args);
        if (activeOrbToolRef.current === "confirm_send_email") {
          activeOrbToolRef.current = null;
        }
        updateActionLog(pending.id, {
          status:
            res.status === "executed_simulated"
              ? "executed_simulated"
              : res.error
                ? "error"
                : "executed",
          latencyMs: res.latencyMs,
          error: res.error,
        });
        const toAddr = typeof pending.args.to === "string" ? pending.args.to : "";
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: "text",
              text: res.error
                ? `[SYSTEM NOTE: Sending email failed: ${res.error}. Inform the user briefly.]`
                : `[SYSTEM NOTE: Email was sent${toAddr ? ` to ${toAddr}` : ""} cleanly. Confirm aloud briefly: "Email sent."]`,
            }),
          );
        }
      })();
      return;
    }
    void executeToolCall(pending.id, pending.tool, pending.args);
  }, [executeToolCall, sendToolResult, updateActionLog]);

  const handleDenySensitive = useCallback(() => {
    const pending = pendingSensitiveRef.current;
    if (!pending) return;
    setPendingSensitive(null);
    updateActionLog(pending.id, { status: "denied", latencyMs: 0 });
    if (pending.tool === "confirm_send_email") {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: "text",
            text: `[SYSTEM NOTE: User cancelled sending the email draft. Confirm briefly that the draft remains open in Chrome and was not sent.]`,
          }),
        );
      }
      return;
    }
    sendToolResult(pending.id, pending.tool, {
      status: "denied_by_user",
      message: "User denied this sensitive action. Do not retry it.",
    });
  }, [sendToolResult, updateActionLog]);

  useEffect(() => {
    handleApproveRef.current = handleApproveSensitive;
    handleDenyRef.current = handleDenySensitive;
  }, [handleApproveSensitive, handleDenySensitive]);

  const triggerKillSwitch = useCallback(() => {
    setIsStopped(true);
    setAnnotations([]);
    setCursorEvents([]);
    setStatusError(null);
    pendingTextQueueRef.current = [];
    activeAssistantIdRef.current = null;
    activeUserIdRef.current = null;
    audioEngineRef.current?.interruptPlayback();
    actionBridgeRef.current?.cancelAllPending("stopped_by_double_esc");

    const pending = pendingSensitiveRef.current;
    if (pending) {
      setPendingSensitive(null);
      updateActionLog(pending.id, { status: "stopped", latencyMs: 0 });
      sendToolResult(pending.id, pending.tool, {
        status: "stopped",
        message: "Halted by user Double-Esc kill switch.",
      });
    }

    // Stop active Gemini Live session cleanly so agent immediately stops speaking/acting.
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "stop" }));
    }
    audioEngineRef.current?.stopCapture();
    setSessionStatus("stopped");
  }, [sendToolResult, updateActionLog]);

  useEffect(() => {
    triggerKillSwitchRef.current = triggerKillSwitch;
  }, [triggerKillSwitch]);

  const handleResumeAfterStop = useCallback(() => {
    setIsStopped(false);
    setSessionStatus("idle");
    escTrackerRef.current.reset();
  }, []);

  // Global keyboard listener: Double-Esc Kill Switch (two Escape presses within 500ms).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (escTrackerRef.current.registerPress(Date.now())) {
          event.preventDefault();
          triggerKillSwitch();
        }
      } else if (event.key === "Enter" && pendingSensitiveRef.current) {
        const tag = (event.target as HTMLElement | null)?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA") {
          event.preventDefault();
          handleApproveSensitive();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleApproveSensitive, triggerKillSwitch]);

  // Adaptive screen capture: max width 768px (aspect preserved), JPEG quality 0.46 (~10–16 KB),
  // 16x9 luma change-gating, 64 KB WebSocket backpressure drop, 0.5 FPS idle / 1 FPS active /
  // 4.5s static throttle when Proactive Video is OFF, plus instant frame on speech start or tool call.
  const stopFrameCaptureLoop = useCallback(() => {
    if (frameTimerRef.current) {
      clearInterval(frameTimerRef.current);
      frameTimerRef.current = null;
    }
    captureFrameRef.current = null;
    prevThumbRef.current = null;
    lastFrameSentAtRef.current = 0;
    encodingFrameRef.current = false;
    loggedCaptureSizeRef.current = false;
  }, []);

  const blobToBase64 = useCallback(async (blob: Blob): Promise<string> => {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }, []);

  const startFrameCaptureLoop = useCallback(() => {
    stopFrameCaptureLoop();
    if (!frameCanvasRef.current) {
      frameCanvasRef.current = document.createElement("canvas");
    }
    if (!thumbCanvasRef.current) {
      const thumb = document.createElement("canvas");
      thumb.width = 16;
      thumb.height = 9;
      thumbCanvasRef.current = thumb;
    }

    const captureOnce = (opts?: { force?: boolean }) => {
      const force = Boolean(opts?.force);
      if (isStoppedRef.current) return;
      if (sessionStatusRef.current !== "connected") return;
      if (!isScreenSharingRef.current) return;
      if (!isRealScreenShareStream(screenStreamRef.current)) return;
      if (encodingFrameRef.current) return;

      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      // Drop video immediately if WS send buffer exceeds 64 KB so audio is never blocked.
      if (shouldDropVideoFrame(ws.bufferedAmount)) return;

      const now = Date.now();
      const elapsed = now - lastFrameSentAtRef.current;
      const activeContext =
        isUserSpeakingRef.current || Boolean(activeOrbToolRef.current);
      if (!force && prevThumbRef.current) {
        if (!proactiveVideoRef.current && !activeContext && elapsed < 4500) {
          return;
        }
        if (proactiveVideoRef.current && !activeContext && elapsed < 2000) {
          return;
        }
      }

      const video = videoRef.current;
      const canvas = frameCanvasRef.current;
      const thumbCanvas = thumbCanvasRef.current;
      if (
        !video ||
        !canvas ||
        !thumbCanvas ||
        video.readyState < 2 ||
        video.videoWidth <= 0 ||
        video.videoHeight <= 0
      ) {
        return;
      }

      // Tiny 16x9 luma thumbnail for fast blank detection & change-gating.
      const thumbCtx = thumbCanvas.getContext("2d", { willReadFrequently: true });
      if (!thumbCtx) return;
      thumbCtx.drawImage(video, 0, 0, thumbCanvas.width, thumbCanvas.height);
      const thumbRgba = new Uint8ClampedArray(
        thumbCtx.getImageData(0, 0, thumbCanvas.width, thumbCanvas.height).data,
      );

      if (isFrameBlank(thumbRgba)) return;

      const nextLuma = extractLumaThumbnail(thumbRgba);
      if (!force && !hasMeaningfulLumaChange(prevThumbRef.current, nextLuma)) {
        return;
      }

      const { width, height } = computeScaledFrameSize(
        video.videoWidth,
        video.videoHeight,
        768,
        768,
      );
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      if (!loggedCaptureSizeRef.current) {
        loggedCaptureSizeRef.current = true;
        console.log("[screen-capture] optimized size", {
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
          canvasWidth: width,
          canvasHeight: height,
        });
      }

      ctx.drawImage(video, 0, 0, width, height);
      encodingFrameRef.current = true;

      canvas.toBlob(
        (blob) => {
          if (!blob) {
            encodingFrameRef.current = false;
            return;
          }
          void blobToBase64(blob)
            .then((base64) => {
              if (
                isStoppedRef.current ||
                sessionStatusRef.current !== "connected" ||
                !isScreenSharingRef.current
              ) {
                return;
              }
              const activeWs = wsRef.current;
              if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
              if (shouldDropVideoFrame(activeWs.bufferedAmount)) return;

              activeWs.send(JSON.stringify({ type: "video", data: base64 }));
              prevThumbRef.current = nextLuma;
              lastFrameSentAtRef.current = Date.now();
              const kb = blob.size / 1024;
              lastFrameKbRef.current = kb;
              setLastFrameKb(kb);
            })
            .catch(() => undefined)
            .finally(() => {
              encodingFrameRef.current = false;
            });
        },
        "image/jpeg",
        0.46,
      );
    };

    captureFrameRef.current = captureOnce;
    frameTimerRef.current = setInterval(() => captureOnce(), 1000);
  }, [blobToBase64, stopFrameCaptureLoop]);

  const stopScreenShare = useCallback(() => {
    stopFrameCaptureLoop();
    if (screenStreamRef.current) {
      for (const track of screenStreamRef.current.getTracks()) {
        track.onended = null;
        track.onmute = null;
        track.onunmute = null;
        track.stop();
      }
      screenStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    isScreenSharingRef.current = false;
    setIsScreenSharing(false);
    setLastFrameKb(null);
    sendWsPayload({ type: "screen_state", active: false });
  }, [sendWsPayload, stopFrameCaptureLoop]);

  const handleToggleScreenShare = useCallback(async () => {
    if (isScreenSharing) {
      stopScreenShare();
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getDisplayMedia !== "function"
    ) {
      setStatusError(
        "Screen sharing is not available in this browser or context. Open the app over HTTPS in a desktop browser (Chrome, Arc, Safari, or Edge).",
      );
      return;
    }

    try {
      setStatusError(null);
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });

      const [videoTrack] = stream.getVideoTracks();
      if (!videoTrack) {
        setStatusError("No video track was returned from the selected screen.");
        return;
      }

      videoTrack.onended = () => stopScreenShare();
      videoTrack.onmute = () => {
        sendWsPayload({ type: "screen_state", active: false });
      };
      videoTrack.onunmute = () => {
        if (isRealScreenShareStream(stream)) {
          sendWsPayload({ type: "screen_state", active: true });
          if (sessionStatusRef.current === "connected") {
            startFrameCaptureLoop();
          }
        }
      };

      screenStreamRef.current = stream;
      const alive = hasLiveVideoTrack(stream);
      isScreenSharingRef.current = alive;
      setIsScreenSharing(alive);

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => undefined);
      }

      const readyForFrames = isRealScreenShareStream(stream);
      sendWsPayload({ type: "screen_state", active: readyForFrames });
      if (alive && sessionStatusRef.current === "connected") {
        startFrameCaptureLoop();
      }
    } catch (err) {
      setStatusError(classifyScreenShareError(err));
    }
  }, [isScreenSharing, sendWsPayload, startFrameCaptureLoop, stopScreenShare]);

  const stopLiveSession = useCallback(
    async (options?: { keepAudioContext?: boolean }) => {
      stopFrameCaptureLoop();
      if (transcriptFlushTimerRef.current) {
        clearTimeout(transcriptFlushTimerRef.current);
        transcriptFlushTimerRef.current = null;
      }
      pendingTranscriptFlushRef.current = {};
      captureActiveRef.current = false;
      activeAssistantIdRef.current = null;
      activeAssistantTextRef.current = "";
      activeUserIdRef.current = null;
      accumulatedUserTextRef.current = "";
      activeOrbToolRef.current = null;
      if (userSilenceTimerRef.current) {
        clearTimeout(userSilenceTimerRef.current);
        userSilenceTimerRef.current = null;
      }
      seenToolCallIdsRef.current.clear();
      audioEngineRef.current?.interruptPlayback();
      setInteractionStatus("IDLE");
      setLastFrameKb(null);

      if (wsRef.current) {
        const ws = wsRef.current;
        wsRef.current = null;
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "stop" }));
          }
          ws.close();
        } catch {
          // Ignore teardown errors.
        }
      }
      if (!isStoppedRef.current) {
        sessionStatusRef.current = "idle";
        setSessionStatus("idle");
      }
      if (options?.keepAudioContext) {
        audioEngineRef.current?.stopCapture({ keepContext: true });
      } else {
        await audioEngineRef.current?.stopCaptureAndWait();
      }
    },
    [stopFrameCaptureLoop],
  );

  const beginMicCapture = useCallback(() => {
    if (captureActiveRef.current || isStoppedRef.current) return;
    captureActiveRef.current = true;
    latencyTrackerRef.current.reset();
    setRttMs(null);
    audioEngineRef.current
      ?.startCapture({
        onPcmBase64: (base64) => {
          if (!isStoppedRef.current) {
            sendWsPayload({ type: "audio", data: base64 });
          }
        },
        onSpeechStart: () => {
          isUserSpeakingRef.current = true;
          latencyTrackerRef.current.clearPending();
          // Send 1 fresh screen frame immediately as user starts speaking.
          captureFrameRef.current?.({ force: true });
        },
        onSpeechEnd: (endOfSpeechMs) => {
          isUserSpeakingRef.current = false;
          latencyTrackerRef.current.markEndOfSpeech(endOfSpeechMs);
        },
      })
      .catch((err) => {
        captureActiveRef.current = false;
        console.error("[Audio] beginMicCapture failed:", err);
        // Non-fatal: keep live session connected so text-only + screen-share always works.
        setStatusError(
          err instanceof Error
            ? `Microphone unavailable (text mode still works): ${err.message}`
            : "Microphone permission denied (text mode still works).",
        );
      });
  }, [sendWsPayload]);

  const startLiveSession = useCallback(
    async (overrides?: {
      proactiveVideo?: boolean;
      thinkingLevel?: ThinkingPreset;
      voiceName?: SkydiveVoiceName;
      languageCode?: LanguagePreference;
      startMuted?: boolean;
    }) => {
      if (isStoppedRef.current) return;
      startSessionSeqRef.current += 1;
      stopLiveSession({ keepAudioContext: true });
      setStatusError(null);
      sessionStatusRef.current = "connecting";
      setSessionStatus("connecting");

      if (overrides?.startMuted) {
        isMicMutedRef.current = true;
        setIsMicMuted(true);
        audioEngineRef.current?.setMuted(true);
      }

      // Reset playback queue cleanly and resume AudioContexts synchronously on user gesture.
      audioEngineRef.current?.resetPlaybackQueue();
      audioEngineRef.current?.ensureOutputContext();
      if (!overrides?.startMuted && !isMicMutedRef.current) {
        audioEngineRef.current?.ensureInputContext();
      }

      const useProactive = overrides?.proactiveVideo ?? proactiveVideoRef.current;
      const useThinking = overrides?.thinkingLevel ?? thinkingLevelRef.current;
      const useVoice = overrides?.voiceName ?? voiceNameRef.current;
      const useLanguage = overrides?.languageCode ?? languagePrefRef.current;
      const activeProfile = activeProfileRef.current;
      const fullControlAllowed = canProfileUseFullControl(activeProfile, ownerOnlyLockRef.current);

      // Direct, zero-hang startup: open /ws/live immediately using server .env GEMINI_API_KEY
      // (optional Keychain override is kept dormant behind Health & Setup / Onboarding).
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/live`);
      wsRef.current = ws;

      const sendStartPayload = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(
          JSON.stringify({
            type: "start",
            config: {
              mode: fullControlAllowed ? controlModeRef.current : "guide",
              screenSharing: isRealScreenShareStream(screenStreamRef.current),
              proactiveVideo: useProactive,
              thinkingLevel: useThinking,
              languageCode: useLanguage === "auto" ? undefined : useLanguage,
              voiceName: useVoice,
              ...(activeProfile
                ? {
                    activeSpeaker: {
                      name: activeProfile.name,
                      preferredAddress: activeProfile.preferredAddress,
                      altAddress: activeProfile.altAddress,
                      role: activeProfile.role,
                      allowFullControl: fullControlAllowed,
                      greetingStyle: activeProfile.greetingStyle,
                    },
                  }
                : {}),
            },
          }),
        );
      };

      // Attach handlers synchronously right after constructing WebSocket so onopen can never be missed.
      ws.onopen = sendStartPayload;

      ws.onmessage = (event) => {
        // Ignore any events from a stale/replaced WebSocket instance.
        if (wsRef.current !== ws) return;

        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(String(event.data)) as ServerWsMessage;
        } catch {
          return;
        }

        if (msg.type === "status") {
          if (msg.status === "connected") {
            setSessionStatus("connected");
            setStatusError(null);
            // Only start mic capture if not muted so text-only auto-start never prompts for mic.
            if (!isMicMutedRef.current) {
              beginMicCapture();
            }

            // Flush any typed commands queued while connecting (splice clears immediately to prevent double-send).
            if (pendingTextQueueRef.current.length > 0) {
              const queued = pendingTextQueueRef.current.splice(0);
              for (const item of queued) {
                latencyTrackerRef.current.markTextPromptSent(performance.now());
                ws.send(JSON.stringify({ type: "text", text: item }));
              }
            }

            if (isRealScreenShareStream(screenStreamRef.current)) {
              startFrameCaptureLoop();
            }
          } else if (msg.status === "connecting") {
            setSessionStatus("connecting");
          } else if (msg.status === "error") {
            setSessionStatus("error");
            setStatusError(msg.message ?? "Gemini Live connection failed.");
            captureActiveRef.current = false;
            audioEngineRef.current?.stopCapture();
            stopFrameCaptureLoop();
          } else if (msg.status === "closed") {
            captureActiveRef.current = false;
            audioEngineRef.current?.stopCapture();
            stopFrameCaptureLoop();
            setInteractionStatus("IDLE");
            if (msg.message) {
              setStatusError(msg.message);
            }
            if (!isStoppedRef.current) {
              setSessionStatus("idle");
            }
          }
          return;
        }

        if (msg.type === "audio" && msg.data && !isStoppedRef.current) {
          const measuredRtt = latencyTrackerRef.current.recordFirstResponse(performance.now());
          if (measuredRtt !== null) {
            setRttMs(measuredRtt);
            console.log(
              `[Perf] turnRtt=${measuredRtt}ms frameKB=${(lastFrameKbRef.current ?? 0).toFixed(1)} wsBuffered=${ws.bufferedAmount}`,
            );
          }
          audioEngineRef.current?.playPcm24k(msg.data);
          return;
        }

        if (msg.type === "interrupted") {
          flushPendingTranscripts();
          audioEngineRef.current?.interruptPlayback();
          latencyTrackerRef.current.clearPending();
          activeAssistantIdRef.current = null;
          activeAssistantTextRef.current = "";
          accumulatedUserTextRef.current = "";
          triggerEngineRef.current?.resetPhraseTurn();
          return;
        }

        if (msg.type === "turn_complete") {
          flushPendingTranscripts();
          latencyTrackerRef.current.clearPending();
          activeAssistantIdRef.current = null;
          activeAssistantTextRef.current = "";
          activeUserIdRef.current = null;
          accumulatedUserTextRef.current = "";
          triggerEngineRef.current?.resetPhraseTurn();
          return;
        }

        if (msg.type === "interaction_status" && msg.status) {
          setInteractionStatus(msg.status === "IN_PROGRESS" ? "IN_PROGRESS" : "IDLE");
          if (msg.status === "IDLE") {
            activeAssistantIdRef.current = null;
          }
          return;
        }

        if (msg.type === "transcript" && msg.text && msg.role) {
          const rawChunk = msg.text;
          const trimmed = rawChunk.trim();
          if (!trimmed) return;
          const role = msg.role;
          const now = Date.now();

          if (role === "assistant") {
            const measuredRtt = latencyTrackerRef.current.recordFirstResponse(performance.now());
            if (measuredRtt !== null) {
              setRttMs(measuredRtt);
              console.log(
                `[Perf] turnRtt=${measuredRtt}ms frameKB=${(lastFrameKbRef.current ?? 0).toFixed(1)} wsBuffered=${ws.bufferedAmount}`,
              );
            }
            activeUserIdRef.current = null;
            let currentId = activeAssistantIdRef.current;
            if (!currentId) {
              currentId = `tr_a_${now}_${Math.random().toString(36).slice(2, 6)}`;
              activeAssistantIdRef.current = currentId;
              activeAssistantTextRef.current = "";
            }
            const prevA = activeAssistantTextRef.current;
            const spacer =
              !prevA || prevA.endsWith(" ") || rawChunk.startsWith(" ") || /^[,.;!?]/.test(trimmed)
                ? ""
                : " ";
            const fullAssistantText = `${prevA}${spacer}${trimmed}`.trim();
            activeAssistantTextRef.current = fullAssistantText;
            pendingTranscriptFlushRef.current.assistant = {
              id: currentId,
              text: fullAssistantText,
              timestamp: now,
            };
            scheduleTranscriptFlush();
          } else {
            // Accumulate user turn text synchronously (outside batched setState) so partial
            // streaming chunks form the full phrase immediately without React render lag.
            const prevAcc = accumulatedUserTextRef.current;
            const accSpacer =
              !prevAcc || prevAcc.endsWith(" ") || rawChunk.startsWith(" ") || /^[,.;!?]/.test(trimmed)
                ? ""
                : " ";
            const fullTurnText = `${prevAcc}${accSpacer}${trimmed}`.trim();
            accumulatedUserTextRef.current = fullTurnText;

            const detected = detectLanguageTag(fullTurnText);
            if (detected) setDetectedLangTag(detected);

            // Voice approval: immediately approve/deny pending sensitive action without waiting for Gemini.
            if (pendingSensitiveRef.current) {
              const decision = detectVoiceApproval(fullTurnText);
              if (decision === "approve") {
                handleApproveRef.current();
                accumulatedUserTextRef.current = "";
                activeUserIdRef.current = null;
                return;
              }
              if (decision === "deny") {
                handleDenyRef.current();
                accumulatedUserTextRef.current = "";
                activeUserIdRef.current = null;
                return;
              }
            }

            // Execute bound Mac action immediately on match without waiting for Gemini's reply.
            triggerEngineRef.current?.handlePhrase(fullTurnText);

            // Check sleep phrases while Live is active.
            const matchedSleep = matchesSleepPhrase(fullTurnText);
            if (matchedSleep) {
              void (async () => {
                await stopLiveSession();
                emitSkydiveState("hidden", undefined, undefined, { force: true });
                if (wakeEnabledRef.current) {
                  actionBridgeRef.current?.sendWakeMode("listen");
                }
              })();
              return;
            }

            // Reset turn buffer after 1.5s of user silence so the same phrase works next turn.
            if (userSilenceTimerRef.current) clearTimeout(userSilenceTimerRef.current);
            userSilenceTimerRef.current = setTimeout(() => {
              accumulatedUserTextRef.current = "";
              activeUserIdRef.current = null;
              triggerEngineRef.current?.resetPhraseTurn();
            }, 1500);

            let currentUserId = activeUserIdRef.current;
            if (!currentUserId) {
              currentUserId = `tr_u_${now}_${Math.random().toString(36).slice(2, 6)}`;
              activeUserIdRef.current = currentUserId;
            }
            pendingTranscriptFlushRef.current.user = {
              id: currentUserId,
              text: fullTurnText,
              timestamp: now,
            };
            scheduleTranscriptFlush();
          }
          return;
        }

        if (msg.type === "tool_call" && msg.id && msg.name) {
          handleIncomingToolCall(msg.id, msg.name, msg.args ?? {});
          return;
        }

        if (msg.type === "tool_call_cancelled" && msg.ids?.length) {
          actionBridgeRef.current?.cancelAllPending("cancelled_by_model");
        }
      };

      ws.onerror = () => {
        setSessionStatus("error");
        setStatusError("WebSocket connection to Gemini Live server failed.");
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
          captureActiveRef.current = false;
          audioEngineRef.current?.stopCapture();
          stopFrameCaptureLoop();
          setInteractionStatus("IDLE");
          if (!isStoppedRef.current && sessionStatusRef.current !== "error") {
            setSessionStatus("idle");
          }
        }
      };
    },
    [
      beginMicCapture,
      handleIncomingToolCall,
      sendWsPayload,
      startFrameCaptureLoop,
      stopFrameCaptureLoop,
      stopLiveSession,
    ],
  );

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      stopLiveSession();
      stopScreenShare();
      audioEngineRef.current?.dispose();
    };
  }, [stopLiveSession, stopScreenShare]);

  const handleToggleWake = () => {
    setWakeEnabled((prev) => {
      const next = !prev;
      const isLiveNow =
        sessionStatusRef.current === "connected" || sessionStatusRef.current === "connecting";
      if (!next) {
        actionBridgeRef.current?.sendWakeMode("off");
      } else if (!isLiveNow) {
        actionBridgeRef.current?.sendWakeMode("listen");
      } else {
        actionBridgeRef.current?.sendWakeMode("live");
      }
      return next;
    });
  };

  useEffect(() => {
    wakeTriggerHandlerRef.current = (_phrase, speaker) => {
      if (isStoppedRef.current) return;
      setSpeakerVerification(speaker ?? null);
      const isGuest =
        Boolean(voiceLockStatusRef.current?.enabled) && speaker?.status === "guest";
      if (isGuest) {
        controlModeRef.current = "guide";
        setControlMode("guide");
      }
      const label = isGuest ? "Guest · Guide Only" : undefined;
      const speakerLabel = isGuest
        ? "Guest"
        : accountProfileRef.current.display_name?.trim() || undefined;
      playWakeChime(audioEngineRef.current?.getOutputContext());
      emitSkydiveState("listening", label, speakerLabel, { force: true });
      isMicMutedRef.current = false;
      setIsMicMuted(false);
      audioEngineRef.current?.setMuted(false);
      actionBridgeRef.current?.sendWakeMode("live");
      void startLiveSession({ startMuted: false });
    };
  }, [emitSkydiveState, startLiveSession]);

  const handleToggleSession = () => {
    if (sessionStatus === "connected" || sessionStatus === "connecting") {
      void (async () => {
        await stopLiveSession();
        emitSkydiveState("hidden", undefined, undefined, { force: true });
        if (wakeEnabledRef.current) {
          actionBridgeRef.current?.sendWakeMode("listen");
        }
      })();
    } else {
      // Ensure playback and capture AudioContexts are created/resumed synchronously on click.
      audioEngineRef.current?.ensureOutputContext();
      audioEngineRef.current?.ensureInputContext();
      if (wakeEnabledRef.current) {
        actionBridgeRef.current?.sendWakeMode("live");
      }
      void startLiveSession();
    }
  };

  const handleToggleMicMute = () => {
    setIsMicMuted((prev) => {
      const next = !prev;
      isMicMutedRef.current = next;
      audioEngineRef.current?.setMuted(next);
      // If unmuting during an active text-only session, start mic capture seamlessly.
      if (!next && sessionStatusRef.current === "connected" && !captureActiveRef.current) {
        audioEngineRef.current?.ensureInputContext();
        beginMicCapture();
      }
      return next;
    });
  };

  const handleToggleSpeakerMute = () => {
    setIsSpeakerMuted((prev) => {
      const next = !prev;
      audioEngineRef.current?.setSpeakerMuted(next);
      return next;
    });
  };

  const handleToggleSoundTriggers = () => {
    setSoundTriggersEnabled((prev) => {
      const next = !prev;
      if (next) {
        void soundServiceRef.current?.enable();
      } else {
        soundServiceRef.current?.disable();
      }
      return next;
    });
  };

  // Continuously sync Floating Skydive Logo Orb state to overlay via mac_bridge
  // (deduplicated — only emits when state/label/speaker actually changes)
  // and mirror the same smooth state onto the center-stage hero orb.
  useEffect(() => {
    const timer = setInterval(() => {
      const speaker = accountProfileRef.current.display_name?.trim() || undefined;
      const toolName = activeOrbToolRef.current;

      if (isStoppedRef.current) {
        setOrbVisualState((prev) => (prev === "stopped" ? prev : "stopped"));
        setOrbToolLabel((prev) => (prev === null ? prev : null));
        return; // kill_switch already flashes crimson stopped state on overlay.
      }

      if (toolName) {
        const prettyTool = toolName.replace(/_/g, " ");
        setOrbVisualState((prev) => (prev === "working" ? prev : "working"));
        setOrbToolLabel((prev) => (prev === prettyTool ? prev : prettyTool));
        emitSkydiveState("working", prettyTool, speaker);
      } else if (audioEngineRef.current?.isPlayingAssistantAudio()) {
        setOrbVisualState((prev) => (prev === "speaking" ? prev : "speaking"));
        setOrbToolLabel((prev) => (prev === null ? prev : null));
        emitSkydiveState("speaking", undefined, speaker);
      } else if (sessionStatusRef.current === "connected") {
        setOrbVisualState((prev) => (prev === "listening" ? prev : "listening"));
        setOrbToolLabel((prev) => (prev === null ? prev : null));
        emitSkydiveState("listening", undefined, speaker);
      } else if (sessionStatusRef.current === "connecting") {
        setOrbVisualState((prev) => (prev === "working" ? prev : "working"));
        setOrbToolLabel((prev) => (prev === "connecting" ? prev : "connecting"));
      } else {
        setOrbVisualState((prev) => (prev === "ready" ? prev : "ready"));
        setOrbToolLabel((prev) => (prev === null ? prev : null));
        emitSkydiveState("hidden");
      }
    }, 320);
    return () => clearInterval(timer);
  }, [emitSkydiveState]);

  const handleChangeLanguage = (next: LanguagePreference) => {
    setLanguagePref(next);
    if (next !== "auto") {
      setDetectedLangTag(null);
    }
    if (sessionStatus === "connected") {
      void startLiveSession({ languageCode: next });
    }
  };

  const handleChangeControlMode = (mode: ControlMode) => {
    setControlMode(mode);
    if (sessionStatus === "connected") {
      sendWsPayload({ type: "mode_update", mode });
    }
  };

  const handleChangeBridgeMode = (mode: BridgeMode) => {
    setBridgeMode(mode);
    actionBridgeRef.current?.setMode(mode);
  };

  const handleToggleProactiveVideo = () => {
    const next = !proactiveVideo;
    setProactiveVideo(next);
    if (sessionStatus === "connected") {
      void startLiveSession({ proactiveVideo: next });
    }
  };

  const handleChangeThinkingLevel = (next: ThinkingPreset) => {
    if (next === thinkingLevel) return;
    setThinkingLevel(next);
    if (sessionStatus === "connected") {
      void startLiveSession({ thinkingLevel: next });
    }
  };

  const handleChangeVoiceName = (next: SkydiveVoiceName) => {
    if (next === voiceName) return;
    setVoiceName(next);
    voiceNameRef.current = next;
    if (sessionStatus === "connected") {
      void startLiveSession({ voiceName: next });
    }
  };

  const handleSendText = (text: string) => {
    if (isStoppedRef.current) return;
    // Start a fresh turn boundary so the next assistant reply opens one clean entry.
    activeAssistantIdRef.current = null;
    activeUserIdRef.current = null;
    accumulatedUserTextRef.current = "";
    triggerEngineRef.current?.resetPhraseTurn();

    const detected = detectLanguageTag(text);
    if (detected) setDetectedLangTag(detected);

    setTranscripts((prev) => [
      ...prev,
      {
        id: `tr_u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: "user",
        text,
        timestamp: Date.now(),
      },
    ]);

    // Check typed quick approval/deny when a sensitive gate is pending.
    if (pendingSensitiveRef.current) {
      const decision = detectVoiceApproval(text);
      if (decision === "approve") {
        handleApproveRef.current();
        return;
      }
      if (decision === "deny") {
        handleDenyRef.current();
        return;
      }
    }

    // Check custom phrase triggers against typed messages too.
    triggerEngineRef.current?.handlePhrase(text);

    if (sessionStatusRef.current === "connected" && wsRef.current?.readyState === WebSocket.OPEN) {
      latencyTrackerRef.current.markTextPromptSent(performance.now());
      sendWsPayload({ type: "text", text });
      return;
    }

    pendingTextQueueRef.current.push(text);
    if (sessionStatusRef.current !== "connecting") {
      // Auto-start live session with mic kept muted so text-only usage works immediately.
      void startLiveSession({ startMuted: true });
    }
  };

  const runTriggerAction = useCallback(
    async (action: TriggerAction, binding: TriggerBinding): Promise<void> => {
      if (action.type === "macro") {
        for (const step of action.steps) {
          await runTriggerAction(step, binding);
        }
        return;
      }

      if (action.type === "skydive_control") {
        if (action.control === "toggle_mic") {
          handleToggleMicMute();
        } else if (action.control === "clear_annotations") {
          setAnnotations([]);
          const bridge = actionBridgeRef.current;
          if (bridge && bridge.getMode() === "MAC_BRIDGE") {
            void bridge.executeTool(`trg_${Date.now()}`, "clear_annotations", {});
          }
        } else if (action.control === "kill_switch") {
          triggerKillSwitchRef.current();
        }
        return;
      }

      if (action.type === "send_prompt") {
        handleSendText(action.text);
        return;
      }

      // Trigger bindings execute through actionBridge -> mac_bridge even in Guide Only mode,
      // unless explicitly marked sensitive.
      const toolName = action.type;
      const args: Record<string, unknown> =
        action.type === "open_app"
          ? { app_name: action.app_name, reason: `Trigger: ${binding.label}` }
          : action.type === "open_url"
            ? {
                url: action.url,
                ...(action.browser ? { browser: action.browser } : {}),
                reason: `Trigger: ${binding.label}`,
              }
            : { keys: action.keys, reason: `Trigger: ${binding.label}` };

      if (binding.isSensitive) {
        const callId = `trg_gate_${Date.now()}`;
        setPendingSensitive({
          id: callId,
          tool: toolName,
          args,
          reason: `Trigger: ${binding.label}`,
          trigger: "sensitive trigger",
          createdAt: Date.now(),
        });
        return;
      }

      const bridge = actionBridgeRef.current;
      if (!bridge) return;
      const callId = `trg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      pushActionLog({
        id: callId,
        tool: toolName,
        args,
        reason: `Trigger: ${binding.label}`,
        status: "executing",
        timestamp: Date.now(),
      });
      const result = await bridge.executeTool(callId, toolName, args);
      updateActionLog(callId, {
        status:
          result.status === "executed_simulated"
            ? "executed_simulated"
            : result.error
              ? "error"
              : "executed",
        latencyMs: result.latencyMs,
        error: result.error,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pushActionLog, updateActionLog],
  );

  useEffect(() => {
    triggerActionRunnerRef.current = runTriggerAction;
  }, [runTriggerAction]);

  // Interactive Simulator preview helpers wired through the exact tool pipeline.
  const handlePreviewSimulator = () => {
    if (isStopped) {
      setIsStopped(false);
      setSessionStatus("idle");
    }
    const seq = (isLocalPreviewSeqRef.current += 1);
    const idBase = `local_sim_${Date.now()}_${seq}`;

    handleIncomingToolCall(`${idBase}_ring`, "annotate", {
      x: 205,
      y: 235,
      shape: "circle",
      label: "Open Launch Deck folder",
      duration_ms: 8500,
    });

    handleIncomingToolCall(`${idBase}_arrow`, "annotate", {
      x: 615,
      y: 235,
      shape: "arrow",
      label: "Start local macOS bridge",
      duration_ms: 8500,
    });

    if (controlMode === "act") {
      setTimeout(() => {
        handleIncomingToolCall(`${idBase}_click`, "click", {
          x: 205,
          y: 235,
          button: "double",
          reason: "Open Launch Deck",
        });
      }, 450);
    }
  };

  const handlePreviewSensitiveGate = () => {
    if (isStopped) {
      setIsStopped(false);
      setSessionStatus("idle");
    }
    if (controlModeRef.current === "guide") {
      controlModeRef.current = "act";
      setControlMode("act");
    }
    const seq = (isLocalPreviewSeqRef.current += 1);
    handleIncomingToolCall(`local_sim_gate_${Date.now()}_${seq}`, "type_text", {
      text: "sudo rm -rf ~/Downloads/temp_build",
      press_enter: true,
      reason: "Delete temporary build folder in Terminal",
      is_sensitive: true,
    });
  };

  const activeSpeakerName =
    accountProfile.display_name ||
    activeProfileRef.current?.preferredAddress ||
    activeProfileRef.current?.name ||
    "";

  const accountInitials = (accountProfile.display_name || "S")
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase())
    .join("");

  const handleRunRoutineDirect = (routine: SkydiveRoutine) => {
    setActiveView("stage");
    const callId = `rt_run_${Date.now()}`;
    handleIncomingToolCall(callId, "run_routine", { name: routine.name });
  };

  const handleSaveOnboardingProfile = async (next: {
    displayName: string;
    accentColor: string;
    languagePref: LanguagePreference;
  }) => {
    const updated: SkydiveUserProfile = {
      ...accountProfile,
      display_name: next.displayName,
      avatar_color: next.accentColor,
      language_pref: next.languagePref,
      onboarding_completed: true,
    };
    setAccountProfile(updated);
    setLanguagePref(next.languagePref);
    await upsertSkydiveProfile({
      id: updated.id,
      display_name: updated.display_name,
      avatar_color: updated.avatar_color,
      language_pref: updated.language_pref,
      routines,
    });
  };

  const stageStatusText = (() => {
    if (isStopped || orbVisualState === "stopped") return "Stopped";
    if (sessionStatus === "connecting" || orbToolLabel === "connecting") return "Connecting…";
    if (orbVisualState === "working" && orbToolLabel) {
      const pretty = orbToolLabel.charAt(0).toUpperCase() + orbToolLabel.slice(1);
      return `${pretty}…`;
    }
    if (interactionStatus === "IN_PROGRESS" && sessionStatus === "connected") return "Thinking…";
    if (orbVisualState === "speaking") return "Speaking…";
    if (orbVisualState === "listening" || sessionStatus === "connected") {
      return activeSpeakerName ? `Listening, ${activeSpeakerName}…` : "Listening…";
    }
    if (orbVisualState === "sleeping") return "Standing by";
    return activeSpeakerName ? `Ready, ${activeSpeakerName}` : "Ready";
  })();

  const recentTranscripts = transcripts.slice(-2);
  const showFloatingPeek = isScreenSharing && peekPreview;
  const isElectronApp =
    typeof navigator !== "undefined" && /Electron/i.test(navigator.userAgent);

  return (
    <div className="relative flex h-screen w-full flex-col overflow-hidden bg-[#06080f] text-[#f5f7fb]">
      {/* Subtle state-reactive macOS ambient cyan/cobalt radial aura */}
      <div className="skydive-ambient-glow" data-orb-state={orbVisualState} aria-hidden="true" />

      {/* Minimal macOS Vibrancy Top Bar (draggable empty area in Electron, clears traffic lights) */}
      <header
        className={`skydive-header skydive-titlebar-drag relative z-20 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-white/[0.07] bg-[#0a0e18]/55 pr-5 backdrop-blur-[28px] saturate-[160%] ${
          isElectronApp ? "pl-[78px]" : "pl-5"
        }`}
      >
        {/* Brand */}
        <div className="flex items-center gap-2.5 shrink-0">
          <img
            src="/skydive-logo.png"
            alt="Skydive"
            className="h-7 w-7 rounded-full object-cover shadow-[0_0_16px_rgba(34,211,238,0.35)]"
          />
          <span className="text-[15px] font-semibold tracking-[-0.02em] text-white whitespace-nowrap">
            Skydive
          </span>
        </div>

        {/* Quiet Right Status Zone: Language + Bridge Status */}
        <div className="skydive-titlebar-no-drag flex items-center gap-2.5 shrink-0">
          <label
            data-testid="language-pill"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.035] px-3 text-[11px] font-medium text-slate-200 backdrop-blur-md transition-colors hover:bg-white/[0.07] whitespace-nowrap shrink-0"
          >
            <Globe className="h-3.5 w-3.5 text-cyan-300/90" />
            <span className="font-mono tabular-nums">
              {formatLanguagePillLabel(languagePref, detectedLangTag)}
            </span>
            <select
              aria-label="Language preference"
              value={languagePref}
              onChange={(e) => handleChangeLanguage(e.target.value as LanguagePreference)}
              className="w-3.5 bg-transparent text-[11px] text-slate-400 focus:outline-none cursor-pointer"
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-[#0d121d] text-slate-100">
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          {bridgeStatus === "connected" ? (
            <div
              data-testid="bridge-status"
              className="inline-flex h-8 items-center gap-2 rounded-full border border-emerald-400/25 bg-emerald-500/12 px-3 text-[11px] font-medium text-emerald-200 whitespace-nowrap shrink-0 backdrop-blur-md"
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full shrink-0 bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
              />
              <span>{getBridgeStatusLabel(bridgeStatus)}</span>
            </div>
          ) : bridgeStatus === "connecting" ? (
            <div
              data-testid="bridge-status"
              className="inline-flex h-8 items-center gap-2 rounded-full border border-cyan-400/25 bg-cyan-500/10 px-3 text-[11px] font-medium text-cyan-200 whitespace-nowrap shrink-0 backdrop-blur-md"
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full shrink-0 bg-cyan-400 animate-pulse"
              />
              <span>Connecting…</span>
            </div>
          ) : (
            <button
              type="button"
              data-testid="bridge-status"
              onClick={() => {
                setBridgeMode("MAC_BRIDGE");
                actionBridgeRef.current?.setMode("MAC_BRIDGE");
                actionBridgeRef.current?.reconnect();
              }}
              title="Run ./start_skydive.sh in Terminal to start Mac Bridge and enable Wake Word"
              className="inline-flex h-8 items-center gap-2 rounded-full border border-amber-400/35 bg-amber-500/12 px-3 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-500/22 whitespace-nowrap shrink-0 backdrop-blur-md cursor-pointer"
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full shrink-0 bg-amber-400"
              />
              <span>Bridge Offline · Retry</span>
              <RefreshCw className="h-3 w-3 opacity-85" />
            </button>
          )}

          {/* Subtle Owner / Guest · Guide Only lock pill next to user profile pill */}
          {voiceLockStatus?.enabled && (
            <button
              type="button"
              data-testid="topbar-lock-pill"
              onClick={() => setActiveView("health")}
              className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium whitespace-nowrap shrink-0 backdrop-blur-md cursor-pointer ${
                speakerVerification?.status === "guest"
                  ? "border-amber-400/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/22"
                  : "border-emerald-400/25 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/18"
              }`}
              title="Open Owner Lock settings"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>
                {speakerVerification?.status === "guest" ? "Guest · Guide Only" : "Owner"}
              </span>
            </button>
          )}

          {/* Top-Right Liquid Glass Account Pill + Popover */}
          <div className="relative">
            <button
              type="button"
              data-testid="account-pill"
              onClick={() => setAccountMenuOpen((prev) => !prev)}
              className="liquid-pill inline-flex h-8 items-center gap-2 rounded-full pl-1 pr-3 text-[11px] font-medium text-white cursor-pointer"
            >
              <span
                className="flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold text-slate-950"
                style={{ backgroundColor: accountProfile.avatar_color || "#38bdf8" }}
              >
                {accountInitials}
              </span>
              <span className="max-w-[100px] truncate">{accountProfile.display_name}</span>
            </button>

            {accountMenuOpen && (
              <>
                <button
                  type="button"
                  aria-label="Close account menu"
                  onClick={() => setAccountMenuOpen(false)}
                  className="fixed inset-0 z-30 cursor-default"
                />
                <div className="liquid-glass skydive-float-in absolute right-0 top-10 z-40 w-64 rounded-2xl p-3 text-xs">
                  <div className="border-b border-white/[0.08] pb-2.5">
                    <p className="font-semibold text-white">{accountProfile.display_name}</p>
                    <p className="truncate text-[11px] text-slate-400">{accountProfile.email}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <span className="rounded-full border border-white/[0.1] bg-white/[0.06] px-2 py-0.5 text-[10px] text-cyan-200">
                        {authMode.badgeLabel}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] ${
                          keyStatus?.configured
                            ? "bg-emerald-500/15 text-emerald-200"
                            : "bg-white/[0.06] text-slate-300"
                        }`}
                      >
                        {keyStatus?.configured ? "Keychain Ready" : serverEnvConfigured ? ".env Key" : "No Key"}
                      </span>
                    </div>
                  </div>
                  <div className="mt-2 space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setActiveView("health");
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-slate-200 hover:bg-white/[0.08] cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <ShieldAlert className="h-3.5 w-3.5 text-cyan-300" />
                        Owner Lock
                      </span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold uppercase ${
                          voiceLockStatus?.enabled
                            ? "bg-emerald-500/20 text-emerald-200"
                            : "bg-white/[0.08] text-slate-400"
                        }`}
                      >
                        {voiceLockStatus?.enabled ? "ON" : voiceLockStatus?.enrolled ? "OFF" : "Setup"}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setOnboardingOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-slate-200 hover:bg-white/[0.08] cursor-pointer"
                    >
                      <Settings className="h-3.5 w-3.5 text-slate-400" />
                      Setup &amp; Keychain
                    </button>
                    {authMode.isLocalDev || !authSignedIn ? (
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          setAuthModalOpen(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-cyan-200 hover:bg-white/[0.08] cursor-pointer"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        {authMode.isLocalDev ? "Cloud Sync Status" : "Sign In"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          void signOutAccount();
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-rose-200 hover:bg-rose-500/12 cursor-pointer"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        Sign Out
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Double-Esc Kill Switch Banner */}
      {isStopped && (
        <div
          role="alert"
          data-testid="stopped-banner"
          className="relative z-20 flex shrink-0 items-center justify-between gap-4 border-b border-rose-400/25 bg-rose-950/65 px-5 py-2.5 text-sm text-rose-50 backdrop-blur-[24px]"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertOctagon className="h-4 w-4 shrink-0 text-rose-300" />
            <span className="font-semibold tracking-wide">STOPPED</span>
            <span className="hidden truncate text-xs text-rose-200/90 sm:inline">
              Pending actions halted via double Escape.
            </span>
          </div>
          <button
            type="button"
            onClick={handleResumeAfterStop}
            className="inline-flex h-8 items-center rounded-full bg-rose-100 px-3.5 text-xs font-semibold text-rose-950 transition-colors hover:bg-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Resume
          </button>
        </div>
      )}

      {/* Liquid Glass Workspace Body: Collapsible Left Rail + Main Stage */}
      <div className="relative z-10 flex min-h-0 flex-1 overflow-hidden">
        {/* Collapsible Left Glass Rail */}
        <nav
          aria-label="Skydive workspace navigation"
          className={`liquid-rail hidden shrink-0 flex-col justify-between py-3 transition-all duration-300 mac-spring md:flex ${
            railCollapsed ? "w-[60px] px-2" : "w-[216px] px-3"
          }`}
        >
          <div className="space-y-1">
            {(
              [
                { id: "stage", label: "Live Stage", icon: Radio },
                { id: "routines", label: "Routines", icon: Layers },
                { id: "activity", label: "Activity & Memory", icon: Activity },
                { id: "health", label: "Health & Setup", icon: HeartPulse },
                { id: "share", label: "Share Skydive", icon: Share2 },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const isActive = item.id === "activity" ? sidebarOpen : activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={railCollapsed ? item.label : undefined}
                  onClick={() => {
                    if (item.id === "activity") {
                      setSidebarOpen((prev) => !prev);
                    } else {
                      setActiveView(item.id);
                    }
                  }}
                  className={`flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-[12.5px] font-medium transition-all duration-200 cursor-pointer ${
                    railCollapsed ? "justify-center px-0" : ""
                  } ${
                    isActive
                      ? "bg-white/[0.12] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]"
                      : "text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${isActive ? "text-cyan-300" : ""}`} />
                  {!railCollapsed && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setRailCollapsed((prev) => !prev)}
            aria-label={railCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={`flex h-8 w-full items-center gap-2 rounded-xl px-2.5 text-[11px] font-medium text-slate-400 hover:bg-white/[0.06] hover:text-slate-200 cursor-pointer ${
              railCollapsed ? "justify-center px-0" : ""
            }`}
          >
            {railCollapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <>
                <ChevronLeft className="h-4 w-4" />
                <span>Collapse</span>
              </>
            )}
          </button>
        </nav>

        {/* Main Workspace Content */}
        <main className="relative flex min-h-0 flex-1 flex-col items-center justify-between overflow-hidden px-4 pb-4 pt-3 sm:px-8 sm:pb-5">
          {/* Compact Inline Error Feedback */}
          {(statusError || (bridgeMode === "MAC_BRIDGE" && bridgeError)) && (
            <div
              role="status"
              className="mac-glass skydive-float-in z-20 flex w-full max-w-xl items-center justify-between gap-3 rounded-2xl border-amber-400/25 bg-amber-950/45 px-4 py-2 text-xs text-amber-100"
            >
              <span className="leading-relaxed">{statusError ?? bridgeError}</span>
              <button
                type="button"
                onClick={() => {
                  setStatusError(null);
                  setBridgeError(null);
                }}
                aria-label="Dismiss message"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-amber-200/80 hover:bg-white/[0.08] hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {activeView === "routines" ? (
            <div className="w-full flex-1 overflow-y-auto">
              <RoutinesPanel
                routines={routines}
                onRunRoutine={handleRunRoutineDirect}
                onAddRoutine={(rt) => {
                  const next = [...routines, rt];
                  setRoutines(next);
                  void upsertSkydiveProfile({
                    id: accountProfile.id,
                    display_name: accountProfile.display_name,
                    avatar_color: accountProfile.avatar_color,
                    language_pref: accountProfile.language_pref,
                    routines: next,
                  });
                }}
                onDeleteRoutine={(id) => {
                  const next = routines.filter((r) => r.id !== id);
                  setRoutines(next);
                  void upsertSkydiveProfile({
                    id: accountProfile.id,
                    display_name: accountProfile.display_name,
                    avatar_color: accountProfile.avatar_color,
                    language_pref: accountProfile.language_pref,
                    routines: next,
                  });
                }}
              />
            </div>
          ) : activeView === "health" ? (
            <div className="w-full flex-1 overflow-y-auto">
              <HealthSetupPanel
                macBridgeConnected={bridgeMode === "MAC_BRIDGE" && bridgeStatus === "connected"}
                rttMs={rttMs}
                lastFrameKb={lastFrameKb}
                permissions={macPermissions}
                keyStatus={keyStatus}
                voiceLockStatus={voiceLockStatus}
                speakerStatus={speakerVerification?.status ?? null}
                serverEnvConfigured={serverEnvConfigured}
                onRefreshHealth={() => void refreshBridgeHealth()}
                onOpenPermissionSettings={(pane) => {
                  void actionBridgeRef.current?.openPermissionSettings(pane);
                }}
                onOpenOnboarding={() => setOnboardingOpen(true)}
                onDeleteKey={() => {
                  void actionBridgeRef.current?.vaultDeleteKey(accountProfile.id).then(() => {
                    void refreshBridgeHealth();
                  });
                }}
                onEnrollVoice={async (samples) => {
                  const bridge = actionBridgeRef.current;
                  if (!bridge) throw new Error("Mac Bridge is not connected.");
                  const next = await bridge.voiceLockEnroll(samples);
                  setVoiceLockStatus(next);
                  setSpeakerVerification(null);
                }}
                onToggleVoiceLock={async (enabled) => {
                  const next = await actionBridgeRef.current?.voiceLockToggle(enabled);
                  if (next) setVoiceLockStatus(next);
                  if (!enabled) setSpeakerVerification(null);
                }}
                onSetVoiceLockThreshold={async (threshold) => {
                  setVoiceLockStatus((prev) => (prev ? { ...prev, threshold } : prev));
                  const next = await actionBridgeRef.current?.voiceLockSetThreshold(threshold);
                  if (next) setVoiceLockStatus(next);
                }}
                onClearVoiceLock={async () => {
                  const next = await actionBridgeRef.current?.voiceLockClear();
                  if (next) setVoiceLockStatus(next);
                  setSpeakerVerification(null);
                }}
              />
            </div>
          ) : activeView === "share" ? (
            <div className="w-full flex-1 overflow-y-auto">
              <ShareSkydivePanel routines={routines} />
            </div>
          ) : (
            /* Center Stage: Hero Orb, Greeting, Quick Actions & Transcript always visible.
               Screen-share <video> stays hidden off-screen by default to prevent hall-of-mirrors,
               and only moves into a small floating rounded Peek card when explicitly requested. */
            <div
              ref={stageContainerRef}
              className="relative flex min-h-0 w-full flex-1 flex-col items-center justify-center overflow-hidden"
            >
              <div className="flex flex-col items-center justify-center px-4 text-center">
                {/* Large Circular Skydive Hero Orb */}
                <div
                  className="hero-orb relative mb-6 flex h-28 w-28 items-center justify-center"
                  data-state={orbVisualState}
                >
                  <div className="hero-orb-bloom" aria-hidden="true" />
                  <div className="hero-orb-wave" aria-hidden="true" />
                  <div className="hero-orb-wave delay" aria-hidden="true" />
                  <div className="hero-orb-ring" aria-hidden="true" />
                  <img
                    src="/skydive-logo.png"
                    alt="Skydive"
                    className={`relative z-10 h-28 w-28 rounded-full object-cover shadow-[0_18px_50px_rgba(0,0,0,0.65)] transition-all duration-500 mac-spring ${
                      orbVisualState === "sleeping"
                        ? "opacity-65 scale-[0.94]"
                        : "opacity-100 scale-100"
                    }`}
                  />
                </div>

                {/* Single Crisp Status Greeting */}
                <h1
                  data-testid="stage-status"
                  className="text-[24px] font-medium tracking-[-0.025em] text-white/95 transition-all duration-300 sm:text-[26px]"
                >
                  {stageStatusText}
                </h1>

                {/* Owner Lock Guest · Guide Only Shield Pill */}
                {Boolean(voiceLockStatus?.enabled) && speakerVerification?.status === "guest" && (
                  <div
                    data-testid="guest-shield-pill"
                    className="mt-2.5 inline-flex items-center gap-2 rounded-full border border-amber-400/40 bg-amber-500/15 px-3.5 py-1 text-[11px] font-medium text-amber-100 backdrop-blur-md"
                  >
                    <ShieldAlert className="h-3.5 w-3.5 text-amber-300" />
                    <span>Guest · Guide Only</span>
                    <button
                      type="button"
                      onClick={() => setSpeakerVerification(null)}
                      className="font-semibold text-amber-300 hover:text-amber-100 cursor-pointer"
                    >
                      Unlock
                    </button>
                  </div>
                )}

                {/* Compact Mirror-Loop Shield Pill (shown whenever screen sharing is active) */}
                {isScreenSharing && (
                  <div
                    data-testid="mirror-loop-shield"
                    className="liquid-pill mt-3 inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-[11px] text-slate-200"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]" aria-hidden="true" />
                    <span>
                      {peekPreview
                        ? "Screen sharing · Peeking"
                        : "Screen sharing · Preview hidden"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPeekPreview((prev) => !prev)}
                      className="inline-flex items-center gap-1 font-semibold text-cyan-300 transition-colors hover:text-cyan-200 cursor-pointer"
                    >
                      <Eye className="h-3 w-3" />
                      {peekPreview ? "Hide" : "Peek"}
                    </button>
                  </div>
                )}

                {/* 4 Compact Frosted Quick-Action Pills */}
                <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5 opacity-80 transition-opacity hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => handleSendText("Circle WhatsApp in the Dock")}
                    className="liquid-pill inline-flex h-7 items-center gap-1 rounded-full px-3 text-[11px] font-medium text-slate-200 cursor-pointer"
                  >
                    <CircleDot className="h-3 w-3 text-cyan-300" />
                    Circle WhatsApp
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleSendText("Draft a quick hello email in Chrome to ask if they are free tomorrow")
                    }
                    className="liquid-pill inline-flex h-7 items-center gap-1 rounded-full px-3 text-[11px] font-medium text-slate-200 cursor-pointer"
                  >
                    <Mail className="h-3 w-3 text-sky-300" />
                    Draft Gmail
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendText("Circle the battery icon and tell me my battery status")}
                    className="liquid-pill inline-flex h-7 items-center gap-1 rounded-full px-3 text-[11px] font-medium text-slate-200 cursor-pointer"
                  >
                    <BatteryCharging className="h-3 w-3 text-emerald-300" />
                    Battery status
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (routines.length > 0) handleRunRoutineDirect(routines[0]);
                      else setActiveView("routines");
                    }}
                    className="liquid-pill inline-flex h-7 items-center gap-1 rounded-full px-3 text-[11px] font-medium text-slate-200 cursor-pointer"
                  >
                    <Play className="h-2.5 w-2.5 text-indigo-300" />
                    Run Routine
                  </button>
                </div>

                {/* Softly Floating Live Transcript Snippet */}
                {recentTranscripts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(true)}
                    title="Open full transcript & Activity"
                    className="mt-6 max-w-xl space-y-1.5 text-center cursor-pointer transition-opacity hover:opacity-100"
                  >
                    {recentTranscripts.map((entry, idx) => (
                      <p
                        key={entry.id}
                        className={`skydive-float-in text-[15px] leading-relaxed tracking-[-0.01em] ${
                          idx === recentTranscripts.length - 1
                            ? entry.role === "assistant"
                              ? "text-white/90"
                              : "text-cyan-200/85"
                            : "text-[13px] text-slate-400/75"
                        }`}
                      >
                        {entry.text}
                      </p>
                    ))}
                  </button>
                )}
              </div>

              {/* Single mounted <video> node: hidden off-screen by default, or inside a small
                  floating rounded Peek card in the bottom-right corner when user clicks Peek. */}
              <div
                className={
                  showFloatingPeek
                    ? "liquid-glass skydive-float-in fixed bottom-20 right-5 z-30 w-[264px] overflow-hidden rounded-2xl p-1.5 sm:w-[304px]"
                    : "pointer-events-none fixed -left-[9999px] top-0 h-px w-px overflow-hidden opacity-0"
                }
              >
                <div className={showFloatingPeek ? "relative aspect-video w-full overflow-hidden rounded-xl bg-black/70" : "relative h-px w-px"}>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    onLoadedMetadata={measureStage}
                    className={
                      showFloatingPeek
                        ? "h-full w-full object-contain"
                        : "h-px w-px opacity-0"
                    }
                  />
                  {showFloatingPeek && (
                    <>
                      <SkydiveOverlay
                        rect={{ x: 0, y: 0, width: 292, height: 164 }}
                        annotations={annotations}
                        cursorEvents={cursorEvents}
                      />
                      <button
                        type="button"
                        onClick={() => setPeekPreview(false)}
                        aria-label="Hide screen preview"
                        className="absolute right-2 top-2 z-20 inline-flex h-6 items-center gap-1 rounded-full bg-black/65 px-2.5 text-[10px] font-medium text-white backdrop-blur-md hover:bg-black/85 cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                        Hide
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Sensitive Action Gate Inline Approve / Deny Pill */}
          {pendingSensitive && (
            <div
              role="alertdialog"
              aria-label="Sensitive action approval"
              data-testid="sensitive-gate"
              className="mac-glass skydive-float-in mb-4 flex w-full max-w-2xl flex-wrap items-center justify-between gap-3 rounded-2xl border-amber-400/35 bg-[#1b150b]/75 px-4 py-3"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <ShieldAlert className="h-4.5 w-4.5 shrink-0 text-amber-300" />
                <div className="min-w-0 text-xs">
                  <div className="flex items-center gap-2 font-medium text-amber-100">
                    <span className="font-mono">{pendingSensitive.tool}</span>
                    <span aria-hidden="true" className="text-amber-400/50">
                      ·
                    </span>
                    <span className="text-amber-300">{pendingSensitive.trigger}</span>
                  </div>
                  <p className="mt-0.5 truncate text-slate-200">{pendingSensitive.reason}</p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDenySensitive}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.06] px-3.5 text-xs font-medium text-slate-100 transition-colors hover:bg-white/[0.12] whitespace-nowrap cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                  Deny
                </button>
                <button
                  type="button"
                  onClick={handleApproveSensitive}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-amber-300 px-3.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-200 whitespace-nowrap cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" />
                  Approve
                </button>
              </div>
            </div>
          )}

          {/* Minimal Floating macOS Bottom Pill Dock */}
          <div className="shrink-0 pt-2">
            <ControlDock
              sessionStatus={sessionStatus}
              isScreenSharing={isScreenSharing}
              wakeEnabled={wakeEnabled}
              wakeState={wakeState}
              wakeDetail={wakeDetail}
              macBridgeConnected={bridgeMode === "MAC_BRIDGE" && bridgeStatus === "connected"}
              activityOpen={sidebarOpen}
              isStopped={isStopped}
              onToggleSession={handleToggleSession}
              onToggleScreenShare={handleToggleScreenShare}
              onToggleWake={handleToggleWake}
              onOpenTriggers={() => setTriggersOpen(true)}
              onToggleActivity={() => setSidebarOpen((prev) => !prev)}
            />
          </div>
        </main>
      </div>

      {/* Slide-Over Activity / Debug Drawer (closed by default) */}
      <RightSidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        transcripts={transcripts}
        actions={actions}
        sessionStatus={sessionStatus}
        isLiveConnected={sessionStatus === "connected"}
        isLiveConnecting={sessionStatus === "connecting"}
        isStopped={isStopped}
        isMicMuted={isMicMuted}
        isSpeakerMuted={isSpeakerMuted}
        soundTriggersEnabled={soundTriggersEnabled}
        controlMode={controlMode}
        bridgeMode={bridgeMode}
        thinkingLevel={thinkingLevel}
        voiceName={voiceName}
        proactiveVideo={proactiveVideo}
        rttMs={rttMs}
        lastFrameKb={lastFrameKb}
        audioEngine={audioEngineRef.current}
        onToggleMicMute={handleToggleMicMute}
        onToggleSpeakerMute={handleToggleSpeakerMute}
        onToggleSoundTriggers={handleToggleSoundTriggers}
        onChangeControlMode={handleChangeControlMode}
        onChangeBridgeMode={handleChangeBridgeMode}
        onChangeThinkingLevel={handleChangeThinkingLevel}
        onChangeVoiceName={handleChangeVoiceName}
        onToggleProactiveVideo={handleToggleProactiveVideo}
        onSendText={handleSendText}
        onClearLogs={() => {
          setTranscripts([]);
          setActions([]);
        }}
        onPreviewSimulator={handlePreviewSimulator}
        onPreviewSensitiveGate={handlePreviewSensitiveGate}
      />

      {/* Floating Trigger Toast / HUD Pill */}
      {triggerToast && (
        <div
          role="status"
          data-testid="trigger-toast"
          className="mac-glass skydive-float-in pointer-events-none fixed left-1/2 top-[72px] z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border-cyan-300/25 px-4 py-1.5 text-xs font-medium text-cyan-100"
        >
          <Zap className="h-3.5 w-3.5 text-cyan-300" />
          <span className="capitalize text-cyan-300">{triggerToast.source}</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span>{triggerToast.binding.label}</span>
        </div>
      )}

      {/* Custom Triggers Slide-Over Drawer */}
      <TriggersDrawer
        open={triggersOpen}
        bindings={triggerBindings}
        settings={triggerSettings}
        soundTriggersEnabled={soundTriggersEnabled}
        soundStatus={soundStatus}
        soundError={soundError}
        soundMonitor={soundMonitor}
        voiceProfiles={voiceProfiles}
        activeProfileId={activeProfileId}
        ownerOnlyLock={ownerOnlyLock}
        onUpdateVoiceProfiles={setVoiceProfiles}
        onSelectActiveProfile={(id) => {
          setActiveProfileId(id);
          const selected = voiceProfiles.find((p) => p.id === id);
          if (selected && !canProfileUseFullControl(selected, ownerOnlyLock)) {
            setControlMode("guide");
          }
        }}
        onToggleOwnerOnlyLock={() => setOwnerOnlyLock((prev) => !prev)}
        onClose={() => setTriggersOpen(false)}
        onUpdateBindings={setTriggerBindings}
        onUpdateSettings={setTriggerSettings}
        onTestBinding={(b) => triggerEngineRef.current?.testBinding(b)}
        onCalibrate={() => {
          const bridge = actionBridgeRef.current;
          if (!bridge) return;
          const pts: Array<[number, number, string]> = [
            [50, 50, "Cal (50, 50)"],
            [950, 50, "Cal (950, 50)"],
            [500, 500, "Cal (500, 500)"],
            [50, 950, "Cal (50, 950)"],
            [950, 950, "Cal (950, 950)"],
          ];
          pts.forEach(([x, y, label], idx) => {
            void bridge.executeTool(`cal_${Date.now()}_${idx}`, "annotate", {
              x,
              y,
              shape: "circle",
              label,
              duration_ms: 5000,
            });
          });
        }}
      />

      {/* Minimal In-App Update Toast (Electron GitHub Releases Updater — top-right, clear of bottom dock) */}
      {availableUpdate && (
        <div
          role="status"
          data-testid="update-toast"
          className="liquid-glass skydive-float-in fixed right-5 top-[68px] z-50 flex items-center gap-3 rounded-full border-cyan-300/30 px-4 py-2 text-xs text-slate-100"
        >
          <span className="h-2 w-2 rounded-full bg-cyan-300 shadow-[0_0_8px_rgba(56,189,248,0.9)]" aria-hidden="true" />
          <span className="font-medium whitespace-nowrap">
            {updateDownloading
              ? `Downloading update${updateProgress !== null ? ` (${updateProgress}%)` : "…"}`
              : `Update v${availableUpdate.latestVersion} available`}
          </span>
          {!updateDownloading && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setUpdateDownloading(true);
                  void window.skydiveUpdater
                    ?.downloadAndInstall(availableUpdate.downloadUrl)
                    .catch(() => {
                      setUpdateDownloading(false);
                      setUpdateProgress(null);
                    });
                }}
                className="h-7 rounded-full bg-gradient-to-b from-sky-300 to-cyan-400 px-3 text-[11px] font-semibold text-slate-950 hover:brightness-105 cursor-pointer whitespace-nowrap"
              >
                Update &amp; Restart
              </button>
              <button
                type="button"
                onClick={() => setAvailableUpdate(null)}
                className="h-7 rounded-full px-2.5 text-[11px] font-medium text-slate-300 hover:bg-white/[0.08] hover:text-white cursor-pointer whitespace-nowrap"
              >
                Later
              </button>
            </div>
          )}
        </div>
      )}

      {/* Liquid Glass Auth Modal (Supabase Email + Google PKCE / Local Dev Mode) */}
      <AuthGlassModal
        open={authModalOpen}
        isLocalDev={authMode.isLocalDev}
        onClose={() => setAuthModalOpen(false)}
        onContinueLocal={() => {
          setAuthModalOpen(false);
          if (!accountProfile.onboarding_completed) {
            setOnboardingOpen(true);
          }
        }}
      />

      {/* 3-Step First-Run Onboarding Wizard */}
      <OnboardingWizard
        open={onboardingOpen}
        initialDisplayName={accountProfile.display_name}
        initialAccentColor={accountProfile.avatar_color}
        initialLanguage={languagePref}
        keyStatus={keyStatus}
        serverEnvConfigured={serverEnvConfigured}
        permissions={macPermissions}
        macBridgeConnected={bridgeMode === "MAC_BRIDGE" && bridgeStatus === "connected"}
        onClose={() => setOnboardingOpen(false)}
        onSaveProfile={handleSaveOnboardingProfile}
        onSaveKeyToKeychain={async (apiKey) => {
          const bridge = actionBridgeRef.current;
          if (!bridge) throw new Error("Mac Bridge is unavailable.");
          const saved = await bridge.vaultSetKey(accountProfile.id, apiKey);
          setKeyStatus(saved);
          return saved;
        }}
        onRefreshPermissions={refreshBridgeHealth}
        onOpenPermissionSettings={(pane) => {
          void actionBridgeRef.current?.openPermissionSettings(pane);
        }}
      />
    </div>
  );
}
