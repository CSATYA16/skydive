#!/usr/bin/env python3
"""Skydive local macOS control daemon (WebSocket server + Quartz CGEvent bridge).

Endpoints:
  - ws://localhost:8765          (Web app ActionBridge tool calls)
  - ws://localhost:8765/overlay  (Click-through Electron overlay)
"""

from __future__ import annotations

import asyncio
import difflib
import json
import logging
import re
import signal
import subprocess
import threading
import time
from typing import Any, Set

try:
    import Quartz
except Exception:
    Quartz = None

import websockets
from websockets.asyncio.server import ServerConnection

try:
    import Vision
except Exception:
    Vision = None

try:
    import ApplicationServices as AS
except Exception:
    AS = None

try:
    from AppKit import NSWorkspace
except Exception:
    NSWorkspace = None

HOST = "127.0.0.1"
PORT = 8765
DOUBLE_ESC_WINDOW_S = 0.500
DOUBLE_OPTION_WINDOW_S = 0.350
MIN_GESTURE_DISTANCE = 90.0

logging.basicConfig(
    level=logging.INFO,
    format="[mac-bridge] %(asctime)s %(levelname)s: %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("skydive-mac-bridge")

# macOS virtual key codes (HIToolbox Carbon Events)
KEY_CODES: dict[str, int] = {
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "equal": 24,
    "9": 25, "7": 26, "-": 27, "minus": 27, "8": 28, "0": 29,
    "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
    "return": 36, "enter": 36,
    "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44,
    "n": 45, "m": 46, ".": 47,
    "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51,
    "escape": 53, "esc": 53,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
    "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    "left": 123, "arrowleft": 123,
    "right": 124, "arrowright": 124,
    "down": 125, "arrowdown": 125,
    "up": 126, "arrowup": 126,
    "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    "forwarddelete": 117,
}

if Quartz is not None:
    MODIFIER_FLAGS: dict[str, int] = {
        "command": Quartz.kCGEventFlagMaskCommand,
        "cmd": Quartz.kCGEventFlagMaskCommand,
        "super": Quartz.kCGEventFlagMaskCommand,
        "meta": Quartz.kCGEventFlagMaskCommand,
        "shift": Quartz.kCGEventFlagMaskShift,
        "option": Quartz.kCGEventFlagMaskAlternate,
        "alt": Quartz.kCGEventFlagMaskAlternate,
        "opt": Quartz.kCGEventFlagMaskAlternate,
        "control": Quartz.kCGEventFlagMaskControl,
        "ctrl": Quartz.kCGEventFlagMaskControl,
    }
else:
    MODIFIER_FLAGS = {}

MODIFIER_KEY_CODES: dict[str, int] = {
    "command": 55, "cmd": 55, "super": 55, "meta": 55,
    "shift": 56,
    "option": 58, "alt": 58, "opt": 58,
    "control": 59, "ctrl": 59,
}

APP_ALIASES: dict[str, str] = {
    "chrome": "Google Chrome",
    "google chrome": "Google Chrome",
    "safari": "Safari",
    "vscode": "Visual Studio Code",
    "vs code": "Visual Studio Code",
    "code": "Visual Studio Code",
    "visual studio code": "Visual Studio Code",
    "finder": "Finder",
    "terminal": "Terminal",
    "iterm": "iTerm",
    "iterm2": "iTerm",
    "notes": "Notes",
    "calendar": "Calendar",
    "photos": "Photos",
    "settings": "System Settings",
    "system settings": "System Settings",
    "system preferences": "System Settings",
    "whatsapp": "WhatsApp",
    "discord": "Discord",
    "pages": "Pages",
    "app store": "App Store",
    "blender": "Blender",
    "capcut": "CapCut",
    "premiere": "Adobe Premiere Pro 2026",
    "premiere pro": "Adobe Premiere Pro 2026",
    "after effects": "Adobe After Effects 2026",
    "spotify": "Spotify",
    "slack": "Slack",
    "messages": "Messages",
    "mail": "Mail",
    "arc": "Arc",
    "firefox": "Firefox",
    "brave": "Brave Browser",
    "brave browser": "Brave Browser",
    "edge": "Microsoft Edge",
    "microsoft edge": "Microsoft Edge",
}

KNOWN_BROWSERS: set[str] = {
    "google chrome",
    "safari",
    "arc",
    "brave browser",
    "microsoft edge",
    "firefox",
}

TWO_PANE_CHAT_APPS: set[str] = {
    "whatsapp",
    "telegram",
    "discord",
    "messages",
    "slack",
    "signal",
}


def resolve_app_name(raw_name: str) -> str:
    cleaned = raw_name.strip()
    return APP_ALIASES.get(cleaned.lower(), cleaned)


def perform_open_app(args: dict[str, Any]) -> dict[str, Any]:
    raw_name = str(args.get("app_name", "")).strip()
    if not raw_name:
        raise ValueError("open_app requires a non-empty 'app_name'")

    resolved_entry: dict[str, Any] | None = None
    try:
        import app_index

        resolved_entry = app_index.resolve_app(raw_name)
    except Exception as exc:
        log.debug("app_index lookup failed for %r: %s", raw_name, exc)

    if resolved_entry and resolved_entry.get("path"):
        bundle_path = str(resolved_entry["path"])
        app_name = str(resolved_entry["name"])
        proc = subprocess.run(
            ["open", bundle_path],
            capture_output=True,
            text=True,
            timeout=8,
        )
        if proc.returncode == 0:
            return {"app_name": app_name, "path": bundle_path}
        log.warning("open %r failed (%s); falling back to open -a", bundle_path, proc.stderr.strip())

    app_name = str(resolved_entry["name"]) if resolved_entry else resolve_app_name(raw_name)
    proc = subprocess.run(
        ["open", "-a", app_name],
        capture_output=True,
        text=True,
        timeout=8,
    )
    if proc.returncode != 0:
        err_msg = (proc.stderr or proc.stdout or f"Unable to open {app_name}").strip()
        raise RuntimeError(err_msg)
    return {"app_name": app_name}


def perform_list_apps(args: dict[str, Any]) -> dict[str, Any]:
    try:
        limit = max(1, min(200, int(args.get("limit", 80) or 80)))
    except (TypeError, ValueError):
        limit = 80
    apps: list[dict[str, Any]] = []
    dock_items: list[str] = []
    try:
        import app_index

        apps = app_index.list_installed_apps(limit=limit)
    except Exception as exc:
        log.warning("list_apps index failed: %s", exc)
    try:
        import locator

        dock_items = [str(d["name"]) for d in locator.get_all_dock_items() if d.get("name")]
    except Exception as exc:
        log.debug("list_apps dock read failed: %s", exc)
    return {"apps": apps, "dock_items": dock_items, "count": len(apps)}


def build_open_url_command(
    raw_url: str,
    browser: str | None = None,
    last_target_app: str = "",
) -> tuple[list[str], str, str | None]:
    """Build macOS `open` argv for a URL, honoring explicit browser or active browser app."""
    url = raw_url.strip()
    if not url:
        raise ValueError("open_url requires a non-empty 'url'")
    if "://" not in url:
        url = f"https://{url}"
    lower = url.lower()
    if not (lower.startswith("https://") or lower.startswith("http://")):
        raise ValueError("open_url only supports http:// or https:// URLs")

    chosen_browser: str | None = None
    if browser and browser.strip():
        chosen_browser = resolve_app_name(browser)
    elif last_target_app and last_target_app.strip():
        resolved_last = resolve_app_name(last_target_app)
        if resolved_last.lower() in KNOWN_BROWSERS:
            chosen_browser = resolved_last

    if chosen_browser:
        return ["open", "-a", chosen_browser, url], url, chosen_browser
    return ["open", url], url, None


def perform_open_url(args: dict[str, Any]) -> dict[str, Any]:
    raw_url = str(args.get("url", "")).strip()
    raw_browser = str(args.get("browser", "") or "").strip() or None
    last_app, _ = get_last_target_app()
    cmd, normalized_url, chosen_browser = build_open_url_command(
        raw_url, browser=raw_browser, last_target_app=last_app
    )

    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=8,
    )
    if proc.returncode != 0:
        err_msg = (proc.stderr or proc.stdout or f"Unable to open URL {normalized_url}").strip()
        raise RuntimeError(err_msg)
    return {
        "url": normalized_url,
        **({"browser": chosen_browser} if chosen_browser else {}),
    }


def point_to_normalized(pt: Quartz.CGPoint) -> tuple[float, float]:
    bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
    disp_w = max(1.0, float(bounds.size.width))
    disp_h = max(1.0, float(bounds.size.height))
    nx = clamp_normalized(((float(pt.x) - float(bounds.origin.x)) / disp_w) * 1000.0)
    ny = clamp_normalized(((float(pt.y) - float(bounds.origin.y)) / disp_h) * 1000.0)
    return nx, ny


def recognize_stroke_gesture(
    points: list[tuple[float, float]],
    min_distance: float = MIN_GESTURE_DISTANCE,
) -> str | None:
    """Classify normalized (0..1000) Option+drag strokes. Mirrors src/utils/triggers.ts."""
    import math

    if len(points) < 3:
        return None

    path_len = 0.0
    min_x = max_x = points[0][0]
    min_y = max_y = points[0][1]

    for i in range(1, len(points)):
        px, py = points[i - 1]
        cx, cy = points[i]
        path_len += math.hypot(cx - px, cy - py)
        if cx < min_x:
            min_x = cx
        if cx > max_x:
            max_x = cx
        if cy < min_y:
            min_y = cy
        if cy > max_y:
            max_y = cy

    if path_len < min_distance:
        return None

    start = points[0]
    end = points[-1]
    start_end_dist = math.hypot(end[0] - start[0], end[1] - start[1])
    bbox_w = max_x - min_x
    bbox_h = max_y - min_y
    bbox_size = max(bbox_w, bbox_h)

    if (
        path_len >= min_distance * 2.2
        and bbox_w >= min_distance * 0.45
        and bbox_h >= min_distance * 0.45
        and start_end_dist <= max(bbox_size * 0.52, path_len * 0.28)
    ):
        return "circle"

    if len(points) >= 6 and bbox_w >= min_distance * 0.45 and bbox_h >= min_distance * 0.45:
        corner_idx = int(len(points) * 0.55)
        best_score = -1.0
        lo = int(len(points) * 0.25)
        hi = int(len(points) * 0.8)
        for i in range(lo, hi):
            p = points[i]
            l1x, l1y = p[0] - start[0], p[1] - start[1]
            l2x, l2y = end[0] - p[0], end[1] - p[1]
            l1 = math.hypot(l1x, l1y)
            l2 = math.hypot(l2x, l2y)
            if l1 < min_distance * 0.35 or l2 < min_distance * 0.35:
                continue
            cos_angle = abs((l1x * l2x + l1y * l2y) / (l1 * l2))
            if cos_angle < 0.45:
                score = (l1 + l2) * (1.0 - cos_angle)
                if score > best_score:
                    best_score = score
                    corner_idx = i

        if best_score > 0:
            corner = points[corner_idx]
            v1 = abs(corner[1] - start[1]) > abs(corner[0] - start[0]) * 1.4
            h2 = abs(end[0] - corner[0]) > abs(end[1] - corner[1]) * 1.4
            if v1 and h2 and corner[1] > start[1] and end[0] > corner[0]:
                return "l_shape"

    dx = end[0] - start[0]
    dy = end[1] - start[1]
    direct_dist = math.hypot(dx, dy)
    if direct_dist < min_distance * 0.85 or (direct_dist / path_len) < 0.65:
        return None

    if abs(dx) >= abs(dy):
        return "swipe_right" if dx > 0 else "swipe_left"
    return "swipe_down" if dy > 0 else "swipe_up"


def perform_hide_skydive_window() -> dict[str, Any]:
    """Minimize/hide the Skydive browser tab window (localhost:3000) so target apps stay clear."""
    script = r'''
set minimized to false
try
  tell application "System Events"
    repeat with appName in {"Google Chrome", "Safari"}
      if exists process appName then
        tell process appName
          repeat with w in windows
            try
              set wt to name of w
              if wt contains "Skydive" or wt contains "localhost:3000" then
                set value of attribute "AXMinimized" of w to true
                set minimized to true
              end if
            end try
          end repeat
        end tell
      end if
    end repeat
  end tell
end try
return minimized as text
'''
    try:
        proc = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=2.0)
        return {"minimized": (proc.stdout or "").strip().lower() == "true"}
    except Exception as exc:
        log.warning("hide_skydive_window failed: %s", exc)
        return {"minimized": False}


# Cache Dock icons and System Events titles for 30s so get_desktop_state returns in <20ms.
_DESKTOP_CACHE_TTL_S = 30.0
_desktop_cache_lock = threading.Lock()
_desktop_cache: dict[str, Any] = {
    "updated_at": 0.0,
    "refreshing": False,
    "frontmost_app": "",
    "dock_icons": [],
    "browser_titles": {},
}


def _run_osascript_desktop_query() -> tuple[str, list[dict[str, Any]], dict[str, list[str]]]:
    """Query frontmost app, Dock icon bounds, and browser window titles via System Events."""
    bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
    disp_w = max(1.0, float(bounds.size.width))
    disp_h = max(1.0, float(bounds.size.height))
    disp_x = float(bounds.origin.x)
    disp_y = float(bounds.origin.y)

    script = r'''
tell application "System Events"
  set frontApp to ""
  try
    set frontApp to name of first application process whose frontmost is true
  end try

  set dockLines to {}
  try
    tell process "Dock"
      repeat with itemRef in (UI elements of list 1)
        try
          set nm to name of itemRef
          if nm is not missing value and nm is not "" then
            set pos to position of itemRef
            set sz to size of itemRef
            set end of dockLines to (nm & "\t" & (item 1 of pos) & "\t" & (item 2 of pos) & "\t" & (item 1 of sz) & "\t" & (item 2 of sz))
          end if
        end try
      end repeat
    end tell
  end try
end tell

set winLines to {}
try
  tell application "System Events"
    repeat with appName in {"Google Chrome", "Safari"}
      if exists process appName then
        tell process appName
          repeat with w in windows
            try
              set wt to name of w
              if wt is not missing value and wt is not "" then
                set end of winLines to (appName & "\t" & wt)
              end if
            end try
          end repeat
        end tell
      end if
    end repeat
  end tell
end try

set AppleScript's text item delimiters to linefeed
return "FRONT:" & frontApp & linefeed & "---DOCK---" & linefeed & (dockLines as text) & linefeed & "---WINS---" & linefeed & (winLines as text)
'''

    frontmost = ""
    dock_icons: list[dict[str, Any]] = []
    browser_titles: dict[str, list[str]] = {}

    try:
        proc = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True,
            text=True,
            timeout=2.5,
        )
        if proc.returncode != 0:
            log.warning("osascript desktop query warning: %s", (proc.stderr or "").strip())
            return frontmost, dock_icons, browser_titles

        section = "header"
        for line in proc.stdout.splitlines():
            if line == "---DOCK---":
                section = "dock"
                continue
            if line == "---WINS---":
                section = "wins"
                continue
            if section == "header" and line.startswith("FRONT:"):
                frontmost = line[6:].strip()
            elif section == "dock" and "\t" in line:
                parts = line.split("\t")
                if len(parts) != 5:
                    continue
                name = parts[0].strip()
                if not name or name.lower() == "missing value":
                    continue
                try:
                    ix, iy, iw, ih = (float(p) for p in parts[1:])
                except ValueError:
                    continue
                cx = ix + iw / 2.0
                cy = iy + ih / 2.0
                dock_icons.append(
                    {
                        "name": name,
                        "x": round(clamp_normalized(((cx - disp_x) / disp_w) * 1000.0)),
                        "y": round(clamp_normalized(((cy - disp_y) / disp_h) * 1000.0)),
                    }
                )
            elif section == "wins" and "\t" in line:
                app_name, title = line.split("\t", 1)
                app_name = app_name.strip()
                title = title.strip()
                if app_name and title:
                    browser_titles.setdefault(app_name, []).append(title)
    except Exception as exc:
        log.warning("Unable to read Dock/window Accessibility info: %s", exc)

    return frontmost, dock_icons, browser_titles


def _refresh_desktop_cache_sync() -> None:
    frontmost, dock_icons, browser_titles = _run_osascript_desktop_query()
    with _desktop_cache_lock:
        _desktop_cache["frontmost_app"] = frontmost
        if dock_icons:
            _desktop_cache["dock_icons"] = dock_icons
        _desktop_cache["browser_titles"] = browser_titles
        _desktop_cache["updated_at"] = time.monotonic()
        _desktop_cache["refreshing"] = False


def schedule_desktop_cache_refresh(force: bool = False) -> None:
    with _desktop_cache_lock:
        age = time.monotonic() - _desktop_cache["updated_at"]
        if _desktop_cache["refreshing"]:
            return
        if not force and age < _DESKTOP_CACHE_TTL_S and _desktop_cache["updated_at"] > 0:
            return
        _desktop_cache["refreshing"] = True

    threading.Thread(
        target=_refresh_desktop_cache_sync, name="desktop-cache-refresh", daemon=True
    ).start()


def _query_frontmost_and_dock() -> tuple[str, list[dict[str, Any]], dict[str, list[str]]]:
    """Return cached Dock/title info immediately (<1ms) and refresh asynchronously every 30s."""
    # Always read true frontmost app quickly via NSWorkspace if available, falling back to cache.
    live_frontmost = ""
    try:
        from AppKit import NSWorkspace

        active = NSWorkspace.sharedWorkspace().frontmostApplication()
        if active is not None:
            live_frontmost = str(active.localizedName() or "")
    except Exception:
        pass

    with _desktop_cache_lock:
        updated_at = _desktop_cache["updated_at"]
        dock_icons = list(_desktop_cache["dock_icons"])
        browser_titles = {k: list(v) for k, v in _desktop_cache["browser_titles"].items()}
        cached_frontmost = str(_desktop_cache["frontmost_app"] or "")

    # Refresh in the background whenever stale or empty (never blocks the caller).
    if updated_at == 0.0 or (time.monotonic() - updated_at) >= _DESKTOP_CACHE_TTL_S:
        schedule_desktop_cache_refresh(force=(updated_at == 0.0))

    return (live_frontmost or cached_frontmost), dock_icons, browser_titles


def _is_skydive_title(title: str) -> bool:
    lower = title.lower()
    return "localhost:3000" in lower or "skydive" in lower


def perform_get_desktop_state() -> dict[str, Any]:
    """Return frontmost app, normalized visible Quartz windows, and Dock icon coordinates."""
    bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
    disp_w = max(1.0, float(bounds.size.width))
    disp_h = max(1.0, float(bounds.size.height))
    disp_x = float(bounds.origin.x)
    disp_y = float(bounds.origin.y)

    frontmost_app, dock_icons, browser_titles = _query_frontmost_and_dock()
    try:
        import locator

        native_dock = locator.get_all_dock_items()
        if native_dock:
            dock_icons = [
                {"name": d["name"], "x": d["x"], "y": d["y"]}
                for d in native_dock
            ]
    except Exception:
        pass

    # Track fallback titles per browser owner so each Quartz window gets a useful title.
    browser_title_idx: dict[str, int] = {}
    visible_windows: list[dict[str, Any]] = []

    raw_windows = Quartz.CGWindowListCopyWindowInfo(
        Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements,
        Quartz.kCGNullWindowID,
    ) or []

    for win in raw_windows:
        try:
            layer = int(win.get("kCGWindowLayer", 0) or 0)
            if layer != 0:
                continue
            owner = str(win.get("kCGWindowOwnerName") or "").strip()
            if not owner:
                continue
            wb = win.get("kCGWindowBounds") or {}
            wx = float(wb.get("X", 0.0))
            wy = float(wb.get("Y", 0.0))
            ww = float(wb.get("Width", 0.0))
            wh = float(wb.get("Height", 0.0))
            # Skip menu-bar strips and invisible helper windows.
            if ww < 60 or wh < 60:
                continue

            title = str(win.get("kCGWindowName") or "").strip()
            if not title and owner in browser_titles:
                idx = browser_title_idx.get(owner, 0)
                titles = browser_titles[owner]
                if idx < len(titles):
                    title = titles[idx]
                    browser_title_idx[owner] = idx + 1

            is_skydive_ui = _is_skydive_title(title)

            x1 = round(clamp_normalized(((wx - disp_x) / disp_w) * 1000.0))
            y1 = round(clamp_normalized(((wy - disp_y) / disp_h) * 1000.0))
            x2 = round(clamp_normalized(((wx + ww - disp_x) / disp_w) * 1000.0))
            y2 = round(clamp_normalized(((wy + wh - disp_y) / disp_h) * 1000.0))

            entry: dict[str, Any] = {
                "app": owner,
                "title": title,
                "bounds": {
                    "x": x1,
                    "y": y1,
                    "width": max(0, x2 - x1),
                    "height": max(0, y2 - y1),
                },
            }
            if is_skydive_ui:
                entry["is_skydive_ui"] = True
            visible_windows.append(entry)
        except Exception:
            continue

    return {
        "frontmost_app": frontmost_app,
        "visible_windows": visible_windows,
        "dock_icons": dock_icons,
    }


def clamp_normalized(value: Any, default: float = 500.0) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if num != num:  # NaN
        return default
    return max(0.0, min(1000.0, num))


def normalized_to_screen_point(norm_x: Any, norm_y: Any) -> Quartz.CGPoint:
    """Convert normalized (0..1000) coordinates to Retina-safe logical screen points."""
    bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
    nx = clamp_normalized(norm_x) / 1000.0
    ny = clamp_normalized(norm_y) / 1000.0
    px = bounds.origin.x + nx * bounds.size.width
    py = bounds.origin.y + ny * bounds.size.height
    return Quartz.CGPoint(px, py)


def check_accessibility_trusted() -> bool:
    """Return True if macOS Accessibility permission is granted for input control."""
    try:
        if AS is not None:
            return bool(AS.AXIsProcessTrusted())
        from ctypes import cdll, c_bool

        app_services = cdll.LoadLibrary(
            "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"
        )
        fn = app_services.AXIsProcessTrusted
        fn.restype = c_bool
        return bool(fn())
    except Exception:
        return True


INTERACTIVE_AX_ROLES: set[str] = {
    "AXButton",
    "AXLink",
    "AXTab",
    "AXRadioButton",
    "AXTextField",
    "AXTextArea",
    "AXSearchField",
    "AXMenuItem",
    "AXCheckBox",
    "AXPopUpButton",
    "AXMenuButton",
    "AXComboBox",
    "AXRow",
    "AXCell",
    "AXGroup",
    "AXStaticText",
}

MAX_AX_DEPTH = 18
MAX_AX_ELEMENTS = 400
AX_TIME_BUDGET_S = 0.250

_OCR_CACHE_TTL_S = 0.800
_ocr_cache_lock = threading.Lock()
_ocr_cache: dict[str, Any] = {
    "updated_at": 0.0,
    "items": [],
}

_FILLER_WORDS: set[str] = {
    "chat",
    "button",
    "icon",
    "tab",
    "link",
    "contact",
    "message",
    "profile",
    "row",
    "option",
    "the",
    "on",
    "in",
    "click",
    "open",
    "circle",
    "highlight",
    "box",
    "arrow",
}


def normalize_target_query(query: str) -> str:
    """Lowercase, strip punctuation, and remove common filler words (e.g. 'Pranesh chat' -> 'pranesh')."""
    cleaned = re.sub(r"[^a-z0-9\u0900-\u0d7f\s]+", " ", query.lower()).strip()
    tokens = [t for t in cleaned.split() if t and t not in _FILLER_WORDS]
    return " ".join(tokens) if tokens else " ".join(cleaned.split())


def fuzzy_match_score(query: str, candidate: str) -> float:
    """Return match confidence in [0.0, 1.0]: exact > substring > SequenceMatcher fuzzy ratio."""
    q = normalize_target_query(query)
    c_raw = re.sub(r"[^a-z0-9\u0900-\u0d7f\s]+", " ", candidate.lower()).strip()
    c_clean = " ".join(c_raw.split())
    if not q or not c_clean:
        return 0.0

    if q == c_clean:
        return 1.0

    c_norm = normalize_target_query(candidate)
    if c_norm and q == c_norm:
        return 0.99

    if len(q) >= 2 and q in c_clean:
        return 0.88 + 0.08 * min(1.0, len(q) / max(len(c_clean), 1))

    if len(c_clean) >= 3 and c_clean in q:
        return 0.82 + 0.06 * min(1.0, len(c_clean) / max(len(q), 1))

    best = difflib.SequenceMatcher(None, q, c_clean).ratio()
    if c_norm and c_norm != c_clean:
        best = max(best, difflib.SequenceMatcher(None, q, c_norm).ratio())

    # Also compare each individual word (and sliding n-gram for multi-word queries) so
    # "Pranesh" matches "Praneeth Kumar" cleanly with ratio >= 0.80.
    c_words = c_clean.split()
    q_words = q.split()
    if len(q_words) == 1:
        qw = q_words[0]
        for cw in c_words:
            if len(cw) >= 2:
                best = max(best, difflib.SequenceMatcher(None, qw, cw).ratio())
    else:
        n = len(q_words)
        for i in range(max(1, len(c_words) - n + 1)):
            span = " ".join(c_words[i : i + n])
            best = max(best, difflib.SequenceMatcher(None, q, span).ratio())

    return round(best, 4)


def vision_bbox_to_top_left_norm(ox: float, oy: float, ow: float, oh: float) -> dict[str, int]:
    """Convert Apple Vision bottom-left normalized [0,1] bbox to Skydive top-left 0–1000 space."""
    cx = (ox + ow / 2.0) * 1000.0
    cy = (1.0 - (oy + oh / 2.0)) * 1000.0
    return {
        "x": round(max(0.0, min(1000.0, cx))),
        "y": round(max(0.0, min(1000.0, cy))),
        "w": round(max(0.0, min(1000.0, ow * 1000.0))),
        "h": round(max(0.0, min(1000.0, oh * 1000.0))),
    }


def _capture_main_display_cgimage() -> Any:
    """Capture primary display via CGDisplayCreateImage, falling back to screencapture."""
    if hasattr(Quartz, "CGDisplayCreateImage"):
        img = Quartz.CGDisplayCreateImage(Quartz.CGMainDisplayID())
        if img is not None:
            return img
    return None


def ocr_screen_text(force_refresh: bool = False) -> tuple[list[dict[str, Any]], float]:
    """Run on-device Apple Vision OCR on the primary display with an 800ms cache."""
    if Vision is None:
        return [], 0.0

    t0 = time.perf_counter()
    with _ocr_cache_lock:
        age = time.monotonic() - _ocr_cache["updated_at"]
        if not force_refresh and _ocr_cache["items"] and age < _OCR_CACHE_TTL_S:
            return list(_ocr_cache["items"]), round((time.perf_counter() - t0) * 1000.0, 2)

    cg_img = _capture_main_display_cgimage()
    if cg_img is None:
        return [], round((time.perf_counter() - t0) * 1000.0, 2)

    items: list[dict[str, Any]] = []
    try:
        request = Vision.VNRecognizeTextRequest.alloc().init()
        request.setRecognitionLevel_(Vision.VNRequestTextRecognitionLevelAccurate)
        # Disable language correction so contact names like "Praneeth", "Vedika", "Niharika" stay exact.
        request.setUsesLanguageCorrection_(False)

        handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(cg_img, None)
        ok, err = handler.performRequests_error_([request], None)
        if not ok:
            log.warning("Apple Vision OCR error: %s", err)
            return [], round((time.perf_counter() - t0) * 1000.0, 2)

        for obs in request.results() or []:
            top = obs.topCandidates_(1)
            if not top:
                continue
            text = str(top[0].string() or "").strip()
            if not text:
                continue
            bbox = obs.boundingBox()
            rect = vision_bbox_to_top_left_norm(
                float(bbox.origin.x),
                float(bbox.origin.y),
                float(bbox.size.width),
                float(bbox.size.height),
            )
            items.append(
                {
                    "text": text,
                    "x": rect["x"],
                    "y": rect["y"],
                    "w": rect["w"],
                    "h": rect["h"],
                    "source": "ocr",
                    "confidence": round(float(top[0].confidence()), 3),
                }
            )
    except Exception as exc:
        log.warning("Apple Vision OCR exception: %s", exc)
        return [], round((time.perf_counter() - t0) * 1000.0, 2)

    with _ocr_cache_lock:
        _ocr_cache["updated_at"] = time.monotonic()
        _ocr_cache["items"] = items

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return list(items), elapsed_ms


def locate_target(
    query: str,
    app_name: str | None = None,
    min_score: float = 0.68,
) -> dict[str, Any] | None:
    """Unified fuzzy target locator across Dock icons, AXUIElement tree, and Apple Vision OCR."""
    clean_query = query.strip()
    if not clean_query:
        return None

    if app_name:
        perform_open_app({"app_name": app_name})
        time.sleep(0.18)

    query_lower = clean_query.lower()
    dock_boost = 0.04 if "dock" in query_lower else 0.0
    candidates: list[dict[str, Any]] = []

    # 0. Native macOS Accessibility lookup:
    #    1) Menu Bar / Status Extras when query targets battery, wifi, clock, control center, etc.
    #    2) Dock items (`com.apple.dock`)
    #    3) Frontmost window AX (`AXIcon`, `AXCell`, `AXRow`, etc. incl. Finder /Applications)
    #    4) Fallback Menu Bar scan (for third-party menu bar apps)
    try:
        import locator

        if locator.is_menu_bar_query(clean_query):
            mb_hit = locator.locate_menu_bar_item(clean_query, min_score=max(0.62, min_score - 0.05))
            if mb_hit is not None:
                return mb_hit

        dock_hit = locator.locate_dock_item(clean_query, min_score=max(0.65, min_score - 0.03))
        if dock_hit is not None:
            if "dock" in query_lower or float(dock_hit["score"]) >= 0.78:
                return dock_hit
            candidates.append({**dock_hit, "_rank": float(dock_hit["score"]) + 0.06})

        pid_nat, _ = _get_frontmost_app_info()
        if pid_nat is not None:
            win_hit = locator.locate_window_item(clean_query, pid=pid_nat, min_score=min_score)
            if win_hit is not None:
                if float(win_hit["score"]) >= 0.90:
                    return win_hit
                candidates.append({**win_hit, "_rank": float(win_hit["score"]) + 0.03})

        mb_fallback = locator.locate_menu_bar_item(clean_query, min_score=max(0.75, min_score))
        if mb_fallback is not None:
            candidates.append({**mb_fallback, "_rank": float(mb_fallback["score"]) + 0.01})
    except Exception as exc:
        log.debug("native locator.py fallback: %s", exc)

    # 1. Cached Dock icons fallback
    _, dock_icons, _ = _query_frontmost_and_dock()
    for icon in dock_icons:
        name = str(icon.get("name", "")).strip()
        if not name:
            continue
        score = fuzzy_match_score(clean_query, name)
        if score >= min_score:
            candidates.append(
                {
                    "matched_text": name,
                    "source": "dock",
                    "role": "AXDockItem",
                    "x": int(icon["x"]),
                    "y": int(icon["y"]),
                    "w": 36,
                    "h": 52,
                    "score": round(score, 4),
                    "_rank": score + dock_boost,
                }
            )

    # 2. Deeper macOS Accessibility tree
    pid, front_app = _get_frontmost_app_info()
    if pid is not None:
        ax_elements, _ = _collect_ax_elements(pid, query="")
        for item in ax_elements:
            title = str(item.get("title", "")).strip()
            if not title:
                continue
            score = fuzzy_match_score(clean_query, title)
            if score >= min_score:
                candidates.append(
                    {
                        "matched_text": title,
                        "source": "ax",
                        "role": item.get("role", "AXElement"),
                        "x": int(item["x"]),
                        "y": int(item["y"]),
                        "w": int(item.get("w", 0)),
                        "h": int(item.get("h", 0)),
                        "score": round(score, 4),
                        "_rank": score + 0.02,
                    }
                )

    # 3. Apple Vision On-Device OCR
    ocr_items, _ = ocr_screen_text()
    for item in ocr_items:
        text = str(item.get("text", "")).strip()
        if not text:
            continue
        score = fuzzy_match_score(clean_query, text)
        if score >= min_score:
            candidates.append(
                {
                    "matched_text": text,
                    "source": "ocr",
                    "role": "OCRText",
                    "x": int(item["x"]),
                    "y": int(item["y"]),
                    "w": int(item["w"]),
                    "h": int(item["h"]),
                    "score": round(score, 4),
                    "_rank": score,
                }
            )

    if not candidates:
        return None

    candidates.sort(key=lambda c: c["_rank"], reverse=True)
    best = dict(candidates[0])
    best.pop("_rank", None)
    best["app"] = front_app
    return best


def _ax_attr(el: Any, attr: str) -> Any:
    try:
        err, val = AS.AXUIElementCopyAttributeValue(el, attr, None)
        if err == 0:
            return val
    except Exception:
        pass
    return None


def _ax_has_press_action(el: Any) -> bool:
    try:
        err, actions = AS.AXUIElementCopyActionNames(el, None)
        if err == 0 and actions:
            return "AXPress" in list(actions)
    except Exception:
        pass
    return False


def _ax_point_size(el: Any) -> tuple[float, float, float, float] | None:
    try:
        pos_val = _ax_attr(el, AS.kAXPositionAttribute)
        size_val = _ax_attr(el, AS.kAXSizeAttribute)
        if pos_val is None or size_val is None:
            return None
        ok_p, pt = AS.AXValueGetValue(pos_val, AS.kAXValueCGPointType, None)
        ok_s, sz = AS.AXValueGetValue(size_val, AS.kAXValueCGSizeType, None)
        if not ok_p or not ok_s:
            return None
        return float(pt.x), float(pt.y), float(sz.width), float(sz.height)
    except Exception:
        return None


def _ax_element_label(el: Any) -> str:
    """Extract the most descriptive label across AXTitle, AXDescription, AXHelp, and AXValue."""
    parts: list[str] = []
    for attr in (
        AS.kAXTitleAttribute,
        AS.kAXDescriptionAttribute,
        AS.kAXHelpAttribute,
        AS.kAXValueAttribute,
    ):
        val = _ax_attr(el, attr)
        if isinstance(val, str):
            s = val.strip()
            if s and len(s) <= 120 and s not in parts:
                parts.append(s)
    return parts[0] if parts else ""


def _ax_element_search_text(el: Any) -> tuple[str, str]:
    """Return (display_label, combined_lowercase_search_text)."""
    texts: list[str] = []
    for attr in (
        AS.kAXTitleAttribute,
        AS.kAXDescriptionAttribute,
        AS.kAXHelpAttribute,
        AS.kAXValueAttribute,
    ):
        val = _ax_attr(el, attr)
        if isinstance(val, str):
            s = val.strip()
            if s and len(s) <= 120 and s not in texts:
                texts.append(s)
    if not texts:
        return "", ""
    return texts[0], " ".join(t.lower() for t in texts)


def _match_score(query_lower: str, label_lower: str, search_text: str) -> int:
    if not query_lower:
        return 1
    if label_lower == query_lower:
        return 100
    if label_lower.startswith(query_lower):
        return 85
    if f" {query_lower} " in f" {label_lower} ":
        return 75
    if query_lower in label_lower:
        return 60
    if query_lower in search_text:
        return 45
    # Token overlap fallback for multi-word queries like "new tab button"
    tokens = [t for t in query_lower.replace("-", " ").split() if len(t) >= 2]
    if tokens:
        hits = sum(1 for t in tokens if t in search_text)
        if hits == len(tokens):
            return 40
        if hits > 0:
            return 10 * hits
    return 0


def _get_frontmost_app_info() -> tuple[int | None, str]:
    if NSWorkspace is not None:
        try:
            active = NSWorkspace.sharedWorkspace().frontmostApplication()
            if active is not None:
                return int(active.processIdentifier()), str(active.localizedName() or "")
        except Exception:
            pass
    return None, ""


def _collect_ax_elements(
    pid: int,
    query: str = "",
    max_depth: int = MAX_AX_DEPTH,
    max_elements: int = MAX_AX_ELEMENTS,
    time_budget_s: float = AX_TIME_BUDGET_S,
) -> tuple[list[dict[str, Any]], float]:
    if AS is None or not check_accessibility_trusted():
        return [], 0.0

    t0 = time.perf_counter()
    deadline = t0 + time_budget_s
    bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
    disp_x = float(bounds.origin.x)
    disp_y = float(bounds.origin.y)
    disp_w = max(1.0, float(bounds.size.width))
    disp_h = max(1.0, float(bounds.size.height))

    app_el = AS.AXUIElementCreateApplication(pid)
    roots: list[Any] = []
    focused_win = _ax_attr(app_el, AS.kAXFocusedWindowAttribute)
    if focused_win is not None:
        roots.append(focused_win)
    else:
        wins = _ax_attr(app_el, AS.kAXWindowsAttribute)
        if wins:
            roots.append(wins[0])
    menu_bar = _ax_attr(app_el, AS.kAXMenuBarAttribute)
    # Only include the app menu bar after checking the active window so menu items don't consume the budget.
    if not roots and menu_bar is not None:
        roots.append(menu_bar)

    from collections import deque

    query_lower = query.strip().lower()
    results: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str, int, int]] = set()
    # Breadth-first traversal finds toolbar buttons, tabs, address bars, and menu items first
    # instead of stalling inside deep WebKit/Electron DOM subtrees.
    queue: deque[tuple[Any, int]] = deque((r, 0) for r in roots)

    while queue and len(results) < max_elements and time.perf_counter() < deadline:
        el, depth = queue.popleft()
        if depth > max_depth:
            continue

        role = str(_ax_attr(el, AS.kAXRoleAttribute) or "")
        is_interactive = role in INTERACTIVE_AX_ROLES or (
            role == "AXStaticText" and _ax_has_press_action(el)
        )

        if is_interactive:
            label, search_text = _ax_element_search_text(el)
            if label:
                score = _match_score(query_lower, label.lower(), search_text)
                if not query_lower or score > 0:
                    rect = _ax_point_size(el)
                    if rect is not None:
                        px, py, pw, ph = rect
                        if pw >= 2.0 and ph >= 2.0:
                            cx = px + pw / 2.0
                            cy = py + ph / 2.0
                            if (
                                disp_x <= cx <= disp_x + disp_w
                                and disp_y <= cy <= disp_y + disp_h
                            ):
                                nx = round(clamp_normalized(((cx - disp_x) / disp_w) * 1000.0))
                                ny = round(clamp_normalized(((cy - disp_y) / disp_h) * 1000.0))
                                nw = round(max(0.0, min(1000.0, (pw / disp_w) * 1000.0)))
                                nh = round(max(0.0, min(1000.0, (ph / disp_h) * 1000.0)))
                                key = (role, label, nx, ny)
                                if key not in seen_keys:
                                    seen_keys.add(key)
                                    results.append(
                                        {
                                            "role": role,
                                            "title": label,
                                            "x": nx,
                                            "y": ny,
                                            "w": nw,
                                            "h": nh,
                                            "source": "ax",
                                            "_score": score,
                                        }
                                    )

        if depth < max_depth:
            children = _ax_attr(el, AS.kAXChildrenAttribute)
            if children:
                for child in list(children)[:60]:
                    queue.append((child, depth + 1))

    if query_lower:
        results.sort(key=lambda item: item["_score"], reverse=True)
    cleaned = [
        {k: v for k, v in item.items() if k != "_score"}
        for item in results[:max_elements]
    ]
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return cleaned, elapsed_ms


def perform_get_ui_elements(args: dict[str, Any]) -> dict[str, Any]:
    query = str(args.get("query", "") or "").strip()
    pid, app_name = _get_frontmost_app_info()
    if pid is None:
        return {
            "frontmost_app": "",
            "elements": [],
            "element_count": 0,
            "elapsed_ms": 0,
            "note": "Unable to identify frontmost application.",
        }

    elements, elapsed_ms = _collect_ax_elements(pid, query=query)
    return {
        "frontmost_app": app_name,
        "query": query or None,
        "elements": elements[:40] if not query else elements[:25],
        "element_count": len(elements),
        "elapsed_ms": elapsed_ms,
    }


def perform_click_ui_element(args: dict[str, Any]) -> tuple[dict[str, Any], float, float]:
    query = str(args.get("query", "") or args.get("target_text", "") or "").strip()
    if not query:
        raise ValueError("click_ui_element requires a non-empty 'query'")
    app_name_arg = str(args.get("app_name", "") or "").strip() or None
    click_type = str(args.get("click_type", "left") or "left").lower()
    if click_type not in ("left", "double", "right"):
        click_type = "left"

    best = locate_target(query, app_name=app_name_arg, min_score=0.68)
    if best is None:
        _, front_app = _get_frontmost_app_info()
        raise LookupError(
            f"No UI element or OCR text matching {query!r} found in {front_app or 'frontmost app'}."
        )

    nx, ny = float(best["x"]), float(best["y"])
    perform_click({"x": nx, "y": ny, "button": click_type})
    return (
        {
            "matched_text": best["matched_text"],
            "source": best["source"],
            "role": best["role"],
            "score": best["score"],
            "app": best["app"],
            "x": round(nx),
            "y": round(ny),
            "w": best["w"],
            "h": best["h"],
        },
        nx,
        ny,
    )


def _post_mouse_event(
    event_type: int,
    point: Quartz.CGPoint,
    button: int,
    click_state: int = 1,
) -> None:
    evt = Quartz.CGEventCreateMouseEvent(None, event_type, point, button)
    Quartz.CGEventSetIntegerValueField(evt, Quartz.kCGMouseEventClickState, click_state)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, evt)


def perform_click(args: dict[str, Any]) -> None:
    point = normalized_to_screen_point(args.get("x", 500), args.get("y", 500))
    button = str(args.get("button", "left")).lower()

    move = Quartz.CGEventCreateMouseEvent(
        None, Quartz.kCGEventMouseMoved, point, Quartz.kCGMouseButtonLeft
    )
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, move)
    time.sleep(0.02)

    if button == "right":
        _post_mouse_event(Quartz.kCGEventRightMouseDown, point, Quartz.kCGMouseButtonRight, 1)
        time.sleep(0.02)
        _post_mouse_event(Quartz.kCGEventRightMouseUp, point, Quartz.kCGMouseButtonRight, 1)
    elif button == "double":
        for count in (1, 2):
            _post_mouse_event(Quartz.kCGEventLeftMouseDown, point, Quartz.kCGMouseButtonLeft, count)
            time.sleep(0.015)
            _post_mouse_event(Quartz.kCGEventLeftMouseUp, point, Quartz.kCGMouseButtonLeft, count)
            time.sleep(0.025)
    else:
        _post_mouse_event(Quartz.kCGEventLeftMouseDown, point, Quartz.kCGMouseButtonLeft, 1)
        time.sleep(0.02)
        _post_mouse_event(Quartz.kCGEventLeftMouseUp, point, Quartz.kCGMouseButtonLeft, 1)


_TEXT_INPUT_ROLES: set[str] = {
    "AXTextArea",
    "AXTextField",
    "AXSearchField",
    "AXComboBox",
}

_COMPOSER_KEYWORDS: tuple[str, ...] = (
    "message",
    "type a message",
    "type",
    "write",
    "reply",
    "ask anything",
    "search",
)

_last_target_app_lock = threading.Lock()
_last_target_app: dict[str, Any] = {"name": "", "pid": None}


def _is_skydive_app_frontmost(pid: int | None, app_name: str) -> bool:
    """Return True if the currently focused window belongs to the Skydive browser UI."""
    if not app_name:
        return False
    lower_name = app_name.lower()
    if "skydive" in lower_name:
        return True
    if lower_name in ("google chrome", "safari", "arc", "brave browser", "firefox", "microsoft edge"):
        # Check focused window title via AXUIElement (fast, <2ms).
        if AS is not None and pid is not None and check_accessibility_trusted():
            try:
                app_el = AS.AXUIElementCreateApplication(pid)
                fw = _ax_attr(app_el, AS.kAXFocusedWindowAttribute)
                if fw is not None:
                    title = str(_ax_attr(fw, AS.kAXTitleAttribute) or "").lower()
                    if "skydive" in title or "localhost:3000" in title:
                        return True
            except Exception:
                pass
    return False


def update_last_target_app(app_name: str | None = None, pid: int | None = None) -> str:
    """Track the most recent frontmost macOS app that is NOT the Skydive browser UI."""
    if app_name is None:
        pid, app_name = _get_frontmost_app_info()
    if app_name and not _is_skydive_app_frontmost(pid, app_name):
        with _last_target_app_lock:
            _last_target_app["name"] = app_name
            _last_target_app["pid"] = pid
    with _last_target_app_lock:
        return str(_last_target_app["name"] or "")


def get_last_target_app() -> tuple[str, int | None]:
    with _last_target_app_lock:
        return str(_last_target_app["name"] or ""), _last_target_app["pid"]


def should_refocus_target(current_is_skydive: bool, last_app: str, requested_app: str = "") -> str | None:
    """Pure decision helper: returns app name to refocus, or None if already focused correctly."""
    if requested_app.strip():
        return resolve_app_name(requested_app)
    if current_is_skydive and last_app.strip():
        return last_app.strip()
    return None


def refocus_target_app_if_needed(requested_app: str = "") -> str:
    """Ensure the target app (or last_target_app if Skydive stole focus) is frontmost."""
    pid, current_app = _get_frontmost_app_info()
    is_skydive = _is_skydive_app_frontmost(pid, current_app)
    last_name, last_pid = get_last_target_app()
    target = should_refocus_target(is_skydive, last_name, requested_app)
    if not target:
        return current_app

    # Already focused on the exact requested app?
    if current_app.lower() == target.lower() and not is_skydive:
        return current_app

    activated = False
    if last_pid and target.lower() == last_name.lower():
        try:
            from AppKit import NSRunningApplication, NSApplicationActivateIgnoringOtherApps

            running = NSRunningApplication.runningApplicationWithProcessIdentifier_(last_pid)
            if running is not None:
                running.activateWithOptions_(NSApplicationActivateIgnoringOtherApps)
                activated = True
        except Exception:
            pass

    if not activated:
        try:
            subprocess.run(["open", "-a", target], capture_output=True, text=True, timeout=5)
        except Exception:
            pass

    time.sleep(0.18)
    update_last_target_app(target, None)
    return target


def post_clean_return_key(event_poster: Any = None) -> tuple[Any, Any]:
    """Create and post a clean Return key (keyCode=36) with CGEventSetFlags(ev, 0) so no modifier leaks."""
    src = Quartz.CGEventSourceCreate(Quartz.kCGEventSourceStateHIDSystemState)
    return_code = KEY_CODES["return"]
    down = Quartz.CGEventCreateKeyboardEvent(src, return_code, True)
    Quartz.CGEventSetFlags(down, 0)
    up = Quartz.CGEventCreateKeyboardEvent(src, return_code, False)
    Quartz.CGEventSetFlags(up, 0)

    poster = event_poster or Quartz.CGEventPost
    poster(Quartz.kCGHIDEventTap, down)
    time.sleep(0.035)
    poster(Quartz.kCGHIDEventTap, up)
    return down, up


def _paste_text_preserving_clipboard(text: str) -> None:
    """Paste Unicode or long text via Cmd+V and restore the previous clipboard after 120ms."""
    from AppKit import NSPasteboard, NSPasteboardTypeString

    pb = NSPasteboard.generalPasteboard()
    prev_text = pb.stringForType_(NSPasteboardTypeString)

    pb.clearContents()
    pb.setString_forType_(text, NSPasteboardTypeString)
    time.sleep(0.03)

    src = Quartz.CGEventSourceCreate(Quartz.kCGEventSourceStateHIDSystemState)
    v_code = KEY_CODES["v"]
    cmd_code = MODIFIER_KEY_CODES["command"]
    flags = Quartz.kCGEventFlagMaskCommand

    cmd_down = Quartz.CGEventCreateKeyboardEvent(src, cmd_code, True)
    Quartz.CGEventSetFlags(cmd_down, flags)
    v_down = Quartz.CGEventCreateKeyboardEvent(src, v_code, True)
    Quartz.CGEventSetFlags(v_down, flags)
    v_up = Quartz.CGEventCreateKeyboardEvent(src, v_code, False)
    Quartz.CGEventSetFlags(v_up, flags)
    cmd_up = Quartz.CGEventCreateKeyboardEvent(src, cmd_code, False)
    Quartz.CGEventSetFlags(cmd_up, 0)

    Quartz.CGEventPost(Quartz.kCGHIDEventTap, cmd_down)
    time.sleep(0.015)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, v_down)
    time.sleep(0.02)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, v_up)
    time.sleep(0.015)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, cmd_up)

    def _restore() -> None:
        time.sleep(0.12)
        try:
            pb.clearContents()
            if prev_text is not None:
                pb.setString_forType_(prev_text, NSPasteboardTypeString)
        except Exception:
            pass

    threading.Thread(target=_restore, name="clipboard-restore", daemon=True).start()


def compute_chat_composer_point(
    win_x: float,
    win_y: float,
    win_w: float,
    win_h: float,
    disp_x: float = 0.0,
    disp_y: float = 0.0,
    disp_w: float = 1408.0,
    disp_h: float = 881.0,
) -> tuple[int, int]:
    """Compute normalized 0–1000 bottom-right message bar center for two-pane chat apps."""
    cx = max(win_x + 20.0, min(win_x + win_w - 20.0, win_x + win_w * 0.65))
    cy = max(win_y + 40.0, min(win_y + win_h - 16.0, win_y + win_h - 32.0))
    nx = round(clamp_normalized(((cx - disp_x) / max(1.0, disp_w)) * 1000.0))
    ny = round(clamp_normalized(((cy - disp_y) / max(1.0, disp_h)) * 1000.0))
    return nx, ny


def _get_active_window_bounds_points(app_name: str = "") -> tuple[float, float, float, float] | None:
    """Return (x, y, width, height) in logical screen points for the app's main layer-0 window."""
    raw_windows = Quartz.CGWindowListCopyWindowInfo(
        Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements,
        Quartz.kCGNullWindowID,
    ) or []
    target_lower = app_name.strip().lower()
    fallback: tuple[float, float, float, float] | None = None

    for win in raw_windows:
        try:
            if int(win.get("kCGWindowLayer", 0) or 0) != 0:
                continue
            wb = win.get("kCGWindowBounds") or {}
            ww = float(wb.get("Width", 0.0))
            wh = float(wb.get("Height", 0.0))
            if ww < 120 or wh < 120:
                continue
            rect = (float(wb.get("X", 0.0)), float(wb.get("Y", 0.0)), ww, wh)
            owner = str(win.get("kCGWindowOwnerName") or "").strip().lower()
            if target_lower and (target_lower == owner or target_lower in owner):
                return rect
            if fallback is None:
                fallback = rect
        except Exception:
            continue
    return fallback


def ensure_text_input_focused(app_name: str = "") -> tuple[bool, str]:
    """Verify AXFocusedUIElement is a text input; otherwise find/click the composer (with window geometry fallback)."""
    pid, front_app = _get_frontmost_app_info()
    effective_app = (app_name or front_app or "").strip()

    if AS is not None and pid is not None and check_accessibility_trusted():
        app_el = AS.AXUIElementCreateApplication(pid)
        focused = _ax_attr(app_el, AS.kAXFocusedUIElementAttribute)
        if focused is not None:
            role = str(_ax_attr(focused, AS.kAXRoleAttribute) or "")
            if role in _TEXT_INPUT_ROLES:
                return True, f"already_focused:{role}"
            if role == "AXWebArea":
                editable = _ax_attr(focused, "AXEditable")
                if editable:
                    return True, "already_focused:AXWebArea"

        # Search AX elements in the frontmost window for a likely message composer.
        elements, _ = _collect_ax_elements(pid, query="")
        best_input: dict[str, Any] | None = None
        best_score = -1
        for item in elements:
            role = str(item.get("role") or "")
            title_l = str(item.get("title") or "").lower()
            score = 0
            if role == "AXTextArea":
                score += 40
            elif role in ("AXTextField", "AXSearchField"):
                score += 20
            for kw in _COMPOSER_KEYWORDS:
                if kw in title_l:
                    score += 25
                    if kw == "search":
                        score -= 10
                    break
            if score > 0 and item.get("y", 0) > 650:
                score += 18
            if score > best_score and score >= 20:
                best_score = score
                best_input = item

        if best_input is not None:
            bx, by = float(best_input["x"]), float(best_input["y"])
            perform_click({"x": bx, "y": by, "button": "left"})
            time.sleep(0.12)
            return True, f"ax_composer ({round(bx)},{round(by)})"

    # OCR fallback for composer placeholder text near the bottom of the screen.
    ocr_items, _ = ocr_screen_text()
    for item in ocr_items:
        txt_l = str(item.get("text") or "").lower()
        if item.get("y", 0) >= 650 and any(
            kw in txt_l for kw in ("type a message", "message", "write a message", "reply")
        ):
            ox, oy = float(item["x"]), float(item["y"])
            perform_click({"x": ox, "y": oy, "button": "left"})
            time.sleep(0.12)
            return True, f"ocr_composer ({round(ox)},{round(oy)})"

    # Smart window-geometry fallback for WhatsApp / two-pane chat apps (Catalyst exposes no AX input).
    is_chat_app = any(name in effective_app.lower() for name in TWO_PANE_CHAT_APPS)
    if is_chat_app:
        win_rect = _get_active_window_bounds_points(effective_app)
        if win_rect is not None:
            bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
            nx, ny = compute_chat_composer_point(
                win_rect[0],
                win_rect[1],
                win_rect[2],
                win_rect[3],
                float(bounds.origin.x),
                float(bounds.origin.y),
                float(bounds.size.width),
                float(bounds.size.height),
            )
            perform_click({"x": float(nx), "y": float(ny), "button": "left"})
            time.sleep(0.18)
            return True, f"window_geometry ({nx},{ny})"

    return False, "not_found"


def perform_type_text(args: dict[str, Any]) -> None:
    text = str(args.get("text", ""))
    press_enter = bool(args.get("press_enter", False))

    refocus_target_app_if_needed("")
    if press_enter or text:
        ensure_text_input_focused("")

    if text:
        has_non_ascii = any(ord(ch) > 127 for ch in text)
        if has_non_ascii or len(text) > 40:
            _paste_text_preserving_clipboard(text)
            time.sleep(0.10)
        else:
            src = Quartz.CGEventSourceCreate(Quartz.kCGEventSourceStateHIDSystemState)
            chunk_size = 20
            for i in range(0, len(text), chunk_size):
                chunk = text[i : i + chunk_size]
                utf16_units = len(chunk.encode("utf-16-le")) // 2
                down = Quartz.CGEventCreateKeyboardEvent(src, 0, True)
                Quartz.CGEventKeyboardSetUnicodeString(down, utf16_units, chunk)
                Quartz.CGEventPost(Quartz.kCGHIDEventTap, down)

                up = Quartz.CGEventCreateKeyboardEvent(src, 0, False)
                Quartz.CGEventKeyboardSetUnicodeString(up, utf16_units, chunk)
                Quartz.CGEventPost(Quartz.kCGHIDEventTap, up)
                time.sleep(0.015)

    if press_enter:
        time.sleep(0.12)
        post_clean_return_key()


def perform_send_message(args: dict[str, Any]) -> tuple[dict[str, Any], float | None, float | None]:
    message = str(args.get("message", "") or "").strip()
    if not message:
        raise ValueError("send_message requires a non-empty 'message'")
    recipient = str(args.get("recipient", "") or "").strip()
    app_name = str(args.get("app_name", "") or "").strip()
    steps: list[str] = []

    focused_app = refocus_target_app_if_needed(app_name)
    steps.append(f"activated:{focused_app}")
    if app_name:
        time.sleep(0.35)

    clicked_x: float | None = None
    clicked_y: float | None = None
    matched_recipient = recipient

    if recipient:
        best = locate_target(recipient, app_name=None, min_score=0.68)
        if best is None:
            # Cmd+F contact search fallback for chats not currently visible in sidebar.
            perform_press_hotkey({"keys": ["command", "f"]})
            time.sleep(0.15)
            perform_press_hotkey({"keys": ["command", "a"]})
            time.sleep(0.06)
            src = Quartz.CGEventSourceCreate(Quartz.kCGEventSourceStateHIDSystemState)
            bs_down = Quartz.CGEventCreateKeyboardEvent(src, KEY_CODES["backspace"], True)
            bs_up = Quartz.CGEventCreateKeyboardEvent(src, KEY_CODES["backspace"], False)
            Quartz.CGEventSetFlags(bs_down, 0)
            Quartz.CGEventSetFlags(bs_up, 0)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, bs_down)
            time.sleep(0.02)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, bs_up)
            time.sleep(0.08)
            _paste_text_preserving_clipboard(recipient)
            time.sleep(0.60)

            best = locate_target(recipient, app_name=None, min_score=0.62)
            if best is not None:
                clicked_x = float(best["x"])
                clicked_y = float(best["y"])
                matched_recipient = str(best["matched_text"])
                perform_click({"x": clicked_x, "y": clicked_y, "button": "left"})
                steps.append(f"search_clicked:{matched_recipient} ({round(clicked_x)},{round(clicked_y)})")
                time.sleep(0.25)
            else:
                win_rect = _get_active_window_bounds_points(focused_app)
                if win_rect is not None:
                    bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
                    rx = round(
                        clamp_normalized(
                            ((win_rect[0] + win_rect[2] * 0.18 - float(bounds.origin.x)) / max(1.0, float(bounds.size.width))) * 1000.0
                        )
                    )
                    ry = round(
                        clamp_normalized(
                            ((win_rect[1] + min(190.0, win_rect[3] * 0.25) - float(bounds.origin.y)) / max(1.0, float(bounds.size.height))) * 1000.0
                        )
                    )
                    clicked_x, clicked_y = float(rx), float(ry)
                    perform_click({"x": clicked_x, "y": clicked_y, "button": "left"})
                    steps.append(f"search_first_row ({rx},{ry})")
                    time.sleep(0.25)
                else:
                    raise LookupError(f"Could not locate recipient {recipient!r} in {focused_app}.")
        else:
            clicked_x = float(best["x"])
            clicked_y = float(best["y"])
            matched_recipient = str(best["matched_text"])
            perform_click({"x": clicked_x, "y": clicked_y, "button": "left"})
            steps.append(f"clicked_recipient:{matched_recipient} ({round(clicked_x)},{round(clicked_y)})")
            time.sleep(0.25)

    composer_ok, composer_detail = ensure_text_input_focused(focused_app)
    if not composer_ok:
        raise LookupError(f"Could not find message input box in {focused_app}.")
    steps.append(f"focused_composer:{composer_detail}")

    # Clipboard-preserving Cmd+V avoids dropped keys under WhatsApp Catalyst input lag.
    _paste_text_preserving_clipboard(message)
    steps.append(f"pasted_chars:{len(message)}")
    time.sleep(0.15)
    post_clean_return_key()
    steps.append("pressed_return")

    log.info("send_message steps: %s", " -> ".join(steps))
    return (
        {
            "app": focused_app,
            "recipient": matched_recipient or None,
            "message": message[:80],
            "sent": True,
            "steps": steps,
        },
        clicked_x,
        clicked_y,
    )


def perform_press_hotkey(args: dict[str, Any]) -> None:
    raw_keys = args.get("keys", [])
    if not isinstance(raw_keys, list) or not raw_keys:
        raise ValueError("press_hotkey requires a non-empty 'keys' array")

    keys = [str(k).strip().lower() for k in raw_keys if str(k).strip()]
    flags = 0
    modifier_codes: list[int] = []
    regular_keys: list[int] = []

    for key in keys:
        if key in MODIFIER_FLAGS:
            flags |= MODIFIER_FLAGS[key]
            code = MODIFIER_KEY_CODES.get(key)
            if code is not None:
                modifier_codes.append(code)
        elif key in KEY_CODES:
            regular_keys.append(KEY_CODES[key])
        else:
            raise ValueError(f"Unsupported key in press_hotkey: {key!r}")

    # Press modifiers down
    for code in modifier_codes:
        evt = Quartz.CGEventCreateKeyboardEvent(None, code, True)
        Quartz.CGEventSetFlags(evt, flags)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, evt)
    time.sleep(0.015)

    # Press and release regular keys with modifier flags attached
    if regular_keys:
        for code in regular_keys:
            down = Quartz.CGEventCreateKeyboardEvent(None, code, True)
            Quartz.CGEventSetFlags(down, flags)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, down)
            time.sleep(0.015)

            up = Quartz.CGEventCreateKeyboardEvent(None, code, False)
            Quartz.CGEventSetFlags(up, flags)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, up)
            time.sleep(0.015)

    # Release modifiers in reverse order
    for code in reversed(modifier_codes):
        evt = Quartz.CGEventCreateKeyboardEvent(None, code, False)
        Quartz.CGEventSetFlags(evt, 0)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, evt)


def perform_scroll(args: dict[str, Any]) -> None:
    point = normalized_to_screen_point(args.get("x", 500), args.get("y", 500))
    dx = int(round(float(args.get("dx", 0))))
    dy = int(round(float(args.get("dy", 0))))

    move = Quartz.CGEventCreateMouseEvent(
        None, Quartz.kCGEventMouseMoved, point, Quartz.kCGMouseButtonLeft
    )
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, move)
    time.sleep(0.015)

    # macOS Quartz vertical wheel convention: positive values scroll UP, negative scroll DOWN.
    # Our tool schema defines positive dy as scrolling down, so negate dy (and dx for natural feel).
    scroll_evt = Quartz.CGEventCreateScrollWheelEvent(
        None, Quartz.kCGScrollEventUnitPixel, 2, -dy, -dx
    )
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, scroll_evt)


ORB_STATE_PRIORITY: dict[str, int] = {
    "hidden": 0,
    "sleeping": 1,
    "listening": 2,
    "speaking": 3,
    "working": 4,
    "stopped": 5,
}


def resolve_effective_orb_state(entries: list[dict[str, Any]]) -> dict[str, Any]:
    """Pick the highest-priority orb state across connected browser tabs.

    Active tabs (working/speaking/listening/stopped) always beat idle
    tabs (sleeping/hidden) so background tabs never hide the live orb.
    """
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


class BridgeServer:
    def __init__(self) -> None:
        self.app_clients: Set[ServerConnection] = set()
        self.overlay_clients: Set[ServerConnection] = set()
        self.client_orb_states: dict[str, dict[str, Any]] = {}
        self._ws_client_ids: dict[ServerConnection, str] = {}
        self._last_overlay_orb_payload: dict[str, Any] | None = None
        self.loop: asyncio.AbstractEventLoop | None = None
        self.cancel_epoch = 0
        self._last_esc_time = 0.0
        self._option_down = False
        self._option_dragged = False
        self._last_option_tap_time = 0.0
        self._stroke_active = False
        self._stroke_points: list[tuple[float, float]] = []
        self._last_trail_emit = 0.0
        self._approval_pending = False
        self._tap_stop_event = threading.Event()
        self._tap_runloop: Any = None
        self._tap: Any = None
        self.voice_lock: Any = None
        try:
            from voice_lock import VoiceLock

            self.voice_lock = VoiceLock()
        except Exception as exc:
            log.warning("VoiceLock unavailable: %s", exc)
        self.wake_engine: Any = None
        try:
            from wake_engine import WakeEngine

            self.wake_engine = WakeEngine(
                on_trigger=self._on_wake_triggered,
                on_state=self._on_wake_state,
                voice_lock=self.voice_lock,
            )
        except Exception as exc:
            log.warning("WakeEngine unavailable: %s", exc)

    def _on_wake_triggered(self, phrase: str, speaker: dict[str, Any] | None = None) -> None:
        if self.loop is None or not self.app_clients:
            return
        payload: dict[str, Any] = {"type": "wake_triggered", "phrase": phrase}
        if speaker is not None:
            payload["speaker"] = speaker
        asyncio.run_coroutine_threadsafe(
            self.broadcast_json(self.app_clients, payload),
            self.loop,
        )

    def _on_wake_state(self, state: str, detail: str | None = None) -> None:
        if self.loop is None or not self.app_clients:
            return
        payload: dict[str, Any] = {"type": "wake_state", "state": state}
        if detail:
            payload["detail"] = detail
        asyncio.run_coroutine_threadsafe(
            self.broadcast_json(self.app_clients, payload),
            self.loop,
        )

    async def emit_action_toast(self, ok: bool, text: str) -> None:
        if not self.overlay_clients:
            return
        await self.broadcast_json(
            self.overlay_clients,
            {"type": "action_toast", "ok": ok, "text": text[:80]},
        )

    async def emit_approval_decision(self, approved: bool) -> None:
        self._approval_pending = False
        log.info("Global approval decision: %s", "APPROVED" if approved else "CANCELLED")
        await asyncio.gather(
            self.broadcast_json(
                self.app_clients, {"type": "approval_decision", "approved": approved}
            ),
            self.broadcast_json(self.overlay_clients, {"type": "approval_banner", "active": False}),
        )

    async def broadcast_json(
        self,
        clients: Set[ServerConnection],
        payload: dict[str, Any],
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

    async def trigger_kill_switch(self) -> None:
        self.cancel_epoch += 1
        log.warning("GLOBAL DOUBLE-ESC KILL SWITCH TRIGGERED — cancelling pending actions")
        payload = {"type": "kill_switch"}
        await asyncio.gather(
            self.broadcast_json(self.app_clients, payload),
            self.broadcast_json(self.overlay_clients, payload),
        )

    async def emit_click_pulse(self, x: float, y: float) -> None:
        if not self.overlay_clients:
            return
        await self.broadcast_json(
            self.overlay_clients,
            {"type": "click_pulse", "x": round(clamp_normalized(x), 1), "y": round(clamp_normalized(y), 1)},
        )

    async def emit_gesture_event(self, gesture: str) -> None:
        log.info("Recognized gesture: %s", gesture)
        payload = {"type": "gesture_event", "gesture": gesture}
        await asyncio.gather(
            self.broadcast_json(self.app_clients, payload),
            self.broadcast_json(self.overlay_clients, payload),
        )

    async def emit_gesture_trail(self, phase: str, x: float, y: float) -> None:
        if not self.overlay_clients:
            return
        await self.broadcast_json(
            self.overlay_clients,
            {"type": "gesture_trail", "phase": phase, "x": round(x, 1), "y": round(y, 1)},
        )

    def _finish_stroke(self) -> None:
        if not self._stroke_active:
            return
        self._stroke_active = False
        points = self._stroke_points
        self._stroke_points = []
        last_pt = points[-1] if points else (500.0, 500.0)
        if self.loop is not None:
            asyncio.run_coroutine_threadsafe(
                self.emit_gesture_trail("end", last_pt[0], last_pt[1]), self.loop
            )
        gesture = recognize_stroke_gesture(points)
        if gesture and self.loop is not None:
            asyncio.run_coroutine_threadsafe(self.emit_gesture_event(gesture), self.loop)

    def _start_global_esc_listener(self) -> None:
        """Listen globally for Double-Esc (500ms), Double-Option (350ms), and Option+drag gestures."""
        if not check_accessibility_trusted():
            log.warning(
                "macOS Accessibility permission is NOT granted yet. "
                "Mouse/keyboard control, gestures, and the global Double-Esc listener require "
                "System Settings → Privacy & Security → Accessibility for your Terminal/Python app."
            )
            return

        def callback(proxy: Any, event_type: int, event: Any, refcon: Any) -> Any:
            try:
                if event_type == Quartz.kCGEventTapDisabledByTimeout:
                    if self._tap is not None:
                        Quartz.CGEventTapEnable(self._tap, True)
                    return event

                if event_type == Quartz.kCGEventKeyDown:
                    keycode = Quartz.CGEventGetIntegerValueField(
                        event, Quartz.kCGKeyboardEventKeycode
                    )
                    flags = Quartz.CGEventGetFlags(event)

                    # Hands-free global approval shortcuts when a sensitive action is waiting.
                    if self._approval_pending:
                        has_cmd = bool(flags & Quartz.kCGEventFlagMaskCommand)
                        has_shift = bool(flags & Quartz.kCGEventFlagMaskShift)
                        if keycode == KEY_CODES["return"] and has_cmd and has_shift:
                            if self.loop is not None:
                                asyncio.run_coroutine_threadsafe(
                                    self.emit_approval_decision(True), self.loop
                                )
                            return event
                        if keycode == KEY_CODES["escape"]:
                            if self.loop is not None:
                                asyncio.run_coroutine_threadsafe(
                                    self.emit_approval_decision(False), self.loop
                                )
                            return event

                    if keycode == KEY_CODES["escape"]:
                        now = time.monotonic()
                        if 0 < (now - self._last_esc_time) <= DOUBLE_ESC_WINDOW_S:
                            self._last_esc_time = 0.0
                            if self.loop is not None:
                                asyncio.run_coroutine_threadsafe(
                                    self.trigger_kill_switch(), self.loop
                                )
                        else:
                            self._last_esc_time = now
                    return event

                if event_type == Quartz.kCGEventFlagsChanged:
                    flags = Quartz.CGEventGetFlags(event)
                    option_now = bool(flags & Quartz.kCGEventFlagMaskAlternate)
                    if option_now and not self._option_down:
                        self._option_down = True
                        self._option_dragged = False
                    elif not option_now and self._option_down:
                        self._option_down = False
                        if self._stroke_active:
                            self._finish_stroke()
                        elif not self._option_dragged:
                            now = time.monotonic()
                            if 0 < (now - self._last_option_tap_time) <= DOUBLE_OPTION_WINDOW_S:
                                self._last_option_tap_time = 0.0
                                if self.loop is not None:
                                    asyncio.run_coroutine_threadsafe(
                                        self.emit_gesture_event("double_tap_option"), self.loop
                                    )
                            else:
                                self._last_option_tap_time = now
                    return event

                if event_type == Quartz.kCGEventLeftMouseDown and self._option_down:
                    pt = Quartz.CGEventGetLocation(event)
                    nx, ny = point_to_normalized(pt)
                    self._option_dragged = True
                    self._stroke_active = True
                    self._stroke_points = [(nx, ny)]
                    self._last_trail_emit = time.monotonic()
                    if self.loop is not None:
                        asyncio.run_coroutine_threadsafe(
                            self.emit_gesture_trail("start", nx, ny), self.loop
                        )
                    return event

                if event_type == Quartz.kCGEventLeftMouseDragged and self._stroke_active:
                    pt = Quartz.CGEventGetLocation(event)
                    nx, ny = point_to_normalized(pt)
                    self._stroke_points.append((nx, ny))
                    now = time.monotonic()
                    if now - self._last_trail_emit >= 0.016 and self.loop is not None:
                        self._last_trail_emit = now
                        asyncio.run_coroutine_threadsafe(
                            self.emit_gesture_trail("move", nx, ny), self.loop
                        )
                    return event

                if event_type == Quartz.kCGEventLeftMouseUp and self._stroke_active:
                    pt = Quartz.CGEventGetLocation(event)
                    nx, ny = point_to_normalized(pt)
                    self._stroke_points.append((nx, ny))
                    self._finish_stroke()
                    return event
            except Exception as exc:
                log.debug("Event tap callback error: %s", exc)
            return event

        def run_tap() -> None:
            try:
                mask = (
                    Quartz.CGEventMaskBit(Quartz.kCGEventKeyDown)
                    | Quartz.CGEventMaskBit(Quartz.kCGEventFlagsChanged)
                    | Quartz.CGEventMaskBit(Quartz.kCGEventLeftMouseDown)
                    | Quartz.CGEventMaskBit(Quartz.kCGEventLeftMouseDragged)
                    | Quartz.CGEventMaskBit(Quartz.kCGEventLeftMouseUp)
                )
                tap = Quartz.CGEventTapCreate(
                    Quartz.kCGSessionEventTap,
                    Quartz.kCGHeadInsertEventTap,
                    Quartz.kCGEventTapOptionListenOnly,
                    mask,
                    callback,
                    None,
                )
                if tap is None:
                    log.warning(
                        "Could not create global event tap (Double-Esc / Option gestures). "
                        "Enable Accessibility permission in System Settings → Privacy & Security → Accessibility."
                    )
                    return

                self._tap = tap
                source = Quartz.CFMachPortCreateRunLoopSource(None, tap, 0)
                runloop = Quartz.CFRunLoopGetCurrent()
                self._tap_runloop = runloop
                Quartz.CFRunLoopAddSource(runloop, source, Quartz.kCFRunLoopCommonModes)
                Quartz.CGEventTapEnable(tap, True)
                log.info(
                    "Global event tap active: Double-Esc (500ms), Double-Option (350ms), Option+Drag gestures"
                )
                Quartz.CFRunLoopRun()
            except Exception as exc:
                log.warning(
                    "Global event tap unavailable (%s). Continuing without it.",
                    exc,
                )

        thread = threading.Thread(target=run_tap, name="double-esc-tap", daemon=True)
        thread.start()

    def stop_esc_listener(self) -> None:
        self._tap_stop_event.set()
        if self._tap_runloop is not None:
            try:
                Quartz.CFRunLoopStop(self._tap_runloop)
            except Exception:
                pass

    async def handle_tool_call(self, ws: ServerConnection, data: dict[str, Any]) -> None:
        call_id = data.get("id")
        tool = data.get("tool")
        args = data.get("args") if isinstance(data.get("args"), dict) else {}

        if not isinstance(call_id, str) or not isinstance(tool, str):
            log.warning("Ignoring malformed message: %s", data)
            return

        epoch_at_start = self.cancel_epoch
        if tool in ("vault_set_key", "voice_lock_enroll"):
            log.info("Tool call: %s (id=%s, redacted)", tool, call_id)
        else:
            log.info("Tool call: %s (id=%s)", tool, call_id)

        try:
            if tool == "voice_lock_status":
                if self.voice_lock is None:
                    raise RuntimeError("VoiceLock is unavailable.")
                st = await asyncio.to_thread(self.voice_lock.get_status)
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": st}))
                return

            if tool == "voice_lock_enroll":
                if self.voice_lock is None:
                    raise RuntimeError("VoiceLock is unavailable.")
                from voice_lock import decode_pcm16_base64

                raw_samples = args.get("samples")
                if not isinstance(raw_samples, list) or len(raw_samples) == 0:
                    raise ValueError("voice_lock_enroll requires a non-empty 'samples' array.")
                clips = [decode_pcm16_base64(str(b64)) for b64 in raw_samples if isinstance(b64, str)]
                st = await asyncio.to_thread(self.voice_lock.enroll_samples, clips)
                await self.emit_action_toast(True, "Owner voiceprint saved locally")
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": st}))
                return

            if tool == "voice_lock_verify":
                if self.voice_lock is None:
                    raise RuntimeError("VoiceLock is unavailable.")
                from voice_lock import decode_pcm16_base64

                b64_sample = str(args.get("sample") or "").strip()
                if not b64_sample:
                    raise ValueError("voice_lock_verify requires a base64 PCM16 'sample'.")
                pcm = decode_pcm16_base64(b64_sample)
                thr = args.get("threshold")
                thr_val = float(thr) if isinstance(thr, (int, float)) else None
                res = await asyncio.to_thread(self.voice_lock.verify_speaker, pcm, thr_val)
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": res}))
                return

            if tool == "voice_lock_set_threshold":
                if self.voice_lock is None:
                    raise RuntimeError("VoiceLock is unavailable.")
                thr = float(args.get("threshold", 0.65))
                st = await asyncio.to_thread(self.voice_lock.set_threshold, thr)
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": st}))
                return

            if tool == "voice_lock_toggle":
                if self.voice_lock is None:
                    raise RuntimeError("VoiceLock is unavailable.")
                enabled = bool(args.get("enabled", False))
                st = await asyncio.to_thread(self.voice_lock.set_enabled, enabled)
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": st}))
                return

            if tool in ("voice_lock_clear", "voice_lock_reset"):
                if self.voice_lock is None:
                    raise RuntimeError("VoiceLock is unavailable.")
                st = await asyncio.to_thread(self.voice_lock.clear_enrollment)
                await self.emit_action_toast(True, "Owner voiceprint cleared")
                await ws.send(json.dumps({"id": call_id, "status": "executed", "data": st}))
                return

            if tool == "vault_get_key_status":
                import vault

                user_id = str(args.get("user_id") or "local")
                status_data = await asyncio.to_thread(vault.get_api_key_status, user_id)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": status_data})
                )
                return

            if tool == "vault_get_key":
                import vault

                user_id = str(args.get("user_id") or "local")
                key_val = await asyncio.to_thread(vault.get_api_key, user_id)
                await ws.send(
                    json.dumps(
                        {
                            "id": call_id,
                            "status": "executed",
                            "data": {"configured": bool(key_val), "api_key": key_val or ""},
                        }
                    )
                )
                return

            if tool == "vault_set_key":
                import vault

                user_id = str(args.get("user_id") or "local")
                api_key = str(args.get("api_key") or "")
                saved_data = await asyncio.to_thread(vault.set_api_key, user_id, api_key)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": saved_data})
                )
                return

            if tool == "vault_delete_key":
                import vault

                user_id = str(args.get("user_id") or "local")
                del_data = await asyncio.to_thread(vault.delete_api_key, user_id)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": del_data})
                )
                return

            if tool == "get_permission_health":
                import vault

                health_data = await asyncio.to_thread(vault.check_macos_permissions)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": health_data})
                )
                return

            if tool == "open_permission_settings":
                import vault

                pane = str(args.get("pane") or "")
                open_data = await asyncio.to_thread(vault.open_permission_settings, pane)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": open_data})
                )
                return

            if tool == "run_routine":
                routine_name = str(args.get("name") or "Routine").strip()
                raw_steps = args.get("steps")
                steps: list[dict[str, Any]] = []
                if isinstance(raw_steps, list):
                    steps = [s for s in raw_steps if isinstance(s, dict)]

                executed_steps: list[str] = []
                total = len(steps)
                await self.emit_action_toast(True, f"Running {routine_name}…")
                for idx, step in enumerate(steps, start=1):
                    if self.cancel_epoch != epoch_at_start:
                        await ws.send(
                            json.dumps(
                                {
                                    "id": call_id,
                                    "status": "stopped",
                                    "error": "stopped_by_double_esc",
                                }
                            )
                        )
                        return
                    kind = str(step.get("type") or "").strip().lower()
                    target = str(step.get("target") or "").strip()
                    if not target:
                        continue
                    label = str(step.get("label") or target).strip()
                    await self.emit_action_toast(True, f"{routine_name} ({idx}/{total}) · {label}")
                    if kind == "url":
                        browser_arg = str(step.get("browser") or "").strip() or None
                        await asyncio.to_thread(
                            perform_open_url,
                            {"url": target, **({"browser": browser_arg} if browser_arg else {})},
                        )
                        executed_steps.append(f"Opened {label}")
                    else:
                        await asyncio.to_thread(perform_open_app, {"app_name": target})
                        executed_steps.append(f"Launched {label}")
                    await asyncio.sleep(0.35)

                await self.emit_action_toast(True, f"{routine_name} ready")
                await ws.send(
                    json.dumps(
                        {
                            "id": call_id,
                            "status": "executed",
                            "data": {
                                "name": routine_name,
                                "steps": executed_steps,
                                "completed": len(executed_steps),
                            },
                        }
                    )
                )
                return

            if tool in ("annotate", "highlight", "circle", "point", "show_target"):
                shape = args.get("shape", "circle")
                if tool == "circle":
                    shape = "circle"
                elif tool == "point":
                    shape = "arrow"
                if shape not in ("circle", "arrow", "box"):
                    shape = "circle"
                duration_ms = args.get("duration_ms", 6000)
                try:
                    duration_ms = max(200, min(60_000, int(duration_ms)))
                except (TypeError, ValueError):
                    duration_ms = 6000
                nx = clamp_normalized(args.get("x", 500))
                ny = clamp_normalized(args.get("y", 500))
                label_text = str(args.get("label") or args.get("target") or "Look here")[:64]
                target_text = str(args.get("target_text") or args.get("target") or "").strip()
                raw_step = args.get("step")
                step_num: int | None = None
                if isinstance(raw_step, (int, float)) and raw_step >= 1:
                    step_num = int(raw_step)
                caption_text = str(args.get("caption") or "").strip()[:80]

                snapped: dict[str, Any] | None = None
                if target_text:
                    snapped = await asyncio.to_thread(locate_target, target_text, None, 0.68)
                elif label_text and label_text.lower() != "look here" and not label_text.lower().startswith("cal ("):
                    # Auto-snap on label natively (Dock -> AX window -> OCR).
                    snapped = await asyncio.to_thread(locate_target, label_text, None, 0.75)

                if snapped is not None:
                    nx = float(snapped["x"])
                    ny = float(snapped["y"])
                    log.info(
                        "annotate snapped %r -> %r (%s) at (%d, %d)",
                        target_text or label_text,
                        snapped["matched_text"],
                        snapped["source"],
                        round(nx),
                        round(ny),
                    )

                overlay_msg: dict[str, Any] = {
                    "type": "annotate",
                    "id": call_id,
                    "x": nx,
                    "y": ny,
                    "shape": shape,
                    "label": label_text,
                    "duration_ms": duration_ms,
                }
                if step_num is not None:
                    overlay_msg["step"] = step_num
                if caption_text:
                    overlay_msg["caption"] = caption_text
                await self.broadcast_json(self.overlay_clients, overlay_msg)
                resp_data: dict[str, Any] = {"x": round(nx), "y": round(ny)}
                if snapped is not None:
                    resp_data["matched_text"] = snapped["matched_text"]
                    resp_data["source"] = snapped["source"]
                    resp_data["score"] = snapped["score"]
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": resp_data})
                )
                return

            if tool == "clear_annotations":
                await self.broadcast_json(
                    self.overlay_clients, {"type": "clear_annotations"}
                )
                await ws.send(json.dumps({"id": call_id, "status": "executed"}))
                return

            # Abort immediately if kill switch triggered before execution.
            if self.cancel_epoch != epoch_at_start:
                await ws.send(
                    json.dumps(
                        {
                            "id": call_id,
                            "status": "stopped",
                            "error": "stopped_by_double_esc",
                        }
                    )
                )
                return

            if tool == "send_email":
                import gmail_actions

                result_data = await asyncio.to_thread(
                    gmail_actions.open_gmail_compose,
                    str(args.get("to", "")),
                    str(args.get("subject", "")),
                    str(args.get("body", "")),
                    str(args.get("browser", "Google Chrome") or "Google Chrome"),
                )
                await asyncio.sleep(0.35)
                await self.emit_action_toast(
                    True, f"Drafted email to {result_data.get('to', 'recipient')}"
                )
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "confirm_send_email":
                import gmail_actions

                result_data = await asyncio.to_thread(
                    gmail_actions.confirm_send_gmail,
                    str(args.get("browser", "Google Chrome") or "Google Chrome"),
                )
                if result_data.get("x") is not None and result_data.get("y") is not None:
                    await self.emit_click_pulse(float(result_data["x"]), float(result_data["y"]))
                await self.emit_action_toast(True, "Email sent")
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "send_message":
                result_data, cx, cy = await asyncio.to_thread(perform_send_message, args)
                if cx is not None and cy is not None:
                    await self.emit_click_pulse(cx, cy)
                recip = result_data.get("recipient") or result_data.get("app") or "chat"
                await self.emit_action_toast(True, f"Sent to {recip}")
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "open_app":
                result_data = await asyncio.to_thread(perform_open_app, args)
                await asyncio.sleep(0.35)
                await self.emit_action_toast(True, f"Opened {result_data.get('app_name', 'app')}")
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "open_url":
                result_data = await asyncio.to_thread(perform_open_url, args)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "hide_skydive_window":
                result_data = await asyncio.to_thread(perform_hide_skydive_window)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "list_apps":
                result_data = await asyncio.to_thread(perform_list_apps, args)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "get_desktop_state":
                result_data = await asyncio.to_thread(perform_get_desktop_state)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "get_ui_elements":
                result_data = await asyncio.to_thread(perform_get_ui_elements, args)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "click_ui_element":
                result_data, nx, ny = await asyncio.to_thread(perform_click_ui_element, args)
                await self.emit_click_pulse(nx, ny)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": result_data})
                )
                return

            if tool == "click":
                nx = clamp_normalized(args.get("x", 500))
                ny = clamp_normalized(args.get("y", 500))
                target_text = str(args.get("target_text", "") or "").strip()
                snapped_click: dict[str, Any] | None = None
                if target_text:
                    snapped_click = await asyncio.to_thread(locate_target, target_text, None, 0.68)
                    if snapped_click is not None:
                        nx = float(snapped_click["x"])
                        ny = float(snapped_click["y"])
                        log.info(
                            "click snapped %r -> %r (%s) at (%d, %d)",
                            target_text,
                            snapped_click["matched_text"],
                            snapped_click["source"],
                            round(nx),
                            round(ny),
                        )
                await asyncio.to_thread(
                    perform_click, {**args, "x": nx, "y": ny}
                )
                await self.emit_click_pulse(nx, ny)
                click_data: dict[str, Any] = {"x": round(nx), "y": round(ny)}
                if snapped_click is not None:
                    click_data["matched_text"] = snapped_click["matched_text"]
                    click_data["source"] = snapped_click["source"]
                    click_data["score"] = snapped_click["score"]
                    await self.emit_action_toast(True, f"Clicked {snapped_click['matched_text']}")
                await asyncio.sleep(0.18)
                await ws.send(
                    json.dumps({"id": call_id, "status": "executed", "data": click_data})
                )
                return
            elif tool == "type_text":
                await asyncio.to_thread(perform_type_text, args)
                await self.emit_action_toast(
                    True,
                    "Message sent" if args.get("press_enter") else "Typed text",
                )
            elif tool == "press_hotkey":
                await asyncio.to_thread(refocus_target_app_if_needed, "")
                await asyncio.to_thread(perform_press_hotkey, args)
            elif tool == "scroll":
                await asyncio.to_thread(perform_scroll, args)
            else:
                await ws.send(
                    json.dumps(
                        {
                            "id": call_id,
                            "status": "error",
                            "error": f"Unknown tool: {tool}",
                        }
                    )
                )
                return

            await ws.send(json.dumps({"id": call_id, "status": "executed"}))
        except Exception as exc:
            log.error("Tool %s failed: %s", tool, exc)
            await self.emit_action_toast(False, str(exc))
            await ws.send(
                json.dumps({"id": call_id, "status": "error", "error": str(exc)})
            )

    async def _broadcast_effective_orb_state(self, force: bool = False) -> None:
        payload = resolve_effective_orb_state(list(self.client_orb_states.values()))
        if not force and payload == self._last_overlay_orb_payload:
            return
        self._last_overlay_orb_payload = payload
        if self.overlay_clients:
            await self.broadcast_json(self.overlay_clients, payload)

    async def handler(self, ws: ServerConnection) -> None:
        raw_path = ""
        if getattr(ws, "request", None) is not None:
            raw_path = ws.request.path or ""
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
        default_client_id = f"conn_{id(ws)}"
        self._ws_client_ids[ws] = default_client_id
        log.info("Web app client connected (%d active)", len(self.app_clients))
        if self.wake_engine is not None:
            st, detail = self.wake_engine.get_state()
            init_wake: dict[str, Any] = {"type": "wake_state", "state": st}
            if detail:
                init_wake["detail"] = detail
            try:
                await ws.send(json.dumps(init_wake))
            except Exception:
                pass
        try:
            async for raw in ws:
                try:
                    data = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if isinstance(data, dict):
                    if data.get("type") == "wake_mode":
                        if self.wake_engine is not None:
                            mode = str(data.get("mode") or "off")
                            if mode in ("off", "listen", "live"):
                                self.wake_engine.set_mode(mode)
                        continue
                    if data.get("type") == "skydive_state":
                        raw_cid = str(data.get("clientId") or "").strip()[:64]
                        client_id = raw_cid or self._ws_client_ids.get(ws, default_client_id)
                        prev_cid = self._ws_client_ids.get(ws)
                        if prev_cid and prev_cid != client_id:
                            self.client_orb_states.pop(prev_cid, None)
                        self._ws_client_ids[ws] = client_id

                        state = str(data.get("state") or "hidden")
                        entry: dict[str, Any] = {
                            "state": state,
                            "ts": time.monotonic(),
                        }
                        if data.get("label"):
                            entry["label"] = str(data.get("label"))[:64]
                        if data.get("speakerName"):
                            entry["speakerName"] = str(data.get("speakerName"))[:40]
                        self.client_orb_states[client_id] = entry
                        await self._broadcast_effective_orb_state()
                        continue
                    if data.get("type") == "approval_state":
                        active = bool(data.get("active"))
                        self._approval_pending = active
                        last_app, _ = get_last_target_app()
                        await self.broadcast_json(
                            self.overlay_clients,
                            {
                                "type": "approval_banner",
                                "active": active,
                                "summary": str(data.get("summary") or ""),
                                "app": str(data.get("app") or last_app or ""),
                            },
                        )
                        continue
                    await self.handle_tool_call(ws, data)
        except websockets.ConnectionClosed:
            pass
        finally:
            self.app_clients.discard(ws)
            cid = self._ws_client_ids.pop(ws, None)
            if cid:
                self.client_orb_states.pop(cid, None)
                await self._broadcast_effective_orb_state()
            log.info("Web app client disconnected (%d active)", len(self.app_clients))

    async def serve(self) -> None:
        self.loop = asyncio.get_running_loop()
        if Quartz is not None:
            bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
            log.info(
                "Primary display logical bounds: %.0fx%.0f at (%.0f, %.0f)",
                bounds.size.width,
                bounds.size.height,
                bounds.origin.x,
                bounds.origin.y,
            )
            self._start_global_esc_listener()
        else:
            log.warning(
                "pyobjc-framework-Quartz is not installed; WebSocket bridge running in degraded mode "
                "(install pyobjc-framework-Quartz for native clicks/hotkeys/overlays)."
            )
        # Continuously track last_target_app (non-Skydive frontmost app) in the background.
        def _poll_frontmost() -> None:
            while not self._tap_stop_event.is_set():
                try:
                    update_last_target_app()
                except Exception:
                    pass
                time.sleep(0.4)

        threading.Thread(target=_poll_frontmost, name="track-frontmost-app", daemon=True).start()

        # Warm the Dock/window cache, macOS app index, and Apple Vision OCR engine asynchronously.
        schedule_desktop_cache_refresh(force=True)
        def _warm_app_index() -> None:
            try:
                import app_index

                app_index.get_app_index(force_refresh=True)
            except Exception:
                pass

        threading.Thread(
            target=_warm_app_index,
            name="app-index-warmup",
            daemon=True,
        ).start()
        threading.Thread(
            target=ocr_screen_text,
            kwargs={"force_refresh": True},
            name="vision-ocr-warmup",
            daemon=True,
        ).start()

        stop_event = asyncio.Event()

        def _handle_sig(*_: Any) -> None:
            stop_event.set()

        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                self.loop.add_signal_handler(sig, _handle_sig)
            except NotImplementedError:
                pass

        async with websockets.serve(self.handler, HOST, PORT):
            log.info(
                "Skydive Mac Bridge listening on ws://%s:%d (overlay: ws://%s:%d/overlay)",
                HOST,
                PORT,
                HOST,
                PORT,
            )
            await stop_event.wait()

        if self.wake_engine is not None:
            self.wake_engine.close()
        self.stop_esc_listener()
        log.info("Skydive Mac Bridge stopped")


def main() -> None:
    server = BridgeServer()
    try:
        asyncio.run(server.serve())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
