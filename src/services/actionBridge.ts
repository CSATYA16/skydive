import type {
  BridgeConnectionStatus,
  BridgeMode,
  BridgeResult,
  OverlayAnnotation,
  VirtualCursorEvent,
} from "../types/skydive";
import { clampNormalized } from "../utils/geometry";

const DEFAULT_MAC_BRIDGE_URL = "ws://localhost:8765";
const BRIDGE_TIMEOUT_MS = 12_000;

export type WakeEngineMode = "off" | "listen" | "live";
export type WakeEngineState = "off" | "listening" | "live" | "rearming" | "error";

export interface VaultKeyStatus {
  configured: boolean;
  source: "keychain" | "none";
  account: string;
  masked: string | null;
}

export interface MacPermissionHealth {
  accessibility: boolean;
  microphone: boolean;
  screen_recording: boolean;
}

export interface SpeakerVerificationResult {
  matched: boolean;
  score: number;
  status: "owner" | "guest" | "unenrolled";
}

export interface VoiceLockStatus {
  enrolled: boolean;
  enabled: boolean;
  sample_count: number;
  threshold: number;
  model_available: boolean;
  store_path: string;
}

export interface ActionBridgeCallbacks {
  onStatusChange: (status: BridgeConnectionStatus, errorMessage?: string) => void;
  onSimulateAnnotation: (annotation: OverlayAnnotation) => void;
  onClearAnnotations: () => void;
  onSimulateCursorEvent: (event: VirtualCursorEvent) => void;
  onKillSwitch?: () => void;
  onGestureEvent?: (gesture: string) => void;
  onApprovalDecision?: (approved: boolean) => void;
  onWakeState?: (state: WakeEngineState, detail?: string) => void;
  onWakeTriggered?: (phrase: string, speaker?: SpeakerVerificationResult) => void;
}

interface PendingMacCall {
  resolve: (result: BridgeResult) => void;
  timer: ReturnType<typeof setTimeout>;
  startedAt: number;
}

interface MacBridgeResponse {
  type?: string;
  gesture?: string;
  approved?: boolean;
  state?: string;
  detail?: string;
  phrase?: string;
  speaker?: SpeakerVerificationResult;
  id?: string;
  status?: string;
  data?: Record<string, unknown>;
  error?: string;
}

/**
 * Two-mode macOS Action Bridge.
 * - Mode A (SIMULATOR): renders target rings, cursor pulses, and floating callouts on the preview canvas.
 * - Mode B (MAC_BRIDGE): forwards tool calls to a local macOS daemon at ws://localhost:8765.
 */
export class ActionBridge {
  private mode: BridgeMode = "SIMULATOR";
  private bridgeUrl: string;
  private socket: WebSocket | null = null;
  private status: BridgeConnectionStatus = "simulated";
  private readonly clientId: string =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  private pending = new Map<string, PendingMacCall>();
  private callbacks: ActionBridgeCallbacks;
  private disposed = false;

  constructor(callbacks: ActionBridgeCallbacks, bridgeUrl = DEFAULT_MAC_BRIDGE_URL) {
    this.callbacks = callbacks;
    this.bridgeUrl = bridgeUrl;
  }

  public updateCallbacks(callbacks: ActionBridgeCallbacks): void {
    this.callbacks = callbacks;
  }

  public getMode(): BridgeMode {
    return this.mode;
  }

  public getStatus(): BridgeConnectionStatus {
    return this.status;
  }

  public getUrl(): string {
    return this.bridgeUrl;
  }

  public setMode(nextMode: BridgeMode): void {
    if (this.mode === nextMode) {
      if (nextMode === "MAC_BRIDGE" && this.status === "disconnected") {
        this.connectMacBridge();
      }
      return;
    }

    this.mode = nextMode;
    this.cancelAllPending("bridge_mode_changed");

    if (nextMode === "SIMULATOR") {
      this.disconnectMacBridge();
      this.setStatus("simulated");
    } else {
      this.connectMacBridge();
    }
  }

  public reconnect(): void {
    if (this.mode === "MAC_BRIDGE") {
      this.disconnectMacBridge();
      this.connectMacBridge();
    }
  }

  public cancelAllPending(reason = "stopped_by_kill_switch"): string[] {
    const cancelledIds = Array.from(this.pending.keys());
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.resolve({
        id,
        status: "stopped",
        error: reason,
        latencyMs: Math.round(performance.now() - entry.startedAt),
      });
    }
    this.pending.clear();
    return cancelledIds;
  }

  public sendSkydiveState(
    state: "hidden" | "sleeping" | "listening" | "working" | "speaking" | "stopped",
    label?: string,
    speakerName?: string,
    clientId?: string,
  ): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    try {
      this.socket.send(
        JSON.stringify({
          type: "skydive_state",
          clientId: clientId ?? this.clientId,
          state,
          ...(label ? { label } : {}),
          ...(speakerName ? { speakerName } : {}),
        }),
      );
    } catch {
      // Ignore send failure during reconnect.
    }
  }

  public sendWakeMode(mode: WakeEngineMode): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    try {
      this.socket.send(JSON.stringify({ type: "wake_mode", mode }));
    } catch {
      // Ignore send failure during reconnect.
    }
  }

  public async callBridgeRpc(
    tool: string,
    args: Record<string, unknown> = {},
    timeoutMs = BRIDGE_TIMEOUT_MS,
  ): Promise<BridgeResult> {
    const id = `rpc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const startedAt = performance.now();
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return {
        id,
        status: "error",
        error: "Mac Bridge is not connected.",
        latencyMs: Math.round(performance.now() - startedAt),
      };
    }

    return new Promise<BridgeResult>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          resolve({
            id,
            status: "error",
            error: `Mac Bridge RPC timed out (${tool})`,
            latencyMs: Math.round(performance.now() - startedAt),
          });
        }
      }, timeoutMs);

      this.pending.set(id, { resolve, timer, startedAt });
      try {
        this.socket?.send(JSON.stringify({ id, tool, args }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({
          id,
          status: "error",
          error: err instanceof Error ? err.message : "Failed sending RPC",
          latencyMs: Math.round(performance.now() - startedAt),
        });
      }
    });
  }

  public async vaultGetKeyStatus(userId: string): Promise<VaultKeyStatus | null> {
    const res = await this.callBridgeRpc("vault_get_key_status", { user_id: userId });
    if (res.error || !res.data) return null;
    return {
      configured: Boolean(res.data.configured),
      source: res.data.source === "keychain" ? "keychain" : "none",
      account: typeof res.data.account === "string" ? res.data.account : userId,
      masked: typeof res.data.masked === "string" ? res.data.masked : null,
    };
  }

  public async vaultGetKey(userId: string, timeoutMs = 1500): Promise<string | null> {
    const res = await this.callBridgeRpc("vault_get_key", { user_id: userId }, timeoutMs);
    if (res.error || !res.data) return null;
    const key = typeof res.data.api_key === "string" ? res.data.api_key.trim() : "";
    return key.length >= 10 ? key : null;
  }

  public async vaultSetKey(userId: string, apiKey: string): Promise<VaultKeyStatus> {
    const res = await this.callBridgeRpc("vault_set_key", {
      user_id: userId,
      api_key: apiKey,
    });
    if (res.error || !res.data) {
      throw new Error(res.error || "Could not save API key to macOS Keychain.");
    }
    return {
      configured: Boolean(res.data.configured),
      source: res.data.source === "keychain" ? "keychain" : "none",
      account: typeof res.data.account === "string" ? res.data.account : userId,
      masked: typeof res.data.masked === "string" ? res.data.masked : null,
    };
  }

  public async vaultDeleteKey(userId: string): Promise<void> {
    await this.callBridgeRpc("vault_delete_key", { user_id: userId });
  }

  public async getPermissionHealth(): Promise<MacPermissionHealth | null> {
    const res = await this.callBridgeRpc("get_permission_health", {});
    if (res.error || !res.data) return null;
    return {
      accessibility: Boolean(res.data.accessibility),
      microphone: Boolean(res.data.microphone),
      screen_recording: Boolean(res.data.screen_recording),
    };
  }

  public async openPermissionSettings(
    pane: "accessibility" | "microphone" | "screen_recording",
  ): Promise<boolean> {
    const res = await this.callBridgeRpc("open_permission_settings", { pane });
    return !res.error;
  }

  public async voiceLockStatus(): Promise<VoiceLockStatus | null> {
    const res = await this.callBridgeRpc("voice_lock_status", {});
    if (res.error || !res.data) return null;
    return res.data as unknown as VoiceLockStatus;
  }

  public async voiceLockEnroll(samplesBase64: string[]): Promise<VoiceLockStatus> {
    const res = await this.callBridgeRpc("voice_lock_enroll", { samples: samplesBase64 }, 25_000);
    if (res.error || !res.data) {
      throw new Error(res.error || "Failed to enroll voiceprint.");
    }
    return res.data as unknown as VoiceLockStatus;
  }

  public async voiceLockToggle(enabled: boolean): Promise<VoiceLockStatus | null> {
    const res = await this.callBridgeRpc("voice_lock_toggle", { enabled });
    if (res.error || !res.data) return null;
    return res.data as unknown as VoiceLockStatus;
  }

  public async voiceLockClear(): Promise<VoiceLockStatus | null> {
    const res = await this.callBridgeRpc("voice_lock_reset", {});
    if (res.error || !res.data) return null;
    return res.data as unknown as VoiceLockStatus;
  }

  public async voiceLockVerify(
    sampleBase64: string,
    threshold?: number,
  ): Promise<SpeakerVerificationResult | null> {
    const res = await this.callBridgeRpc("voice_lock_verify", {
      sample: sampleBase64,
      ...(typeof threshold === "number" ? { threshold } : {}),
    });
    if (res.error || !res.data) return null;
    return res.data as unknown as SpeakerVerificationResult;
  }

  public async voiceLockSetThreshold(threshold: number): Promise<VoiceLockStatus | null> {
    const res = await this.callBridgeRpc("voice_lock_set_threshold", { threshold });
    if (res.error || !res.data) return null;
    return res.data as unknown as VoiceLockStatus;
  }

  public notifyPendingApproval(
    state: { active: boolean; tool?: string; summary?: string; app?: string } | null,
  ): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    try {
      this.socket.send(
        JSON.stringify({
          type: "approval_state",
          active: Boolean(state?.active),
          tool: state?.tool ?? "",
          summary: state?.summary ?? "",
          app: state?.app ?? "",
        }),
      );
    } catch {
      // Ignore send failure during reconnect.
    }
  }

  public async executeTool(
    id: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<BridgeResult> {
    const startedAt = performance.now();

    // Always mirror visual guidance annotations onto the preview canvas for clear feedback.
    if (tool === "annotate") {
      const shape =
        args.shape === "arrow" || args.shape === "box" ? args.shape : "circle";
      const durationMs =
        typeof args.duration_ms === "number" && args.duration_ms > 0
          ? Math.min(args.duration_ms, 60_000)
          : 6000;
      const now = Date.now();
      this.callbacks.onSimulateAnnotation({
        id,
        x: clampNormalized(typeof args.x === "number" ? args.x : 500),
        y: clampNormalized(typeof args.y === "number" ? args.y : 500),
        shape,
        label: typeof args.label === "string" ? args.label.slice(0, 64) : "Look here",
        createdAt: now,
        expiresAt: now + durationMs,
      });

      if (this.mode === "SIMULATOR") {
        return {
          id,
          status: "executed_simulated",
          latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
        };
      }
    }

    if (tool === "clear_annotations") {
      this.callbacks.onClearAnnotations();
      if (this.mode === "SIMULATOR") {
        return {
          id,
          status: "executed_simulated",
          latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
        };
      }
    }

    if (this.mode === "SIMULATOR") {
      if (tool === "get_desktop_state") {
        return {
          id,
          status: "executed_simulated",
          data: {
            note: "Simulator mode active; switch to Mac Bridge for real macOS windows and Dock coordinates.",
            frontmost_app: "Simulator",
            visible_windows: [],
            dock_icons: [],
          },
          latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
        };
      }
      if (tool === "send_email") {
        const to = typeof args.to === "string" ? args.to : "";
        const subject = typeof args.subject === "string" ? args.subject : "";
        return {
          id,
          status: "executed_simulated",
          data: {
            ok: true,
            step: "composed",
            to,
            subject,
            browser: typeof args.browser === "string" ? args.browser : "Google Chrome",
          },
          latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
        };
      }
      if (tool === "confirm_send_email") {
        return {
          id,
          status: "executed_simulated",
          data: { ok: true, step: "sent", method: "simulated" },
          latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
        };
      }
      if (tool === "list_apps") {
        return {
          id,
          status: "executed_simulated",
          data: {
            note: "Simulator mode active; switch to Mac Bridge for installed macOS apps and live Dock items.",
            apps: [],
            dock_items: [],
          },
          latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
        };
      }
      if (tool === "get_ui_elements") {
        return {
          id,
          status: "executed_simulated",
          data: {
            note: "Simulator mode active; switch to Mac Bridge for real macOS Accessibility UI elements.",
            frontmost_app: "Simulator",
            elements: [],
            element_count: 0,
          },
          latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
        };
      }
      this.dispatchSimulatorVisual(id, tool, args);
      return {
        id,
        status: "executed_simulated",
        latencyMs: Math.max(2, Math.round(performance.now() - startedAt)),
      };
    }

    // Mode B: forward over ws://localhost:8765 to the local macOS bridge daemon.
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return {
        id,
        status: "error",
        error: `Mac Bridge is not connected at ${this.bridgeUrl}. Start your local macOS bridge daemon or switch to Simulator.`,
        latencyMs: Math.round(performance.now() - startedAt),
      };
    }

    return new Promise<BridgeResult>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          resolve({
            id,
            status: "error",
            error: `Mac Bridge timed out after ${BRIDGE_TIMEOUT_MS}ms`,
            latencyMs: Math.round(performance.now() - startedAt),
          });
        }
      }, BRIDGE_TIMEOUT_MS);

      this.pending.set(id, { resolve, timer, startedAt });

      try {
        this.socket?.send(JSON.stringify({ id, tool, args }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({
          id,
          status: "error",
          error: err instanceof Error ? err.message : "Failed to send tool call to Mac Bridge",
          latencyMs: Math.round(performance.now() - startedAt),
        });
      }
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.cancelAllPending("disposed");
    this.disconnectMacBridge();
  }

  private setStatus(status: BridgeConnectionStatus, errorMessage?: string): void {
    this.status = status;
    this.callbacks.onStatusChange(status, errorMessage);
  }

  private connectMacBridge(): void {
    this.disconnectMacBridge();
    this.setStatus("connecting");

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.bridgeUrl);
    } catch (err) {
      this.setStatus(
        "disconnected",
        err instanceof Error ? err.message : "Unable to connect to local Mac Bridge",
      );
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
      if (this.disposed || this.socket !== ws) {
        ws.close();
        return;
      }
      this.setStatus("connected");
    };

    ws.onmessage = (event) => {
      if (this.disposed || this.socket !== ws) return;
      let payload: MacBridgeResponse;
      try {
        payload = JSON.parse(String(event.data)) as MacBridgeResponse;
      } catch {
        return;
      }

      if (payload.type === "kill_switch") {
        this.cancelAllPending("stopped_by_mac_kill_switch");
        this.callbacks.onKillSwitch?.();
        return;
      }

      if (payload.type === "gesture_event" && typeof payload.gesture === "string") {
        this.callbacks.onGestureEvent?.(payload.gesture);
        return;
      }

      if (payload.type === "approval_decision" && typeof payload.approved === "boolean") {
        this.callbacks.onApprovalDecision?.(payload.approved);
        return;
      }

      if (payload.type === "wake_state" && typeof payload.state === "string") {
        const st = payload.state;
        if (st === "off" || st === "listening" || st === "live" || st === "rearming" || st === "error") {
          this.callbacks.onWakeState?.(st, typeof payload.detail === "string" ? payload.detail : undefined);
        }
        return;
      }

      if (payload.type === "wake_triggered") {
        const sp =
          payload.speaker && typeof payload.speaker === "object"
            ? payload.speaker
            : undefined;
        this.callbacks.onWakeTriggered?.(
          typeof payload.phrase === "string" ? payload.phrase : "SKYDIVE BACK TO WORK",
          sp,
        );
        return;
      }

      if (typeof payload.id !== "string") return;
      const pendingEntry = this.pending.get(payload.id);
      if (!pendingEntry) return;

      clearTimeout(pendingEntry.timer);
      this.pending.delete(payload.id);
      pendingEntry.resolve({
        id: payload.id,
        status: payload.status ?? (payload.error ? "error" : "executed"),
        data: payload.data && typeof payload.data === "object" ? payload.data : undefined,
        error: payload.error,
        latencyMs: Math.round(performance.now() - pendingEntry.startedAt),
      });
    };

    ws.onerror = () => {
      if (this.disposed || this.socket !== ws) return;
      this.setStatus(
        "disconnected",
        `Cannot reach local macOS bridge at ${this.bridgeUrl}`,
      );
    };

    ws.onclose = () => {
      if (this.disposed || this.socket !== ws) return;
      this.socket = null;
      this.cancelAllPending("mac_bridge_disconnected");
      if (this.mode === "MAC_BRIDGE") {
        this.setStatus("disconnected");
      }
    };
  }

  private disconnectMacBridge(): void {
    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
      } catch {
        // Ignore teardown errors.
      }
    }
  }

  private dispatchSimulatorVisual(
    id: string,
    tool: string,
    args: Record<string, unknown>,
  ): void {
    const now = Date.now();
    const x = clampNormalized(typeof args.x === "number" ? args.x : 500);
    const y = clampNormalized(typeof args.y === "number" ? args.y : 500);

    if (tool === "click") {
      const button =
        args.button === "right"
          ? "right_click"
          : args.button === "double"
            ? "double_click"
            : "click";
      this.callbacks.onSimulateCursorEvent({
        id,
        x,
        y,
        kind: button,
        label:
          typeof args.reason === "string"
            ? args.reason.slice(0, 56)
            : `${args.button ?? "left"} click`,
        createdAt: now,
      });
    } else if (tool === "scroll") {
      const dx = typeof args.dx === "number" ? args.dx : 0;
      const dy = typeof args.dy === "number" ? args.dy : 0;
      this.callbacks.onSimulateCursorEvent({
        id,
        x,
        y,
        kind: "scroll",
        dx,
        dy,
        label:
          typeof args.reason === "string"
            ? args.reason.slice(0, 56)
            : `Scroll (${dx}, ${dy})`,
        createdAt: now,
      });
    } else if (tool === "type_text") {
      const text = typeof args.text === "string" ? args.text : "";
      const preview = text.length > 32 ? `${text.slice(0, 32)}…` : text;
      this.callbacks.onSimulateCursorEvent({
        id,
        x: 500,
        y: 820,
        kind: "type",
        label: `Type "${preview}"${args.press_enter ? " ↵" : ""}`,
        createdAt: now,
      });
    } else if (tool === "press_hotkey") {
      const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
      this.callbacks.onSimulateCursorEvent({
        id,
        x: 500,
        y: 160,
        kind: "hotkey",
        label: formatHotkey(keys),
        createdAt: now,
      });
    } else if (tool === "open_app") {
      const appName = typeof args.app_name === "string" ? args.app_name : "App";
      this.callbacks.onSimulateCursorEvent({
        id,
        x: 500,
        y: 160,
        kind: "hotkey",
        label: `Open ${appName}`,
        createdAt: now,
      });
    } else if (tool === "click_ui_element") {
      const q = typeof args.query === "string" ? args.query : "UI element";
      this.callbacks.onSimulateCursorEvent({
        id,
        x: 500,
        y: 500,
        kind: args.click_type === "double" ? "double_click" : args.click_type === "right" ? "right_click" : "click",
        label: `UI: ${q.slice(0, 32)}`,
        createdAt: now,
      });
    } else if (tool === "send_email") {
      const to = typeof args.to === "string" ? args.to : "recipient";
      const subject = typeof args.subject === "string" ? args.subject : "";
      this.callbacks.onSimulateCursorEvent({
        id,
        x: 500,
        y: 360,
        kind: "type",
        label: `Draft email to ${to}${subject ? ` — "${subject.slice(0, 24)}"` : ""}`,
        createdAt: now,
      });
    } else if (tool === "send_message") {
      const recipient = typeof args.recipient === "string" ? args.recipient : "";
      const message = typeof args.message === "string" ? args.message : "";
      const preview = message.length > 28 ? `${message.slice(0, 28)}…` : message;
      this.callbacks.onSimulateCursorEvent({
        id,
        x: 500,
        y: 820,
        kind: "type",
        label: `Send${recipient ? ` to ${recipient}` : ""}: "${preview}" ↵`,
        createdAt: now,
      });
    } else if (tool === "open_url") {
      const url = typeof args.url === "string" ? args.url : "URL";
      const browser = typeof args.browser === "string" && args.browser.trim() ? ` (${args.browser.trim()})` : "";
      this.callbacks.onSimulateCursorEvent({
        id,
        x: 500,
        y: 160,
        kind: "hotkey",
        label: `Open ${url.slice(0, 28)}${browser}`,
        createdAt: now,
      });
    }
  }
}

export function formatHotkey(keys: string[]): string {
  const symbolMap: Record<string, string> = {
    command: "⌘",
    cmd: "⌘",
    super: "⌘",
    shift: "⇧",
    option: "⌥",
    alt: "⌥",
    control: "⌃",
    ctrl: "⌃",
    space: "Space",
    enter: "↵",
    return: "↵",
    escape: "Esc",
    esc: "Esc",
    tab: "⇥",
  };

  return keys
    .map((k) => {
      const lower = k.trim().toLowerCase();
      return symbolMap[lower] ?? (k.length === 1 ? k.toUpperCase() : k);
    })
    .join(" + ");
}
