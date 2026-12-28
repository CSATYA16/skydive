const CONTROL_TOOLS = new Set([
  "click",
  "click_ui_element",
  "type_text",
  "press_hotkey",
  "scroll",
  "send_message",
  "confirm_send_email",
]);

const SENSITIVE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "delete/remove", regex: /\b(delete|remove|trash|erase|rm\b|rmdir|unlink)\b/i },
  { label: "send/message", regex: /\b(send|email|reply|post|tweet|publish|broadcast)\b/i },
  { label: "payment/checkout", regex: /\b(pay|payment|purchase|buy|checkout|charge|transfer|wire|billing)\b/i },
  { label: "privileged terminal", regex: /\b(sudo|chmod|chown|mkfs|format|shutdown|reboot|killall|pkill|curl\s.*\|\s*sh)\b/i },
  { label: "database destructive", regex: /\b(drop\s+table|drop\s+database|truncate\s+table)\b/i },
  { label: "credentials", regex: /\b(password|passcode|api\s*key|secret|private\s*key|token)\b/i },
];

const GUEST_BLOCKED_TOOLS = new Set([
  "send_email",
  "confirm_send_email",
  "click",
  "click_ui_element",
  "type_text",
  "press_hotkey",
  "scroll",
  "send_message",
  "open_app",
  "open_url",
  "run_routine",
]);

export function isControlTool(toolName: string): boolean {
  return CONTROL_TOOLS.has(toolName);
}

export function isGuestBlockedTool(toolName: string): boolean {
  return GUEST_BLOCKED_TOOLS.has(toolName);
}

export interface SensitivityCheck {
  sensitive: boolean;
  trigger: string;
}

/**
 * Evaluate whether a tool call requires explicit user approval via the inline
 * Approve / Deny safety gate before executing.
 */
export function detectSensitiveAction(
  toolName: string,
  args: Record<string, unknown>,
): SensitivityCheck {
  if (
    toolName === "annotate" ||
    toolName === "clear_annotations" ||
    toolName === "get_desktop_state" ||
    toolName === "get_ui_elements"
  ) {
    return { sensitive: false, trigger: "" };
  }

  if (toolName === "send_message") {
    return { sensitive: true, trigger: "send message" };
  }

  if (toolName === "confirm_send_email") {
    return { sensitive: true, trigger: "send email" };
  }

  if (args.is_sensitive === true) {
    return { sensitive: true, trigger: "flagged by model" };
  }

  const haystack = [
    typeof args.reason === "string" ? args.reason : "",
    typeof args.text === "string" ? args.text : "",
    Array.isArray(args.keys) ? args.keys.join(" ") : "",
  ].join(" ");

  for (const pattern of SENSITIVE_PATTERNS) {
    if (pattern.regex.test(haystack)) {
      return { sensitive: true, trigger: pattern.label };
    }
  }

  return { sensitive: false, trigger: "" };
}

/**
 * Pure timestamp tracker for the Double-Esc kill switch (two presses within thresholdMs).
 */
export class DoubleEscTracker {
  private lastEscTime: number | null = null;
  private readonly thresholdMs: number;

  constructor(thresholdMs = 500) {
    this.thresholdMs = thresholdMs;
  }

  /**
   * Call when Escape is pressed at `nowMs`. Returns true if the kill switch trips.
   */
  registerPress(nowMs: number): boolean {
    if (this.lastEscTime !== null && nowMs - this.lastEscTime <= this.thresholdMs && nowMs >= this.lastEscTime) {
      this.lastEscTime = null;
      return true;
    }
    this.lastEscTime = nowMs;
    return false;
  }

  reset(): void {
    this.lastEscTime = null;
  }
}

/**
 * Extract normalized coordinates from tool arguments when present.
 */
export function extractCoords(args: Record<string, unknown>): { x: number; y: number } | undefined {
  if (typeof args.x === "number" && typeof args.y === "number") {
    return {
      x: Math.round(Math.max(0, Math.min(1000, args.x))),
      y: Math.round(Math.max(0, Math.min(1000, args.y))),
    };
  }
  return undefined;
}

const VOICE_APPROVE_REGEX =
  /\b(yes|yeah|yep|yup|approve|approved|send it|ok send|okay send|go ahead|do it|confirm|haan bhej do|han bhej do|bhej do|pampinchu|send)\b/i;
const VOICE_DENY_REGEX =
  /\b(no|nope|cancel|don'?t send|do not send|stop|reject|deny|abort|nahi|mat bhejo|vaddu)\b/i;

/**
 * Match spoken/typed quick confirmation phrases while a sensitive approval gate is pending.
 * Checks deny phrases first so "no, don't send" never accidentally approves.
 */
export function detectVoiceApproval(text: string): "approve" | "deny" | null {
  const cleaned = text
    .toLowerCase()
    .replace(/[.,!?;:"'“”‘’]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (VOICE_DENY_REGEX.test(cleaned)) return "deny";
  if (VOICE_APPROVE_REGEX.test(cleaned)) return "approve";
  return null;
}
