export type ControlMode = "guide" | "act";
export type BridgeMode = "SIMULATOR" | "MAC_BRIDGE";
export type BridgeConnectionStatus = "simulated" | "connected" | "connecting" | "disconnected";
export type SessionStatus = "idle" | "connecting" | "connected" | "error" | "stopped";
export type ThinkingPreset = "MINIMAL" | "LOW";
export type AnnotationShape = "circle" | "arrow" | "box";

export type ComputerUseToolName =
  | "click"
  | "type_text"
  | "press_hotkey"
  | "scroll"
  | "annotate"
  | "clear_annotations"
  | "open_app"
  | "open_url"
  | "get_desktop_state"
  | "get_ui_elements"
  | "click_ui_element"
  | "send_message";

export type ActionStatus =
  | "pending_approval"
  | "executing"
  | "executed_simulated"
  | "executed"
  | "blocked_guide_mode"
  | "denied"
  | "stopped"
  | "error";

export interface OverlayAnnotation {
  id: string;
  x: number; // 0..1000
  y: number; // 0..1000
  shape: AnnotationShape;
  label: string;
  createdAt: number;
  expiresAt?: number;
}

export interface VirtualCursorEvent {
  id: string;
  x: number; // 0..1000
  y: number; // 0..1000
  kind: "click" | "right_click" | "double_click" | "scroll" | "type" | "hotkey";
  label?: string;
  dx?: number;
  dy?: number;
  createdAt: number;
}

export interface TranscriptEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: number;
}

export interface ActionLogEntry {
  id: string;
  tool: ComputerUseToolName | string;
  args: Record<string, unknown>;
  coords?: { x: number; y: number };
  reason?: string;
  status: ActionStatus;
  latencyMs?: number;
  error?: string;
  sensitiveReason?: string;
  timestamp: number;
}

export interface PendingSensitiveAction {
  id: string;
  tool: ComputerUseToolName | string;
  args: Record<string, unknown>;
  reason: string;
  trigger: string;
  coords?: { x: number; y: number };
  createdAt: number;
}

export interface BridgeResult {
  id: string;
  status: string;
  data?: Record<string, unknown>;
  error?: string;
  latencyMs: number;
}

export interface ContainedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
