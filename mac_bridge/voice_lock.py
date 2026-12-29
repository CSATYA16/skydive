#!/usr/bin/env python3
"""Local Owner Lock voice biometrics using sherpa-onnx SpeakerEmbeddingExtractor.

Privacy invariants:
- Embeddings are computed 100% locally on CPU.
- Only the averaged, L2-normalized owner embedding vector (plus enabled flag)
  is persisted to `~/.skydive/owner_voiceprint.json` (mode 0600).
- Never logged, uploaded to Supabase, or sent to any remote API.
"""

from __future__ import annotations

import base64
import json
import os
import threading
import urllib.request
from pathlib import Path
from typing import Any, Callable, Optional, Sequence

import numpy as np

USER_MODELS_DIR = Path.home() / ".skydive" / "models"
SPEAKER_MODEL_DIR = Path(__file__).resolve().parent / "models" / "speaker"
SPEAKER_MODEL_NAME = "nemo_en_speakerverification_speakernet.onnx"
SPEAKER_MODEL_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
    f"speaker-recongition-models/{SPEAKER_MODEL_NAME}"
)
SPEAKER_MODEL_PATH = USER_MODELS_DIR / SPEAKER_MODEL_NAME
LEGACY_SPEAKER_MODEL_PATH = SPEAKER_MODEL_DIR / SPEAKER_MODEL_NAME
DEFAULT_STORE_PATH = Path.home() / ".skydive" / "owner_voiceprint.json"
DEFAULT_THRESHOLD = 0.65
SAMPLE_RATE = 16000


def resolve_or_download_model(preferred_path: Path) -> Path:
    """Use preferred model path, fall back to cached local speaker dir, or download to ~/.skydive/models/."""
    if preferred_path.is_file():
        return preferred_path
    if LEGACY_SPEAKER_MODEL_PATH.is_file():
        return LEGACY_SPEAKER_MODEL_PATH
    USER_MODELS_DIR.mkdir(parents=True, exist_ok=True)
    dest = USER_MODELS_DIR / SPEAKER_MODEL_NAME
    if not dest.is_file():
        tmp = dest.with_suffix(".tmp")
        urllib.request.urlretrieve(SPEAKER_MODEL_URL, tmp)
        tmp.replace(dest)
    return dest


def l2_normalize(vec: np.ndarray) -> np.ndarray:
    arr = np.asarray(vec, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        return arr
    norm = float(np.linalg.norm(arr))
    if norm <= 1e-8 or not np.isfinite(norm):
        return np.zeros_like(arr, dtype=np.float32)
    return (arr / norm).astype(np.float32)


def cosine_similarity(a: Sequence[float] | np.ndarray, b: Sequence[float] | np.ndarray) -> float:
    va = l2_normalize(np.asarray(a, dtype=np.float32))
    vb = l2_normalize(np.asarray(b, dtype=np.float32))
    if va.size == 0 or vb.size == 0 or va.size != vb.size:
        return 0.0
    return float(np.clip(np.dot(va, vb), -1.0, 1.0))


def decode_pcm16_base64(b64: str) -> np.ndarray:
    """Decode base64-encoded little-endian PCM16 mono bytes to float32 [-1, 1]."""
    raw = base64.b64decode(b64)
    if len(raw) < 2:
        return np.empty(0, dtype=np.float32)
    usable = (len(raw) // 2) * 2
    pcm16 = np.frombuffer(raw[:usable], dtype="<i2")
    return np.ascontiguousarray(pcm16.astype(np.float32) / 32768.0, dtype=np.float32)


class VoiceLock:
    """Local sherpa-onnx speaker verification manager."""

    def __init__(
        self,
        model_path: Path = SPEAKER_MODEL_PATH,
        store_path: Path = DEFAULT_STORE_PATH,
        threshold: float = DEFAULT_THRESHOLD,
        extractor_fn: Optional[Callable[[np.ndarray], np.ndarray]] = None,
    ) -> None:
        self._model_path = Path(model_path)
        self._store_path = Path(store_path)
        self._threshold = float(threshold)
        self._extractor_fn = extractor_fn

        self._lock = threading.RLock()
        self._extractor: Any = None
        self._owner_embedding: Optional[np.ndarray] = None
        self._sample_count = 0
        self._enabled = False
        self._load_store()

    def _load_store(self) -> None:
        with self._lock:
            if not self._store_path.is_file():
                self._owner_embedding = None
                self._sample_count = 0
                self._enabled = False
                return
            try:
                data = json.loads(self._store_path.read_text(encoding="utf-8"))
                emb = data.get("embedding")
                saved_thr = data.get("threshold")
                if isinstance(saved_thr, (int, float)) and 0.30 <= float(saved_thr) <= 0.95:
                    self._threshold = round(float(saved_thr), 2)
                if isinstance(emb, list) and len(emb) > 0:
                    normed = l2_normalize(np.asarray(emb, dtype=np.float32))
                    if float(np.linalg.norm(normed)) > 0.5:
                        self._owner_embedding = normed
                        self._sample_count = int(data.get("sample_count", 3))
                        self._enabled = bool(data.get("enabled", False))
                        return
            except Exception:
                pass
            self._owner_embedding = None
            self._sample_count = 0
            self._enabled = False

    def _save_store_locked(self) -> None:
        self._store_path.parent.mkdir(parents=True, exist_ok=True)
        payload: dict[str, Any] = {
            "version": 1,
            "model": self._model_path.name,
            "threshold": self._threshold,
            "enabled": bool(self._enabled and self._owner_embedding is not None),
            "sample_count": int(self._sample_count),
            "embedding": (
                [round(float(x), 7) for x in self._owner_embedding.tolist()]
                if self._owner_embedding is not None
                else []
            ),
        }
        tmp = self._store_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload), encoding="utf-8")
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        tmp.replace(self._store_path)

    def _ensure_extractor(self) -> Any:
        with self._lock:
            if self._extractor is not None:
                return self._extractor
            model_file = resolve_or_download_model(self._model_path)
            if not model_file.is_file():
                raise FileNotFoundError(
                    f"Speaker embedding model not found at {model_file}"
                )
            import sherpa_onnx

            cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=str(model_file),
                num_threads=2,
                debug=False,
                provider="cpu",
            )
            if not cfg.validate():
                raise RuntimeError("Invalid SpeakerEmbeddingExtractorConfig")
            self._extractor = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)
            return self._extractor

    def extract_embedding(self, pcm_16k: np.ndarray) -> np.ndarray:
        """Extract an L2-normalized speaker embedding from 16 kHz mono float32 audio."""
        audio = np.ascontiguousarray(np.asarray(pcm_16k, dtype=np.float32).reshape(-1))
        if audio.size < int(SAMPLE_RATE * 0.4):
            raise ValueError("Audio clip is too short for voice verification (need >= 0.4s).")
        if self._extractor_fn is not None:
            return l2_normalize(self._extractor_fn(audio))

        extractor = self._ensure_extractor()
        stream = extractor.create_stream()
        stream.accept_waveform(sample_rate=SAMPLE_RATE, waveform=audio)
        stream.input_finished()
        if not extractor.is_ready(stream):
            raise ValueError("Audio clip does not contain enough speech for embedding.")
        raw_emb = extractor.compute(stream)
        return l2_normalize(np.asarray(raw_emb, dtype=np.float32))

    def enroll_samples(self, samples_list: Sequence[np.ndarray]) -> dict[str, Any]:
        """Average & L2-normalize speaker embeddings from 3 short clips and save locally."""
        if not samples_list:
            raise ValueError("enroll_samples requires at least one 16 kHz audio clip.")
        vectors = [self.extract_embedding(clip) for clip in samples_list]
        mean_vec = l2_normalize(np.mean(np.stack(vectors, axis=0), axis=0))
        if float(np.linalg.norm(mean_vec)) < 0.5:
            raise RuntimeError("Failed to compute a valid owner voiceprint.")

        with self._lock:
            self._owner_embedding = mean_vec
            self._sample_count = len(vectors)
            self._enabled = True
            self._save_store_locked()
        return self.get_status()

    def verify_speaker(
        self,
        pcm_16k: np.ndarray,
        threshold: Optional[float] = None,
    ) -> dict[str, Any]:
        """Verify 16 kHz mono audio against the local owner voiceprint."""
        eff_threshold = self._threshold if threshold is None else float(threshold)
        with self._lock:
            owner_vec = self._owner_embedding
        if owner_vec is None:
            return {"matched": True, "score": 0.0, "status": "unenrolled"}

        try:
            probe = self.extract_embedding(pcm_16k)
        except Exception:
            return {"matched": False, "score": 0.0, "status": "guest"}

        score = round(cosine_similarity(probe, owner_vec), 4)
        matched = score >= eff_threshold
        return {
            "matched": bool(matched),
            "score": score,
            "threshold": eff_threshold,
            "status": "owner" if matched else "guest",
        }

    def set_threshold(self, threshold: float) -> dict[str, Any]:
        """Update and persist similarity threshold clamped cleanly within [0.30, 0.95]."""
        clamped = round(max(0.30, min(0.95, float(threshold))), 2)
        with self._lock:
            self._threshold = clamped
            if self._owner_embedding is not None or self._store_path.is_file():
                self._save_store_locked()
        return self.get_status()

    def set_enabled(self, enabled: bool) -> dict[str, Any]:
        """Toggle Owner Lock ON/OFF (cannot enable when unenrolled)."""
        with self._lock:
            if enabled and self._owner_embedding is None:
                self._enabled = False
            else:
                self._enabled = bool(enabled)
            if self._owner_embedding is not None or self._store_path.is_file():
                self._save_store_locked()
        return self.get_status()

    def clear_enrollment(self) -> dict[str, Any]:
        """Delete local voiceprint file and reset Owner Lock cleanly."""
        with self._lock:
            self._owner_embedding = None
            self._sample_count = 0
            self._enabled = False
            try:
                if self._store_path.is_file():
                    self._store_path.unlink()
            except OSError:
                pass
        return self.get_status()

    def is_active(self) -> bool:
        with self._lock:
            return bool(self._enabled and self._owner_embedding is not None)

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            enrolled = self._owner_embedding is not None
            return {
                "enrolled": enrolled,
                "enabled": bool(self._enabled and enrolled),
                "sample_count": int(self._sample_count if enrolled else 0),
                "threshold": self._threshold,
                "model_available": (
                    self._extractor_fn is not None
                    or self._model_path.is_file()
                    or LEGACY_SPEAKER_MODEL_PATH.is_file()
                ),
                "store_path": str(self._store_path),
            }
