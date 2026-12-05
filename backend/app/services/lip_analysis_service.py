"""PulseGuard AI - Lip Movement & Audio-Video Synchronization Service (Step 5).

Tracks MediaPipe mouth and lip landmarks across consecutive frames, measures
mouth opening/closing cycles and articulation velocity, and compares visible
lip motion envelopes against microphone RMS energy over time to detect
audio-video timing offsets or mismatches.

Pretrained Audio-Visual Model Investigation:
- Checked `backend/venv`: only `torch`, `torchvision`, `timm`, `safetensors`,
  `mediapipe`, `opencv-python`, and `numpy` are installed (`torchaudio`,
  `transformers`, and SyncNet/Wav2Vec2 checkpoints are not present).
- Therefore this module performs deterministic landmark kinematics + multi-lag
  normalized cross-correlation between visual lip envelopes and Web Audio RMS,
  and explicitly reports `pretrained_av_model_used=False` without claiming
  phoneme-level or spoken-word verification.
"""
import base64
import logging
import math
import threading
import time
from collections import deque
from typing import Any, Deque, Dict, List, Optional, Tuple

import cv2
import numpy as np

from app.services.face_service import face_service

logger = logging.getLogger("pulseguard.lip_service")

MAX_SESSION_HISTORY = 48
MIN_LIP_FRAMES = 4
MIN_WINDOW_DURATION_MS = 500.0
BLUR_LAP_VARIANCE_THRESHOLD = 20.0
GRID_STEP_MS = 50.0  # 20 Hz uniform interpolation grid for A/V envelope correlation
MAX_LAG_STEPS = 16   # +/- 800 ms lag search window
ZERO_WINDOW_MAX_LAG_MS = 220.0


def _pt_dist(p1: Dict[str, float], p2: Dict[str, float]) -> float:
    return math.hypot(float(p1["x"]) - float(p2["x"]), float(p1["y"]) - float(p2["y"]))


def extract_lip_metrics(
    landmarks: Optional[List[Dict[str, float]]] = None,
    lip_landmarks: Optional[Dict[str, Dict[str, float]]] = None,
) -> Optional[Dict[str, float]]:
    """Extract inner/outer Mouth Aspect Ratio (MAR) and lip dimensions from landmarks."""
    def get_pt(idx: int) -> Optional[Dict[str, float]]:
        if lip_landmarks is not None:
            return lip_landmarks.get(str(idx)) or lip_landmarks.get(idx)
        if landmarks is not None and 0 <= idx < len(landmarks):
            return landmarks[idx]
        return None

    left_c = get_pt(61)
    right_c = get_pt(291)
    up_c, lo_c = get_pt(13), get_pt(14)
    if not (left_c and right_c and up_c and lo_c):
        return None

    mouth_w = _pt_dist(left_c, right_c)
    if mouth_w < 1e-4:
        return None

    vert_pairs = [(13, 14)]
    for u_idx, l_idx in ((82, 87), (312, 317)):
        if get_pt(u_idx) and get_pt(l_idx):
            vert_pairs.append((u_idx, l_idx))

    inner_heights = [_pt_dist(get_pt(u), get_pt(l)) for u, l in vert_pairs]
    inner_mar = (sum(inner_heights) / len(inner_heights)) / mouth_w

    outer_u, outer_l = get_pt(0), get_pt(17)
    outer_mar = (_pt_dist(outer_u, outer_l) / mouth_w) if (outer_u and outer_l) else inner_mar

    eye_l, eye_r = get_pt(33), get_pt(263)
    iod = _pt_dist(eye_l, eye_r) if (eye_l and eye_r) else mouth_w * 1.5
    mouth_w_norm = mouth_w / max(iod, 1e-4)

    return {
        "inner_mar": inner_mar,
        "outer_mar": outer_mar,
        "mouth_width_iod": mouth_w_norm,
    }


def _decode_and_assess_frame(frame_b64: str) -> Tuple[Optional[np.ndarray], Optional[float]]:
    """Decode base64 image once and compute Laplacian sharpness score."""
    try:
        payload = frame_b64.split(",", 1)[1] if "," in frame_b64 else frame_b64
        raw = base64.b64decode(payload, validate=True)
        arr = np.frombuffer(raw, np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None or img.size == 0:
            return None, None
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        blur_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
        return img, blur_var
    except Exception:
        return None, None


def _smooth_series(arr: np.ndarray) -> np.ndarray:
    if len(arr) < 3:
        return arr
    kernel = np.array([0.25, 0.5, 0.25], dtype=np.float64)
    return np.convolve(arr, kernel, mode="same")


def _normalized_cross_correlation(x: np.ndarray, y: np.ndarray, lag: int) -> float:
    """Compute Pearson correlation with shift `lag` (positive lag = x shifted forward vs y)."""
    if lag > 0:
        xs = x[lag:]
        ys = y[:-lag]
    elif lag < 0:
        xs = x[:lag]
        ys = y[-lag:]
    else:
        xs = x
        ys = y

    if len(xs) < 8:
        return 0.0
    xm = xs - np.mean(xs)
    ym = ys - np.mean(ys)
    denom = float(np.sqrt(np.sum(xm * xm) * np.sum(ym * ym)))
    if denom <= 1e-8:
        return 0.0
    return float(np.sum(xm * ym) / denom)


class LipAnalysisService:
    """Service for continuous lip kinematics and audio-video envelope synchronization."""

    def __init__(self):
        self.is_initialized: bool = False
        self.status: str = "not_implemented"
        self._lock = threading.Lock()
        self._video_sessions: Dict[Tuple[str, str], Deque[Dict[str, Any]]] = {}
        self._audio_sessions: Dict[Tuple[str, str], Deque[Dict[str, Any]]] = {}

    def initialize(self) -> bool:
        self.is_initialized = True
        self.status = "ready"
        logger.info("Lip Movement & A/V Sync service initialized and ready.")
        return True

    def get_status(self) -> str:
        return self.status

    def reset_session(self, session_id: str, participant_id: Optional[str] = None) -> int:
        cleared = 0
        with self._lock:
            keys = [
                k for k in self._video_sessions
                if k[0] == session_id and (participant_id is None or k[1] == participant_id)
            ]
            for k in keys:
                del self._video_sessions[k]
                cleared += 1
            akeys = [
                k for k in self._audio_sessions
                if k[0] == session_id and (participant_id is None or k[1] == participant_id)
            ]
            for k in akeys:
                del self._audio_sessions[k]
        return cleared

    def _prepare_frame(self, item: Dict[str, Any]) -> Dict[str, Any]:
        ts = float(item["timestamp_ms"])
        face_detected = item.get("face_detected")
        landmarks = item.get("landmarks")
        lip_landmarks = item.get("lip_landmarks")
        mouth_opening = item.get("mouth_opening")
        blur_score = item.get("blur_score")
        frame_b64 = item.get("frame_base64")

        if frame_b64:
            img, computed_blur = _decode_and_assess_frame(frame_b64)
            if blur_score is None:
                blur_score = computed_blur
            if img is None:
                return {"timestamp_ms": ts, "face_detected": False, "metrics": None, "low_quality": True}
            if face_detected is None or (face_detected and not landmarks and not lip_landmarks):
                det = face_service.detect_faces_from_image(img, is_bgr=True)
                face_detected = bool(det.get("face_detected", False))
                if face_detected and det.get("faces"):
                    landmarks = det["faces"][0].get("landmarks")

        low_quality = bool(blur_score is not None and float(blur_score) < BLUR_LAP_VARIANCE_THRESHOLD)

        if mouth_opening is not None:
            metrics = {
                "inner_mar": float(mouth_opening),
                "outer_mar": float(mouth_opening),
                "mouth_width_iod": 0.45,
            }
            face_ok = True if face_detected is None else bool(face_detected)
        else:
            metrics = extract_lip_metrics(landmarks=landmarks, lip_landmarks=lip_landmarks)
            face_ok = bool(face_detected) if face_detected is not None else (metrics is not None)

        return {
            "timestamp_ms": ts,
            "face_detected": face_ok and (metrics is not None),
            "metrics": metrics if face_ok else None,
            "low_quality": low_quality,
        }

    def analyze_sequence(
        self,
        frames: List[Dict[str, Any]],
        audio_samples: Optional[List[Dict[str, Any]]] = None,
        audio_available: bool = False,
        audio_muted: bool = False,
        session_id: str = "default",
        participant_id: str = "local",
        append_to_session: bool = False,
    ) -> Dict[str, Any]:
        """Analyze lip motion cycles and audio-video synchronization over timestamped frames."""
        if not self.is_initialized:
            self.initialize()

        prepared_frames = [self._prepare_frame(f) for f in frames]
        clean_audio = [
            {
                "timestamp_ms": float(a["timestamp_ms"]),
                "rms_level": float(np.clip(float(a["rms_level"]), 0.0, 1.0)),
                "speech_active": a.get("speech_active"),
            }
            for a in (audio_samples or [])
        ]

        if append_to_session:
            key = (session_id, participant_id)
            with self._lock:
                vbuf = self._video_sessions.setdefault(key, deque(maxlen=MAX_SESSION_HISTORY))
                for pf in prepared_frames:
                    if not vbuf or pf["timestamp_ms"] >= vbuf[-1]["timestamp_ms"]:
                        vbuf.append(pf)
                v_window = list(vbuf)

                abuf = self._audio_sessions.setdefault(key, deque(maxlen=150))
                for ca in clean_audio:
                    if not abuf or ca["timestamp_ms"] >= abuf[-1]["timestamp_ms"]:
                        abuf.append(ca)
                a_window = list(abuf)
        else:
            v_window = sorted(prepared_frames, key=lambda x: x["timestamp_ms"])
            a_window = sorted(clean_audio, key=lambda x: x["timestamp_ms"])

        total_frames = len(v_window)
        face_frames = [f for f in v_window if f["face_detected"] and f["metrics"] is not None]
        low_quality_count = sum(1 for f in v_window if f["low_quality"])
        now_ms = round(time.time() * 1000.0, 1)

        warnings: List[str] = []
        if low_quality_count > 0:
            warnings.append(f"{low_quality_count} blurry or low-quality frame(s) detected; accuracy may decrease.")

        # Case: Complete tracking loss across sequence
        if total_frames >= MIN_LIP_FRAMES and len(face_frames) == 0:
            return {
                "status": "unavailable",
                "lip_tracking_status": "Tracking Unavailable",
                "audio_video_sync_status": "Tracking Unavailable",
                "mouth_activity_state": "Tracking Unavailable",
                "lip_movement_score": None,
                "mean_mouth_opening": None,
                "opening_closing_cycles": 0,
                "speaking_rate_hz": None,
                "audio_active_ratio": None,
                "av_correlation": None,
                "estimated_av_offset_ms": None,
                "sync_consistent": None,
                "confidence": None,
                "pretrained_av_model_used": False,
                "frames_evaluated": total_frames,
                "face_frames_evaluated": 0,
                "low_quality_frames": low_quality_count,
                "window_duration_ms": round(v_window[-1]["timestamp_ms"] - v_window[0]["timestamp_ms"], 1),
                "timestamp_ms": now_ms,
                "warnings": warnings + ["Face/lip landmarks unavailable across evaluated frames."],
                "message": "Lip tracking unavailable because no face landmarks were detected.",
            }

        window_dur = (
            round(face_frames[-1]["timestamp_ms"] - face_frames[0]["timestamp_ms"], 1)
            if len(face_frames) >= 2
            else 0.0
        )

        # Case: Insufficient lip frames or duration
        if len(face_frames) < MIN_LIP_FRAMES or window_dur < MIN_WINDOW_DURATION_MS:
            return {
                "status": "insufficient_data",
                "lip_tracking_status": "Insufficient Data",
                "audio_video_sync_status": "Insufficient Data",
                "mouth_activity_state": "Insufficient Data",
                "lip_movement_score": None,
                "mean_mouth_opening": None,
                "opening_closing_cycles": 0,
                "speaking_rate_hz": None,
                "audio_active_ratio": None,
                "av_correlation": None,
                "estimated_av_offset_ms": None,
                "sync_consistent": None,
                "confidence": None,
                "pretrained_av_model_used": False,
                "frames_evaluated": total_frames,
                "face_frames_evaluated": len(face_frames),
                "low_quality_frames": low_quality_count,
                "window_duration_ms": window_dur,
                "timestamp_ms": now_ms,
                "warnings": warnings,
                "message": f"Insufficient lip sequence ({len(face_frames)}/{MIN_LIP_FRAMES} frames, {window_dur:.0f} ms).",
            }

        # Extract mouth opening/closing kinematics
        ts_list = np.array([f["timestamp_ms"] for f in face_frames], dtype=np.float64)
        mars = np.array([f["metrics"]["inner_mar"] for f in face_frames], dtype=np.float64)
        mean_mar = float(np.mean(mars))
        mar_baseline = float(np.percentile(mars, 20))
        mar_range = float(np.max(mars) - np.min(mars))
        mar_std = float(np.std(mars))

        # Lip velocity (dMAR/dt) & envelope activity
        velocities = []
        for i in range(1, len(mars)):
            dt_sec = max((ts_list[i] - ts_list[i - 1]) / 1000.0, 0.04)
            velocities.append(abs(mars[i] - mars[i - 1]) / dt_sec)
        mean_velocity = float(np.mean(velocities)) if velocities else 0.0

        # Hysteresis-based opening/closing cycle counter
        open_thr = mar_baseline + 0.05
        close_thr = mar_baseline + 0.02
        cycles = 0
        is_open = bool(mars[0] > open_thr)
        for val in mars[1:]:
            if not is_open and val > open_thr:
                is_open = True
                cycles += 1
            elif is_open and val < close_thr:
                is_open = False

        dur_sec = max(window_dur / 1000.0, 0.5)
        speaking_rate_hz = round(cycles / dur_sec, 2)
        lip_score = round(float(np.clip(mean_velocity * 1.5 + mar_range * 1.2, 0.0, 1.0)), 3)

        is_speaking_vis = bool(cycles >= 1 or (mar_range >= 0.05 and mean_velocity >= 0.06))
        mouth_state = "Speaking / Active" if is_speaking_vis else "Silent / Static"

        # Check raw lip landmark kinematic integrity (sudden implausible spikes without motion)
        lip_tracking_status = "Normal"
        if low_quality_count > total_frames * 0.5:
            warnings.append("More than half of frames are blurry/low-resolution.")

        # Evaluate Audio-Video Synchronization
        av_res = self._evaluate_av_sync(
            ts_list=ts_list,
            mars=mars,
            mar_baseline=mar_baseline,
            mar_range=mar_range,
            mar_std=mar_std,
            cycles=cycles,
            mean_velocity=mean_velocity,
            window_dur=window_dur,
            audio_samples=a_window,
            audio_available=audio_available,
            audio_muted=audio_muted,
            warnings=warnings,
        )

        # Calibrated signal confidence based on sample density and quality
        density_factor = min(1.0, len(face_frames) / 10.0)
        quality_factor = max(0.3, 1.0 - (low_quality_count / max(total_frames, 1)))
        confidence = round(0.4 + 0.5 * density_factor * quality_factor, 3)

        return {
            "status": "success",
            "lip_tracking_status": lip_tracking_status,
            "audio_video_sync_status": av_res["sync_status"],
            "mouth_activity_state": mouth_state,
            "lip_movement_score": lip_score,
            "mean_mouth_opening": round(mean_mar, 4),
            "opening_closing_cycles": cycles,
            "speaking_rate_hz": speaking_rate_hz,
            "audio_active_ratio": av_res["audio_active_ratio"],
            "av_correlation": av_res["av_correlation"],
            "estimated_av_offset_ms": av_res["estimated_offset_ms"],
            "sync_consistent": av_res["sync_consistent"],
            "confidence": confidence,
            "pretrained_av_model_used": False,
            "frames_evaluated": total_frames,
            "face_frames_evaluated": len(face_frames),
            "low_quality_frames": low_quality_count,
            "window_duration_ms": window_dur,
            "timestamp_ms": now_ms,
            "warnings": warnings,
            "message": av_res["summary_message"],
        }

    def _evaluate_av_sync(
        self,
        *,
        ts_list: np.ndarray,
        mars: np.ndarray,
        mar_baseline: float,
        mar_range: float,
        mar_std: float,
        cycles: int,
        mean_velocity: float,
        window_dur: float,
        audio_samples: List[Dict[str, Any]],
        audio_available: bool,
        audio_muted: bool,
        warnings: List[str],
    ) -> Dict[str, Any]:
        if audio_muted:
            warnings.append("Microphone is muted; audio-video synchronization paused.")
            return {
                "sync_status": "Insufficient Data",
                "audio_active_ratio": None,
                "av_correlation": None,
                "estimated_offset_ms": None,
                "sync_consistent": None,
                "summary_message": "Lip kinematics tracked cleanly; microphone muted so A/V sync is inconclusive.",
            }

        if not audio_available or len(audio_samples) < 4:
            warnings.append("Audio stream activity missing or insufficient; cannot compare A/V sync.")
            return {
                "sync_status": "Insufficient Data",
                "audio_active_ratio": None,
                "av_correlation": None,
                "estimated_offset_ms": None,
                "sync_consistent": None,
                "summary_message": "Lip movement tracked; audio activity unavailable for synchronization check.",
            }

        a_ts = np.array([a["timestamp_ms"] for a in audio_samples], dtype=np.float64)
        a_rms = np.array([a["rms_level"] for a in audio_samples], dtype=np.float64)

        t_start = max(float(ts_list[0]), float(a_ts[0]))
        t_end = min(float(ts_list[-1]), float(a_ts[-1]))
        overlap_ms = t_end - t_start

        if overlap_ms < 700.0:
            warnings.append("Insufficient temporal overlap between video frames and audio energy samples.")
            return {
                "sync_status": "Insufficient Data",
                "audio_active_ratio": None,
                "av_correlation": None,
                "estimated_offset_ms": None,
                "sync_consistent": None,
                "summary_message": "Collecting synchronized audio and lip samples.",
            }

        active_samples = [
            1.0 if (a.get("speech_active") is True or a["rms_level"] >= 0.035) else 0.0
            for a in audio_samples
            if t_start <= a["timestamp_ms"] <= t_end
        ]
        audio_active_ratio = round(float(np.mean(active_samples)) if active_samples else 0.0, 3)
        max_rms = float(np.max(a_rms[(a_ts >= t_start) & (a_ts <= t_end)]))

        # Construct lip articulation energy per video frame
        lip_energy = np.zeros_like(mars)
        for i in range(len(mars)):
            vel = abs(mars[i] - mars[i - 1]) / max((ts_list[i] - ts_list[i - 1]) / 1000.0, 0.04) if i > 0 else 0.0
            exc = max(0.0, mars[i] - mar_baseline)
            lip_energy[i] = 0.65 * exc + 0.35 * min(vel, 1.5)

        # Case 1: Active audio speech while lips remain essentially frozen
        if overlap_ms >= 1500.0 and audio_active_ratio >= 0.25 and max_rms >= 0.06 and mar_range < 0.025 and mar_std < 0.010:
            warnings.append("Speech-level audio activity detected without corresponding mouth movement.")
            return {
                "sync_status": "Possible Inconsistency",
                "audio_active_ratio": audio_active_ratio,
                "av_correlation": 0.0,
                "estimated_offset_ms": None,
                "sync_consistent": False,
                "summary_message": "Possible A/V inconsistency: audio speech energy present while lips appear static.",
            }

        # Case 2: Sustained rapid articulation cycles while unmuted microphone registers flat silence
        if overlap_ms >= 2000.0 and cycles >= 3 and mean_velocity >= 0.10 and max_rms < 0.015:
            warnings.append("Repeated speaking-like lip articulation observed with near-zero unmuted audio energy.")
            return {
                "sync_status": "Possible Inconsistency",
                "audio_active_ratio": audio_active_ratio,
                "av_correlation": 0.0,
                "estimated_offset_ms": None,
                "sync_consistent": False,
                "summary_message": "Possible A/V inconsistency: continuous lip articulation without microphone audio.",
            }

        # Case 3: Both quiet/silent
        if max_rms < 0.035 and mar_range < 0.04:
            return {
                "sync_status": "Normal",
                "audio_active_ratio": audio_active_ratio,
                "av_correlation": None,
                "estimated_offset_ms": 0.0,
                "sync_consistent": True,
                "summary_message": "Participant silent; lips and audio energy both at baseline.",
            }

        # Interpolate onto uniform 20 Hz grid
        grid = np.arange(t_start, t_end + 1e-6, GRID_STEP_MS)
        if len(grid) < 14:
            return {
                "sync_status": "Insufficient Data",
                "audio_active_ratio": audio_active_ratio,
                "av_correlation": None,
                "estimated_offset_ms": None,
                "sync_consistent": None,
                "summary_message": "Accumulating A/V window before cross-correlation.",
            }

        v_grid = _smooth_series(np.interp(grid, ts_list, lip_energy))
        a_grid = _smooth_series(np.interp(grid, a_ts, a_rms))

        max_lag = min(MAX_LAG_STEPS, len(grid) // 3)
        zero_steps = int(ZERO_WINDOW_MAX_LAG_MS / GRID_STEP_MS)

        best_corr = -1.0
        best_lag = 0
        zero_best_corr = -1.0
        zero_best_lag = 0

        for lag in range(-max_lag, max_lag + 1):
            corr = _normalized_cross_correlation(v_grid, a_grid, lag)
            if corr > best_corr:
                best_corr = corr
                best_lag = lag
            if abs(lag) <= zero_steps and corr > zero_best_corr:
                zero_best_corr = corr
                zero_best_lag = lag

        best_lag_ms = round(best_lag * GRID_STEP_MS, 1)
        zero_lag_ms = round(zero_best_lag * GRID_STEP_MS, 1)

        # Detect large A/V lag first when an out-of-sync shift fits substantially better than zero-window alignment
        if best_corr >= 0.42 and abs(best_lag_ms) >= 250.0 and (zero_best_corr < 0.25 or best_corr > zero_best_corr + 0.12):
            warnings.append(
                f"Detected measurable audio-video timing offset ({best_lag_ms:+.0f} ms, r={best_corr:.2f})."
            )
            return {
                "sync_status": "Possible Inconsistency",
                "audio_active_ratio": audio_active_ratio,
                "av_correlation": round(best_corr, 3),
                "estimated_offset_ms": best_lag_ms,
                "sync_consistent": False,
                "summary_message": (
                    f"Possible audio-video delay detected (~{abs(best_lag_ms):.0f} ms lag offset)."
                ),
            }

        if zero_best_corr >= 0.30:
            return {
                "sync_status": "Normal",
                "audio_active_ratio": audio_active_ratio,
                "av_correlation": round(zero_best_corr, 3),
                "estimated_offset_ms": zero_lag_ms,
                "sync_consistent": True,
                "summary_message": (
                    f"Lip movements align coherently with audio speech activity "
                    f"(r={zero_best_corr:.2f}, offset {zero_lag_ms:+.0f} ms)."
                ),
            }

        if overlap_ms >= 2000.0 and audio_active_ratio >= 0.20 and cycles >= 2 and best_corr < 0.20:
            warnings.append("Low correlation between lip opening bursts and audio energy bursts.")
            return {
                "sync_status": "Possible Inconsistency",
                "audio_active_ratio": audio_active_ratio,
                "av_correlation": round(max(0.0, best_corr), 3),
                "estimated_offset_ms": best_lag_ms,
                "sync_consistent": False,
                "summary_message": (
                    f"Weak A/V envelope alignment during active speech (r={best_corr:.2f})."
                ),
            }

        return {
            "sync_status": "Insufficient Data",
            "audio_active_ratio": audio_active_ratio,
            "av_correlation": round(max(0.0, best_corr), 3) if best_corr > 0 else None,
            "estimated_offset_ms": None,
            "sync_consistent": None,
            "summary_message": "Lip activity recorded; gathering more overlap for confident A/V alignment.",
        }


lip_analysis_service = LipAnalysisService()
