#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

PIDS=()
CLEANED_UP=0

cleanup() {
  if [[ "$CLEANED_UP" -eq 1 ]]; then
    return
  fi
  CLEANED_UP=1
  echo ""
  echo "Stopping Skydive services..."
  for pid in "${PIDS[@]:-}"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
  echo "All Skydive services stopped."
}

trap cleanup EXIT INT TERM

if [[ ! -x "$ROOT_DIR/mac_bridge/.venv/bin/python" ]]; then
  echo "Missing mac_bridge/.venv. Create it and install mac_bridge/requirements.txt first."
  exit 1
fi

if [[ ! -d "$ROOT_DIR/overlay/node_modules/electron" ]]; then
  echo "Missing overlay/node_modules/electron. Run 'npm install' inside overlay/ first."
  exit 1
fi

echo "========================================="
echo "  Skydive Native macOS Copilot Launcher"
echo "========================================="

# 1. Start local macOS Quartz control daemon (ws://localhost:8765)
"$ROOT_DIR/mac_bridge/.venv/bin/python" "$ROOT_DIR/mac_bridge/daemon.py" &
DAEMON_PID=$!
PIDS+=("$DAEMON_PID")
echo "[1/3] Mac Bridge daemon starting (pid $DAEMON_PID) -> ws://localhost:8765"

sleep 0.6

# 2. Start transparent click-through Electron overlay
(cd "$ROOT_DIR/overlay" && npm start) &
OVERLAY_PID=$!
PIDS+=("$OVERLAY_PID")
echo "[2/3] Click-through overlay starting (pid $OVERLAY_PID) -> ws://localhost:8765/overlay"

# 3. Start Skydive web server (http://localhost:3000)
PORT=3000 npm run dev &
WEB_PID=$!
PIDS+=("$WEB_PID")
echo "[3/3] Web server starting (pid $WEB_PID) -> http://localhost:3000"

echo ""
echo "Ready! Open http://localhost:3000 and switch the dock to 'Mac Bridge'."
echo "Press Ctrl+C to stop all 3 services cleanly."
echo ""

wait
