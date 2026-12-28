#!/usr/bin/env python3
"""Fast cached macOS application discovery and fuzzy launcher index.

Combines Spotlight (`mdfind`), a depth-2 scan of standard app folders
(including Chrome Apps and Safari Web Apps), and live Dock item titles from
`com.apple.dock` so `open_app` launches by exact `.app` bundle path.
"""

from __future__ import annotations

import argparse
import difflib
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

CACHE_TTL_SEC = 60.0

SCAN_DIRS = [
    Path("/Applications"),
    Path("/System/Applications"),
    Path("/System/Applications/Utilities"),
    Path.home() / "Applications",
    Path.home() / "Applications" / "Chrome Apps.localized",
    Path.home() / "Applications" / "Safari Web Apps",
]

APP_SHORTHAND_ALIASES: dict[str, str] = {
    "chrome": "google chrome",
    "google chrome": "google chrome",
    "safari": "safari",
    "arc": "arc",
    "brave": "brave browser",
    "edge": "microsoft edge",
    "firefox": "firefox",
    "vscode": "visual studio code",
    "vs code": "visual studio code",
    "code": "visual studio code",
    "premiere": "adobe premiere pro",
    "premiere pro": "adobe premiere pro",
    "pr": "adobe premiere pro",
    "after effects": "adobe after effects",
    "ae": "adobe after effects",
    "photoshop": "adobe photoshop",
    "ps": "adobe photoshop",
    "illustrator": "adobe illustrator",
    "settings": "system settings",
    "system preferences": "system settings",
    "prefs": "system settings",
    "whatsapp": "whatsapp",
    "whats app": "whatsapp",
    "linkedin": "linkedin",
    "linked in": "linkedin",
    "capcut": "capcut",
    "cap cut": "capcut",
    "blender": "blender",
    "antigravity": "antigravity",
    "anti gravity": "antigravity",
    "finder": "finder",
    "terminal": "terminal",
    "notes": "notes",
    "calculator": "calculator",
    "calc": "calculator",
    "music": "music",
    "messages": "messages",
    "mail": "mail",
    "calendar": "calendar",
    "slack": "slack",
    "discord": "discord",
    "telegram": "telegram",
    "spotify": "spotify",
}

_lock = threading.Lock()
_cache: dict[str, Any] = {
    "apps": [],
    "updated_at": 0.0,
}


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", (text or "").lower())).strip()


def _is_clean_app_path(path: Path) -> bool:
    s = str(path)
    if not s.endswith(".app"):
        return False
    # Exclude nested helper apps inside other .app bundles or Frameworks.
    parts = path.parts
    app_parts = [p for p in parts if p.endswith(".app")]
    if len(app_parts) > 1:
        return False
    if "/Library/Frameworks/" in s or "/Library/CoreServices/" in s:
        # Keep Finder if ever discovered here.
        return path.name == "Finder.app"
    return True


def _scan_dir_depth2(root: Path, results: dict[str, dict[str, Any]]) -> None:
    if not root.is_dir():
        return
    try:
        entries = list(os.scandir(root))
    except OSError:
        return
    for entry in entries:
        p = Path(entry.path)
        if entry.name.endswith(".app") and _is_clean_app_path(p):
            key = str(p)
            results.setdefault(
                key,
                {"name": p.stem, "path": key, "source": "scan"},
            )
            continue
        # Depth-2 scan for folders like /Applications/Adobe Premiere Pro 2026/
        if entry.is_dir(follow_symlinks=False):
            try:
                sub_entries = list(os.scandir(p))
            except OSError:
                continue
            for sub in sub_entries:
                sp = Path(sub.path)
                if sub.name.endswith(".app") and _is_clean_app_path(sp):
                    key = str(sp)
                    results.setdefault(
                        key,
                        {"name": sp.stem, "path": key, "source": "scan"},
                    )


def _scan_spotlight(results: dict[str, dict[str, Any]]) -> None:
    try:
        proc = subprocess.run(
            ["mdfind", "kMDItemContentTypeTree == 'com.apple.application-bundle'"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if proc.returncode != 0:
            return
        for raw in proc.stdout.splitlines():
            line = raw.strip()
            if not line:
                continue
            p = Path(line)
            if not _is_clean_app_path(p):
                continue
            # Prefer user-facing app folders.
            if not (
                line.startswith("/Applications/")
                or line.startswith("/System/Applications/")
                or line.startswith(str(Path.home() / "Applications"))
            ):
                continue
            results.setdefault(
                line,
                {"name": p.stem, "path": line, "source": "mdfind"},
            )
    except Exception:
        pass


def _include_dock_titles(results: dict[str, dict[str, Any]]) -> list[str]:
    dock_names: list[str] = []
    try:
        import locator

        for item in locator.get_all_dock_items():
            name = str(item.get("name", "")).strip()
            if not name or name.lower() == "trash":
                continue
            dock_names.append(name)
    except Exception:
        pass

    # Tag matching apps with `in_dock: True` and record Dock-only web apps if absent.
    by_norm = {_norm(v["name"]): v for v in results.values()}
    for dname in dock_names:
        dn = _norm(dname)
        if dn in by_norm:
            by_norm[dn]["in_dock"] = True
        else:
            # Dock-only placeholder (no bundle path discovered yet).
            key = f"dock:{dname}"
            results.setdefault(
                key,
                {"name": dname, "path": "", "source": "dock", "in_dock": True},
            )
    return dock_names


def build_app_index(include_dock: bool = True) -> list[dict[str, Any]]:
    results: dict[str, dict[str, Any]] = {}
    for folder in SCAN_DIRS:
        _scan_dir_depth2(folder, results)
    _scan_spotlight(results)
    if include_dock:
        _include_dock_titles(results)

    apps = sorted(
        results.values(),
        key=lambda a: (0 if a.get("in_dock") else 1, 0 if a.get("path") else 1, a["name"].lower()),
    )
    return apps


def get_app_index(force_refresh: bool = False) -> list[dict[str, Any]]:
    now = time.monotonic()
    with _lock:
        cached = _cache["apps"]
        age = now - float(_cache["updated_at"])
        if not force_refresh and cached and age < CACHE_TTL_SEC:
            return list(cached)

    apps = build_app_index(include_dock=True)
    with _lock:
        _cache["apps"] = apps
        _cache["updated_at"] = time.monotonic()
    return list(apps)


def _year_bonus(name: str) -> int:
    m = re.search(r"\b(20\d{2})\b", name)
    return int(m.group(1)) if m else 0


def resolve_app(query: str, apps: list[dict[str, Any]] | None = None) -> dict[str, Any] | None:
    """Resolve an app name/alias to the best installed `.app` bundle entry."""
    raw = (query or "").strip()
    if not raw:
        return None
    q_norm = _norm(raw)
    q_alias = APP_SHORTHAND_ALIASES.get(q_norm, q_norm)

    catalog = apps if apps is not None else get_app_index()
    best: dict[str, Any] | None = None
    best_rank: tuple[float, int, int, int] = (-1.0, 0, 0, 0)

    for entry in catalog:
        name = str(entry.get("name", ""))
        n = _norm(name)
        if not n:
            continue

        score = 0.0
        if n == q_norm or n == q_alias:
            score = 1.0
        elif q_alias in n:
            score = min(0.96, 0.85 + 0.11 * (len(q_alias) / max(len(n), 1)))
        elif q_norm in n:
            score = min(0.95, 0.84 + 0.11 * (len(q_norm) / max(len(n), 1)))
        elif n in q_alias and len(n) >= 3:
            score = min(0.9, 0.76 + 0.14 * (len(n) / max(len(q_alias), 1)))
        else:
            score = max(
                difflib.SequenceMatcher(None, q_alias, n).ratio(),
                difflib.SequenceMatcher(None, q_norm, n).ratio(),
            )

        if score < 0.62:
            continue

        has_path = 1 if entry.get("path") else 0
        in_dock = 1 if entry.get("in_dock") else 0
        rank = (round(score, 4), has_path, _year_bonus(name), in_dock)
        if rank > best_rank:
            best_rank = rank
            best = dict(entry)

    return best


def list_installed_apps(limit: int = 80) -> list[dict[str, Any]]:
    apps = get_app_index()
    out: list[dict[str, Any]] = []
    for entry in apps[: max(1, min(200, int(limit)))]:
        out.append(
            {
                "name": entry["name"],
                **({"path": entry["path"]} if entry.get("path") else {}),
                **({"in_dock": True} if entry.get("in_dock") else {}),
            }
        )
    return out


def _cli_test() -> int:
    targets = [
        "WhatsApp",
        "Premiere Pro",
        "After Effects",
        "Antigravity",
        "Blender",
        "CapCut",
        "LinkedIn",
    ]
    apps = get_app_index(force_refresh=True)
    print(f"Indexed {len(apps)} macOS apps:")
    for t in targets:
        match = resolve_app(t, apps=apps)
        if match:
            print(f"  {t:<16} -> {match['name']}  ({match.get('path') or 'dock-only'})")
        else:
            print(f"  {t:<16} -> NOT FOUND")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Skydive macOS app discovery & launcher index")
    parser.add_argument("--test", action="store_true", help="Test resolving common apps")
    parser.add_argument("--list", action="store_true", help="List discovered apps")
    args = parser.parse_args()
    if args.test:
        sys.exit(_cli_test())
    if args.list:
        for a in list_installed_apps(120):
            tag = " [DOCK]" if a.get("in_dock") else ""
            print(f"  {a['name']}{tag}  {a.get('path', '')}")
        sys.exit(0)
    parser.print_help()
