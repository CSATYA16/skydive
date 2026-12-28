const { app, BrowserWindow, screen } = require("electron");
const path = require("node:path");
const WebSocket = require("ws");

const OVERLAY_WS_URL = process.env.SKYDIVE_OVERLAY_WS || "ws://127.0.0.1:8765/overlay";
const RECONNECT_DELAY_MS = 1500;

let mainWindow = null;
let socket = null;
let reconnectTimer = null;
let isQuitting = false;

function computeOrbTopOffset(primaryDisplay) {
  const { bounds, workArea } = primaryDisplay;
  const topInset = Math.max(0, workArea.y - bounds.y);
  const orbTop = topInset > 0 ? topInset + 6 : 38;
  return { topInset, orbTop };
}

function sendDisplayMetrics(primaryDisplay) {
  const { topInset, orbTop } = computeOrbTopOffset(primaryDisplay);
  forwardToRenderer({ type: "display_metrics", topInset, orbTop });
}

function createOverlayWindow() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { x, y, width, height } = primaryDisplay.bounds;
  const { topInset, orbTop } = computeOrbTopOffset(primaryDisplay);

  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    type: "panel",
    hasShadow: false,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    focusable: false,
    skipTaskbar: true,
    enableLargerThanScreen: true,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, "screen-saver", 1);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // Explicitly enforce full primary display bounds (including menu bar & Dock, never workArea).
  win.setBounds({ x, y, width, height });
  console.log("[overlay] Primary display bounds:", { x, y, width, height, topInset, orbTop });

  win.loadFile(path.join(__dirname, "index.html"), {
    query: {
      topInset: String(topInset),
      orbTop: String(orbTop),
    },
  });
  win.webContents.once("did-finish-load", () => {
    if (!win.isDestroyed()) {
      win.setBounds({ x, y, width, height });
      sendDisplayMetrics(screen.getPrimaryDisplay());
    }
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  mainWindow = win;
}

function resizeToPrimaryDisplay() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const primaryDisplay = screen.getPrimaryDisplay();
  const { x, y, width, height } = primaryDisplay.bounds;
  mainWindow.setBounds({ x, y, width, height });
  mainWindow.setIgnoreMouseEvents(true);
  mainWindow.setAlwaysOnTop(true, "screen-saver", 1);
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  sendDisplayMetrics(primaryDisplay);
}

function forwardToRenderer(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("overlay-event", payload);
}

function scheduleReconnect() {
  if (isQuitting || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, RECONNECT_DELAY_MS);
}

function connectWebSocket() {
  if (isQuitting) return;
  if (socket) {
    try {
      socket.removeAllListeners();
      socket.close();
    } catch {
      // Ignore teardown errors.
    }
    socket = null;
  }

  let ws;
  try {
    ws = new WebSocket(OVERLAY_WS_URL);
  } catch (err) {
    console.warn("[overlay] Failed to create WebSocket:", err.message);
    scheduleReconnect();
    return;
  }

  socket = ws;

  ws.on("open", () => {
    console.log("[overlay] Connected to", OVERLAY_WS_URL);
  });

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg && typeof msg === "object") {
      forwardToRenderer(msg);
    }
  });

  ws.on("close", () => {
    if (socket === ws) {
      socket = null;
      if (!isQuitting) {
        console.log("[overlay] Disconnected — reconnecting...");
        scheduleReconnect();
      }
    }
  });

  ws.on("error", () => {
    // Close event handles reconnect cleanly.
  });
}

app.whenReady().then(() => {
  if (process.platform === "darwin" && app.dock) {
    app.dock.hide();
  }

  createOverlayWindow();
  connectWebSocket();

  screen.on("display-metrics-changed", resizeToPrimaryDisplay);
  screen.on("display-added", resizeToPrimaryDisplay);
  screen.on("display-removed", resizeToPrimaryDisplay);
});

app.on("before-quit", () => {
  isQuitting = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (socket) {
    try {
      socket.close();
    } catch {
      // Ignore teardown errors.
    }
    socket = null;
  }
});

app.on("window-all-closed", (event) => {
  event.preventDefault();
});
