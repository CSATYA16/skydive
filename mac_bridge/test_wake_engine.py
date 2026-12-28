import sys
import threading
import time
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import wake_engine  # noqa: E402


class TestWakeEngine(unittest.TestCase):
    def test_wake_phrase_matching_and_chatter_rejection(self) -> None:
        self.assertEqual(wake_engine.match_wake_phrase("Skydive, back to work."), "SKYDIVE BACK TO WORK")
        self.assertEqual(wake_engine.match_wake_phrase("Sky dive back to work"), "SKYDIVE BACK TO WORK")
        self.assertEqual(wake_engine.match_wake_phrase("sky-dive back to work!"), "SKYDIVE BACK TO WORK")
        self.assertEqual(wake_engine.match_wake_phrase("skydye back to work"), "SKYDIVE BACK TO WORK")
        self.assertEqual(wake_engine.match_wake_phrase("Hey Skydive"), "HEY SKYDIVE")
        self.assertEqual(wake_engine.match_wake_phrase("Standby back to work"), "STANDBY BACK TO WORK")
        self.assertEqual(wake_engine.match_wake_phrase("Guide back to work"), "SKYDIVE BACK TO WORK")

        # Non-trigger chatter must return None.
        self.assertIsNone(wake_engine.match_wake_phrase("What time is it right now?"))
        self.assertIsNone(wake_engine.match_wake_phrase("Let's grab lunch"))
        self.assertIsNone(wake_engine.match_wake_phrase("[BLANK_AUDIO]"))
        self.assertIsNone(wake_engine.match_wake_phrase(""))

    def test_downsample_to_16k_handles_48k_and_44k(self) -> None:
        x_48k = np.linspace(-0.5, 0.5, num=4800, dtype=np.float32)
        y_48k = wake_engine.downsample_to_16k(x_48k, 48000)
        self.assertEqual(y_48k.shape, (1600,))
        self.assertEqual(y_48k.dtype, np.float32)
        self.assertTrue(y_48k.flags["C_CONTIGUOUS"])

        x_44k = np.linspace(-0.5, 0.5, num=4410, dtype=np.float32)
        y_44k = wake_engine.downsample_to_16k(x_44k, 44100)
        self.assertEqual(y_44k.shape, (1600,))
        self.assertTrue(y_44k.flags["C_CONTIGUOUS"])

    def test_three_consecutive_cycles(self) -> None:
        triggers: list[str] = []
        opened_cycles: list[int] = []
        ready_to_trigger = threading.Event()
        got_trigger = threading.Event()

        class FakeThreeCycleEngine(wake_engine.WakeEngine):
            def _listen_once(self, cycle: int):
                opened_cycles.append(cycle)
                self._emit_state("listening")
                ready_to_trigger.wait(timeout=2.0)
                ready_to_trigger.clear()
                return "SKYDIVE BACK TO WORK"

        def on_trig(phrase: str) -> None:
            triggers.append(phrase)
            got_trigger.set()

        engine = FakeThreeCycleEngine(
            on_trigger=on_trig,
            rearm_delay_sec=0.02,
            live_timeout_sec=1.0,
        )
        try:
            for expected_cycle in (1, 2, 3):
                got_trigger.clear()
                engine.set_mode("listen")
                ready_to_trigger.set()
                self.assertTrue(
                    got_trigger.wait(timeout=2.0),
                    f"cycle #{expected_cycle} did not trigger",
                )
                engine.set_mode("live")
                self.assertEqual(engine.get_state()[0], "live")

            self.assertEqual(opened_cycles, [1, 2, 3])
            self.assertEqual(len(triggers), 3)
        finally:
            engine.close()

    def test_safety_timeout_returns_to_listen_when_live_unconfirmed(self) -> None:
        cycle_two_opened = threading.Event()
        first_trigger = threading.Event()

        class FakeTimeoutEngine(wake_engine.WakeEngine):
            def _listen_once(self, cycle: int):
                self._emit_state("listening")
                if cycle == 1:
                    return "HEY SKYDIVE"
                cycle_two_opened.set()
                while True:
                    with self._cond:
                        if self._closed or self._mode != "listen":
                            return None
                    time.sleep(0.01)

        engine = FakeTimeoutEngine(
            on_trigger=lambda _p: first_trigger.set(),
            rearm_delay_sec=0.02,
            live_timeout_sec=0.12,
        )
        try:
            engine.set_mode("listen")
            self.assertTrue(first_trigger.wait(timeout=2.0))
            self.assertTrue(
                cycle_two_opened.wait(timeout=2.0),
                "expected safety timeout to re-enter listen mode for cycle #2",
            )
            self.assertEqual(engine.get_state()[0], "listening")
        finally:
            engine.close()


if __name__ == "__main__":
    unittest.main()
