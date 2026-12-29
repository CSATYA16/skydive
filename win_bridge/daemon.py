#!/usr/bin/env python3
"""Skydive local Windows control daemon (WebSocket server + UIA / Win32 bridge).

Mirrors the exact WebSocket API contract of `mac_bridge/daemon.py` so the
React/Electron frontend and transparent overlay work unchanged on Windows:
  - ws://127.0.0.1:8765          (Web app ActionBridge tool calls & RPCs)
  - ws://127.0.0.1:8765/overlay  (Click-through Electron overlay)

Local config, vault metadata, and voiceprints live under `%USERPROFILE%\\.skydive\\`
(never committed or bundled inside installers).
"""

from __future__ import annotations

import asyncio
import difflib
import json
import logging
import os
import re
import signal
import subprocess
import time
import urllib.parse
import webbrowser
from pathlib import Path
from typing import Any, Set

import websockets
from websockets.asyncio.server import ServerConnection

try:
    import pyautogui  # type: ignore

    pyautogui.FAILSAFE = False
except Exception:
    pyautogui = None

try:
    from pywinauto import Desktop  # type: ignore
except Exception:
    Desktop = None

try:
    import win32con  # type: ignore
    import win32gui  # type: ignore
    import win32process  # type: ignore
except Exception:
    win32con = None
    win32gui = None
    win32process = None

HOST = "127.0.0.1"
PORT = int(os.environ.get("SKYDIVE_BRIDGE_PORT", "8765"))
SKYDIVE_HOME = Path(os.path.join(os.path.expanduser("~"), ".skydive"))
VOICEPRINT_PATH = SKYDIVE_HOME / "owner_voiceprint.json"
KEYS_STORE_PATH = SKYDIVE_HOME / "keys.json"

logging.basicConfig(
    level=logging.INFO,
    format="[win-bridge] %(asctime)s %(levelname)s: %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("skydive-win-bridge")

APP_ALIASES: dict[str, str] = {
    "chrome": "chrome",
    "google chrome": "chrome",
    "edge": "msedge",
    "microsoft edge": "msedge",
    "firefox": "firefox",
    "brave": "brave",
    "vscode": "code",
    "vs code": "code",
    "visual studio code": "code",
    "code": "code",
    "notepad": "notepad",
    "notes": "notepad",
    "calculator": "calc",
    "calc": "calc",
    "explorer": "explorer",
    "file explorer": "explorer",
    "finder": "explorer",
    "terminal": "wt",
    "windows terminal": "wt",
    "cmd": "cmd",
    "command prompt": "cmd",
    "powershell": "powershell",
    "settings": "ms-settings:",
    "system settings": "ms-settings:",
    "whatsapp": "whatsapp:",
    "spotify": "spotify:",
    "discord": "discord",
    "slack": "slack",
    "premiere": "Adobe Premiere Pro",
    "premiere pro": "Adobe Premiere Pro",
    "after effects": "Adobe After Effects",
}

BROWSER_EXECUTABLES: dict[str, list[str]] = {
    "google chrome": [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        "chrome",
    ],
    "chrome": [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        "chrome",
    ],
    "microsoft edge": ["msedge"],
    "edge": ["msedge"],
    "firefox": ["firefox"],
    "brave browser": ["brave"],
    "brave": ["brave"],
}

ORB_STATE_PRIORITY: dict[str, int] = {
    "hidden": 0,
    "sleeping": 1,
    "listening": 2,
    "speaking": 3,
    "working": 4,
    "stopped": 5,
}


def clamp_normalized(value: Any, default: float = 500.0) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if num != num:
        return default
    return max(0.0, min(1000.0, num))


def get_screen_size() -> tuple[int, int]:
    if pyautogui is not None:
        try:
            w, h = pyautogui.size()
            return max(1, int(w)), max(1, int(h))
        except Exception:
            pass
    try:
        import ctypes

        user32 = ctypes.windll.user32  # type: ignore[attr-defined]
        return max(1, int(user32.GetSystemMetrics(0))), max(1, int(user32.GetSystemMetrics(1)))
    except Exception:
        return 1920, 1080


def norm_to_px(nx: Any, ny: Any) -> tuple[int, int]:
    sw, sh = get_screen_size()
    x = int(round((clamp_normalized(nx) / 1000.0) * sw))
    y = int(round((clamp_normalized(ny) / 1000.0) * sh))
    return max(0, min(sw - 1, x)), max(0, min(sh - 1, y))


def px_to_norm(px: float, py: float) -> tuple[int, int]:
    sw, sh = get_screen_size()
    nx = int(round(clamp_normalized((px / float(sw)) * 1000.0)))
    ny = int(round(clamp_normalized((py / float(sh)) * 1000.0)))
    return nx, ny


def normalize_key(key: str) -> str:
    k = key.strip().lower()
    mapping = {
        "command": "ctrl",
        "cmd": "ctrl",
        "super": "win",
        "meta": "win",
        "option": "alt",
        "opt": "alt",
        "control": "ctrl",
        "return": "enter",
        "delete": "backspace",
        "escape": "esc",
    }
    return mapping.get(k, k)


def _ensure_skydive_home() -> None:
    SKYDIVE_HOME.mkdir(parents=True, exist_ok=True)


def _load_json_store(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    try:
        if path.is_file():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return dict(default)


def _save_json_store(path: Path, payload: dict[str, Any]) -> None:
    _ensure_skydive_home()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    tmp.replace(path)


def _mask_key(api_key: str | None) -> str | None:
    if not api_key:
        return None
    s = api_key.strip()
    if not s:
        return None
    if len(s) <= 6:
        return "••••"
    return f"•••••{s[-4:]}"


def vault_get_key_status(user_id: str) -> dict[str, Any]:
    acct = (user_id or "local").strip() or "local"
    store = _load_json_store(KEYS_STORE_PATH, {})
    val = str(store.get(acct) or "").strip()
    configured = bool(val)
    return {
        "configured": configured,
        "source": "keychain" if configured else "none",
        "account": acct,
        "masked": _mask_key(val),
    }


def vault_get_key(user_id: str) -> dict[str, Any]:
    acct = (user_id or "local").strip() or "local"
    store = _load_json_store(KEYS_STORE_PATH, {})
    val = str(store.get(acct) or "").strip()
    return {"configured": bool(val), "api_key": val}


def vault_set_key(user_id: str, api_key: str) -> dict[str, Any]:
    cleaned = (api_key or "").strip()
    if len(cleaned) < 10:
        raise ValueError("API key appears too short.")
    acct = (user_id or "local").strip() or "local"
    store = _load_json_store(KEYS_STORE_PATH, {})
    store[acct] = cleaned
    _save_json_store(KEYS_STORE_PATH, store)
    return {
        "saved": True,
        "configured": True,
        "source": "keychain",
        "account": acct,
        "masked": _mask_key(cleaned),
    }


def vault_delete_key(user_id: str) -> dict[str, Any]:
    acct = (user_id or "local").strip() or "local"
    store = _load_json_store(KEYS_STORE_PATH, {})
    deleted = store.pop(acct, None) is not None
    _save_json_store(KEYS_STORE_PATH, store)
    return {
        "deleted": deleted,
        "configured": False,
        "source": "none",
        "account": acct,
    }


def resolve_effective_orb_state(entries: list[dict[str, Any]]) -> dict[str, Any]:
    if not entries:
        return {"type": "skydive_state", "state": "hidden"}

    def _rank(item: dict[str, Any]) -> tuple[int, float]:
        st = str(item.get("state") or "hidden")
        return (ORB_STATE_PRIORITY.get(st, 0), float(item.get("ts") or 0.0))

    winner = max(entries, key=_rank)
    payload: dict[str, Any] = {
        "type": "skydive_state",
        "state": str(winner.get("state") or "hidden"),
    }
    if winner.get("label"):
        payload["label"] = str(winner["label"])[:64]
    if winner.get("speakerName"):
        payload["speakerName"] = str(winner["speakerName"])[:40]
    return payload


def _normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", (text or "").lower())).strip()


def _fuzzy_score(query: str, candidate: str) -> float:
    q = _normalize_text(query)
    c = _normalize_text(candidate)
    if not q or not c:
        return 0.0
    if q == c:
        return 1.0
    if q in c:
        return 0.90
    if c in q and len(c) >= 3:
        return 0.84
    return difflib.SequenceMatcher(None, q, c).ratio()


def _get_frontmost_window_info() -> tuple[str, int | None]:
    if win32gui is None:
        return "", None
    try:
        hwnd = win32gui.GetForegroundWindow()
        title = str(win32gui.GetWindowText(hwnd) or "")
        return title, int(hwnd)
    except Exception:
        return "", None


def _collect_uia_elements(query: str = "", max_elements: int = 120) -> list[dict[str, Any]]:
    if Desktop is None:
        return []
    elements: list[dict[str, Any]] = []
    q = query.strip().lower()
    try:
        desk = Desktop(backend="uia")
        active = desk.top_window()
        for ctrl in active.descendants():
            if len(elements) >= max_elements:
                break
            try:
                name = str(ctrl.window_text() or "").strip()
                if not name:
                    continue
                if q and _fuzzy_score(q, name) < 0.55:
                    continue
                rect = ctrl.rectangle()
                w = rect.width()
                h = rect.height()
                if w < 4 or h < 4:
                    continue
                cx = rect.left + w / 2.0
                cy = rect.top + h / 2.0
                nx, ny = px_to_norm(cx, cy)
                nw, nh = px_to_norm(w, h)
                elements.append(
                    {
                        "role": str(ctrl.element_info.control_type or "Control"),
                        "title": name[:120],
                        "x": nx,
                        "y": ny,
                        "w": nw,
                        "h": nh,
                        "source": "uia",
                    }
                )
            except Exception:
                continue
    except Exception as exc:
        log.debug("UIA traversal skipped: %s", exc)
    return elements


def locate_uia_target(query: str, min_score: float = 0.65) -> dict[str, Any] | None:
    items = _collect_uia_elements(query="")
    best: dict[str, Any] | None = None
    best_score = 0.0
    for item in items:
        score = _fuzzy_score(query, str(item.get("title") or ""))
        if score >= min_score and score > best_score:
            best_score = score
            best = {
                "matched_text": item["title"],
                "source": "uia",
                "role": item["role"],
                "x": item["x"],
                "y": item["y"],
                "w": item["w"],
                "h": item["h"],
                "score": round(score, 4),
            }
    return best


def perform_open_app(args: dict[str, Any]) -> dict[str, Any]:
    raw_name = str(args.get("app_name", "")).strip()
    if not raw_name:
        raise ValueError("open_app requires a non-empty 'app_name'")
    target = APP_ALIASES.get(raw_name.lower(), raw_name)

    try:
        if hasattr(os, "startfile"):
            os.startfile(target)  # type: ignore[attr-defined]
        else:
            subprocess.Popen([target], shell=False)
    except Exception:
        # Fallback to Windows `start` shell launcher.
        subprocess.Popen(["cmd", "/c", "start", "", target], shell=False)
    return {"app_name": raw_name, "target": target}


def perform_open_url(args: dict[str, Any]) -> dict[str, Any]:
    raw_url = str(args.get("url", "")).strip()
    if not raw_url:
        raise ValueError("open_url requires a non-empty 'url'")
    url = raw_url if "://" in raw_url else f"https://{raw_url}"
    browser_raw = str(args.get("browser", "") or "").strip().lower()

    if browser_raw:
        candidates = BROWSER_EXECUTABLES.get(browser_raw, [browser_raw])
        for exe in candidates:
            try:
                if os.path.isabs(exe) and not os.path.exists(exe):
                    continue
                subprocess.Popen([exe, url], shell=False)
                return {"url": url, "browser": browser_raw}
            except Exception:
                continue

    if hasattr(os, "startfile"):
        os.startfile(url)  # type: ignore[attr-defined]
    else:
        webbrowser.open(url)
    return {"url": url, **({"browser": browser_raw} if browser_raw else {})}


def perform_get_desktop_state() -> dict[str, Any]:
    front_title, _ = _get_frontmost_window_info()
    visible_windows: list[dict[str, Any]] = []
    if win32gui is not None:
        def _enum_cb(hwnd: int, _ctx: Any) -> None:
            try:
                if not win32gui.IsWindowVisible(hwnd):
                    return
                title = str(win32gui.GetWindowText(hwnd) or "").strip()
                if not title:
                    return
                left, top, right, bottom = win32gui.GetWindowRect(hwnd)
                if (right - left) < 60 or (bottom - top) < 60:
                    return
                x1, y1 = px_to_norm(left, top)
                x2, y2 = px_to_norm(right, bottom)
                entry: dict[str, Any] = {
                    "app": title,
                    "title": title,
                    "bounds": {
                        "x": x1,
                        "y": y1,
                        "width": max(0, x2 - x1),
                        "height": max(0, y2 - y1),
                    },
                }
                if "localhost:3000" in title.lower() or "skydive" in title.lower():
                    entry["is_skydive_ui"] = True
                visible_windows.append(entry)
            except Exception:
                return

        try:
            win32gui.EnumWindows(_enum_cb, None)
        except Exception:
            pass

    return {
        "frontmost_app": front_title,
        "visible_windows": visible_windows[:30],
        "dock_icons": [],
    }


def perform_click(args: dict[str, Any]) -> tuple[dict[str, Any], float, float]:
    nx = clamp_normalized(args.get("x", 500))
    ny = clamp_normalized(args.get("y", 500))
    target_text = str(args.get("target_text", "") or "").strip()
    snapped: dict[str, Any] | None = None
    if target_text:
        snapped = locate_uia_target(target_text)
        if snapped is not None:
            nx = float(snapped["x"])
            ny = float(snapped["y"])

    px, py = norm_to_px(nx, ny)
    button = str(args.get("button", "left")).lower()
    if pyautogui is not None:
        if button == "right":
            pyautogui.rightClick(px, py)
        elif button == "double":
            pyautogui.doubleClick(px, py)
        else:
            pyautogui.click(px, py)

    data: dict[str, Any] = {"x": round(nx), "y": round(ny)}
    if snapped is not None:
        data["matched_text"] = snapped["matched_text"]
        data["source"] = "uia"
        data["score"] = snapped["score"]
    return data, nx, ny


def perform_type_text(args: dict[str, Any]) -> None:
    text = str(args.get("text", ""))
    press_enter = bool(args.get("press_enter", False))
    if pyautogui is not None:
        if text:
            pyautogui.write(text, interval=0.01)
        if press_enter:
            time.sleep(0.08)
            pyautogui.press("enter")


def perform_press_hotkey(args: dict[str, Any]) -> None:
    raw_keys = args.get("keys", [])
    if not isinstance(raw_keys, list) or not raw_keys:
        raise ValueError("press_hotkey requires a non-empty 'keys' array")
    keys = [normalize_key(str(k)) for k in raw_keys if str(k).strip()]
    if pyautogui is not None and keys:
        pyautogui.hotkey(*keys)


def perform_scroll(args: dict[str, Any]) -> None:
    px, py = norm_to_px(args.get("x", 500), args.get("y", 500))
    dy = int(round(float(args.get("dy", 0))))
    if pyautogui is not None:
        pyautogui.moveTo(px, py)
        pyautogui.scroll(-dy)


def perform_send_email(args: dict[str, Any]) -> dict[str, Any]:
    to = re.sub(r"\s+", "", str(args.get("to", "")).strip())
    subject = str(args.get("subject", "")).strip()
    body = str(args.get("body", ""))
    browser = str(args.get("browser", "Google Chrome") or "Google Chrome")
    params = urllib.parse.urlencode(
        {"view": "cm", "fs": "1", "tf": "1", "to": to, "su": subject, "body": body}
    )
    url = f"https://mail.google.com/mail/?{params}"
    perform_open_url({"url": url, "browser": browser})
    return {"ok": True, "step": "composed", "to": to, "subject": subject, "browser": browser}


def perform_confirm_send_email() -> dict[str, Any]:
    hit = locate_uia_target("Send")
    if hit is not None:
        perform_click({"x": hit["x"], "y": hit["y"], "button": "left"})
        return {"ok": True, "step": "sent", "method": "uia_button", "x": hit["x"], "y": hit["y"]}
    if pyautogui is not None:
        pyautogui.hotkey("ctrl", "enter")
    return {"ok": True, "step": "sent", "method": "ctrl_enter"}


class WindowsBridgeServer:
    def __init__(self) -> None:
        self.app_clients: Set[ServerConnection] = set()
        self.overlay_clients: Set[ServerConnection] = set()
        self.client_orb_states: dict[str, dict[str, Any]] = {}
        self._ws_client_ids: dict[ServerConnection, str] = {}
        self._last_overlay_orb_payload: dict[str, Any] | None = None
        self.loop: asyncio.AbstractEventLoop | None = None
        self.cancel_epoch = 0

    async def broadcast_json(
        self, clients: Set[ServerConnection], payload: dict[str, Any]
    ) -> None:
        if not clients:
            return
        encoded = json.dumps(payload)
        dead: list[ServerConnection] = []
        for ws in list(clients):
            try:
                await ws.send(encoded)
            except Exception:
                dead.append(ws)
        for ws in dead:
            clients.discard(ws)

    async def emit_action_toast(self, ok: bool, text: str) -> None:
        await self.broadcast_json(
            self.overlay_clients, {"type": "action_toast", "ok": ok, "text": text[:80]}
        )

    async def emit_click_pulse(self, x: float, y: float) -> None:
        await self.broadcast_json(
            self.overlay_clients,
            {"type": "click_pulse", "x": round(clamp_normalized(x), 1), "y": round(clamp_normalized(y), 1)},
        )

    async def _broadcast_effective_orb_state(self, force: bool = False) -> None:
        payload = resolve_effective_orb_state(list(self.client_orb_states.values()))
        if not force and payload == self._last_overlay_orb_payload:
            return
        self._last_overlay_orb_payload = payload
        await self.broadcast_json(self.overlay_clients, payload)

    def _voice_lock_status(self) -> dict[str, Any]:
        data = _load_json_store(VOICEPRINT_PATH, {})
        enrolled = isinstance(data.get("embedding"), list) and len(data["embedding"]) > 0
        model_path = SKYDIVE_HOME / "models" / "nemo_en_speakerverification_speakernet.onnx"
        return {
            "enrolled": enrolled,
            "enabled": bool(data.get("enabled", False) and enrolled),
            "sample_count": int(data.get("sample_count", 0) if enrolled else 0),
            "threshold": float(data.get("threshold", 0.65)),
            "model_available": model_path.is_file(),
            "store_path": str(VOICEPRINT_PATH),
        }

    def _ensure_win_speaker_extractor(self) -> Any:
        import urllib.request

        models_dir = SKYDIVE_HOME / "models"
        models_dir.mkdir(parents=True, exist_ok=True)
        model_name = "nemo_en_speakerverification_speakernet.onnx"
        model_path = models_dir / model_name
        if not model_path.is_file():
            url = (
                "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
                f"speaker-recongition-models/{model_name}"
            )
            tmp = model_path.with_suffix(".tmp")
            urllib.request.urlretrieve(url, tmp)
            tmp.replace(model_path)

        import sherpa_onnx  # type: ignore

        cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=str(model_path),
            num_threads=2,
            debug=False,
            provider="cpu",
        )
        return sherpa_onnx.SpeakerEmbeddingExtractor(cfg)

    def _extract_win_embedding(self, b64_pcm16: str) -> list[float]:
        import base64
        import numpy as np  # type: ignore

        raw = base64.b64decode(b64_pcm16)
        usable = (len(raw) // 2) * 2
        if usable < 12800:
            raise ValueError("Audio clip is too short for voice verification.")
        audio = np.frombuffer(raw[:usable], dtype="<i2").astype(np.float32) / 32768.0
        extractor = self._ensure_win_speaker_extractor()
        stream = extractor.create_stream()
        stream.accept_waveform(sample_rate=16000, waveform=audio)
        stream.input_finished()
        vec = np.asarray(extractor.compute(stream), dtype=np.float32)
        norm = float(np.linalg.norm(vec))
        if norm > 1e-8:
            vec = vec / norm
        return [round(float(x), 7) for x in vec.tolist()]

    async def handle_tool_call(self, ws: ServerConnection, data: dict[str, Any]) -> None:
        call_id = data.get("id")
        tool = data.get("tool")
        args = data.get("args") if isinstance(data.get("args"), dict) else {}
        if not isinstance(call_id, str) or not isinstance(tool, str):
            return

        if tool in ("vault_set_key", "voice_lock_enroll"):
            log.info("Tool call: %s (id=%s, redacted)", tool, call_id)
        else:
            log.info("Tool call: %s (id=%s)", tool, call_id)

        try:
            if tool == "vault_get_key_status":
                res = vault_get_key_status(str(args.get("user_id") or "local"))
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return
            if tool == "vault_get_key":
                res = vault_get_key(str(args.get("user_id") or "local"))
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return
            if tool == "vault_set_key":
                res = vault_set_key(str(args.get("user_id") or "local"), str(args.get("api_key") or ""))
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return
            if tool == "vault_delete_key":
                res = vault_delete_key(str(args.get("user_id") or "local"))
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return

            if tool == "get_permission_health":
                await ws.send(
                    json.dumps(
                        {
                            "id": call_id,
                            "status": "executed",
                            "data": {
                                "accessibility": True,
                                "microphone": True,
                                "screen_recording": True,
                            },
                        }
                    )
                )
                return

            if tool == "open_permission_settings":
                pane = str(args.get("pane") or "").lower()
                uri = {
                    "microphone": "ms-settings:privacy-microphone",
                    "accessibility": "ms-settings:easeofaccess",
                    "screen_recording": "ms-settings:privacy-graphics",
                }.get(pane, "ms-settings:privacy")
                if hasattr(os, "startfile"):
                    os.startfile(uri)  # type: ignore[attr-defined]
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": {"opened": True, "pane": pane}})
                )
                return

            if tool == "voice_lock_status":
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": self._voice_lock_status()})
                )
                return
            if tool in ("voice_lock_clear", "voice_lock_reset"):
                if VOICEPRINT_PATH.is_file():
                    VOICEPRINT_PATH.unlink()
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": self._voice_lock_status()})
                )
                return
            if tool == "voice_lock_set_threshold":
                store = _load_json_store(VOICEPRINT_PATH, {})
                thr = round(max(0.30, min(0.95, float(args.get("threshold", 0.65)))), 2)
                store["threshold"] = thr
                _save_json_store(VOICEPRINT_PATH, store)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": self._voice_lock_status()})
                )
                return
            if tool == "voice_lock_toggle":
                store = _load_json_store(VOICEPRINT_PATH, {})
                if store.get("embedding"):
                    store["enabled"] = bool(args.get("enabled", False))
                    _save_json_store(VOICEPRINT_PATH, store)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": self._voice_lock_status()})
                )
                return
            if tool == "voice_lock_enroll":
                raw_samples = args.get("samples")
                if not isinstance(raw_samples, list) or not raw_samples:
                    raise ValueError("voice_lock_enroll requires a non-empty 'samples' array.")
                import numpy as np  # type: ignore

                vecs = [await asyncio.to_thread(self._extract_win_embedding, str(b)) for b in raw_samples]
                mean_vec = np.mean(np.asarray(vecs, dtype=np.float32), axis=0)
                norm = float(np.linalg.norm(mean_vec))
                if norm > 1e-8:
                    mean_vec = mean_vec / norm
                store = _load_json_store(VOICEPRINT_PATH, {})
                store.update(
                    {
                        "version": 1,
                        "enabled": True,
                        "sample_count": len(vecs),
                        "threshold": float(store.get("threshold", 0.65)),
                        "embedding": [round(float(x), 7) for x in mean_vec.tolist()],
                    }
                )
                _save_json_store(VOICEPRINT_PATH, store)
                await self.emit_action_toast(True, "Owner voiceprint saved locally")
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": self._voice_lock_status()})
                )
                return
            if tool == "voice_lock_verify":
                data = _load_json_store(VOICEPRINT_PATH, {})
                owner_emb = data.get("embedding")
                thr = float(args.get("threshold", data.get("threshold", 0.65)))
                if not isinstance(owner_emb, list) or not owner_emb:
                    res = {"matched": True, "score": 0.0, "threshold": thr, "status": "unenrolled"}
                else:
                    import numpy as np  # type: ignore

                    b64_sample = str(args.get("sample") or "").strip()
                    if not b64_sample:
                        raise ValueError("voice_lock_verify requires a base64 PCM16 'sample'.")
                    probe = np.asarray(
                        await asyncio.to_thread(self._extract_win_embedding, b64_sample),
                        dtype=np.float32,
                    )
                    owner_vec = np.asarray(owner_emb, dtype=np.float32)
                    score = round(float(np.clip(np.dot(probe, owner_vec), -1.0, 1.0)), 4)
                    matched = score >= thr
                    res = {
                        "matched": matched,
                        "score": score,
                        "threshold": thr,
                        "status": "owner" if matched else "guest",
                    }
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return

            if tool in ("annotate", "highlight", "circle", "point", "show_target"):
                shape = str(args.get("shape", "circle"))
                if shape not in ("circle", "arrow", "box"):
                    shape = "circle"
                nx = clamp_normalized(args.get("x", 500))
                ny = clamp_normalized(args.get("y", 500))
                label_text = str(args.get("label") or args.get("target") or "Look here")[:64]
                target_text = str(args.get("target_text") or args.get("target") or "").strip()
                if target_text:
                    snapped = await asyncio.to_thread(locate_uia_target, target_text)
                    if snapped is not None:
                        nx, ny = float(snapped["x"]), float(snapped["y"])
                overlay_msg: dict[str, Any] = {
                    "type": "annotate",
                    "id": call_id,
                    "x": nx,
                    "y": ny,
                    "shape": shape,
                    "label": label_text,
                    "duration_ms": int(args.get("duration_ms", 6000) or 6000),
                }
                if isinstance(args.get("step"), (int, float)) and args["step"] >= 1:
                    overlay_msg["step"] = int(args["step"])
                if args.get("caption"):
                    overlay_msg["caption"] = str(args["caption"])[:80]
                await self.broadcast_json(self.overlay_clients, overlay_msg)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": {"x": round(nx), "y": round(ny)}})
                )
                return

            if tool == "clear_annotations":
                await self.broadcast_json(self.overlay_clients, {"type": "clear_annotations"})
                await ws.send(json.dumps({"id": call_id, "status": "executed"}))
                return

            if tool == "open_app":
                res = await asyncio.to_thread(perform_open_app, args)
                await self.emit_action_toast(True, f"Opened {res.get('app_name', 'app')}")
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return

            if tool == "open_url":
                res = await asyncio.to_thread(perform_open_url, args)
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return

            if tool == "list_apps":
                apps = [{"name": k, "path": v} for k, v in sorted(APP_ALIASES.items())]
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": {"apps": apps, "dock_items": []}})
                )
                return

            if tool == "get_desktop_state":
                res = await asyncio.to_thread(perform_get_desktop_state)
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return

            if tool == "get_ui_elements":
                query = str(args.get("query", "") or "")
                elements = await asyncio.to_thread(_collect_uia_elements, query)
                front, _ = _get_frontmost_window_info()
                await ws.send(
                    json.dumps(
                        {
                            "id": call_id,
                            "status": "executed",
                            "data": {"frontmost_app": front, "elements": elements[:40], "element_count": len(elements)},
                        }
                    )
                )
                return

            if tool == "click_ui_element":
                query = str(args.get("query") or args.get("target_text") or "").strip()
                hit = await asyncio.to_thread(locate_uia_target, query)
                if hit is None:
                    raise LookupError(f"No UI element matching {query!r} found.")
                click_data, nx, ny = await asyncio.to_thread(
                    perform_click,
                    {"x": hit["x"], "y": hit["y"], "button": args.get("click_type", "left")},
                )
                await self.emit_click_pulse(nx, ny)
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": {**hit, **click_data}}))
                return

            if tool == "click":
                click_data, nx, ny = await asyncio.to_thread(perform_click, args)
                await self.emit_click_pulse(nx, ny)
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": click_data}))
                return

            if tool == "type_text":
                await asyncio.to_thread(perform_type_text, args)
                await ws.send(json.dumps({"id": call_id, "status": "executed"}))
                return

            if tool == "press_hotkey":
                await asyncio.to_thread(perform_press_hotkey, args)
                await ws.send(json.dumps({"id": call_id, "status": "executed"}))
                return

            if tool == "scroll":
                await asyncio.to_thread(perform_scroll, args)
                await ws.send(json.dumps({"id": call_id, "status": "executed"}))
                return

            if tool == "send_email":
                res = await asyncio.to_thread(perform_send_email, args)
                await self.emit_action_toast(True, f"Drafted email to {res.get('to', 'recipient')}")
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return

            if tool == "confirm_send_email":
                res = await asyncio.to_thread(perform_confirm_send_email)
                await self.emit_action_toast(True, "Email sent")
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return

            if tool == "send_message":
                message = str(args.get("message", "")).strip()
                if not message:
                    raise ValueError("send_message requires a non-empty 'message'")
                if args.get("app_name"):
                    await asyncio.to_thread(perform_open_app, {"app_name": args["app_name"]})
                    await asyncio.sleep(0.3)
                await asyncio.to_thread(perform_type_text, {"text": message, "press_enter": True})
                await self.emit_action_toast(True, "Message sent")
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": {"sent": True}}))
                return

            if tool == "run_routine":
                routine_name = str(args.get("name") or "Routine").strip()
                steps = [s for s in (args.get("steps") or []) if isinstance(s, dict)]
                done: list[str] = []
                for idx, step in enumerate(steps, start=1):
                    target = str(step.get("target") or "").strip()
                    if not target:
                        continue
                    label = str(step.get("label") or target).strip()
                    await self.emit_action_toast(True, f"{routine_name} ({idx}/{len(steps)}) · {label}")
                    if str(step.get("type") or "").lower() == "url":
                        await asyncio.to_thread(perform_open_url, {"url": target, "browser": step.get("browser", "")})
                    else:
                        await asyncio.to_thread(perform_open_app, {"app_name": target})
                    done.append(label)
                    await asyncio.sleep(0.3)
                await self.emit_action_toast(True, f"{routine_name} ready")
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": {"name": routine_name, "steps": done, "completed": len(done)}})
                )
                return

            await ws.send(json.dumps({"id": call_id, "status": "error", "error": f"Unknown tool: {tool}"}))
        except Exception as exc:
            log.error("Tool %s failed: %s", tool, exc)
            await self.emit_action_toast(False, str(exc))
            await ws.send(json.dumps({"id": call_id, "status": "error", "error": str(exc)}))

    async def handler(self, ws: ServerConnection) -> None:
        raw_path = getattr(getattr(ws, "request", None), "path", "") or ""
        path = raw_path.split("?", 1)[0].rstrip("/")

        if path == "/overlay":
            self.overlay_clients.add(ws)
            log.info("Overlay client connected (%d active)", len(self.overlay_clients))
            if self._last_overlay_orb_payload is not None:
                try:
                    await ws.send(json.dumps(self._last_overlay_orb_payload))
                except Exception:
                    pass
            try:
                async for _ in ws:
                    pass
            except websockets.ConnectionClosed:
                pass
            finally:
                self.overlay_clients.discard(ws)
                log.info("Overlay client disconnected (%d active)", len(self.overlay_clients))
            return

        self.app_clients.add(ws)
        cid = f"win_{id(ws)}"
        self._ws_client_ids[ws] = cid
        log.info("Web app client connected (%d active)", len(self.app_clients))
        try:
            await ws.send(json.dumps({"type": "wake_state", "state": "off"}))
            async for raw in ws:
                try:
                    data = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if not isinstance(data, dict):
                    continue
                if data.get("type") == "wake_mode":
                    await ws.send(
                        json.dumps({"type": "wake_state", "state": "off", "detail": "Native wake listening is macOS-only in this release."})
                    )
                    continue
                if data.get("type") == "skydive_state":
                    raw_cid = str(data.get("clientId") or "").strip()[:64] or cid
                    self._ws_client_ids[ws] = raw_cid
                    entry: dict[str, Any] = {"state": str(data.get("state") or "hidden"), "ts": time.monotonic()}
                    if data.get("label"):
                        entry["label"] = str(data["label"])[:64]
                    if data.get("speakerName"):
                        entry["speakerName"] = str(data["speakerName"])[:40]
                    self.client_orb_states[raw_cid] = entry
                    await self._broadcast_effective_orb_state()
                    continue
                if data.get("type") == "approval_state":
                    await self.broadcast_json(
                        self.overlay_clients,
                        {
                            "type": "approval_banner",
                            "active": bool(data.get("active")),
                            "summary": str(data.get("summary") or ""),
                            "app": str(data.get("app") or ""),
                        },
                    )
                    continue
                await self.handle_tool_call(ws, data)
        except websockets.ConnectionClosed:
            pass
        finally:
            self.app_clients.discard(ws)
            old_cid = self._ws_client_ids.pop(ws, None)
            if old_cid:
                self.client_orb_states.pop(old_cid, None)
                await self._broadcast_effective_orb_state()
            log.info("Web app client disconnected (%d active)", len(self.app_clients))

    async def serve(self) -> None:
        _ensure_skydive_home()
        self.loop = asyncio.get_running_loop()
        stop_event = asyncio.Event()

        def _handle_sig(*_: Any) -> None:
            stop_event.set()

        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                self.loop.add_signal_handler(sig, _handle_sig)
            except (NotImplementedError, ValueError):
                pass

        async with websockets.serve(self.handler, HOST, PORT):
            log.info(
                "Skydive Windows Bridge listening on ws://%s:%d (overlay: ws://%s:%d/overlay)",
                HOST,
                PORT,
                HOST,
                PORT,
            )
            await stop_event.wait()


def main() -> None:
    server = WindowsBridgeServer()
    try:
        asyncio.run(server.serve())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
