#!/usr/bin/env python3
"""Two-phase Gmail Web composer and sender for macOS Google Chrome.

Phase 1 (`open_gmail_compose`):
  Normalizes spoken email addresses, builds Gmail's native pre-filled compose
  URL, and opens it explicitly in Google Chrome so the user can review it.

Phase 2 (`confirm_send_gmail`):
  Runs ONLY after explicit user approval (banner / Cmd+Shift+Return / voice).
  Tries locating Gmail's AX `Send` button first, then falls back cleanly to
  clicking inside the compose view and pressing Cmd+Return.
"""

from __future__ import annotations

import logging
import re
import subprocess
import time
import urllib.parse
from collections import deque
from typing import Any

log = logging.getLogger("skydive.gmail")

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def normalize_email_address(raw: str) -> str:
    """Normalize spoken/typed email strings like 'Sarkar satya.2007@ gmail.com'."""
    text = (raw or "").strip()
    if not text:
        raise ValueError("Email recipient address is empty.")

    # Convert spoken ' at ' and ' dot ' only when surrounded by spaces.
    text = re.sub(r"\s+at\s+", "@", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+dot\s+", ".", text, flags=re.IGNORECASE)

    # Remove spaces around '@' and '.', then strip remaining whitespace.
    text = re.sub(r"\s*@\s*", "@", text)
    text = re.sub(r"\s*\.\s*", ".", text)
    text = re.sub(r"\s+", "", text).lower()

    # Handle accidental trailing punctuation from speech recognition.
    text = text.rstrip(".,;:!?")

    if not EMAIL_RE.match(text):
        raise ValueError(f"Invalid email address after normalization: {text!r}")
    return text


def build_gmail_compose_url(
    to: str,
    subject: str,
    body: str,
) -> tuple[str, str]:
    """Return (gmail_compose_url, normalized_to) with safe URL encoding."""
    normalized_to = normalize_email_address(to)
    enc_to = urllib.parse.quote(normalized_to, safe="")
    enc_su = urllib.parse.quote((subject or "").strip(), safe="")
    enc_body = urllib.parse.quote(body or "", safe="")
    url = (
        "https://mail.google.com/mail/?view=cm&fs=1&tf=1"
        f"&to={enc_to}&su={enc_su}&body={enc_body}"
    )
    return (url, normalized_to)


def _normalize_browser_name(browser: str | None) -> str:
    raw = (browser or "").strip()
    if not raw:
        return "Google Chrome"
    low = raw.lower()
    aliases = {
        "chrome": "Google Chrome",
        "google chrome": "Google Chrome",
        "safari": "Safari",
        "arc": "Arc",
        "brave": "Brave Browser",
        "edge": "Microsoft Edge",
        "firefox": "Firefox",
    }
    return aliases.get(low, raw)


def open_gmail_compose(
    to: str,
    subject: str,
    body: str,
    browser: str = "Google Chrome",
) -> dict[str, Any]:
    """Phase 1: open pre-filled Gmail compose tab explicitly in Chrome."""
    url, normalized_to = build_gmail_compose_url(to, subject, body)
    chosen_browser = _normalize_browser_name(browser)

    proc = subprocess.run(
        ["open", "-a", chosen_browser, url],
        capture_output=True,
        text=True,
        timeout=8,
    )
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or f"Failed to open {chosen_browser}").strip()
        raise RuntimeError(err)

    log.info("Opened Gmail compose draft in %s for %s", chosen_browser, normalized_to)
    return {
        "ok": True,
        "step": "composed",
        "to": normalized_to,
        "subject": (subject or "").strip(),
        "browser": chosen_browser,
        "url": url,
    }


def _find_gmail_send_button_ax() -> tuple[int, int] | None:
    """Search frontmost Chrome AX tree for an AXButton titled/described 'Send...'."""
    try:
        import AppKit
        import ApplicationServices as AS
        import locator

        ws = AppKit.NSWorkspace.sharedWorkspace()
        app = ws.frontmostApplication()
        if app is None:
            return None
        pid = int(app.processIdentifier())
        bounds = locator.get_primary_display_bounds()
        app_ax = AS.AXUIElementCreateApplication(pid)
        root = locator._ax_attr(app_ax, "AXFocusedWindow")
        if root is None:
            wins = locator._ax_attr(app_ax, "AXWindows") or []
            root = wins[0] if wins else None
        if root is None:
            return None

        deadline = time.perf_counter() + 0.35
        queue: deque[tuple[Any, int]] = deque([(root, 0)])
        visited = 0
        while queue and visited < 500 and time.perf_counter() < deadline:
            el, depth = queue.popleft()
            visited += 1
            role = str(locator._ax_attr(el, "AXRole") or "")
            if role == "AXButton":
                label = locator._label_for_ax_element(el).strip().lower()
                if label == "send" or label.startswith("send "):
                    rect = locator._ax_rect(el)
                    if rect is not None:
                        px, py, w, h = rect
                        return locator.normalize_to_screen(px, py, w, h, bounds=bounds)
            if depth < 20:
                for ch in locator._ax_attr(el, "AXChildren") or []:
                    queue.append((ch, depth + 1))
    except Exception as exc:
        log.debug("AX Send button search failed: %s", exc)
    return None


def _click_norm_point(nx: float, ny: float) -> None:
    import Quartz

    bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
    px = bounds.origin.x + (nx / 1000.0) * bounds.size.width
    py = bounds.origin.y + (ny / 1000.0) * bounds.size.height
    pt = Quartz.CGPoint(px, py)
    move = Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved, pt, Quartz.kCGMouseButtonLeft)
    down = Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseDown, pt, Quartz.kCGMouseButtonLeft)
    up = Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseUp, pt, Quartz.kCGMouseButtonLeft)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, move)
    time.sleep(0.03)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, down)
    time.sleep(0.03)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, up)


def _send_cmd_enter() -> None:
    import Quartz

    src = Quartz.CGEventSourceCreate(Quartz.kCGEventSourceStateHIDSystemState)
    down = Quartz.CGEventCreateKeyboardEvent(src, 36, True)  # Return keyCode=36
    up = Quartz.CGEventCreateKeyboardEvent(src, 36, False)
    Quartz.CGEventSetFlags(down, Quartz.kCGEventFlagMaskCommand)
    Quartz.CGEventSetFlags(up, Quartz.kCGEventFlagMaskCommand)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, down)
    time.sleep(0.04)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, up)


def confirm_send_gmail(browser: str = "Google Chrome") -> dict[str, Any]:
    """Phase 2: focus Chrome and send the active Gmail compose draft."""
    chosen_browser = _normalize_browser_name(browser)
    subprocess.run(["open", "-a", chosen_browser], capture_output=True, text=True, timeout=6)
    time.sleep(0.35)

    btn = _find_gmail_send_button_ax()
    if btn is not None:
        nx, ny = btn
        _click_norm_point(nx, ny)
        log.info("Gmail sent via AX Send button at (%d, %d)", nx, ny)
        return {
            "ok": True,
            "step": "sent",
            "method": "ax_click",
            "x": nx,
            "y": ny,
            "browser": chosen_browser,
        }

    # Fallback: click inside compose body area and press Cmd+Return.
    _click_norm_point(500, 520)
    time.sleep(0.12)
    _send_cmd_enter()
    log.info("Gmail sent via Cmd+Return fallback in %s", chosen_browser)
    return {
        "ok": True,
        "step": "sent",
        "method": "cmd_enter",
        "browser": chosen_browser,
    }
