import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gmail_actions  # noqa: E402


class TestGmailActions(unittest.TestCase):
    def test_normalize_email_address(self) -> None:
        self.assertEqual(
            gmail_actions.normalize_email_address("Sarkar satya.2007@ gmail.com"),
            "sarkarsatya.2007@gmail.com",
        )
        self.assertEqual(
            gmail_actions.normalize_email_address("john at example dot com."),
            "john@example.com",
        )
        self.assertEqual(
            gmail_actions.normalize_email_address("  Alice . Smith @ Company . Org  "),
            "alice.smith@company.org",
        )
        with self.assertRaises(ValueError):
            gmail_actions.normalize_email_address("not an email")

    def test_build_gmail_compose_url_encodes_multiline_body(self) -> None:
        url, norm_to = gmail_actions.build_gmail_compose_url(
            "Sarkar satya.2007@ gmail.com",
            "Invitation: Team Sync",
            "Hi there,\n\nWould love to invite you.\n\nBest,\nSatya",
        )
        self.assertEqual(norm_to, "sarkarsatya.2007@gmail.com")
        self.assertTrue(url.startswith("https://mail.google.com/mail/?view=cm&fs=1&tf=1&to="))
        self.assertIn("to=sarkarsatya.2007%40gmail.com", url)
        self.assertIn("su=Invitation%3A%20Team%20Sync", url)
        self.assertIn("%0A%0AWould%20love%20to%20invite%20you.", url)

    def test_phase1_and_phase2_flow(self) -> None:
        mock_proc = mock.Mock(returncode=0, stdout="", stderr="")
        with mock.patch("gmail_actions.subprocess.run", return_value=mock_proc) as run_mock:
            p1 = gmail_actions.open_gmail_compose(
                "Sarkar satya.2007@ gmail.com",
                "Hello!",
                "Hi,\nHope you're doing great.\n\nBest,\nSatya",
            )
            self.assertTrue(p1["ok"])
            self.assertEqual(p1["step"], "composed")
            self.assertEqual(p1["to"], "sarkarsatya.2007@gmail.com")
            self.assertEqual(run_mock.call_args[0][0][:3], ["open", "-a", "Google Chrome"])

        with (
            mock.patch("gmail_actions.subprocess.run", return_value=mock_proc),
            mock.patch("gmail_actions.time.sleep", return_value=None),
            mock.patch("gmail_actions._find_gmail_send_button_ax", return_value=(180, 620)),
            mock.patch("gmail_actions._click_norm_point") as click_mock,
        ):
            p2 = gmail_actions.confirm_send_gmail("Google Chrome")
            self.assertTrue(p2["ok"])
            self.assertEqual(p2["step"], "sent")
            self.assertEqual(p2["method"], "ax_click")
            click_mock.assert_called_once_with(180, 620)

        with (
            mock.patch("gmail_actions.subprocess.run", return_value=mock_proc),
            mock.patch("gmail_actions.time.sleep", return_value=None),
            mock.patch("gmail_actions._find_gmail_send_button_ax", return_value=None),
            mock.patch("gmail_actions._click_norm_point") as click_mock,
            mock.patch("gmail_actions._send_cmd_enter") as cmd_enter_mock,
        ):
            p2_fb = gmail_actions.confirm_send_gmail("Google Chrome")
            self.assertTrue(p2_fb["ok"])
            self.assertEqual(p2_fb["method"], "cmd_enter")
            click_mock.assert_called_once()
            cmd_enter_mock.assert_called_once()


if __name__ == "__main__":
    unittest.main()
