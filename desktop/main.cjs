/* eslint-disable @typescript-eslint/no-require-imports */
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  session,
} = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");
const { checkForUpdates, downloadAndInstallUpdate } = require("./updater.cjs");

const BRIDGE_PORT = Number(process.env.SKYDIVE_BRIDGE_PORT || 8765);
const OVERLAY_WS_URL = `ws://127.0.0.1:${BRIDGE_PORT}/overlay`;
const APP_WS_URL = `ws://127.0.0.1:${BRIDGE_PORT}`;
const PREFERRED_PORT = Number(process.env.PORT || 3000);
const RECONNECT_DELAY_MS = 1500;

let mainWindow = null;
let overlayWindow = null;
let tray = null;
let serverProc = null;
let daemonProc = null;
let overlaySocket = null;
let controlSocket = null;
let overlayReconnectTimer = null;
let activePort = PREFERRED_PORT;
let overlayPaused = false;
let wakeListening = false;
let isQuitting = false;

function getAppRoot() {
  return app.isPackaged ? app.getAppPath() : path.resolve(__dirname, "..");
}

function getResourcesRoot() {
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "..");
}

function findAvailablePort(preferred) {
  return new Promise((resolve) => {
    const tryPort = (port) => {
      const server = net.createServer();
      server.once("error", () => {
        if (port !== 0) tryPort(0);
        else resolve(preferred);
      });
      server.once("listening", () => {
        const addr = server.address();
        const chosen = typeof addr === "object" && addr ? addr.port : preferred;
        server.close(() => resolve(chosen));
      });
      server.listen(port, "127.0.0.1");
    };
    tryPort(preferred);
  });
}

function waitForHealth(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const probe = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else if (Date.now() < deadline) {
          setTimeout(probe, 200);
        } else {
          reject(new Error(`Server health check returned ${res.statusCode}`));
        }
      });
      req.on("error", () => {
        if (Date.now() < deadline && !isQuitting) {
          setTimeout(probe, 200);
        } else {
          reject(new Error("Timed out waiting for Skydive backend server."));
        }
      });
    };
    probe();
  });
}

let lastBridgeError = null;
let bridgeBootstrapState = "idle"; // "idle" | "bootstrapping" | "ready" | "error"

function hasRequiredMacModules(pyBin) {
  try {
    const res = spawnSync(
      pyBin,
      ["-c", "import Quartz, websockets"],
      { stdio: "pipe", timeout: 4000, encoding: "utf8" },
    );
    if (res.status === 0) return { ok: true, missing: null };
    const stderr = String(res.stderr || res.stdout || "").trim();
    return { ok: false, missing: stderr.split("\n").pop() || "Missing Quartz/websockets" };
  } catch (err) {
    return { ok: false, missing: err?.message || "Python check failed" };
  }
}

function resolvePythonBin(bridgeDir) {
  if (process.platform === "win32") {
    const winCandidates = [
      path.join(bridgeDir, ".venv", "Scripts", "python.exe"),
      path.join(bridgeDir, "venv", "Scripts", "python.exe"),
      path.join(os.homedir(), ".skydive", "venv", "Scripts", "python.exe"),
      "python",
      "py",
    ];
    for (const bin of winCandidates) {
      if (bin === "python" || bin === "py" || fs.existsSync(bin)) {
        return bin;
      }
    }
    return "python";
  }

  // Exact macOS resolution order: bundled venv -> ~/.skydive/venv -> system python3.
  const candidates = [
    path.join(bridgeDir, ".venv", "bin", "python"),
    path.join(os.homedir(), ".skydive", "venv", "bin", "python"),
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "python3",
  ];
  for (const bin of candidates) {
    if (bin === "python3" || fs.existsSync(bin)) {
      return bin;
    }
  }
  return "python3";
}

function launchDaemonWithPython(pyBin, bridgeDir, daemonPath, bridgeLabel) {
  console.log(`[desktop] Starting ${bridgeLabel} daemon:`, pyBin, daemonPath);
  lastBridgeError = null;
  bridgeBootstrapState = "ready";
  daemonProc = spawn(pyBin, [daemonPath], {
    cwd: bridgeDir,
    env: {
      ...process.env,
      PYTHONUNBUFFERED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  daemonProc.stdout.on("data", (d) => process.stdout.write(`[daemon] ${d}`));
  daemonProc.stderr.on("data", (d) => {
    const text = String(d);
    process.stderr.write(`[daemon] ${text}`);
    const match = text.match(/(ModuleNotFoundError:.*|ImportError:.*|Error:.*)/);
    if (match) {
      lastBridgeError = match[1].trim();
    }
  });
  daemonProc.on("exit", (code, sig) => {
    console.log(`[desktop] ${bridgeLabel} exited (code=${code}, signal=${sig})`);
    if (code && code !== 0 && !isQuitting && !lastBridgeError) {
      lastBridgeError = `${bridgeLabel} exited with code ${code}`;
    }
    daemonProc = null;
  });
}

function bootstrapUserVenvAndSpawn(basePython, bridgeDir, daemonPath, bridgeLabel) {
  const venvDir = path.join(os.homedir(), ".skydive", "venv");
  const venvPython = path.join(venvDir, "bin", "python");
  bridgeBootstrapState = "bootstrapping";
  lastBridgeError = "Installing macOS bridge dependencies into ~/.skydive/venv (first run)…";
  console.log("[desktop] Bootstrapping ~/.skydive/venv using", basePython);

  const reqFile = path.join(bridgeDir, "requirements.txt");
  const installArgs = fs.existsSync(reqFile)
    ? [
        "-m",
        "pip",
        "install",
        "--quiet",
        "websockets>=14.0",
        "pyobjc-framework-Quartz>=10.0",
        "pyobjc-framework-ApplicationServices>=10.0",
        "pyobjc-framework-Vision>=10.0",
      ]
    : [
        "-m",
        "pip",
        "install",
        "--quiet",
        "websockets>=14.0",
        "pyobjc-framework-Quartz>=10.0",
        "pyobjc-framework-ApplicationServices>=10.0",
        "pyobjc-framework-Vision>=10.0",
      ];

  const mkVenv = spawn(basePython, ["-m", "venv", venvDir], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  mkVenv.on("exit", (code) => {
    if (isQuitting) return;
    if (code !== 0 || !fs.existsSync(venvPython)) {
      bridgeBootstrapState = "error";
      lastBridgeError = `Could not create ~/.skydive/venv (exit ${code}). Run: pip3 install websockets pyobjc-framework-Quartz`;
      return;
    }
    const pip = spawn(venvPython, installArgs, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    pip.stderr.on("data", (d) => process.stderr.write(`[venv-pip] ${d}`));
    pip.on("exit", (pipCode) => {
      if (isQuitting) return;
      if (pipCode !== 0) {
        bridgeBootstrapState = "error";
        lastBridgeError = "Failed installing macOS dependencies into ~/.skydive/venv.";
        return;
      }
      launchDaemonWithPython(venvPython, bridgeDir, daemonPath, bridgeLabel);
    });
  });
}

function spawnDaemon() {
  const bridgeFolder = process.platform === "win32" ? "win_bridge" : "mac_bridge";
  const bridgeLabel = process.platform === "win32" ? "Windows Bridge" : "Mac Bridge";
  const bridgeDir = path.join(getResourcesRoot(), bridgeFolder);
  const daemonPath = path.join(bridgeDir, "daemon.py");
  if (!fs.existsSync(daemonPath)) {
    lastBridgeError = `${bridgeFolder}/daemon.py not found at ${daemonPath}`;
    bridgeBootstrapState = "error";
    console.warn(`[desktop] ${lastBridgeError}`);
    return;
  }

  const pyBin = resolvePythonBin(bridgeDir);
  if (process.platform === "darwin") {
    const check = hasRequiredMacModules(pyBin);
    if (!check.ok) {
      console.warn(`[desktop] ${pyBin} missing required modules (${check.missing})`);
      // If a user venv already exists but is broken or missing deps, re-install into it.
      const basePy =
        fs.existsSync("/opt/homebrew/bin/python3")
          ? "/opt/homebrew/bin/python3"
          : fs.existsSync("/usr/local/bin/python3")
            ? "/usr/local/bin/python3"
            : "python3";
      bootstrapUserVenvAndSpawn(basePy, bridgeDir, daemonPath, bridgeLabel);
      return;
    }
  }

  launchDaemonWithPython(pyBin, bridgeDir, daemonPath, bridgeLabel);
}

function spawnServer(port) {
  const appRoot = getAppRoot();
  const bundledServer = path.join(appRoot, "dist-server", "server.mjs");
  const userSkydiveEnv = path.join(os.homedir(), ".skydive", ".env");

  if (!fs.existsSync(bundledServer)) {
    console.error("[desktop] Bundled server not found at", bundledServer);
    return;
  }

  console.log(`[desktop] Starting Skydive server on http://127.0.0.1:${port}`);
  serverProc = spawn(process.execPath, [bundledServer], {
    cwd: appRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production",
      PORT: String(port),
      SKYDIVE_APP_ROOT: appRoot,
      SKYDIVE_USER_ENV: userSkydiveEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  serverProc.stdout.on("data", (d) => process.stdout.write(`[server] ${d}`));
  serverProc.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  serverProc.on("exit", (code, sig) => {
    console.log(`[desktop] Server exited (code=${code}, signal=${sig})`);
    serverProc = null;
  });
}

function computeOrbTopOffset(primaryDisplay) {
  const { bounds, workArea } = primaryDisplay;
  const topInset = Math.max(0, workArea.y - bounds.y);
  const orbTop = topInset > 0 ? topInset + 6 : 38;
  return { topInset, orbTop };
}

function forwardToOverlay(payload) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  overlayWindow.webContents.send("overlay-event", payload);
}

function createOverlayWindow() {
  const overlayDir = path.join(getAppRoot(), "overlay");
  const indexHtml = path.join(overlayDir, "index.html");
  const preloadJs = path.join(overlayDir, "preload.js");
  if (!fs.existsSync(indexHtml)) {
    console.warn("[desktop] overlay/index.html missing at", indexHtml);
    return;
  }

  const primaryDisplay = screen.getPrimaryDisplay();
  const { x, y, width, height } = primaryDisplay.bounds;
  const { topInset, orbTop } = computeOrbTopOffset(primaryDisplay);

  const isMac = process.platform === "darwin";
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    ...(isMac ? { type: "panel", enableLargerThanScreen: true } : {}),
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
    backgroundColor: "#00000000",
    webPreferences: {
      preload: preloadJs,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, "screen-saver", 1);
  if (isMac) {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  win.setBounds({ x, y, width, height });

  win.loadFile(indexHtml, {
    query: { topInset: String(topInset), orbTop: String(orbTop) },
  });

  win.webContents.once("did-finish-load", () => {
    if (!win.isDestroyed()) {
      win.setBounds({ x, y, width, height });
      forwardToOverlay({ type: "display_metrics", topInset, orbTop });
    }
  });

  win.on("closed", () => {
    if (overlayWindow === win) overlayWindow = null;
  });

  overlayWindow = win;
}

function resizeOverlayToPrimaryDisplay() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  const primaryDisplay = screen.getPrimaryDisplay();
  const { x, y, width, height } = primaryDisplay.bounds;
  const { topInset, orbTop } = computeOrbTopOffset(primaryDisplay);
  overlayWindow.setBounds({ x, y, width, height });
  overlayWindow.setIgnoreMouseEvents(true);
  overlayWindow.setAlwaysOnTop(true, "screen-saver", 1);
  if (process.platform === "darwin") {
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  forwardToOverlay({ type: "display_metrics", topInset, orbTop });
}

function scheduleOverlayReconnect() {
  if (isQuitting || overlayReconnectTimer) return;
  overlayReconnectTimer = setTimeout(() => {
    overlayReconnectTimer = null;
    connectOverlayWebSocket();
  }, RECONNECT_DELAY_MS);
}

function connectOverlayWebSocket() {
  if (isQuitting) return;
  if (overlaySocket) {
    try {
      overlaySocket.removeAllListeners();
      overlaySocket.close();
    } catch {
      // Ignore cleanup errors.
    }
    overlaySocket = null;
  }

  let ws;
  try {
    ws = new WebSocket(OVERLAY_WS_URL);
  } catch {
    scheduleOverlayReconnect();
    return;
  }
  overlaySocket = ws;

  ws.on("message", (raw) => {
    if (overlayPaused) return;
    try {
      const msg = JSON.parse(raw.toString());
      if (msg && typeof msg === "object") {
        forwardToOverlay(msg);
      }
    } catch {
      // Ignore malformed messages.
    }
  });

  ws.on("close", () => {
    if (overlaySocket === ws) {
      overlaySocket = null;
      if (!isQuitting) scheduleOverlayReconnect();
    }
  });

  ws.on("error", () => {
    // Handled by close reconnect.
  });
}

function sendTrayWakeToggle() {
  wakeListening = !wakeListening;
  const mode = wakeListening ? "listen" : "off";
  const send = (ws) => {
    try {
      ws.send(JSON.stringify({ type: "wake_mode", mode }));
    } catch {
      // Ignore send failure.
    }
  };

  if (controlSocket && controlSocket.readyState === WebSocket.OPEN) {
    send(controlSocket);
  } else {
    try {
      const ws = new WebSocket(APP_WS_URL);
      controlSocket = ws;
      ws.on("open", () => send(ws));
      ws.on("close", () => {
        if (controlSocket === ws) controlSocket = null;
      });
      ws.on("error", () => {
        if (controlSocket === ws) controlSocket = null;
      });
    } catch {
      // Ignore connection error.
    }
  }
  rebuildTrayMenu();
}

function createMainWindow(port) {
  const isMac = process.platform === "darwin";
  const iconPath = path.join(getAppRoot(), "overlay", "skydive-logo.png");
  const win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    title: "Skydive",
    titleBarStyle: isMac ? "hiddenInset" : "default",
    ...(isMac ? { trafficLightPosition: { x: 16, y: 20 } } : {}),
    backgroundColor: "#06080f",
    show: false,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (isMac) {
    win.webContents.on("dom-ready", () => {
      win.webContents
        .executeJavaScript("document.documentElement.classList.add('is-electron-mac')")
        .catch(() => undefined);
    });
  }

  win.once("ready-to-show", () => {
    win.show();
  });

  win.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.loadURL(`http://127.0.0.1:${port}`);
  mainWindow = win;
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(activePort);
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

function rebuildTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: "Open Skydive", click: () => showMainWindow() },
    { label: "Check for Updates...", click: () => void runInteractiveUpdateCheck() },
    { type: "separator" },
    {
      label: wakeListening ? "Stop Wake Listening" : "Start Wake Listening",
      click: () => sendTrayWakeToggle(),
    },
    {
      label: overlayPaused ? "Resume Overlay" : "Pause Overlay",
      click: () => {
        overlayPaused = !overlayPaused;
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          if (overlayPaused) overlayWindow.hide();
          else overlayWindow.showInactive();
        }
        rebuildTrayMenu();
      },
    },
    { type: "separator" },
    {
      label: "Quit Skydive",
      accelerator: "CmdOrCtrl+Q",
      click: () => quitSkydive(),
    },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  const logoPath = path.join(getAppRoot(), "overlay", "skydive-logo.png");
  let image = nativeImage.createEmpty();
  if (fs.existsSync(logoPath)) {
    image = nativeImage.createFromPath(logoPath).resize({ width: 18, height: 18 });
  }
  tray = new Tray(image);
  tray.setToolTip("Skydive — macOS Copilot");
  tray.on("click", () => showMainWindow());
  rebuildTrayMenu();
}

let isForceExiting = false;

function stopChildrenAndExit() {
  if (isForceExiting) return;
  isForceExiting = true;
  isQuitting = true;

  if (overlayReconnectTimer) {
    clearTimeout(overlayReconnectTimer);
    overlayReconnectTimer = null;
  }
  for (const sock of [overlaySocket, controlSocket]) {
    if (sock) {
      try {
        sock.removeAllListeners();
        sock.terminate();
      } catch {
        // Ignore teardown errors.
      }
    }
  }
  overlaySocket = null;
  controlSocket = null;

  // Destroy the non-closable overlay window so it can never block macOS quit.
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try {
      overlayWindow.setClosable(true);
      overlayWindow.destroy();
    } catch {
      // Ignore teardown errors.
    }
    overlayWindow = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.destroy();
    } catch {
      // Ignore teardown errors.
    }
    mainWindow = null;
  }

  const procs = [
    { proc: serverProc, name: "server" },
    { proc: daemonProc, name: process.platform === "win32" ? "win_bridge daemon" : "mac_bridge daemon" },
  ].filter((item) => item.proc && item.proc.exitCode === null);

  if (process.platform === "win32") {
    for (const { proc, name } of procs) {
      try {
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        console.log(`[desktop] Terminated ${name} tree (pid=${proc.pid})`);
      } catch {
        // Ignore already exited.
      }
    }
    process.exit(0);
    return;
  }

  for (const { proc, name } of procs) {
    try {
      proc.stdout?.destroy();
      proc.stderr?.destroy();
      proc.kill("SIGTERM");
      console.log(`[desktop] Sent SIGTERM to ${name} (pid=${proc.pid})`);
    } catch {
      // Ignore already exited.
    }
  }

  if (procs.length === 0) {
    process.exit(0);
    return;
  }

  const startedAt = Date.now();
  const checkTimer = setInterval(() => {
    const stillAlive = procs.filter(
      ({ proc }) => proc && proc.exitCode === null && proc.signalCode === null,
    );
    if (stillAlive.length === 0) {
      clearInterval(checkTimer);
      process.exit(0);
      return;
    }
    if (Date.now() - startedAt >= 800) {
      clearInterval(checkTimer);
      for (const { proc, name } of stillAlive) {
        try {
          proc.kill("SIGKILL");
          console.log(`[desktop] Force-killed ${name} (pid=${proc.pid})`);
        } catch {
          // Ignore already exited.
        }
      }
      process.exit(0);
    }
  }, 50);
  checkTimer.unref?.();
}

function quitSkydive() {
  isQuitting = true;
  stopChildrenAndExit();
}

function createAppMenu() {
  const isMac = process.platform === "darwin";
  const template = [
    ...(isMac
      ? [
          {
            label: "Skydive",
            submenu: [
              { role: "about", label: "About Skydive" },
              {
                label: "Check for Updates...",
                click: () => void runInteractiveUpdateCheck(),
              },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              {
                label: "Quit Skydive",
                accelerator: "Command+Q",
                click: () => quitSkydive(),
              },
            ],
          },
        ]
      : []),
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { label: "Open Skydive", click: () => showMainWindow() },
        { role: "minimize" },
        { role: "close" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let latestUpdateInfo = null;

async function runSilentUpdateCheck() {
  const result = await checkForUpdates(app.getVersion(), getAppRoot());
  if (result.updateAvailable && mainWindow && !mainWindow.isDestroyed()) {
    latestUpdateInfo = result;
    mainWindow.webContents.send("updater:available", result);
  }
  return result;
}

async function runInteractiveUpdateCheck() {
  const result = await checkForUpdates(app.getVersion(), getAppRoot());
  if (!result.configured) {
    await dialog.showMessageBox({
      type: "info",
      title: "Updates Not Configured",
      message: "GitHub Releases repository is not configured yet.",
      detail: 'Add a "repository" field to package.json (or set SKYDIVE_UPDATE_REPO) to enable automatic updates.',
    });
    return;
  }
  if (result.error) {
    await dialog.showMessageBox({
      type: "warning",
      title: "Update Check Failed",
      message: "Could not check for updates right now.",
      detail: result.error,
    });
    return;
  }
  if (result.updateAvailable) {
    latestUpdateInfo = result;
    showMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("updater:available", result);
    }
    return;
  }
  await dialog.showMessageBox({
    type: "info",
    title: "You're Up to Date",
    message: `Skydive v${result.currentVersion} is the latest version.`,
  });
}

function registerUpdaterIpc() {
  ipcMain.handle("bridge:status", async () => ({
    state: bridgeBootstrapState,
    error: lastBridgeError,
    running: Boolean(daemonProc && daemonProc.exitCode === null),
  }));

  ipcMain.handle("updater:check", async () => {
    const res = await checkForUpdates(app.getVersion(), getAppRoot());
    if (res.updateAvailable) latestUpdateInfo = res;
    return res;
  });

  ipcMain.handle("updater:download-and-install", async (_event, rawUrl) => {
    const url = typeof rawUrl === "string" && rawUrl ? rawUrl : latestUpdateInfo?.downloadUrl;
    const outcome = await downloadAndInstallUpdate(url, process.pid, (pct) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("updater:progress", pct);
      }
    });
    if (outcome.started) {
      isQuitting = true;
      setTimeout(() => app.quit(), 150);
    }
    return outcome;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showMainWindow());

  app.whenReady().then(async () => {
    // Enable native Electron screen sharing (getDisplayMedia) and media permissions.
    if (session?.defaultSession) {
      session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
        if (permission === "media" || permission === "display-capture") {
          return true;
        }
        return false;
      });
      session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
        callback(permission === "media" || permission === "display-capture");
      });
      session.defaultSession.setDisplayMediaRequestHandler(
        async (_request, callback) => {
          try {
            const sources = await desktopCapturer.getSources({
              types: ["screen", "window"],
              thumbnailSize: { width: 1, height: 1 },
            });
            const primaryScreen =
              sources.find((s) => s.id.startsWith("screen:")) || sources[0];
            if (primaryScreen) {
              callback({ video: primaryScreen });
            } else {
              callback({});
            }
          } catch (err) {
            console.warn("[desktop] Display media capture error:", err?.message || err);
            callback({});
          }
        },
        { useSystemPicker: false },
      );
    }

    registerUpdaterIpc();
    activePort = await findAvailablePort(PREFERRED_PORT);
    spawnDaemon();
    spawnServer(activePort);

    try {
      await waitForHealth(activePort, 15000);
    } catch (err) {
      console.error("[desktop] Backend readiness warning:", err.message);
    }

    createOverlayWindow();
    connectOverlayWebSocket();
    createAppMenu();
    createMainWindow(activePort);
    createTray();

    setTimeout(() => void runSilentUpdateCheck(), 5000);

    screen.on("display-metrics-changed", resizeOverlayToPrimaryDisplay);
    screen.on("display-added", resizeOverlayToPrimaryDisplay);
    screen.on("display-removed", resizeOverlayToPrimaryDisplay);
  });

  app.on("activate", () => showMainWindow());

  app.on("window-all-closed", () => {
    if (isQuitting) {
      stopChildrenAndExit();
    }
  });

  app.on("before-quit", (event) => {
    isQuitting = true;
    if (!isForceExiting) {
      event.preventDefault();
      stopChildrenAndExit();
    }
  });
}
