#!/usr/bin/env python3
"""Native single-thread wake-word engine using Silero VAD + Whisper tiny.en (int8).

States: "off" | "listen" | "live"
- One background worker thread owns the blocking `sounddevice.InputStream.read()`
  loop at the microphone's native sample rate (e.g. 48 kHz on MacBook),
  downsampling cleanly to 16 kHz mono float32 for Silero VAD.
- Only when Silero VAD emits a completed speech segment does Whisper tiny.en
  transcribe it on CPU.
- Keeps the exact 3-state machine, 0.45s CoreAudio settle delay, 6s safety
  recovery timeout, and CLI `--test` mode.
"""

from __future__ import annotations

import argparse
import re
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request
from pathlib import Path
from typing import Callable, Literal, Optional

import numpy as np

WakeMode = Literal["off", "listen", "live"]
WakeState = Literal["off", "listening", "live", "rearming", "error"]

ASR_MODELS_ROOT = Path(__file__).resolve().parent / "models" / "asr"
SILERO_VAD_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx"
)
WHISPER_DIR_NAME = "sherpa-onnx-whisper-tiny.en"
WHISPER_ARCHIVE_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
    f"{WHISPER_DIR_NAME}.tar.bz2"
)

SILERO_VAD_PATH = ASR_MODELS_ROOT / "silero_vad.onnx"
WHISPER_MODEL_DIR = ASR_MODELS_ROOT / WHISPER_DIR_NAME
WHISPER_ENCODER = WHISPER_MODEL_DIR / "tiny.en-encoder.int8.onnx"
WHISPER_DECODER = WHISPER_MODEL_DIR / "tiny.en-decoder.int8.onnx"
WHISPER_TOKENS = WHISPER_MODEL_DIR / "tiny.en-tokens.txt"

TARGET_SAMPLE_RATE = 16000
VAD_WINDOW_SAMPLES = 512  # 32 ms at 16 kHz
READ_DURATION_SEC = 0.064  # ~64 ms native read chunks
REARM_DELAY_SEC = 0.45
LIVE_CONFIRM_TIMEOUT_SEC = 6.0


def _log(msg: str) -> None:
    print(msg, flush=True)


def has_asr_models(asr_root: Path = ASR_MODELS_ROOT) -> bool:
    vad_ok = (asr_root / "silero_vad.onnx").is_file()
    wdir = asr_root / WHISPER_DIR_NAME
    whisper_ok = all(
        (wdir / name).is_file()
        for name in (
            "tiny.en-encoder.int8.onnx",
            "tiny.en-decoder.int8.onnx",
            "tiny.en-tokens.txt",
        )
    )
    return vad_ok and whisper_ok


def ensure_asr_models(asr_root: Path = ASR_MODELS_ROOT) -> tuple[Path, Path]:
    """Download Silero VAD and Whisper tiny.en (int8) once if not already cached."""
    asr_root.mkdir(parents=True, exist_ok=True)
    vad_path = asr_root / "silero_vad.onnx"
    wdir = asr_root / WHISPER_DIR_NAME

    if not vad_path.is_file():
        _log("[WakeEngine] Downloading silero_vad.onnx...")
        urllib.request.urlretrieve(SILERO_VAD_URL, vad_path)

    needed = (
        "tiny.en-encoder.int8.onnx",
        "tiny.en-decoder.int8.onnx",
        "tiny.en-tokens.txt",
    )
    if not all((wdir / name).is_file() for name in needed):
        _log(f"[WakeEngine] Downloading {WHISPER_DIR_NAME}...")
        with tempfile.NamedTemporaryFile(suffix=".tar.bz2", delete=False) as tmp:
            tmp_path = Path(tmp.name)
        try:
            urllib.request.urlretrieve(WHISPER_ARCHIVE_URL, tmp_path)
            with tarfile.open(tmp_path, "r:bz2") as archive:
                archive.extractall(path=asr_root)
        finally:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass

    if not has_asr_models(asr_root):
        raise FileNotFoundError(f"ASR wake models incomplete in {asr_root}")
    return (vad_path, wdir)


def downsample_to_16k(samples: np.ndarray, src_rate: int) -> np.ndarray:
    """Convert 1-D mono float32 audio from native device rate to 16 kHz contiguous float32."""
    audio = np.asarray(samples, dtype=np.float32).reshape(-1)
    if audio.size == 0 or src_rate == TARGET_SAMPLE_RATE:
        return np.ascontiguousarray(audio, dtype=np.float32)

    # Exact integer factor (e.g. 48000 Hz -> 16000 Hz = 3x): box-average decimation
    # acts as a lightweight anti-aliasing filter before subsampling.
    if src_rate % TARGET_SAMPLE_RATE == 0:
        factor = src_rate // TARGET_SAMPLE_RATE
        usable = (audio.size // factor) * factor
        if usable == 0:
            return np.empty(0, dtype=np.float32)
        return np.ascontiguousarray(
            audio[:usable].reshape(-1, factor).mean(axis=1), dtype=np.float32
        )

    # Non-integer rate (e.g. 44100 Hz): linear interpolation.
    out_len = int(round(audio.size * TARGET_SAMPLE_RATE / float(src_rate)))
    if out_len <= 0:
        return np.empty(0, dtype=np.float32)
    src_x = np.linspace(0.0, 1.0, num=audio.size, endpoint=False)
    dst_x = np.linspace(0.0, 1.0, num=out_len, endpoint=False)
    return np.ascontiguousarray(np.interp(dst_x, src_x, audio), dtype=np.float32)


def normalize_wake_transcript(text: str) -> str:
    """Lowercase, strip punctuation, and normalize common phonetic wake variants."""
    cleaned = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", text or "")
    cleaned = cleaned.lower()
    cleaned = re.sub(r"[-–—]+", " ", cleaned)
    cleaned = re.sub(r"[^a-z0-9\s]", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    cleaned = re.sub(
        r"\b(?:sky\s+dive|sky\s+drive|skydrive|skydye|sky\s+dye|sky\s+die|skidive|skytive|stydive|guide\s+dive|side\s+dive|guy\s+dive)\b",
        "skydive",
        cleaned,
    )
    cleaned = re.sub(r"\bstand\s+by\b", "standby", cleaned)
    cleaned = re.sub(r"\b(?:back\s+2\s+work|back\s+to\s+were)\b", "back to work", cleaned)
    return cleaned


def match_wake_phrase(text: str) -> Optional[str]:
    """Return canonical matched wake phrase, or None for non-trigger chatter."""
    norm = normalize_wake_transcript(text)
    if not norm:
        return None

    if "skydive back to work" in norm:
        return "SKYDIVE BACK TO WORK"
    if "standby back to work" in norm:
        return "STANDBY BACK TO WORK"
    if "back to work" in norm and re.search(
        r"\b(?:skydive|standby|guide|sky|dive)\b", norm
    ):
        return "SKYDIVE BACK TO WORK"
    if "hey skydive" in norm:
        return "HEY SKYDIVE"
    if "wake up skydive" in norm:
        return "WAKE UP SKYDIVE"
    return None


class WakeEngine:
    """Dead-simple 3-state ('off' | 'listen' | 'live') Silero VAD + Whisper wake engine."""

    def __init__(
        self,
        on_trigger: Callable[..., None],
        on_state: Optional[Callable[[WakeState, Optional[str]], None]] = None,
        asr_root: Path = ASR_MODELS_ROOT,
        rearm_delay_sec: float = REARM_DELAY_SEC,
        live_timeout_sec: float = LIVE_CONFIRM_TIMEOUT_SEC,
        log_audio_meter: bool = False,
        voice_lock: object = None,
    ) -> None:
        self._on_trigger = on_trigger
        self._on_state = on_state
        self._asr_root = asr_root
        self._rearm_delay_sec = rearm_delay_sec
        self._live_timeout_sec = live_timeout_sec
        self._log_audio_meter = log_audio_meter
        self._voice_lock = voice_lock

        self._cond = threading.Condition(threading.RLock())
        self._mode: WakeMode = "off"
        self._state: WakeState = "off"
        self._detail: Optional[str] = None
        self._live_confirmed = False
        self._live_deadline = 0.0
        self._cycle = 0
        self._recognizer: object = None
        self._vad_path: Optional[Path] = None
        self._closed = False
        self._worker: Optional[threading.Thread] = None

    def get_state(self) -> tuple[WakeState, Optional[str]]:
        with self._cond:
            return (self._state, self._detail)

    def _emit_state(self, state: WakeState, detail: Optional[str] = None) -> None:
        with self._cond:
            if self._state == state and self._detail == detail:
                return
            self._state = state
            self._detail = detail
        if self._on_state is not None:
            try:
                self._on_state(state, detail)
            except Exception:
                pass

    def _ensure_worker_locked(self) -> None:
        if self._closed:
            return
        if self._worker is not None and self._worker.is_alive():
            return
        t = threading.Thread(target=self._run, name="wake-engine", daemon=True)
        self._worker = t
        t.start()

    def set_mode(self, mode: WakeMode) -> None:
        if mode not in ("off", "listen", "live"):
            return
        with self._cond:
            if self._closed:
                return
            self._mode = mode
            if mode == "live":
                self._live_confirmed = True
                self._live_deadline = 0.0
            elif mode == "off":
                self._live_confirmed = False
                self._live_deadline = 0.0
            self._ensure_worker_locked()
            self._cond.notify_all()

    def close(self) -> None:
        with self._cond:
            self._closed = True
            self._mode = "off"
            self._cond.notify_all()
            worker = self._worker
            self._worker = None
        if worker is not None and worker is not threading.current_thread():
            worker.join(timeout=2.0)
        self._emit_state("off")

    def _ensure_models(self) -> tuple[Path, object]:
        if self._recognizer is not None and self._vad_path is not None:
            return (self._vad_path, self._recognizer)
        import sherpa_onnx

        vad_path, wdir = ensure_asr_models(self._asr_root)
        recognizer = sherpa_onnx.OfflineRecognizer.from_whisper(
            encoder=str(wdir / "tiny.en-encoder.int8.onnx"),
            decoder=str(wdir / "tiny.en-decoder.int8.onnx"),
            tokens=str(wdir / "tiny.en-tokens.txt"),
            language="en",
            task="transcribe",
            num_threads=2,
            provider="cpu",
        )
        self._vad_path = vad_path
        self._recognizer = recognizer
        return (vad_path, recognizer)

    def _create_vad(self, vad_path: Path) -> object:
        import sherpa_onnx

        silero_cfg = sherpa_onnx.SileroVadModelConfig(
            model=str(vad_path),
            threshold=0.45,
            min_silence_duration=0.35,
            min_speech_duration=0.25,
            max_speech_duration=4.0,
            window_size=VAD_WINDOW_SAMPLES,
        )
        vad_cfg = sherpa_onnx.VadModelConfig(
            silero_vad=silero_cfg,
            sample_rate=TARGET_SAMPLE_RATE,
            num_threads=1,
            debug=False,
        )
        return sherpa_onnx.VoiceActivityDetector(vad_cfg, buffer_size_in_seconds=15)

    def _interruptible_sleep(self, seconds: float, expect_mode: WakeMode) -> bool:
        deadline = time.monotonic() + max(0.0, seconds)
        with self._cond:
            while not self._closed and self._mode == expect_mode:
                rem = deadline - time.monotonic()
                if rem <= 0:
                    return True
                self._cond.wait(timeout=rem)
            return False

    def _transcribe_segment(self, recognizer: object, samples: np.ndarray) -> str:
        audio = np.ascontiguousarray(samples, dtype=np.float32)
        stream = recognizer.create_stream()  # type: ignore[attr-defined]
        stream.accept_waveform(TARGET_SAMPLE_RATE, audio)
        recognizer.decode_stream(stream)  # type: ignore[attr-defined]
        return str(stream.result.text or "").strip()

    def _listen_once(self, cycle: int) -> Optional[tuple[str, np.ndarray]]:
        """Open InputStream at native rate, gate with Silero VAD, decode with Whisper."""
        import sounddevice as sd

        vad_path, recognizer = self._ensure_models()
        vad = self._create_vad(vad_path)

        dev_info = sd.query_devices(kind="input")
        native_rate = int(round(float(dev_info.get("default_samplerate") or 48000)))
        read_frames = max(VAD_WINDOW_SAMPLES, int(round(native_rate * READ_DURATION_SEC)))
        vad_buffer = np.empty(0, dtype=np.float32)

        last_meter_ts = time.monotonic()
        meter_rms_sum = 0.0
        meter_peak = 0.0
        meter_chunks = 0

        with sd.InputStream(
            samplerate=native_rate,
            channels=1,
            dtype="float32",
            blocksize=read_frames,
        ) as mic:
            self._emit_state("listening")
            _log(
                f"[WakeEngine] cycle=#{cycle} LISTENING "
                f"({dev_info.get('name', 'mic')} @ {native_rate} Hz -> 16 kHz)"
            )

            while True:
                with self._cond:
                    if self._closed or self._mode != "listen":
                        return None

                raw, _overflowed = mic.read(read_frames)
                chunk_16k = downsample_to_16k(raw[:, 0], native_rate)
                if chunk_16k.size == 0:
                    continue

                if self._log_audio_meter:
                    chunk_rms = float(np.sqrt(np.mean(chunk_16k * chunk_16k)))
                    chunk_peak = float(np.max(np.abs(chunk_16k)))
                    meter_rms_sum += chunk_rms
                    meter_peak = max(meter_peak, chunk_peak)
                    meter_chunks += 1
                    now = time.monotonic()
                    if now - last_meter_ts >= 1.5:
                        avg_rms = meter_rms_sum / max(1, meter_chunks)
                        _log(f"[WakeEngine] rms={avg_rms:.4f} peak={meter_peak:.4f}")
                        last_meter_ts = now
                        meter_rms_sum = 0.0
                        meter_peak = 0.0
                        meter_chunks = 0

                vad_buffer = np.concatenate((vad_buffer, chunk_16k))
                while vad_buffer.size >= VAD_WINDOW_SAMPLES:
                    window = np.ascontiguousarray(
                        vad_buffer[:VAD_WINDOW_SAMPLES], dtype=np.float32
                    )
                    vad_buffer = vad_buffer[VAD_WINDOW_SAMPLES:]
                    vad.accept_waveform(window)  # type: ignore[attr-defined]

                while not vad.empty():  # type: ignore[attr-defined]
                    seg = np.asarray(vad.front.samples, dtype=np.float32)  # type: ignore[attr-defined]
                    vad.pop()  # type: ignore[attr-defined]
                    if seg.size < int(TARGET_SAMPLE_RATE * 0.2):
                        continue
                    text = self._transcribe_segment(recognizer, seg)
                    if text:
                        _log(f'[WakeEngine] heard: "{text}"')
                        matched = match_wake_phrase(text)
                        if matched:
                            return (matched, np.ascontiguousarray(seg, dtype=np.float32))

    def _run(self) -> None:
        while True:
            with self._cond:
                if self._closed:
                    self._worker = None
                    break

                mode = self._mode
                if mode == "off":
                    self._cond.notify_all()
                    should_wait = True
                    wait_timeout = 1.0
                elif mode == "live":
                    if not self._live_confirmed and self._live_deadline > 0:
                        rem = self._live_deadline - time.monotonic()
                        if rem <= 0:
                            _log("[WakeEngine] 6s safety timeout -> returning to listen")
                            self._mode = "listen"
                            self._live_deadline = 0.0
                            continue
                        wait_timeout = rem
                    else:
                        wait_timeout = 1.0
                    should_wait = True
                else:
                    should_wait = False
                    wait_timeout = 0.0

                if should_wait:
                    self._emit_state("off" if mode == "off" else "live")
                    self._cond.wait(timeout=wait_timeout)
                    continue

            # Entering "listen": settle 0.45s so CoreAudio releases the browser mic.
            self._emit_state("rearming")
            if not self._interruptible_sleep(self._rearm_delay_sec, "listen"):
                continue

            with self._cond:
                if self._closed or self._mode != "listen":
                    continue
                self._cycle += 1
                cycle = self._cycle

            triggered: Optional[tuple[str, np.ndarray] | str] = None
            try:
                triggered = self._listen_once(cycle)
            except Exception as exc:
                _log(f"[WakeEngine] ERROR: {exc}")
                self._emit_state("error", str(exc))
                self._interruptible_sleep(1.0, "listen")
                continue

            if triggered:
                if isinstance(triggered, tuple):
                    triggered_phrase, trigger_seg = triggered
                else:
                    triggered_phrase, trigger_seg = triggered, None

                speaker_info: Optional[dict[str, object]] = None
                if (
                    trigger_seg is not None
                    and self._voice_lock is not None
                    and hasattr(self._voice_lock, "is_active")
                    and self._voice_lock.is_active()  # type: ignore[attr-defined]
                ):
                    try:
                        speaker_info = self._voice_lock.verify_speaker(trigger_seg)  # type: ignore[attr-defined]
                        _log(
                            f"[WakeEngine] speaker={speaker_info.get('status')} "
                            f"score={speaker_info.get('score')}"
                        )
                    except Exception as exc:
                        _log(f"[WakeEngine] voice_lock verify error: {exc}")

                with self._cond:
                    self._mode = "live"
                    self._live_confirmed = False
                    self._live_deadline = time.monotonic() + self._live_timeout_sec
                self._emit_state("live")
                _log(f'[WakeEngine] cycle=#{cycle} TRIGGERED "{triggered_phrase}" -> mic closed')
                try:
                    if speaker_info is not None:
                        try:
                            self._on_trigger(triggered_phrase, speaker_info)
                        except TypeError:
                            self._on_trigger(triggered_phrase)
                    else:
                        self._on_trigger(triggered_phrase)
                except Exception as exc:
                    _log(f"[WakeEngine] ERROR: on_trigger failed: {exc}")


def _run_cli_test() -> int:
    import sounddevice as sd

    try:
        dev = sd.query_devices(kind="input")
        _log(
            f"[WakeEngine] input device: {dev.get('name')} "
            f"(default_samplerate={dev.get('default_samplerate')})"
        )
    except Exception as exc:
        _log(f"[WakeEngine] input device error: {exc}")

    hit_evt = threading.Event()
    last_phrase = {"value": ""}

    def on_trigger(phrase: str) -> None:
        last_phrase["value"] = phrase
        hit_evt.set()

    engine = WakeEngine(
        on_trigger=on_trigger,
        on_state=lambda st, detail: _log(
            f"[WakeEngine] state={st}" + (f" ({detail})" if detail else "")
        ),
        log_audio_meter=True,
    )

    try:
        _log('=== CLI Test: say "Skydive back to work" (Cycle #1) ===')
        engine.set_mode("listen")
        hit_evt.wait()
        _log(f"Cycle #1 detected: {last_phrase['value']!r}. Simulating 2s Live session...")
        engine.set_mode("live")
        time.sleep(2.0)

        hit_evt.clear()
        _log('=== CLI Test: say "Skydive back to work" (Cycle #2) ===')
        engine.set_mode("listen")
        hit_evt.wait()
        _log(f"Cycle #2 detected: {last_phrase['value']!r}. TEST PASSED!")
        return 0
    except KeyboardInterrupt:
        _log("\nCLI test interrupted.")
        return 130
    finally:
        engine.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Skydive native wake engine (Silero VAD + Whisper tiny.en)"
    )
    parser.add_argument("--test", action="store_true", help="Run interactive 2-cycle mic test")
    args = parser.parse_args()
    if args.test:
        sys.exit(_run_cli_test())
    parser.print_help()
