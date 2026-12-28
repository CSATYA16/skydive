#!/usr/bin/env python3
"""Native macOS Accessibility locator for the Dock and frontmost app windows.

All coordinates are normalized to (0..1000) against the FULL primary display
bounds (`CGDisplayBounds(CGMainDisplayID())`), NEVER `workArea`, so menu bar
and Dock positions align 1:1 with the full-screen Electron overlay.
"""

from __future__ import annotations

import argparse
import difflib
import re
import subprocess
import sys
import time
from collections import deque
from typing import Any

import AppKit
import ApplicationServices as AS
import Quartz

FILLER_WORDS = {
    "dock",
    "icon",
    "app",
    "application",
    "button",
    "chat",
    "tab",
    "link",
    "contact",
    "message",
    "profile",
    "row",
    "option",
    "item",
    "tile",
    "window",
    "in",
    "on",
    "the",
    "my",
    "at",
    "to",
    "open",
    "click",
    "highlight",
    "circle",
    "point",
}

LOCATOR_ALIASES: dict[str, str] = {
    "chrome": "google chrome",
    "settings": "system settings",
    "prefs": "system settings",
    "system preferences": "system settings",
    "vscode": "visual studio code",
    "vs code": "visual studio code",
    "premiere": "adobe premiere pro",
    "premiere pro": "adobe premiere pro",
    "after effects": "adobe after effects",
    "ae": "adobe after effects",
    "photoshop": "adobe photoshop",
    "whats app": "whatsapp",
    "linked in": "linkedin",
    "cap cut": "capcut",
    "anti gravity": "antigravity",
}

DOCK_ITEM_ROLES = {
    "AXDockItem",
    "AXApplicationDockItem",
    "AXFileDockItem",
    "AXURLDockItem",
    "AXMinimizedWindowDockItem",
    "AXTrashDockItem",
}

WINDOW_ITEM_ROLES = {
    "AXIcon",
    "AXCell",
    "AXRow",
    "AXStaticText",
    "AXGroup",
    "AXButton",
    "AXLink",
    "AXTab",
    "AXMenuItem",
    "AXTextField",
    "AXTextArea",
    "AXSearchField",
    "AXCheckBox",
    "AXRadioButton",
    "AXImage",
}


def get_primary_display_bounds() -> tuple[float, float, float, float]:
    """Return full primary display bounds (x, y, width, height) in logical points."""
    bounds = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
    return (
        float(bounds.origin.x),
        float(bounds.origin.y),
        max(1.0, float(bounds.size.width)),
        max(1.0, float(bounds.size.height)),
    )


def normalize_to_screen(
    x_pt: float,
    y_pt: float,
    w_pt: float = 0.0,
    h_pt: float = 0.0,
    bounds: tuple[float, float, float, float] | None = None,
) -> tuple[int, int]:
    """Convert logical screen point rect to normalized (0..1000) center coords."""
    bx, by, bw, bh = bounds or get_primary_display_bounds()
    cx = x_pt + w_pt / 2.0
    cy = y_pt + h_pt / 2.0
    nx = int(round(max(0.0, min(1000.0, ((cx - bx) / bw) * 1000.0))))
    ny = int(round(max(0.0, min(1000.0, ((cy - by) / bh) * 1000.0))))
    return (nx, ny)


def strip_query_fillers(query: str) -> str:
    tokens = re.sub(r"[^a-z0-9\s]", " ", (query or "").lower()).split()
    kept = [t for t in tokens if t not in FILLER_WORDS]
    cleaned = " ".join(kept) if kept else " ".join(tokens)
    return LOCATOR_ALIASES.get(cleaned, cleaned)


def score_match(query: str, candidate: str) -> float:
    q_raw = re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", (query or "").lower())).strip()
    c_raw = re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", (candidate or "").lower())).strip()
    if not q_raw or not c_raw:
        return 0.0

    q_clean = strip_query_fillers(query)
    q_alias = LOCATOR_ALIASES.get(q_clean, q_clean)
    c_alias = LOCATOR_ALIASES.get(c_raw, c_raw)

    # Exact matches
    if q_raw == c_raw or q_clean == c_raw or q_alias == c_raw or q_alias == c_alias:
        return 1.0

    # Substring matches (strong for versioned names like "Adobe Premiere Pro 2026")
    for q in (q_alias, q_clean):
        if not q:
            continue
        if q in c_raw:
            ratio = len(q) / max(len(c_raw), 1)
            return min(0.96, 0.84 + 0.12 * ratio)
        if c_raw in q and len(c_raw) >= 3:
            ratio = len(c_raw) / max(len(q), 1)
            return min(0.92, 0.78 + 0.14 * ratio)

    # Fuzzy ratio
    return max(
        difflib.SequenceMatcher(None, q_alias, c_raw).ratio(),
        difflib.SequenceMatcher(None, q_clean, c_raw).ratio(),
    )


def _ax_attr(el: Any, attr: str) -> Any:
    try:
        err, val = AS.AXUIElementCopyAttributeValue(el, attr, None)
        if err == 0:
            return val
    except Exception:
        pass
    return None


def _ax_rect(el: Any) -> tuple[float, float, float, float] | None:
    pos_val = _ax_attr(el, "AXPosition")
    size_val = _ax_attr(el, "AXSize")
    if pos_val is None or size_val is None:
        return None
    ok_p, pt = AS.AXValueGetValue(pos_val, AS.kAXValueCGPointType, None)
    ok_s, sz = AS.AXValueGetValue(size_val, AS.kAXValueCGSizeType, None)
    if not ok_p or not ok_s or pt is None or sz is None:
        return None
    w = float(sz.width)
    h = float(sz.height)
    if w <= 1.0 or h <= 1.0:
        return None
    return (float(pt.x), float(pt.y), w, h)


def _get_dock_pid() -> int | None:
    try:
        apps = AppKit.NSRunningApplication.runningApplicationsWithBundleIdentifier_(
            "com.apple.dock"
        )
        if apps and len(apps) > 0:
            return int(apps[0].processIdentifier())
    except Exception:
        pass
    return None


def get_all_dock_items() -> list[dict[str, Any]]:
    """Query `com.apple.dock` directly via Accessibility and return normalized (0..1000) items."""
    pid = _get_dock_pid()
    if pid is None:
        return []

    bounds = get_primary_display_bounds()
    bx, by, bw, bh = bounds
    dock_ax = AS.AXUIElementCreateApplication(pid)
    children = _ax_attr(dock_ax, "AXChildren") or []
    items: list[dict[str, Any]] = []

    for child in children:
        role = str(_ax_attr(child, "AXRole") or "")
        if role != "AXList":
            continue
        dock_children = _ax_attr(child, "AXChildren") or []
        for dc in dock_children:
            dc_role = str(_ax_attr(dc, "AXRole") or "")
            if dc_role not in DOCK_ITEM_ROLES:
                continue
            title = str(_ax_attr(dc, "AXTitle") or "").strip()
            if not title:
                continue
            rect = _ax_rect(dc)
            if rect is None:
                continue
            px, py, w, h = rect
            nx, ny = normalize_to_screen(px, py, w, h, bounds=bounds)
            items.append(
                {
                    "name": title,
                    "role": dc_role,
                    "x": nx,
                    "y": ny,
                    "w": int(round((w / bw) * 1000.0)),
                    "h": int(round((h / bh) * 1000.0)),
                    "pt_rect": [round(px, 1), round(py, 1), round(w, 1), round(h, 1)],
                    "source": "dock",
                }
            )
    return items


def locate_dock_item(query: str, min_score: float = 0.65) -> dict[str, Any] | None:
    """Find the best matching icon directly inside `com.apple.dock`."""
    if not (query or "").strip():
        return None
    items = get_all_dock_items()
    if not items:
        return None

    best: dict[str, Any] | None = None
    best_score = 0.0
    for item in items:
        sc = score_match(query, item["name"])
        if sc >= min_score and sc > best_score:
            best_score = sc
            best = {
                "matched_text": item["name"],
                "source": "dock",
                "role": item["role"],
                "x": item["x"],
                "y": item["y"],
                "w": item["w"],
                "h": item["h"],
                "score": round(sc, 4),
            }
    return best


def _get_frontmost_pid_and_name() -> tuple[int | None, str]:
    try:
        ws = AppKit.NSWorkspace.sharedWorkspace()
        app = ws.frontmostApplication()
        if app is not None:
            return int(app.processIdentifier()), str(app.localizedName() or "")
    except Exception:
        pass
    return None, ""


def _label_for_ax_element(el: Any) -> str:
    for attr in ("AXTitle", "AXDescription", "AXValue", "AXHelp"):
        val = _ax_attr(el, attr)
        if isinstance(val, str):
            text = val.strip()
            if text:
                return text[:120]
    return ""


def locate_window_item(
    query: str,
    pid: int | None = None,
    min_score: float = 0.68,
    max_depth: int = 18,
    max_elements: int = 450,
    budget_ms: float = 250.0,
) -> dict[str, Any] | None:
    """Search the frontmost app window (including Finder /Applications icon & list views)."""
    if not (query or "").strip():
        return None
    if pid is None:
        pid, _ = _get_frontmost_pid_and_name()
    if pid is None:
        return None

    bounds = get_primary_display_bounds()
    bx, by, bw, bh = bounds
    app_ax = AS.AXUIElementCreateApplication(pid)
    root_windows = []
    focused = _ax_attr(app_ax, "AXFocusedWindow")
    if focused is not None:
        root_windows.append(focused)
    for w in (_ax_attr(app_ax, "AXWindows") or [])[:3]:
        if w is not None and w not in root_windows:
            root_windows.append(w)

    if not root_windows:
        return None

    deadline = time.perf_counter() + (budget_ms / 1000.0)
    queue: deque[tuple[Any, int]] = deque((w, 0) for w in root_windows)
    visited = 0
    best: dict[str, Any] | None = None
    best_score = 0.0

    while queue and visited < max_elements and time.perf_counter() < deadline:
        el, depth = queue.popleft()
        visited += 1
        role = str(_ax_attr(el, "AXRole") or "")

        if role in WINDOW_ITEM_ROLES:
            label = _label_for_ax_element(el)
            if label:
                sc = score_match(query, label)
                if sc >= min_score and sc > best_score:
                    rect = _ax_rect(el)
                    if rect is not None:
                        px, py, w, h = rect
                        # Skip elements completely outside the primary display.
                        if px + w >= bx and px <= bx + bw and py + h >= by and py <= by + bh:
                            nx, ny = normalize_to_screen(px, py, w, h, bounds=bounds)
                            best_score = sc
                            best = {
                                "matched_text": label,
                                "source": "ax",
                                "role": role,
                                "x": nx,
                                "y": ny,
                                "w": int(round((w / bw) * 1000.0)),
                                "h": int(round((h / bh) * 1000.0)),
                                "score": round(sc, 4),
                            }
                            if sc >= 0.99:
                                return best

        if depth < max_depth:
            children = _ax_attr(el, "AXChildren") or []
            for ch in children:
                queue.append((ch, depth + 1))

    return best


MENU_BAR_KEYWORDS = (
    "battery",
    "battery percentage",
    "charge",
    "power",
    "wifi",
    "wi fi",
    "wi-fi",
    "internet",
    "network",
    "control center",
    "control centre",
    "quick settings",
    "clock",
    "time",
    "date",
    "bluetooth",
    "sound",
    "volume",
    "spotlight",
    "apple menu",
    "focus",
    "siri",
    "airdrop",
    "menu bar",
    "menubar",
    "status bar",
)

# Maps semantic query keywords to match tokens checked against AXIdentifier,
# AXTitle, AXDescription, and AXValue of Menu Bar items.
MENU_BAR_SEMANTIC_MAP: dict[str, tuple[str, ...]] = {
    "battery": ("com.apple.menuextra.battery", "battery", "bentobox"),
    "wifi": ("com.apple.menuextra.wifi", "wi fi", "wifi"),
    "controlcenter": ("com.apple.menuextra.controlcenter", "control centre", "control center"),
    "clock": ("com.apple.menuextra.clock", "clock", "date and time"),
    "bluetooth": ("com.apple.menuextra.bluetooth", "bluetooth"),
    "sound": ("com.apple.menuextra.sound", "sound", "volume", "audio"),
    "spotlight": ("com.apple.spotlight", "spotlight", "search"),
    "apple": ("apple menu", "apple"),
    "focus": ("com.apple.menuextra.focus", "focus", "do not disturb"),
    "siri": ("siri",),
    "airdrop": ("com.apple.menuextra.airdrop", "airdrop"),
}


def _clean_text(text: str) -> str:
    # Normalize non-breaking hyphens/spaces (e.g. "Wi‑Fi" -> "wi fi").
    s = (text or "").replace("\u2011", "-").replace("\u2010", "-").replace("\u00a0", " ")
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", s.lower())).strip()


def _detect_menu_bar_concept(query: str) -> str | None:
    q = _clean_text(query)
    if not q:
        return None
    if any(k in q for k in ("battery percentage", "battery percent", "battery", "charge", "power")):
        return "battery"
    if any(k in q for k in ("wi fi", "wifi", "internet", "network")):
        return "wifi"
    if any(k in q for k in ("control center", "control centre", "quick settings")):
        return "controlcenter"
    if any(k in q for k in ("clock", "time", "date")):
        return "clock"
    if "bluetooth" in q:
        return "bluetooth"
    if any(k in q for k in ("sound", "volume")):
        return "sound"
    if "spotlight" in q:
        return "spotlight"
    if "apple menu" in q or q == "apple":
        return "apple"
    if "focus" in q or "do not disturb" in q:
        return "focus"
    if "siri" in q:
        return "siri"
    if "airdrop" in q:
        return "airdrop"
    return None


def is_menu_bar_query(query: str) -> bool:
    q = _clean_text(query)
    if not q:
        return False
    if _detect_menu_bar_concept(q) is not None:
        return True
    return any(kw in q for kw in ("menu bar", "menubar", "status bar"))


def parse_pmset_battery(output: str) -> dict[str, Any] | None:
    """Parse `pmset -g batt` output into percent + charging state."""
    m = re.search(r"(\d{1,3})%\s*;\s*([^;\n]+)", output or "")
    if not m:
        return None
    return {
        "percent": int(m.group(1)),
        "state": m.group(2).strip(),
    }


def get_battery_status() -> dict[str, Any] | None:
    try:
        proc = subprocess.run(["pmset", "-g", "batt"], capture_output=True, text=True, timeout=3)
        if proc.returncode == 0:
            return parse_pmset_battery(proc.stdout)
    except Exception:
        pass
    return None


def _collect_menu_bar_items_recursive(
    root: Any,
    owner: str,
    bar_kind: str,
    bounds: tuple[float, float, float, float],
    out: list[dict[str, Any]],
    seen: set[tuple[str, int, int]],
    max_depth: int = 4,
) -> None:
    bx, by, bw, bh = bounds
    queue: deque[tuple[Any, int]] = deque([(root, 0)])
    while queue:
        el, depth = queue.popleft()
        role = str(_ax_attr(el, "AXRole") or "")
        subrole = str(_ax_attr(el, "AXSubrole") or "")
        if role == "AXMenuBarItem":
            title = str(_ax_attr(el, "AXTitle") or "").strip()
            desc = str(_ax_attr(el, "AXDescription") or "").strip()
            ident = str(_ax_attr(el, "AXIdentifier") or "").strip()
            val_raw = _ax_attr(el, "AXValue")
            val = str(val_raw).strip() if val_raw is not None else ""
            label = title or desc or ident or val
            rect = _ax_rect(el)
            if rect is not None and label:
                px, py, w, h = rect
                # Menu bar items live at the very top band of the display.
                if py <= by + 60.0 and px + w >= bx and px <= bx + bw:
                    nx, ny = normalize_to_screen(px, py, w, h, bounds=bounds)
                    key = ((ident or label).lower(), nx, ny)
                    if key not in seen:
                        seen.add(key)
                        out.append(
                            {
                                "name": label,
                                "title": title,
                                "description": desc,
                                "identifier": ident,
                                "value": val,
                                "role": role,
                                "subrole": subrole,
                                "owner": owner,
                                "bar": bar_kind,
                                "x": nx,
                                "y": ny,
                                "w": int(round((w / bw) * 1000.0)),
                                "h": int(round((h / bh) * 1000.0)),
                                "pt_rect": [round(px, 1), round(py, 1), round(w, 1), round(h, 1)],
                                "source": "menubar",
                            }
                        )
            # Some macOS 26 hosting wrappers nest real items inside AXMenuBarItem/AXHostingView.
        if depth < max_depth:
            for ch in (_ax_attr(el, "AXChildren") or []):
                queue.append((ch, depth + 1))


def get_all_menu_bar_items() -> list[dict[str, Any]]:
    """Query system status bar (AXExtrasMenuBar incl. MenuBarAgent) and frontmost AXMenuBar."""
    bounds = get_primary_display_bounds()
    items: list[dict[str, Any]] = []
    seen: set[tuple[str, int, int]] = set()

    try:
        ws = AppKit.NSWorkspace.sharedWorkspace()
        running = list(ws.runningApplications() or [])
        front = ws.frontmostApplication()
        front_pid = int(front.processIdentifier()) if front is not None else None
    except Exception:
        return items

    priority_bundles = {
        "com.apple.MenuBarAgent",
        "com.apple.controlcenter",
        "com.apple.systemuiserver",
        "com.apple.Spotlight",
    }

    # Sort priority system status processes first so canonical names win ties.
    ordered = sorted(
        running,
        key=lambda a: (0 if str(a.bundleIdentifier() or "") in priority_bundles else 1),
    )

    for app in ordered:
        try:
            pid = int(app.processIdentifier())
            owner = str(app.localizedName() or app.bundleIdentifier() or "")
            app_ax = AS.AXUIElementCreateApplication(pid)
            extras = _ax_attr(app_ax, "AXExtrasMenuBar")
            if extras is not None:
                _collect_menu_bar_items_recursive(
                    extras, owner, "extras", bounds, items, seen, max_depth=4
                )
            if front_pid is not None and pid == front_pid:
                mbar = _ax_attr(app_ax, "AXMenuBar")
                if mbar is not None:
                    _collect_menu_bar_items_recursive(
                        mbar, owner, "app", bounds, items, seen, max_depth=2
                    )
        except Exception:
            continue

    items.sort(key=lambda it: (it["x"], it["y"]))
    return items


def score_menu_bar_item(query: str, item: dict[str, Any]) -> float:
    """Score a Menu Bar AX item using semantic concepts, identifier, title, desc, and value."""
    concept = _detect_menu_bar_concept(query)
    ident_low = str(item.get("identifier") or "").lower()
    desc_clean = _clean_text(str(item.get("description") or ""))
    title_clean = _clean_text(str(item.get("title") or ""))
    name_clean = _clean_text(str(item.get("name") or ""))
    val_clean = _clean_text(str(item.get("value") or ""))
    haystack = " ".join(p for p in (title_clean, desc_clean, name_clean, val_clean) if p)

    if concept and concept in MENU_BAR_SEMANTIC_MAP:
        tokens = MENU_BAR_SEMANTIC_MAP[concept]
        for tok in tokens:
            if tok.startswith("com.apple.") and tok in ident_low:
                return 1.0
        for tok in tokens:
            if not tok.startswith("com.apple.") and tok in haystack:
                return 0.96

    # General fuzzy/substring match for third-party menu bar apps & app menus (File, Edit, etc.)
    best = 0.0
    for field in (title_clean, desc_clean, name_clean):
        if field:
            best = max(best, score_match(query, field))
    return best


def locate_menu_bar_item(query: str, min_score: float = 0.65) -> dict[str, Any] | None:
    """Find the best matching icon/item in the macOS Menu Bar or Status Extras."""
    if not (query or "").strip():
        return None
    items = get_all_menu_bar_items()
    if not items:
        return None

    best: dict[str, Any] | None = None
    best_score = 0.0
    for item in items:
        sc = score_menu_bar_item(query, item)
        if sc >= min_score and sc > best_score:
            best_score = sc
            result: dict[str, Any] = {
                "matched_text": item["name"],
                "source": "menubar",
                "role": item["role"],
                "owner": item["owner"],
                "bar": item["bar"],
                "x": item["x"],
                "y": item["y"],
                "w": item["w"],
                "h": item["h"],
                "score": round(sc, 4),
            }
            if item.get("value"):
                result["value"] = item["value"]
            if item.get("identifier"):
                result["identifier"] = item["identifier"]
            best = result

    if best is not None and _detect_menu_bar_concept(query) == "battery":
        batt = get_battery_status()
        if batt is not None:
            best["battery"] = batt
    return best


def _cli_dump_menubar() -> int:
    bx, by, bw, bh = get_primary_display_bounds()
    print(f"Primary display bounds: {bw:.0f}x{bh:.0f} at ({bx:.0f}, {by:.0f})")
    items = get_all_menu_bar_items()
    if not items:
        print("No Menu Bar items found (ensure Accessibility permission is granted).")
        return 1
    print(f"Found {len(items)} live Menu Bar items:")
    for item in items:
        val_txt = f"  val={item['value']!r}" if item.get("value") else ""
        id_txt = f"  id={item['identifier']}" if item.get("identifier") else ""
        print(
            f"  - [{item['bar']:<6}] {item['name']:<30} ({item['x']:>4}, {item['y']:>4})  "
            f"owner={item['owner']}{val_txt}{id_txt}"
        )
    return 0


def _cli_dump_dock() -> int:
    bx, by, bw, bh = get_primary_display_bounds()
    print(f"Primary display bounds (full, incl. menu bar & Dock): {bw:.0f}x{bh:.0f} at ({bx:.0f}, {by:.0f})")
    items = get_all_dock_items()
    if not items:
        print("No Dock items found (ensure Accessibility permission is granted to Terminal/Python).")
        return 1
    print(f"Found {len(items)} live Dock items:")
    for item in items:
        print(
            f"  - {item['name']:<32} ({item['x']:>4}, {item['y']:>4})  "
            f"role={item['role']}  pt={item['pt_rect']}"
        )
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Skydive native macOS Dock & window AX locator")
    parser.add_argument("--dump-dock", action="store_true", help="Print all live Dock items with (0..1000) coords")
    parser.add_argument("--dump-menubar", action="store_true", help="Print all live Menu Bar items with (0..1000) coords")
    parser.add_argument("--find", type=str, help="Test fuzzy lookup across Menu Bar, Dock, and frontmost window")
    args = parser.parse_args()
    if args.dump_dock:
        sys.exit(_cli_dump_dock())
    if args.dump_menubar:
        sys.exit(_cli_dump_menubar())
    if args.find:
        if is_menu_bar_query(args.find):
            mb = locate_menu_bar_item(args.find)
            print("menubar:", mb)
            if mb:
                sys.exit(0)
        d = locate_dock_item(args.find)
        print("dock:", d)
        if not d:
            w = locate_window_item(args.find)
            print("window:", w)
            if not w:
                print("menubar_fallback:", locate_menu_bar_item(args.find))
        sys.exit(0)
    parser.print_help()
