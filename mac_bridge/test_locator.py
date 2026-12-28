import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import daemon


class TestVisionLocator(unittest.TestCase):
    def test_filler_word_stripping(self) -> None:
        self.assertEqual(daemon.normalize_target_query("Pranesh chat"), "pranesh")
        self.assertEqual(daemon.normalize_target_query("Click the Search button!"), "search")
        self.assertEqual(daemon.normalize_target_query("Open Vedika profile row"), "vedika")
        self.assertEqual(daemon.normalize_target_query("New Tab"), "new")

    def test_fuzzy_matching_pranesh_to_praneeth(self) -> None:
        score = daemon.fuzzy_match_score("Pranesh chat", "Praneeth")
        self.assertGreaterEqual(score, 0.68, f"Expected >= 0.68, got {score}")

        # Must also match inside a longer full name
        full_name_score = daemon.fuzzy_match_score("Pranesh", "Praneeth Kumar")
        self.assertGreaterEqual(full_name_score, 0.68, f"Expected >= 0.68, got {full_name_score}")

        # Unrelated contact should stay well below threshold
        unrelated = daemon.fuzzy_match_score("Pranesh", "Vedika")
        self.assertLess(unrelated, 0.5, f"Expected < 0.5, got {unrelated}")

        # Exact match scores 1.0
        self.assertEqual(daemon.fuzzy_match_score("Search", "Search"), 1.0)

    def test_vision_bottom_left_to_top_left_conversion(self) -> None:
        # Center stays at (500, 500)
        center = daemon.vision_bbox_to_top_left_norm(0.4, 0.4, 0.2, 0.2)
        self.assertEqual((center["x"], center["y"], center["w"], center["h"]), (500, 500, 200, 200))

        # Menu bar near Vision top (origin.y=0.97, h=0.02) -> top-left y=20
        top = daemon.vision_bbox_to_top_left_norm(0.05, 0.97, 0.06, 0.02)
        self.assertEqual(top["x"], 80)
        self.assertEqual(top["y"], 20)

        # Dock/bottom item near Vision bottom (origin.y=0.02, h=0.04) -> top-left y=960
        bottom = daemon.vision_bbox_to_top_left_norm(0.15, 0.02, 0.08, 0.04)
        self.assertEqual(bottom["x"], 190)
        self.assertEqual(bottom["y"], 960)

    def test_clean_return_key_clears_modifier_flags(self) -> None:
        import Quartz

        posted = []
        down, up = daemon.post_clean_return_key(event_poster=lambda tap, ev: posted.append((tap, ev)))
        self.assertEqual(len(posted), 2)
        self.assertEqual(Quartz.CGEventGetIntegerValueField(down, Quartz.kCGKeyboardEventKeycode), 36)
        self.assertEqual(Quartz.CGEventGetIntegerValueField(up, Quartz.kCGKeyboardEventKeycode), 36)
        self.assertEqual(Quartz.CGEventGetFlags(down), 0)
        self.assertEqual(Quartz.CGEventGetFlags(up), 0)

    def test_last_target_app_refocus_logic(self) -> None:
        # When Skydive UI stole focus during approval, refocus last_target_app.
        self.assertEqual(daemon.should_refocus_target(True, "WhatsApp", ""), "WhatsApp")
        # Explicit app_name always resolves alias.
        self.assertEqual(daemon.should_refocus_target(False, "WhatsApp", "chrome"), "Google Chrome")
        # When already focused on non-Skydive app and no explicit override, leave focus alone.
        self.assertIsNone(daemon.should_refocus_target(False, "WhatsApp", ""))
        # When Skydive is frontmost and no last app exists, return None safely.
        self.assertIsNone(daemon.should_refocus_target(True, "", ""))

    def test_open_url_command_uses_requested_or_active_browser(self) -> None:
        cmd, url, browser = daemon.build_open_url_command(
            "https://mail.google.com", browser="chrome"
        )
        self.assertEqual(cmd, ["open", "-a", "Google Chrome", "https://mail.google.com"])
        self.assertEqual(url, "https://mail.google.com")
        self.assertEqual(browser, "Google Chrome")

        # When browser omitted, reuse last_target_app if it is a known browser
        cmd2, _, browser2 = daemon.build_open_url_command(
            "youtube.com", browser=None, last_target_app="Google Chrome"
        )
        self.assertEqual(cmd2, ["open", "-a", "Google Chrome", "https://youtube.com"])
        self.assertEqual(browser2, "Google Chrome")

        # When browser omitted and last_target_app is not a browser, use system default
        cmd3, _, browser3 = daemon.build_open_url_command(
            "https://example.com", browser=None, last_target_app="WhatsApp"
        )
        self.assertEqual(cmd3, ["open", "https://example.com"])
        self.assertIsNone(browser3)

    def test_whatsapp_window_geometry_composer_fallback(self) -> None:
        # Full-screen 1408x881 WhatsApp window -> bottom-right message bar center
        nx, ny = daemon.compute_chat_composer_point(0, 0, 1408, 881, 0, 0, 1408, 881)
        self.assertEqual(nx, 650)
        self.assertAlmostEqual(ny, 964, delta=2)

        # Clamped safely inside a smaller floating chat window
        nx2, ny2 = daemon.compute_chat_composer_point(200, 100, 800, 600, 0, 0, 1408, 881)
        self.assertTrue(200 < nx2 < 800)
        self.assertTrue(700 < ny2 < 800)

    def test_locator_full_bounds_dock_normalization(self) -> None:
        import locator

        # Real WhatsApp Dock rect on 1408x881 full display (NOT workArea).
        nx, ny = locator.normalize_to_screen(572.6, 811.8, 48.2, 64.2, bounds=(0.0, 0.0, 1408.0, 881.0))
        self.assertEqual(nx, 424)
        self.assertEqual(ny, 958)
        self.assertGreaterEqual(locator.score_match("WhatsApp in dock", "WhatsApp"), 0.99)
        self.assertGreaterEqual(locator.score_match("premiere", "Adobe Premiere Pro 2026"), 0.85)
        self.assertGreaterEqual(locator.score_match("ae", "Adobe After Effects 2026"), 0.85)
        self.assertGreaterEqual(locator.score_match("settings", "System Settings"), 0.99)

    def test_app_index_shorthand_aliases(self) -> None:
        import app_index

        fake_apps = [
            {"name": "Adobe Premiere Pro 2025", "path": "/Applications/Adobe Premiere Pro 2025/Adobe Premiere Pro 2025.app"},
            {"name": "Adobe Premiere Pro 2026", "path": "/Applications/Adobe Premiere Pro 2026/Adobe Premiere Pro 2026.app"},
            {"name": "Adobe After Effects 2026", "path": "/Applications/Adobe After Effects 2026/Adobe After Effects 2026.app"},
            {"name": "System Settings", "path": "/System/Applications/System Settings.app"},
            {"name": "WhatsApp", "path": "/Applications/WhatsApp.app", "in_dock": True},
        ]
        self.assertEqual(app_index.resolve_app("premiere", apps=fake_apps)["name"], "Adobe Premiere Pro 2026")
        self.assertEqual(app_index.resolve_app("after effects", apps=fake_apps)["name"], "Adobe After Effects 2026")
        self.assertEqual(app_index.resolve_app("ae", apps=fake_apps)["name"], "Adobe After Effects 2026")
        self.assertEqual(app_index.resolve_app("settings", apps=fake_apps)["name"], "System Settings")
        self.assertEqual(app_index.resolve_app("whatsapp", apps=fake_apps)["path"], "/Applications/WhatsApp.app")

    def test_menu_bar_concept_detection_and_scoring(self) -> None:
        import locator

        self.assertTrue(locator.is_menu_bar_query("battery percentage"))
        self.assertTrue(locator.is_menu_bar_query("wifi icon"))
        self.assertTrue(locator.is_menu_bar_query("control center"))
        self.assertTrue(locator.is_menu_bar_query("clock"))
        self.assertTrue(locator.is_menu_bar_query("volume"))
        self.assertTrue(locator.is_menu_bar_query("bluetooth"))
        self.assertTrue(locator.is_menu_bar_query("apple menu"))
        self.assertFalse(locator.is_menu_bar_query("WhatsApp"))

        batt_item = {"name": "Battery", "description": "Battery", "identifier": "com.apple.menuextra.battery", "value": "36%"}
        wifi_item = {"name": "Wi\u2011Fi, connected, 3 bars", "description": "Wi\u2011Fi, connected, 3 bars", "identifier": "com.apple.menuextra.wifi", "value": ""}
        cc_item = {"name": "Control Centre", "description": "Control Centre", "identifier": "com.apple.menuextra.controlcenter", "value": ""}
        clock_item = {"name": "Clock", "description": "Clock", "identifier": "com.apple.menuextra.clock", "value": "Mon 28 Dec 21:31"}

        self.assertEqual(locator.score_menu_bar_item("battery percentage", batt_item), 1.0)
        self.assertEqual(locator.score_menu_bar_item("wifi", wifi_item), 1.0)
        self.assertEqual(locator.score_menu_bar_item("control center", cc_item), 1.0)
        self.assertEqual(locator.score_menu_bar_item("clock", clock_item), 1.0)

        parsed = locator.parse_pmset_battery("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123)\t36%; discharging; 2:10 remaining")
        self.assertEqual(parsed, {"percent": 36, "state": "discharging"})


if __name__ == "__main__":
    unittest.main()
