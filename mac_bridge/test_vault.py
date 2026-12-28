#!/usr/bin/env python3
"""Unit tests for mac_bridge.vault (Keychain wrappers & permission health)."""

from __future__ import annotations

import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vault


def _fake_proc(returncode: int = 0, stdout: str = "", stderr: str = ""):
    return subprocess.CompletedProcess(args=[], returncode=returncode, stdout=stdout, stderr=stderr)


class TestVault(unittest.TestCase):
    def test_normalize_account_defaults_and_sanitizes(self):
        self.assertEqual(vault.normalize_account(None), "local")
        self.assertEqual(vault.normalize_account(""), "local")
        self.assertEqual(vault.normalize_account("user/abc?1"), "user_abc_1")
        self.assertEqual(vault.normalize_account("usr_123-abc"), "usr_123-abc")

    def test_mask_api_key_hides_secret(self):
        self.assertIsNone(vault.mask_api_key(None))
        self.assertEqual(vault.mask_api_key("short"), "••••")
        masked = vault.mask_api_key("AIzaSyFakeKeyValue9876")
        self.assertEqual(masked, "•••••9876")
        self.assertNotIn("AIza", masked or "")

    def test_set_api_key_invokes_security_cli(self):
        calls = []

        def fake_runner(cmd, **kwargs):
            calls.append(cmd)
            return _fake_proc(0)

        res = vault.set_api_key("user_42", "AIzaSyFakeTestKey1234", runner=fake_runner)
        self.assertTrue(res["saved"])
        self.assertTrue(res["configured"])
        self.assertEqual(res["source"], "keychain")
        self.assertEqual(res["account"], "user_42")
        self.assertEqual(res["masked"], "•••••1234")
        self.assertEqual(
            calls[0],
            [
                "security",
                "add-generic-password",
                "-U",
                "-s",
                "com.skydive.gemini",
                "-a",
                "user_42",
                "-w",
                "AIzaSyFakeTestKey1234",
            ],
        )

    def test_set_api_key_rejects_short_value(self):
        with self.assertRaises(ValueError):
            vault.set_api_key("user_42", "tiny")

    def test_get_api_key_status_never_returns_plaintext(self):
        def fake_found(cmd, **kwargs):
            return _fake_proc(0, stdout="AIzaSySecretKeyValue5678\n")

        status = vault.get_api_key_status("u1", runner=fake_found)
        self.assertEqual(
            status,
            {
                "configured": True,
                "source": "keychain",
                "account": "u1",
                "masked": "•••••5678",
            },
        )
        self.assertNotIn("apiKey", status)
        self.assertNotIn("AIzaSySecretKeyValue5678", str(status))

    def test_get_api_key_returns_none_when_missing(self):
        def fake_missing(cmd, **kwargs):
            return _fake_proc(44, stderr="could not be found")

        self.assertIsNone(vault.get_api_key("u1", runner=fake_missing))
        status = vault.get_api_key_status("u1", runner=fake_missing)
        self.assertFalse(status["configured"])
        self.assertEqual(status["source"], "none")
        self.assertIsNone(status["masked"])

    def test_delete_api_key_handles_present_and_absent(self):
        res_ok = vault.delete_api_key("u1", runner=lambda *a, **k: _fake_proc(0))
        self.assertTrue(res_ok["deleted"])
        self.assertFalse(res_ok["configured"])

        res_missing = vault.delete_api_key("u1", runner=lambda *a, **k: _fake_proc(44))
        self.assertFalse(res_missing["deleted"])
        self.assertFalse(res_missing["configured"])

    def test_check_macos_permissions_shape(self):
        with (
            patch.object(vault, "_check_accessibility", return_value=True),
            patch.object(vault, "_check_microphone", return_value=True),
            patch.object(vault, "_check_screen_recording", return_value=False),
        ):
            health = vault.check_macos_permissions()
        self.assertEqual(
            health,
            {
                "accessibility": True,
                "microphone": True,
                "screen_recording": False,
            },
        )

    def test_open_permission_settings_validates_pane(self):
        calls = []
        res = vault.open_permission_settings(
            "screen_recording",
            runner=lambda cmd, **k: (calls.append(cmd) or _fake_proc(0)),
        )
        self.assertTrue(res["opened"])
        self.assertEqual(
            calls[0],
            [
                "open",
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
            ],
        )
        with self.assertRaises(ValueError):
            vault.open_permission_settings("invalid_pane")


if __name__ == "__main__":
    unittest.main()
