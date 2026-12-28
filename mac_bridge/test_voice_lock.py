#!/usr/bin/env python3
"""Unit tests for mac_bridge.voice_lock (cosine similarity, guest rejection, storage isolation)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import voice_lock


def _make_fake_extractor(mapping: dict[int, np.ndarray]):
    def extract(audio: np.ndarray) -> np.ndarray:
        # Encode speaker ID via first sample bucket for deterministic unit testing.
        tag = int(round(float(audio[0]) * 10))
        return mapping[tag]

    return extract


def _fake_clip(tag: int, seconds: float = 1.0) -> np.ndarray:
    arr = np.zeros(int(16000 * seconds), dtype=np.float32)
    arr[0] = tag / 10.0
    return arr


class TestVoiceLock(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.store = Path(self.tmpdir.name) / "owner_voiceprint.json"
        self.owner_vec = np.array([1.0, 0.2, 0.0, 0.0], dtype=np.float32)
        self.owner_var = np.array([0.96, 0.28, 0.02, 0.0], dtype=np.float32)
        self.guest_vec = np.array([0.0, 0.1, 1.0, 0.3], dtype=np.float32)
        self.extractor = _make_fake_extractor(
            {1: self.owner_vec, 2: self.owner_var, 3: self.guest_vec}
        )

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_unenrolled_passthrough(self):
        vl = voice_lock.VoiceLock(
            store_path=self.store,
            threshold=0.62,
            extractor_fn=self.extractor,
        )
        status = vl.get_status()
        self.assertFalse(status["enrolled"])
        self.assertFalse(status["enabled"])
        self.assertFalse(vl.is_active())

        res = vl.verify_speaker(_fake_clip(3))
        self.assertEqual(res["status"], "unenrolled")
        self.assertTrue(res["matched"])
        self.assertEqual(res["score"], 0.0)

        # Cannot enable while unenrolled.
        st_after = vl.set_enabled(True)
        self.assertFalse(st_after["enabled"])

    def test_enroll_and_verify_owner_vs_guest(self):
        vl = voice_lock.VoiceLock(
            store_path=self.store,
            threshold=0.62,
            extractor_fn=self.extractor,
        )
        st = vl.enroll_samples([_fake_clip(1), _fake_clip(1), _fake_clip(2)])
        self.assertTrue(st["enrolled"])
        self.assertTrue(st["enabled"])
        self.assertEqual(st["sample_count"], 3)
        self.assertTrue(self.store.is_file())

        # Owner matches with high cosine similarity.
        owner_res = vl.verify_speaker(_fake_clip(2))
        self.assertEqual(owner_res["status"], "owner")
        self.assertTrue(owner_res["matched"])
        self.assertGreaterEqual(owner_res["score"], 0.90)

        # Guest is rejected clearly below threshold.
        guest_res = vl.verify_speaker(_fake_clip(3))
        self.assertEqual(guest_res["status"], "guest")
        self.assertFalse(guest_res["matched"])
        self.assertLess(guest_res["score"], 0.40)

    def test_local_storage_isolation_and_clear(self):
        vl = voice_lock.VoiceLock(
            store_path=self.store,
            threshold=0.62,
            extractor_fn=self.extractor,
        )
        vl.enroll_samples([_fake_clip(1), _fake_clip(2)])
        raw = json.loads(self.store.read_text(encoding="utf-8"))
        self.assertIn("embedding", raw)
        self.assertNotIn("api_key", raw)
        self.assertNotIn("token", raw)

        # Reloading from disk preserves enrollment and enabled state.
        vl2 = voice_lock.VoiceLock(
            store_path=self.store,
            threshold=0.62,
            extractor_fn=self.extractor,
        )
        self.assertTrue(vl2.is_active())
        self.assertEqual(vl2.verify_speaker(_fake_clip(1))["status"], "owner")

        # Toggle off & clear enrollment.
        vl2.set_enabled(False)
        self.assertFalse(vl2.is_active())
        vl2.clear_enrollment()
        self.assertFalse(self.store.exists())
        self.assertFalse(vl2.get_status()["enrolled"])

    def test_decode_pcm16_base64(self):
        import base64

        samples = np.array([0, 16384, -16384, 32767], dtype="<i2")
        b64 = base64.b64encode(samples.tobytes()).decode("ascii")
        decoded = voice_lock.decode_pcm16_base64(b64)
        self.assertEqual(decoded.shape, (4,))
        self.assertAlmostEqual(float(decoded[1]), 0.5, places=3)
        self.assertAlmostEqual(float(decoded[2]), -0.5, places=3)


if __name__ == "__main__":
    unittest.main()
