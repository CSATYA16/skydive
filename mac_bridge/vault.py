#!/usr/bin/env python3
"""macOS Keychain BYOK API Key Vault & native permission health checks.

Zero extra Python dependencies: uses macOS's native `security` CLI for
Keychain storage under service `com.skydive.gemini` scoped by user ID,
and Quartz/ApplicationServices/AVFoundation for live permission checks.

Security invariant: NEVER log, print, or include raw API key values in
error messages or status payloads.
"""

from __future__ import annotations

import re
import subprocess
from typing import Any

KEYCHAIN_SERVICE = "com.skydive.gemini"

PERMISSION_PANES: dict[str, str] = {
    "accessibility": "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    "microphone": "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    "screen_recording": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
}


def normalize_account(user_id: str | None) -> str:
    """Return a clean, deterministic Keychain account identifier."""
    raw = (user_id or "local").strip()
    cleaned = re.sub(r"[^a-zA-Z0-9._:@-]", "_", raw)[:128]
    return cleaned or "local"


def mask_api_key(api_key: str | None) -> str | None:
    """Return a safe masked preview (last 4 chars only) without exposing the key."""
    if not api_key:
        return None
    stripped = api_key.strip()
    if not stripped:
        return None
    if len(stripped) <= 6:
        return "••••"
    return f"•••••{stripped[-4:]}"


def set_api_key(
    user_id: str | None,
    api_key: str,
    runner: Any = subprocess.run,
) -> dict[str, Any]:
    """Store or update the user's Gemini API key in macOS Keychain."""
    cleaned_key = (api_key or "").strip()
    if len(cleaned_key) < 10:
        raise ValueError("API key appears too short.")
    account = normalize_account(user_id)
    proc = runner(
        [
            "security",
            "add-generic-password",
            "-U",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            account,
            "-w",
            cleaned_key,
        ],
        capture_output=True,
        text=True,
        timeout=8,
    )
    if proc.returncode != 0:
        raise RuntimeError("Failed to save API key to macOS Keychain.")
    return {
        "saved": True,
        "configured": True,
        "source": "keychain",
        "account": account,
        "masked": mask_api_key(cleaned_key),
    }


def get_api_key(
    user_id: str | None,
    runner: Any = subprocess.run,
) -> str | None:
    """Read the user's Gemini API key from macOS Keychain (localhost session start only)."""
    account = normalize_account(user_id)
    proc = runner(
        [
            "security",
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            account,
            "-w",
        ],
        capture_output=True,
        text=True,
        timeout=8,
    )
    if proc.returncode != 0:
        return None
    value = (proc.stdout or "").strip()
    return value or None


def get_api_key_status(
    user_id: str | None,
    runner: Any = subprocess.run,
) -> dict[str, Any]:
    """Return non-sensitive status metadata for whether a Keychain key is saved."""
    account = normalize_account(user_id)
    value = get_api_key(account, runner=runner)
    configured = bool(value)
    return {
        "configured": configured,
        "source": "keychain" if configured else "none",
        "account": account,
        "masked": mask_api_key(value),
    }


def delete_api_key(
    user_id: str | None,
    runner: Any = subprocess.run,
) -> dict[str, Any]:
    """Remove the user's Gemini API key from macOS Keychain."""
    account = normalize_account(user_id)
    proc = runner(
        [
            "security",
            "delete-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            account,
        ],
        capture_output=True,
        text=True,
        timeout=8,
    )
    # Exit code 44 means item not found — treat as cleanly absent.
    deleted = proc.returncode == 0
    return {
        "deleted": deleted,
        "configured": False,
        "source": "none",
        "account": account,
    }


def _check_accessibility() -> bool:
    try:
        import ApplicationServices as AS  # type: ignore

        return bool(AS.AXIsProcessTrusted())
    except Exception:
        pass
    try:
        from ctypes import c_bool, cdll

        lib = cdll.LoadLibrary(
            "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"
        )
        fn = lib.AXIsProcessTrusted
        fn.restype = c_bool
        return bool(fn())
    except Exception:
        return False


def _check_screen_recording() -> bool:
    try:
        import Quartz  # type: ignore

        if hasattr(Quartz, "CGPreflightScreenCaptureAccess"):
            return bool(Quartz.CGPreflightScreenCaptureAccess())
    except Exception:
        pass
    return False


def _check_microphone() -> bool:
    try:
        import AVFoundation  # type: ignore

        status = int(
            AVFoundation.AVCaptureDevice.authorizationStatusForMediaType_(
                AVFoundation.AVMediaTypeAudio
            )
        )
        # AVAuthorizationStatusAuthorized == 3
        return status == 3
    except Exception:
        pass
    try:
        import sounddevice as sd  # type: ignore

        dev = sd.query_devices(kind="input")
        return bool(dev and dev.get("max_input_channels", 0) > 0)
    except Exception:
        return False


def check_macos_permissions() -> dict[str, bool]:
    """Return live boolean health checks for required macOS privacy permissions."""
    return {
        "accessibility": bool(_check_accessibility()),
        "microphone": bool(_check_microphone()),
        "screen_recording": bool(_check_screen_recording()),
    }


def open_permission_settings(
    pane: str,
    runner: Any = subprocess.run,
) -> dict[str, Any]:
    """Open the requested macOS System Settings privacy pane."""
    key = (pane or "").strip().lower()
    url = PERMISSION_PANES.get(key)
    if not url:
        raise ValueError(
            f"Unknown permission pane {pane!r}. Expected one of: {', '.join(sorted(PERMISSION_PANES))}"
        )
    proc = runner(["open", url], capture_output=True, text=True, timeout=6)
    if proc.returncode != 0:
        raise RuntimeError(f"Failed to open System Settings for {key}.")
    return {"opened": True, "pane": key, "url": url}
