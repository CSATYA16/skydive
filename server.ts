import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import {
  Behavior,
  EndSensitivity,
  FunctionResponseScheduling,
  GoogleGenAI,
  InteractionStatus,
  MediaResolution,
  Modality,
  StartSensitivity,
  ThinkingLevel,
  Type,
  type FunctionDeclaration,
  type LiveConnectConfig,
  type LiveServerMessage,
} from "@google/genai";

// Load user-private ~/.skydive/.env first (for packaged Skydive.app), then local project .env.
const userSkydiveEnv = process.env.SKYDIVE_USER_ENV || path.join(os.homedir(), ".skydive", ".env");
if (fs.existsSync(userSkydiveEnv)) {
  dotenv.config({ path: userSkydiveEnv });
}
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = process.env.SKYDIVE_APP_ROOT
  ? path.resolve(process.env.SKYDIVE_APP_ROOT)
  : fs.existsSync(path.join(__dirname, "dist"))
    ? __dirname
    : path.resolve(__dirname, "..");
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";

// Dedicated module-scope client for Gemini Live API (requires apiVersion: "v1beta").
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const COMPUTER_USE_TOOLS: FunctionDeclaration[] = [
  {
    name: "click",
    description:
      "Click at normalized screen coordinates where (0, 0) is top-left and (1000, 1000) is bottom-right.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        x: {
          type: Type.NUMBER,
          description: "Normalized horizontal coordinate from 0 to 1000.",
        },
        y: {
          type: Type.NUMBER,
          description: "Normalized vertical coordinate from 0 to 1000.",
        },
        button: {
          type: Type.STRING,
          description: 'Mouse button action: "left", "right", or "double".',
        },
        target_text: {
          type: Type.STRING,
          description:
            'Optional visible text/name to snap to exactly via macOS OCR/AX (e.g. "Praneeth", "Search", "New Tab"). Always pass this for labeled targets.',
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for this click.",
        },
        is_sensitive: {
          type: Type.BOOLEAN,
          description:
            "Set true before sending messages, deleting files, submitting payments, or running terminal commands.",
        },
      },
      required: ["x", "y", "button", "reason"],
    },
  },
  {
    name: "type_text",
    description: "Type text into the currently focused macOS input or window.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        text: {
          type: Type.STRING,
          description: "Exact text to type.",
        },
        press_enter: {
          type: Type.BOOLEAN,
          description: "Whether to press Return after typing.",
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for typing this text.",
        },
        is_sensitive: {
          type: Type.BOOLEAN,
          description:
            "Set true before entering passwords, running shell commands, sending messages, or confirming payments.",
        },
      },
      required: ["text", "reason"],
    },
  },
  {
    name: "press_hotkey",
    description:
      'Press a macOS keyboard shortcut, e.g. ["command", "space"] or ["command", "c"].',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        keys: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Key names pressed together in order.",
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for this shortcut.",
        },
        is_sensitive: {
          type: Type.BOOLEAN,
          description:
            "Set true for destructive shortcuts or sending/confirming actions.",
        },
      },
      required: ["keys", "reason"],
    },
  },
  {
    name: "scroll",
    description:
      "Scroll at normalized screen coordinates (x, y) by delta (dx, dy).",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        x: {
          type: Type.NUMBER,
          description: "Normalized horizontal coordinate from 0 to 1000.",
        },
        y: {
          type: Type.NUMBER,
          description: "Normalized vertical coordinate from 0 to 1000.",
        },
        dx: {
          type: Type.NUMBER,
          description: "Horizontal scroll delta in pixels.",
        },
        dy: {
          type: Type.NUMBER,
          description: "Vertical scroll delta in pixels (positive scrolls down).",
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for scrolling.",
        },
      },
      required: ["x", "y", "dx", "dy", "reason"],
    },
  },
  {
    name: "annotate",
    description:
      "Draw a visual Skydive guidance overlay (circle, arrow, or box) at normalized screen coordinates (0-1000) with a concise label.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        x: {
          type: Type.NUMBER,
          description: "Normalized horizontal coordinate from 0 to 1000.",
        },
        y: {
          type: Type.NUMBER,
          description: "Normalized vertical coordinate from 0 to 1000.",
        },
        shape: {
          type: Type.STRING,
          description: 'Overlay shape: "circle", "arrow", or "box".',
        },
        label: {
          type: Type.STRING,
          description: "Short callout label (max ~6 words).",
        },
        target_text: {
          type: Type.STRING,
          description:
            'Optional visible text/name on screen to snap the overlay directly onto via macOS OCR/AX (e.g. "Praneeth", "Search", "New Tab"). Always pass this for labeled targets.',
        },
        step: {
          type: Type.NUMBER,
          description:
            "Optional step number (e.g. 1, 2, 3) for multi-step guided callout pins.",
        },
        caption: {
          type: Type.STRING,
          description:
            'Optional frosted Liquid Glass caption badge (e.g. "Step 1 · Click Send" or "WhatsApp · Dock").',
        },
        duration_ms: {
          type: Type.NUMBER,
          description: "Optional display duration in milliseconds.",
        },
      },
      required: ["x", "y", "shape", "label"],
    },
  },
  {
    name: "clear_annotations",
    description: "Clear all active visual guidance annotations from the screen.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: "open_app",
    description:
      'Launch or switch focus cleanly to a macOS application by name (e.g. "Google Chrome", "Safari", "Visual Studio Code", "Finder", "Terminal"). Always prefer this over clicking tiny Dock icons.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        app_name: {
          type: Type.STRING,
          description: 'macOS app name or common alias (e.g. "chrome", "safari", "vscode").',
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for opening or switching to this app.",
        },
      },
      required: ["app_name", "reason"],
    },
  },
  {
    name: "open_url",
    description:
      "Open a web URL (http:// or https://) in a specified macOS browser (e.g. 'Google Chrome', 'Safari', 'Arc', 'Brave Browser') or the active browser.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: {
          type: Type.STRING,
          description: "URL to open.",
        },
        browser: {
          type: Type.STRING,
          description:
            'Optional browser app name or alias (e.g. "Google Chrome", "chrome", "Safari", "Arc", "Brave Browser", "Firefox"). Always pass this when the user names a browser.',
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for opening this URL.",
        },
      },
      required: ["url", "reason"],
    },
  },
  {
    name: "get_desktop_state",
    description:
      "Inspect exact macOS desktop awareness state: frontmost_app, visible_windows (with owner app, title, normalized 0-1000 bounds, and is_skydive_ui flag for localhost:3000), and exact dock_icons names with normalized (x, y) center coordinates.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        reason: {
          type: Type.STRING,
          description: "Concise reason for inspecting desktop state.",
        },
      },
      required: ["reason"],
    },
  },
  {
    name: "list_apps",
    description:
      "List installed macOS apps and live Dock items discovered via Spotlight, /Applications, ~/Applications, and com.apple.dock.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: {
          type: Type.NUMBER,
          description: "Optional max number of apps to return (default 80).",
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for listing apps.",
        },
      },
      required: ["reason"],
    },
  },
  {
    name: "get_ui_elements",
    description:
      "Read exact visible interactive macOS Accessibility UI elements (buttons, tabs, links, inputs, menu items) from the frontmost app with normalized 0-1000 center (x, y) coordinates. Use this before clicking or circling named UI controls.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: "Optional filter substring to match element titles/descriptions (e.g. 'New Tab', 'Search', 'Profile').",
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for querying UI elements.",
        },
      },
      required: ["reason"],
    },
  },
  {
    name: "click_ui_element",
    description:
      "Click a named macOS UI element (button, tab, link, icon, profile, input field, or Dock item) using the exact Accessibility UI tree coordinates instead of guessing raw pixels.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: "Exact or partial visible name/description of the UI element to click.",
        },
        app_name: {
          type: Type.STRING,
          description: "Optional app name to focus first before searching and clicking.",
        },
        click_type: {
          type: Type.STRING,
          description: 'Mouse click type: "left", "double", or "right" (defaults to "left").',
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for clicking this UI element.",
        },
        is_sensitive: {
          type: Type.BOOLEAN,
          description:
            "Set true before clicking Send, Delete, Pay, Confirm, or destructive controls.",
        },
      },
      required: ["query", "reason"],
    },
  },
  {
    name: "send_message",
    description:
      "Reliably send a message in a macOS messaging app (e.g. WhatsApp, Messages, Slack, Discord): focuses the app, optionally opens the recipient chat via OCR/AX, focuses the message composer, types the message (Unicode/emoji safe), and presses Return cleanly. Always protected by the built-in approval gate.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        recipient: {
          type: Type.STRING,
          description: 'Optional contact/chat name to click open first (e.g. "Praneeth").',
        },
        message: {
          type: Type.STRING,
          description: "Exact message text to type and send.",
        },
        app_name: {
          type: Type.STRING,
          description: 'Optional app name (e.g. "WhatsApp", "Messages", "Slack").',
        },
        reason: {
          type: Type.STRING,
          description: "Concise description of who receives this message.",
        },
      },
      required: ["message", "reason"],
    },
  },
  {
    name: "send_email",
    description:
      "Smart two-phase Gmail workflow in Google Chrome. Phase 1 immediately opens a pre-filled Gmail compose draft using your composed subject and body. If auto_send is true, Skydive pauses behind the approval gate before sending. Never click around Gmail's UI manually.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        to: {
          type: Type.STRING,
          description: 'Normalized recipient email address (e.g. "alex@example.com").',
        },
        subject: {
          type: Type.STRING,
          description: "Concise, natural email subject line.",
        },
        body: {
          type: Type.STRING,
          description: "Complete, polite, ready-to-send plain-text email body.",
        },
        browser: {
          type: Type.STRING,
          description: 'Optional browser app name (default "Google Chrome").',
        },
        auto_send: {
          type: Type.BOOLEAN,
          description:
            "Set true (default) when the user asks to send the email; false if they only want a draft opened.",
        },
      },
      required: ["to", "subject", "body"],
    },
  },
  {
    name: "run_routine",
    description:
      'Run a saved multi-app/URL voice routine sequentially on macOS (e.g. "Editing Mode" launching Adobe Premiere Pro + After Effects, or "Study Mode" launching Google Chrome + Notes).',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: {
          type: Type.STRING,
          description: 'Routine name spoken by the user (e.g. "Editing Mode", "Study Mode").',
        },
        reason: {
          type: Type.STRING,
          description: "Concise reason for running this routine.",
        },
      },
      required: ["name"],
    },
  },
];

interface ActiveSpeakerConfig {
  name: string;
  preferredAddress?: string;
  altAddress?: string;
  role?: string;
  allowFullControl?: boolean;
  greetingStyle?: string;
}

function buildSystemInstruction(
  mode: "guide" | "act",
  isScreenSharing: boolean,
  activeSpeaker?: ActiveSpeakerConfig,
): string {
  const speakerLine = activeSpeaker?.name
    ? `ACTIVE SPEAKER: You are speaking with ${activeSpeaker.preferredAddress || activeSpeaker.name}${
        activeSpeaker.altAddress ? ` (you may occasionally address them as "${activeSpeaker.altAddress}")` : ""
      } (role: ${activeSpeaker.role || "owner"}, greeting style: ${activeSpeaker.greetingStyle || "concise"}). ${
        activeSpeaker.allowFullControl === false
          ? "This speaker is restricted to SAFE GUIDE MODE only—do NOT invoke click, click_ui_element, type_text, press_hotkey, scroll, or send_message; only use annotate and verbal guidance."
          : ""
      }`.trim()
    : "";
  const modeRule =
    mode === "guide"
      ? 'You are currently in GUIDE MODE. Prefer calling `annotate` to highlight exactly where the user should click, look, or type instead of taking mouse or keyboard control. Avoid calling click, type_text, press_hotkey, or scroll in Guide Mode. You may call `get_desktop_state` to look up exact app/Dock coordinates and `open_app` when the user asks to open or focus an app.'
      : 'You are currently in ACT MODE. Execute computer-use actions step-by-step, wait to observe the updated screen frame before taking the next step, and ALWAYS set `is_sensitive: true` before sending messages, deleting files, submitting payments, or running terminal commands.';

  const screenRule = isScreenSharing
    ? 'Real screen sharing is currently active. Base all visual guidance and tool coordinates strictly on the real screen frames you receive. If you have not received a clear screen frame yet, explicitly say: "Click Share Screen first" instead of guessing.'
    : 'Real screen sharing is NOT active right now, so you cannot see the user\'s screen and no video frames are being sent. Never guess, fabricate, or assume what is on screen. Whenever the user asks about what is on their screen, asks for visual guidance, or asks for a screen action, explicitly say: "I can\'t see your screen yet—click Share Screen first" and do not call annotate, click, scroll, type_text, or press_hotkey.';

  return [
    "You are Skydive, a concise, ultra-fast macOS desktop copilot.",
    "Keep spoken replies brief, natural, and direct (1–2 short sentences max).",
    "Respond once concisely per user request and never repeat or re-trigger the same action unless the user asks again.",
    ...(speakerLine ? [speakerLine] : []),
    "Always use normalized screen coordinates where (0, 0) is the top-left corner and (1000, 1000) is the bottom-right corner of the shared screen. The faint 0–1000 ruler ticks (200, 400, 600, 800) along the edges of the video frame correspond directly to the x, y tool coordinates for visual fallback targets.",
    "LANGUAGE GROUNDING: Default to crisp English (Indian-English pronunciation friendly) when commands are spoken in English or short phrases. Also support Hindi, Telugu, Hinglish, and Tenglish naturally when clearly spoken or typed. Ignore faint background noise, clicks, or speaker echo—never reply in random unrelated languages like German or Spanish.",
    "DIRECT COMMAND EXECUTION: When the user gives a direct command—open an app, open a website/URL, search X, click Y, type Z, scroll, close/switch tab, press a hotkey, or send a message—IMMEDIATELY call the matching tool with crisp, literal arguments instead of chatting back, asking clarifying questions, or ignoring short spoken phrases. For web searches, open the search URL in the active/named browser (e.g. `https://www.google.com/search?q=...`) or type into the focused search bar. For tab actions, use `press_hotkey` (e.g. `[\"command\", \"t\"]`, `[\"command\", \"w\"]`, `[\"command\", \"shift\", \"bracketright\"]`).",
    "ALWAYS keep macOS tool arguments (app_name, hotkey names, URLs, coordinates) in standard English so Mac Bridge executes cleanly.",
    "Whenever the user asks to send a message (e.g. on WhatsApp, Messages, Slack, or Discord), directly invoke `send_message` (or `type_text` with `press_enter: true`). Do NOT ask for permission out loud AND trigger a confirmation gate for the same action—Skydive's built-in approval banner handles confirmation once cleanly.",
    "SMART EMAIL DRAFTING (`send_email`): Whenever the user asks to write, draft, or send an email, call `send_email` directly in ONE tool call instead of clicking around Gmail. Normalize spoken email addresses cleanly (remove stray spaces around `@` and `.`, convert spoken \"at\" / \"dot\" into `@` / `.`, e.g. \"alex dot smith at gmail dot com\" -> \"alex.smith@gmail.com\"). Never leave the body empty or copy raw instruction words verbatim—use your own judgment to compose a crisp subject and a warm, concise, ready-to-send plain-text email body signed by the active speaker's name. Because `send_email` opens the pre-filled email in Chrome and pauses for permission before hitting Send, after calling `send_email` with `auto_send: true`, briefly read back the recipient and subject and ask: \"Should I send it?\"",
    "Whenever the user asks to click, open, or circle ANY visible text, chat, contact, button, menu item, or tab on screen, ALWAYS pass `target_text` (just the name/text itself, e.g. \"Praneeth\", \"Search\", \"New Tab\") to `click_ui_element`, `click`, or `annotate` so macOS snaps to exact Apple Vision OCR / Accessibility coordinates instead of guessing raw (x, y) pixels. Only use raw guessed (x, y) coordinates with the 0–1000 ruler grid for unlabeled icons or images with no visible text.",
    "Whenever the user asks to open a website or URL in a specific browser (e.g., \"open Gmail in Chrome\", \"open YouTube in Chrome\"), call `open_url` with BOTH `url` and `browser` (e.g. `open_url(url=\"https://mail.google.com\", browser=\"Google Chrome\")`) directly in ONE tool call—never omit `browser` when a browser was named.",
    "Whenever the user asks to open, switch to, or focus an app (such as Google Chrome, Safari, WhatsApp, Premiere Pro, After Effects, Blender, CapCut, Antigravity, LinkedIn, or System Settings), call `open_app` directly—Mac Bridge resolves full bundle paths automatically via `app_index`. Use `list_apps` if you need to check what apps are installed on this Mac.",
    "VOICE ROUTINES (`run_routine`): Whenever the user asks to start or activate a named workspace routine or mode (e.g. \"start Editing Mode\", \"turn on Study Mode\", \"run my Focus routine\"), invoke `run_routine(name=...)` in ONE tool call instead of calling `open_app` repeatedly.",
    "For multi-step visual guidance, pass `step` (1, 2, 3...) and a short `caption` (e.g. \"Step 1 · Click Send\" or \"WhatsApp · Dock\") to `annotate` so the overlay draws numbered glass callout pins.",
    "If the user asks to click or type inside another app (Chrome, Safari, VS Code, etc.) and it is NOT currently frontmost, call `open_app` FIRST to bring that app to the front, wait for the next clean frame, and only then click inside it. NEVER click coordinates inside the Skydive UI itself (`is_skydive_ui: true` or `localhost:3000`).",
    "ONLY call `get_desktop_state` when the user explicitly asks to circle/click a Dock icon or disambiguate between visible windows—never call it on ordinary voice questions or `open_app` calls.",
    screenRule,
    modeRule,
    "When a user interrupts you while speaking, stop immediately and respond to their new request.",
    "Use `clear_annotations` once a highlighted step is completed or no longer relevant.",
  ].join(" ");
}

interface ClientMessage {
  type:
    | "start"
    | "audio"
    | "video"
    | "text"
    | "mode_update"
    | "screen_state"
    | "tool_response"
    | "stop";
  config?: {
    mode?: "guide" | "act";
    screenSharing?: boolean;
    proactiveVideo?: boolean;
    thinkingLevel?: "MINIMAL" | "LOW";
    voiceName?: string;
    languageCode?: string;
    apiKey?: string;
    activeSpeaker?: ActiveSpeakerConfig;
  };
  data?: string;
  text?: string;
  mode?: "guide" | "act";
  active?: boolean;
  id?: string;
  name?: string;
  response?: Record<string, unknown>;
}

function safeSend(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  return "Unknown Gemini Live error";
}

async function createApp(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      model: "gemini-4-live",
      keyConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  // In-memory BYOK Gemini API key validator (never logs or stores the key).
  app.post("/api/test-key", async (req, res) => {
    const rawKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
    if (!rawKey || rawKey.length < 10) {
      res.status(400).json({ ok: false, error: "Please enter a valid Gemini API key." });
      return;
    }
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const resp = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
        {
          headers: { "x-goog-api-key": rawKey },
          signal: controller.signal,
        },
      );
      clearTimeout(timeout);
      if (resp.ok) {
        res.json({ ok: true });
      } else {
        const msg =
          resp.status === 400 || resp.status === 401 || resp.status === 403
            ? "Invalid or unauthorized Gemini API key."
            : `Gemini API returned HTTP ${resp.status}.`;
        res.status(400).json({ ok: false, error: msg });
      }
    } catch {
      res.status(502).json({ ok: false, error: "Could not reach Gemini API to validate key." });
    }
  });

  // Serve MediaPipe Audio WASM + YAMNet model directly via Express BEFORE Vite middleware
  // (and before production catch-all routes) so requests like ?import never hit Vite's transform check.
  const mediaPipePublicDir = path.join(APP_ROOT, "public/mediapipe-wasm");
  const mediaPipeDistDir = path.join(APP_ROOT, "dist/mediapipe-wasm");
  const mediaPipeWasmDir = fs.existsSync(mediaPipePublicDir) ? mediaPipePublicDir : mediaPipeDistDir;
  if (fs.existsSync(mediaPipeWasmDir)) {
    app.use(
      "/mediapipe-wasm",
      express.static(mediaPipeWasmDir, {
        fallthrough: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".js")) {
            res.setHeader("Content-Type", "application/javascript; charset=utf-8");
          } else if (filePath.endsWith(".wasm")) {
            res.setHeader("Content-Type", "application/wasm");
          } else if (filePath.endsWith(".tflite")) {
            res.setHeader("Content-Type", "application/octet-stream");
          }
        },
      }),
    );
  }

  if (IS_PROD) {
    const distDir = path.join(APP_ROOT, "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distDir, "index.html"));
      });
    }
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  const server = http.createServer(app);
  // Disable per-message compression for minimal CPU latency on small 20–40ms PCM audio packets.
  const wss = new WebSocketServer({
    server,
    path: "/ws/live",
    perMessageDeflate: false,
  });

  wss.on("connection", (clientWs, req) => {
    // Disable Nagle's algorithm so tiny audio frames flush immediately over TCP.
    req.socket?.setNoDelay?.(true);
    console.log("[Live] client connected", { remote: req.socket?.remoteAddress });
    let activeSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosing = false;
    let isStarting = false;
    let currentMode: "guide" | "act" = "guide";
    let isScreenSharing = false;
    let currentSpeaker: ActiveSpeakerConfig | undefined;
    const seenToolCallIds = new Set<string>();
    let lastTurnInputAtMs: number | null = null;
    let firstAudioLoggedForTurn = false;

    const closeSession = () => {
      seenToolCallIds.clear();
      if (activeSession) {
        try {
          activeSession.close();
        } catch {
          // Ignore already-closed session errors during teardown.
        }
        activeSession = null;
      }
    };

    const startLiveSession = async (cfg: NonNullable<ClientMessage["config"]>) => {
      if (isStarting) return;
      const hasSessionKey =
        typeof cfg.apiKey === "string" && cfg.apiKey.trim().length >= 10;
      const envKey = process.env.GEMINI_API_KEY?.trim() || "";
      const keySource = hasSessionKey ? "session" : envKey ? "env" : "missing";
      const sessionKey = hasSessionKey ? cfg.apiKey!.trim() : envKey;

      console.log(`[Live] apiKey source: ${keySource}`);

      if (!sessionKey) {
        console.error("[Live] aborting: no API key in Keychain or .env");
        safeSend(clientWs, {
          type: "status",
          status: "error",
          message:
            "No Gemini API key configured. Add yours in Setup & Keychain or set GEMINI_API_KEY in .env.",
        });
        return;
      }

      const sessionAi =
        keySource === "env"
          ? liveAi
          : new GoogleGenAI({
              apiKey: sessionKey,
              apiVersion: "v1beta",
              httpOptions: {
                headers: {
                  "User-Agent": "aistudio-build",
                },
              },
            });

      isStarting = true;
      closeSession();
      safeSend(clientWs, { type: "status", status: "connecting" });

      const mode: "guide" | "act" = cfg.mode === "act" ? "act" : "guide";
      const screenSharing = cfg.screenSharing === true;
      currentMode = mode;
      isScreenSharing = screenSharing;
      currentSpeaker = cfg.activeSpeaker;
      const thinkingLevel =
        cfg.thinkingLevel === "LOW" ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL;
      const mediaResolution =
        thinkingLevel === ThinkingLevel.LOW
          ? MediaResolution.MEDIA_RESOLUTION_MEDIUM
          : MediaResolution.MEDIA_RESOLUTION_LOW;
      const voiceName =
        typeof cfg.voiceName === "string" && cfg.voiceName.length > 0 && cfg.voiceName.length <= 40
          ? cfg.voiceName
          : "Aoede";
      const languageCode =
        typeof cfg.languageCode === "string" &&
        cfg.languageCode.trim().length > 0 &&
        cfg.languageCode.trim().toLowerCase() !== "auto"
          ? cfg.languageCode.trim()
          : undefined;

      console.log("[Live] opening Gemini Live...", {
        model: "gemini-4-live",
        mode,
        screenSharing,
        thinkingLevel: cfg.thinkingLevel === "LOW" ? "LOW" : "MINIMAL",
        mediaResolution,
        voiceName,
        languageCode: languageCode ?? "auto",
        proactiveVideo: Boolean(cfg.proactiveVideo),
      });

      const liveConfig: LiveConnectConfig = {
        responseModalities: [Modality.AUDIO],
        mediaResolution,
        contextWindowCompression: {
          slidingWindow: {},
        },
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
          // In Auto mode, omit languageCode so gemini-4-live handles multilingual auto-detection natively.
          ...(languageCode ? { languageCode } : {}),
        },
        thinkingConfig: {
          thinkingLevel,
        },
        realtimeInputConfig: {
          automaticActivityDetection: {
            startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
            endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
            silenceDurationMs: 500,
            prefixPaddingMs: 150,
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        tools: [{ functionDeclarations: COMPUTER_USE_TOOLS }],
        systemInstruction: buildSystemInstruction(mode, screenSharing, currentSpeaker),
      };

      // Only pass proactivity when enabled; passing proactiveAudio: false errors on gemini-4-live.
      if (cfg.proactiveVideo) {
        liveConfig.proactivity = {
          proactiveAudio: true,
          proactiveVideo: true,
        } as LiveConnectConfig["proactivity"];
      }

      try {
        const session = await sessionAi.live.connect({
          model: "gemini-4-live",
          config: liveConfig,
          callbacks: {
            onopen: () => {
              if (!isClosing) {
                console.log("[ws/live] Gemini Live upstream socket opened");
              }
            },
            onmessage: (message: LiveServerMessage) => {
              if (isClosing) return;

              const content = message.serverContent;

              // Forward 24kHz PCM audio output parts ONLY.
              // Never forward modelTurn.parts[].text or thought parts when AUDIO modality is active,
              // because spoken outputTranscription already carries the exact reply text.
              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data && !part.thought) {
                  if (!firstAudioLoggedForTurn && lastTurnInputAtMs !== null) {
                    firstAudioLoggedForTurn = true;
                    console.log(`[perf] first audio chunk in ${Math.round(Date.now() - lastTurnInputAtMs)} ms`);
                  }
                  safeSend(clientWs, {
                    type: "audio",
                    data: part.inlineData.data,
                  });
                }
              }

              // Forward barge-in interruption signal
              if (content?.interrupted) {
                safeSend(clientWs, { type: "interrupted" });
              }

              // Forward live audio transcriptions (single source of truth for spoken text)
              if (content?.inputTranscription?.text) {
                safeSend(clientWs, {
                  type: "transcript",
                  role: "user",
                  text: content.inputTranscription.text,
                  final: true,
                });
              }

              if (content?.outputTranscription?.text) {
                safeSend(clientWs, {
                  type: "transcript",
                  role: "assistant",
                  text: content.outputTranscription.text,
                  final: true,
                });
              }

              // Forward explicit turn boundary so client resets active assistant transcript bubble
              if (content?.turnComplete) {
                lastTurnInputAtMs = null;
                firstAudioLoggedForTurn = false;
                safeSend(clientWs, { type: "turn_complete" });
              }

              // Forward interaction status (preferred over turnComplete for thinking mode)
              const status = content?.interactionStatus;
              if (status === InteractionStatus.IN_PROGRESS) {
                safeSend(clientWs, {
                  type: "interaction_status",
                  status: "IN_PROGRESS",
                });
              } else if (status === InteractionStatus.IDLE) {
                safeSend(clientWs, {
                  type: "interaction_status",
                  status: "IDLE",
                });
              }

              // Forward non-blocking tool calls to client action bridge (deduplicated by ID)
              for (const call of message.toolCall?.functionCalls ?? []) {
                const callId = call.id ?? `call_${Date.now()}`;
                if (seenToolCallIds.has(callId)) {
                  console.warn("[ws/live] skipped duplicate tool_call", { id: callId, name: call.name });
                  continue;
                }
                seenToolCallIds.add(callId);
                safeSend(clientWs, {
                  type: "tool_call",
                  id: callId,
                  name: call.name ?? "unknown",
                  args:
                    call.args && typeof call.args === "object"
                      ? (call.args as Record<string, unknown>)
                      : {},
                });
              }

              if (message.toolCallCancellation?.ids?.length) {
                safeSend(clientWs, {
                  type: "tool_call_cancelled",
                  ids: message.toolCallCancellation.ids,
                });
              }
            },
            onerror: (err: unknown) => {
              const message = extractErrorMessage(err);
              console.error("[ws/live] Gemini Live error:", message);
              if (!isClosing) {
                safeSend(clientWs, {
                  type: "status",
                  status: "error",
                  message,
                });
              }
            },
            onclose: (event?: { reason?: string; code?: number }) => {
              const code = event?.code;
              const reason = event?.reason?.trim() || "";
              console.log("[Live] Gemini Live closed", { code, reason: reason || undefined });
              const wasNeverReady = activeSession === null;
              activeSession = null;
              if (!isClosing) {
                const abnormal =
                  wasNeverReady || (typeof code === "number" && code !== 1000 && code !== 1005);
                const detail = reason
                  ? `Gemini Live closed (${code ?? "error"}): ${reason}`
                  : code && code !== 1000 && code !== 1005
                    ? `Gemini Live closed unexpectedly (code ${code}).`
                    : undefined;
                safeSend(clientWs, {
                  type: "status",
                  status: abnormal ? "error" : "closed",
                  ...(detail ? { message: detail } : {}),
                });
              }
            },
          },
        });

        if (isClosing) {
          session.close();
        } else {
          activeSession = session;
          console.log("[Live] ready");
          safeSend(clientWs, { type: "status", status: "connected" });
        }
      } catch (err) {
        const message = extractErrorMessage(err);
        console.error("[Live] Gemini Live connect failed:", message);
        safeSend(clientWs, {
          type: "status",
          status: "error",
          message: `Gemini Live failed: ${message}`,
        });
      } finally {
        isStarting = false;
      }
    };

    clientWs.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return;
      }

      if (msg.type === "start") {
        void startLiveSession(msg.config ?? {});
        return;
      }

      if (msg.type === "stop") {
        console.log("[ws/live] client requested stop");
        closeSession();
        safeSend(clientWs, { type: "status", status: "closed" });
        return;
      }

      if (!activeSession) {
        if (msg.type !== "audio" && msg.type !== "video") {
          console.warn("[ws/live] dropped message before session ready:", msg.type);
        }
        return;
      }

      try {
        if (msg.type === "audio" && typeof msg.data === "string") {
          activeSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        } else if (
          msg.type === "video" &&
          isScreenSharing &&
          typeof msg.data === "string" &&
          msg.data.length > 0
        ) {
          activeSession.sendRealtimeInput({
            video: {
              data: msg.data,
              mimeType: "image/jpeg",
            },
          });
        } else if (msg.type === "text" && typeof msg.text === "string" && msg.text.trim()) {
          const trimmed = msg.text.trim();
          lastTurnInputAtMs = Date.now();
          firstAudioLoggedForTurn = false;
          console.log("[ws/live] forwarding text prompt", { length: trimmed.length });
          activeSession.sendRealtimeInput({
            text: trimmed,
          });
        } else if (msg.type === "mode_update" && (msg.mode === "guide" || msg.mode === "act")) {
          currentMode = msg.mode;
          activeSession.sendContextUpdate({
            systemInstruction: buildSystemInstruction(currentMode, isScreenSharing, currentSpeaker),
          });
        } else if (msg.type === "screen_state" && typeof msg.active === "boolean") {
          isScreenSharing = msg.active;
          activeSession.sendContextUpdate({
            systemInstruction: buildSystemInstruction(currentMode, isScreenSharing, currentSpeaker),
          });
        } else if (
          msg.type === "tool_response" &&
          typeof msg.id === "string" &&
          typeof msg.name === "string"
        ) {
          const resp = msg.response ?? { status: "ok" };
          const isError =
            resp.status === "error" ||
            (typeof resp.error === "string" && resp.error.length > 0);
          const needsModelContinuation =
            msg.name === "get_desktop_state" ||
            msg.name === "get_ui_elements" ||
            msg.name === "list_apps" ||
            msg.name === "send_email" ||
            isError;
          // SILENT prevents redundant post-tool spoken/text replies on action success;
          // WHEN_IDLE lets Gemini use desktop/UI query results immediately or report errors.
          const scheduling = needsModelContinuation
            ? FunctionResponseScheduling.WHEN_IDLE
            : FunctionResponseScheduling.SILENT;
          console.log("[ws/live] forwarding tool_response", {
            id: msg.id,
            name: msg.name,
            scheduling,
          });
          activeSession.sendToolResponse({
            functionResponses: [
              {
                id: msg.id,
                name: msg.name,
                response: resp,
                scheduling,
              },
            ],
          });
        }
      } catch (err) {
        const message = extractErrorMessage(err);
        console.error("[ws/live] failed forwarding message:", msg.type, message);
        safeSend(clientWs, {
          type: "status",
          status: "error",
          message,
        });
      }
    });

    clientWs.on("close", (code, reason) => {
      console.log("[ws/live] client disconnected", {
        code,
        reason: reason?.toString() || undefined,
      });
      isClosing = true;
      closeSession();
    });

    clientWs.on("error", (err) => {
      console.error("[ws/live] client socket error:", extractErrorMessage(err));
      isClosing = true;
      closeSession();
    });
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Skydive server listening on http://localhost:${PORT}`);
  });
}

void createApp().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
