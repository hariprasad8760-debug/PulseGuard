"""PulseGuard AI - Pre-Interview Voice Baseline & Independent Speaker Verification Service.

Uses the pre-trained Resemblyzer GE2E 256-dim speaker encoder (`speaker_encoder.py`)
plus frame-level SNR, clipping, voice-band VAD, F0 pitch, and spectral centroid
characteristics to:
1. Enroll a baseline speaker representation before the interview begins.
2. Continuously verify speaker identity during the call using multi-segment
   confirmation, silence skipping, poor-audio inconclusive handling, and alert cooldowns.

Strictly isolated per session & participant and cleared when the meeting ends.
Never reports into the AI Security Bar, Model Status, or Overall Risk Bar.
"""
import base64
import logging
import threading
import time
from collections import deque
from typing import Any, Deque, Dict, Optional, Tuple

import numpy as np

from app.models.speaker_encoder import (
    TARGET_SAMPLE_RATE,
    extract_speech_segments_and_quality,
    resample_audio_16k,
    speaker_encoder,
)

logger = logging.getLogger("pulseguard.voice_verification")

MIN_ENROLL_SPEECH_SECONDS = 1.6
MIN_VERIFY_SPEECH_SECONDS = 0.75
MIN_SNR_DB_ENROLL = 6.5
MIN_SNR_DB_VERIFY = 5.5
MAX_CLIPPING_RATIO = 0.12
MIN_RMS_LEVEL = 0.005

SIMILARITY_MATCH_THRESHOLD = 0.68
SIMILARITY_MISMATCH_THRESHOLD = 0.63
PITCH_SHIFT_MISMATCH_RATIO = 0.28
CENTROID_SHIFT_MISMATCH_RATIO = 0.35
MISMATCH_REQUIRED_SEGMENTS = 2
POOR_AUDIO_REQUIRED_SEGMENTS = 2
DEFAULT_ALERT_COOLDOWN_MS = 15000.0


def _compute_clarity_profile(
    snr_db: float,
    active_sec: float,
    rms_lvl: float,
    clip_ratio: float,
    min_speech_sec: float,
) -> tuple[int, str]:
    """Compute a real acoustic clarity percentage (0-100) and diagnostic label."""
    if rms_lvl < MIN_RMS_LEVEL:
        return 0, "Silence"
    snr_component = max(0.0, min(1.0, (snr_db - 4.0) / 18.0)) * 55.0
    dur_component = max(0.0, min(1.0, active_sec / max(min_speech_sec, 0.75))) * 30.0
    clean_component = 0.0
    if clip_ratio < 0.02 and rms_lvl >= 0.015:
        clean_component = 15.0
    elif clip_ratio < MAX_CLIPPING_RATIO:
        clean_component = max(0.0, 15.0 * (1.0 - (clip_ratio / MAX_CLIPPING_RATIO)))
    score = int(round(max(0.0, min(100.0, snr_component + dur_component + clean_component))))

    if clip_ratio >= MAX_CLIPPING_RATIO:
        return score, "Microphone Clipped"
    if snr_db < MIN_SNR_DB_VERIFY:
        return score, "Background Noise High"
    if active_sec < min_speech_sec:
        return score, "Speech Too Short"
    if score >= 80:
        return score, "Crystal Clear"
    if score >= 60:
        return score, "Clear Voice Baseline"
    return score, "Acceptable Clarity"


def decode_audio_payload(
    pcm_f32_base64: Optional[str] = None,
    pcm_i16_base64: Optional[str] = None,
    sample_rate: int = 16000,
) -> np.ndarray:
    """Decode base64 Float32 or Int16 mono PCM into normalized float32 waveform at 16 kHz."""
    raw_np: Optional[np.ndarray] = None
    if pcm_f32_base64:
        b64 = pcm_f32_base64.split(",", 1)[1] if "," in pcm_f32_base64 else pcm_f32_base64
        buf = base64.b64decode(b64)
        usable = len(buf) - (len(buf) % 4)
        raw_np = np.frombuffer(buf[:usable], dtype=np.float32).copy()
    elif pcm_i16_base64:
        b64 = pcm_i16_base64.split(",", 1)[1] if "," in pcm_i16_base64 else pcm_i16_base64
        buf = base64.b64decode(b64)
        usable = len(buf) - (len(buf) % 2)
        raw_np = (np.frombuffer(buf[:usable], dtype=np.int16).astype(np.float32) / 32768.0)

    if raw_np is None or raw_np.size == 0:
        return np.zeros(0, dtype=np.float32)

    raw_np = np.nan_to_num(raw_np, nan=0.0, posinf=1.0, neginf=-1.0)
    return resample_audio_16k(raw_np, orig_sr=int(sample_rate))


class VoiceVerificationService:
    """Session-isolated speaker baseline enrollment and continuous verification."""

    def __init__(self):
        self._lock = threading.Lock()
        self._sessions: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self.is_initialized: bool = False

    def initialize(self) -> bool:
        loaded = speaker_encoder.load_weights()
        self.is_initialized = bool(loaded)
        return self.is_initialized

    def reset_session(self, session_id: str, participant_id: Optional[str] = None) -> int:
        cleared = 0
        with self._lock:
            keys = [
                k for k in self._sessions
                if k[0] == session_id and (participant_id is None or k[1] == participant_id)
            ]
            for k in keys:
                del self._sessions[k]
                cleared += 1
        return cleared

    def enroll_baseline(
        self,
        session_id: str,
        participant_id: str,
        pcm_f32_base64: Optional[str] = None,
        pcm_i16_base64: Optional[str] = None,
        sample_rate: int = TARGET_SAMPLE_RATE,
        candidate_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Extract and store baseline GE2E speaker representation for this session."""
        if not self.is_initialized:
            self.initialize()

        try:
            wav_16k = decode_audio_payload(
                pcm_f32_base64=pcm_f32_base64,
                pcm_i16_base64=pcm_i16_base64,
                sample_rate=sample_rate,
            )
        except Exception:
            return {
                "status": "retry",
                "baseline_recorded": False,
                "message": "Unable to decode audio recording. Please check microphone permissions and retry.",
            }

        metrics = extract_speech_segments_and_quality(wav_16k, TARGET_SAMPLE_RATE)
        active_sec = metrics["active_speech_seconds"]
        snr_db = metrics["snr_db"]
        clip_ratio = metrics["clipping_ratio"]
        rms_lvl = metrics["rms_level"]
        clarity_pct, clarity_label = _compute_clarity_profile(
            snr_db, active_sec, rms_lvl, clip_ratio, MIN_ENROLL_SPEECH_SECONDS
        )

        if rms_lvl < MIN_RMS_LEVEL or active_sec < MIN_ENROLL_SPEECH_SECONDS:
            return {
                "status": "retry",
                "baseline_recorded": False,
                "candidate_name": candidate_name or participant_id,
                "active_speech_seconds": active_sec,
                "snr_db": snr_db,
                "rms_level": rms_lvl,
                "clipping_ratio": clip_ratio,
                "clarity_score_pct": clarity_pct,
                "clarity_label": "Too Quiet" if rms_lvl < MIN_RMS_LEVEL else clarity_label,
                "sample_rate_hz": TARGET_SAMPLE_RATE,
                "estimated_pitch_hz": metrics["estimated_pitch_hz"],
                "spectral_centroid_hz": metrics["spectral_centroid_hz"],
                "message": "Voice sample too short or quiet. Please read the full sentence clearly into your microphone.",
            }

        if clip_ratio >= MAX_CLIPPING_RATIO:
            return {
                "status": "retry",
                "baseline_recorded": False,
                "candidate_name": candidate_name or participant_id,
                "active_speech_seconds": active_sec,
                "snr_db": snr_db,
                "rms_level": rms_lvl,
                "clipping_ratio": clip_ratio,
                "clarity_score_pct": clarity_pct,
                "clarity_label": clarity_label,
                "sample_rate_hz": TARGET_SAMPLE_RATE,
                "estimated_pitch_hz": metrics["estimated_pitch_hz"],
                "spectral_centroid_hz": metrics["spectral_centroid_hz"],
                "message": "Microphone audio is heavily clipped/distorted. Please lower mic input level slightly and retry.",
            }

        if snr_db < MIN_SNR_DB_ENROLL:
            return {
                "status": "retry",
                "baseline_recorded": False,
                "candidate_name": candidate_name or participant_id,
                "active_speech_seconds": active_sec,
                "snr_db": snr_db,
                "rms_level": rms_lvl,
                "clipping_ratio": clip_ratio,
                "clarity_score_pct": clarity_pct,
                "clarity_label": "Background Noise High",
                "sample_rate_hz": TARGET_SAMPLE_RATE,
                "estimated_pitch_hz": metrics["estimated_pitch_hz"],
                "spectral_centroid_hz": metrics["spectral_centroid_hz"],
                "message": "Background noise is too high to record a reliable voice baseline. Please move to a quieter spot and retry.",
            }

        embedding = speaker_encoder.embed_active_speech(metrics["active_waveform"])
        if embedding is None:
            return {
                "status": "error",
                "baseline_recorded": False,
                "candidate_name": candidate_name or participant_id,
                "message": "Speaker verification encoder is currently unavailable.",
            }

        with self._lock:
            self._sessions[(session_id, participant_id)] = {
                "baseline_embedding": embedding,
                "candidate_name": candidate_name or participant_id,
                "baseline_pitch_hz": metrics["estimated_pitch_hz"],
                "baseline_centroid_hz": metrics["spectral_centroid_hz"],
                "baseline_snr_db": snr_db,
                "enrolled_at_ms": time.time() * 1000.0,
                "recent_similarities": deque(maxlen=4),
                "mismatch_streak": 0,
                "poor_audio_streak": 0,
                "last_mismatch_alert_ms": None,
                "last_inconclusive_alert_ms": None,
                "condition_active": False,
            }

        return {
            "status": "enrolled",
            "baseline_recorded": True,
            "candidate_name": candidate_name or participant_id,
            "active_speech_seconds": active_sec,
            "snr_db": snr_db,
            "rms_level": rms_lvl,
            "clipping_ratio": clip_ratio,
            "clarity_score_pct": clarity_pct,
            "clarity_label": clarity_label,
            "sample_rate_hz": TARGET_SAMPLE_RATE,
            "estimated_pitch_hz": metrics["estimated_pitch_hz"],
            "spectral_centroid_hz": metrics["spectral_centroid_hz"],
            "embedding_dim": int(embedding.shape[0]),
            "model_name": "Resemblyzer GE2E",
            "message": "Voice Baseline Successfully Recorded",
        }

    def verify_segment(
        self,
        session_id: str,
        participant_id: str,
        pcm_f32_base64: Optional[str] = None,
        pcm_i16_base64: Optional[str] = None,
        sample_rate: int = TARGET_SAMPLE_RATE,
        alert_cooldown_ms: float = DEFAULT_ALERT_COOLDOWN_MS,
    ) -> Dict[str, Any]:
        """Compare a live speech segment against session baseline with quality & multi-segment guards."""
        if not self.is_initialized:
            self.initialize()

        with self._lock:
            session_state = self._sessions.get((session_id, participant_id))
            if not session_state or session_state.get("baseline_embedding") is None:
                return {
                    "status": "no_baseline",
                    "verified": None,
                    "voice_match_detected": None,
                    "match_label": "No Baseline",
                    "similarity_score": None,
                    "similarity_pct": None,
                    "should_alert": False,
                    "alert_type": None,
                    "alert_cleared": False,
                    "alert_message": None,
                    "message": "No voice baseline recorded for this session.",
                }
            baseline_emb = session_state["baseline_embedding"]
            candidate_name = session_state.get("candidate_name") or participant_id
            baseline_pitch_hz = session_state.get("baseline_pitch_hz")
            baseline_centroid_hz = session_state.get("baseline_centroid_hz")

        try:
            wav_16k = decode_audio_payload(
                pcm_f32_base64=pcm_f32_base64,
                pcm_i16_base64=pcm_i16_base64,
                sample_rate=sample_rate,
            )
        except Exception:
            return {
                "status": "inconclusive",
                "verified": None,
                "voice_match_detected": None,
                "match_label": "Audio Unclear",
                "similarity_score": None,
                "similarity_pct": None,
                "candidate_name": candidate_name,
                "baseline_pitch_hz": baseline_pitch_hz,
                "should_alert": False,
                "alert_type": None,
                "alert_cleared": False,
                "alert_message": None,
                "message": "Voice Verification: Unable to verify the current audio.",
            }

        metrics = extract_speech_segments_and_quality(wav_16k, TARGET_SAMPLE_RATE)
        active_sec = metrics["active_speech_seconds"]
        snr_db = metrics["snr_db"]
        clip_ratio = metrics["clipping_ratio"]
        rms_lvl = metrics["rms_level"]
        clarity_pct, _ = _compute_clarity_profile(
            snr_db, active_sec, rms_lvl, clip_ratio, MIN_VERIFY_SPEECH_SECONDS
        )
        now_ms = time.time() * 1000.0

        # 1. True silence / quiet room -> ignore calmly (never warn on silence)
        if rms_lvl < MIN_RMS_LEVEL or (rms_lvl < 0.020 and active_sec < MIN_VERIFY_SPEECH_SECONDS):
            return {
                "status": "silence",
                "verified": None,
                "voice_match_detected": None,
                "match_label": "Listening",
                "similarity_score": None,
                "similarity_pct": None,
                "candidate_name": candidate_name,
                "active_speech_seconds": active_sec,
                "snr_db": snr_db,
                "clarity_score_pct": clarity_pct,
                "baseline_pitch_hz": baseline_pitch_hz,
                "should_alert": False,
                "alert_type": None,
                "alert_cleared": False,
                "alert_message": None,
                "message": "No active speech detected in segment.",
            }

        # 2. Poor audio quality gate (heavy noise, clipping, unintelligible non-silence) -> report inconclusive
        if snr_db < MIN_SNR_DB_VERIFY or clip_ratio >= MAX_CLIPPING_RATIO or active_sec < MIN_VERIFY_SPEECH_SECONDS:
            with self._lock:
                st = self._sessions[(session_id, participant_id)]
                st["poor_audio_streak"] += 1
                st["mismatch_streak"] = max(0, st["mismatch_streak"] - 1)
                cooldown_ok = (
                    st["last_inconclusive_alert_ms"] is None
                    or (now_ms - st["last_inconclusive_alert_ms"]) >= alert_cooldown_ms
                )
                should_alert = st["poor_audio_streak"] >= POOR_AUDIO_REQUIRED_SEGMENTS and cooldown_ok
                if should_alert:
                    st["last_inconclusive_alert_ms"] = now_ms

            return {
                "status": "inconclusive",
                "verified": None,
                "voice_match_detected": None,
                "match_label": "Audio Unclear",
                "similarity_score": None,
                "similarity_pct": None,
                "candidate_name": candidate_name,
                "active_speech_seconds": active_sec,
                "snr_db": snr_db,
                "clarity_score_pct": clarity_pct,
                "estimated_pitch_hz": metrics["estimated_pitch_hz"],
                "baseline_pitch_hz": baseline_pitch_hz,
                "spectral_centroid_hz": metrics["spectral_centroid_hz"],
                "should_alert": should_alert,
                "alert_type": "inconclusive" if should_alert else None,
                "alert_cleared": False,
                "alert_message": "Voice Verification: Unable to verify the current audio." if should_alert else None,
                "message": "Voice Verification: Unable to verify the current audio.",
            }

        seg_emb = speaker_encoder.embed_active_speech(metrics["active_waveform"])
        if seg_emb is None:
            return {
                "status": "inconclusive",
                "verified": None,
                "voice_match_detected": None,
                "match_label": "Audio Unclear",
                "similarity_score": None,
                "similarity_pct": None,
                "candidate_name": candidate_name,
                "active_speech_seconds": active_sec,
                "snr_db": snr_db,
                "clarity_score_pct": clarity_pct,
                "baseline_pitch_hz": baseline_pitch_hz,
                "should_alert": False,
                "alert_type": None,
                "alert_cleared": False,
                "alert_message": None,
                "message": "Voice Verification: Unable to verify the current audio.",
            }

        similarity = float(np.dot(seg_emb, baseline_emb))
        similarity = max(-1.0, min(1.0, similarity))
        similarity_pct = int(round(max(0.0, min(100.0, similarity * 100.0))))

        cur_pitch_hz = metrics["estimated_pitch_hz"]
        cur_centroid_hz = metrics["spectral_centroid_hz"]
        pitch_shift_ratio = 0.0
        if baseline_pitch_hz and cur_pitch_hz and baseline_pitch_hz > 0:
            pitch_shift_ratio = abs(cur_pitch_hz - baseline_pitch_hz) / float(baseline_pitch_hz)
        centroid_shift_ratio = 0.0
        if baseline_centroid_hz and cur_centroid_hz and baseline_centroid_hz > 0:
            centroid_shift_ratio = abs(cur_centroid_hz - baseline_centroid_hz) / float(baseline_centroid_hz)
        strong_vocal_shift = (
            pitch_shift_ratio >= PITCH_SHIFT_MISMATCH_RATIO
            or centroid_shift_ratio >= CENTROID_SHIFT_MISMATCH_RATIO
        )

        with self._lock:
            st = self._sessions[(session_id, participant_id)]
            st["poor_audio_streak"] = 0
            st["recent_similarities"].append(similarity)
            recent_tail = list(st["recent_similarities"])[-MISMATCH_REQUIRED_SEGMENTS:]
            recent_tail_mean = float(np.mean(recent_tail))

            alert_cleared = False
            should_alert = False
            alert_type = None
            alert_message = None

            if similarity >= SIMILARITY_MATCH_THRESHOLD and not (
                pitch_shift_ratio >= 0.42 and centroid_shift_ratio >= 0.35
            ):
                if st["condition_active"]:
                    alert_cleared = True
                st["mismatch_streak"] = 0
                st["condition_active"] = False
                verdict = "verified"
                verified_bool: Optional[bool] = True
                voice_match_detected: Optional[bool] = True
                match_label = "Voice Matched"
                msg = f"Voice Match Confirmed ({similarity_pct}% similarity with {candidate_name}'s baseline)."
            elif similarity < SIMILARITY_MISMATCH_THRESHOLD or strong_vocal_shift:
                st["mismatch_streak"] += 1
                verdict = "mismatch_candidate"
                verified_bool = False
                voice_match_detected = False
                match_label = "Possible Other Voice"
                msg = f"Speaker voice divergence observed ({similarity_pct}% similarity)."
                if st["mismatch_streak"] >= MISMATCH_REQUIRED_SEGMENTS and (
                    recent_tail_mean < SIMILARITY_MATCH_THRESHOLD or strong_vocal_shift
                ):
                    st["condition_active"] = True
                    verdict = "mismatch"
                    match_label = "Other Voice Detected"
                    msg = "Voice Alert: The detected speaker voice does not match the initial voice baseline."
                    mismatch_cooldown_ok = (
                        st["last_mismatch_alert_ms"] is None
                        or (now_ms - st["last_mismatch_alert_ms"]) >= alert_cooldown_ms
                    )
                    if mismatch_cooldown_ok:
                        should_alert = True
                        alert_type = "speaker_mismatch"
                        alert_message = msg
                        st["last_mismatch_alert_ms"] = now_ms
            else:
                # Ambiguous / borderline natural vocal inflection or slight background noise: decay streak calmly
                st["mismatch_streak"] = max(0, st["mismatch_streak"] - 1)
                verdict = "inconclusive"
                verified_bool = None
                voice_match_detected = None
                match_label = "Uncertain Match"
                msg = "Natural voice variation or borderline acoustic similarity."

        return {
            "status": verdict,
            "verified": verified_bool,
            "voice_match_detected": voice_match_detected,
            "match_label": match_label,
            "similarity_score": round(similarity, 4),
            "similarity_pct": similarity_pct,
            "candidate_name": candidate_name,
            "active_speech_seconds": active_sec,
            "snr_db": snr_db,
            "clarity_score_pct": clarity_pct,
            "estimated_pitch_hz": metrics["estimated_pitch_hz"],
            "baseline_pitch_hz": baseline_pitch_hz,
            "spectral_centroid_hz": metrics["spectral_centroid_hz"],
            "should_alert": should_alert,
            "alert_type": alert_type,
            "alert_cleared": alert_cleared,
            "alert_message": alert_message,
            "message": msg,
        }


voice_verification_service = VoiceVerificationService()
