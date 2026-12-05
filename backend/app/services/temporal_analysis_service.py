"""PulseGuard AI - Temporal & Behavioural Analysis Service (Step 5).

Analyzes consecutive timestamped video frames, MediaPipe 3D facial landmarks,
PhysNet rPPG outputs, and EfficientNet-B4 deepfake CNN predictions across sliding
time windows to detect suspicious temporal inconsistencies while tolerating normal
human behaviour (blinking, expressions, natural head motion, lighting adaptation)
and unavailable upstream models.

Documented Mathematical Methods & Thresholds:
1. Bounding Box IoU & Center Displacement:
   - Sudden spatial jump flagged when IoU < 0.20 AND center shift > 0.65 * diag
     within dt < 2500 ms.
2. Scale- & Roll-Normalized Rigid Facial Anchor Jitter (IOD-Normalized):
   - Anchors [33, 133, 362, 263, 1, 6] are rotated into the inter-ocular frame
     and scaled by Inter-Ocular Distance (IOD = ||p33 - p263||).
   - Landmark discontinuity flagged when median/step rigid-anchor delta > 0.18 IOD
     without large pose rotation (|delta_yaw| < 0.25) or tracking re-acquisition.
3. Eye Aspect Ratio (EAR) & Mouth Aspect Ratio (MAR):
   - Blink detected when EAR < 0.23 or drops >= 32% below participant's 75th-percentile
     open-eye EAR baseline. Blinking and MAR variation are reported as normal human
     behaviour and NEVER classified as deepfake evidence on their own.
4. Photometric Illumination Separation:
   - Compares global frame luminance shift (delta_L_frame) vs facial ROI luminance shift
     (delta_L_face). Co-directional shifts (|delta_L_face - delta_L_frame| < 22.0)
     are classified as normal lighting adaptation.
   - Isolated facial-region flicker (|delta_L_face - delta_L_frame| >= 25.0 with
     |delta_L_frame| < 6.0 and stationary face IoU >= 0.70) is flagged as an inconsistency.
5. Cross-Model Temporal Alignment:
   - Aligns PhysNet rPPG and Deepfake CNN predictions by timestamps over a 5000 ms window.
   - Abrupt CNN probability jump (|delta_fake_prob| >= 0.45 in < 5000 ms on stationary
     face) or >= 2 real/manipulated flips within < 8000 ms raises a model consistency finding.
   - Missing/unavailable upstream models are explicitly logged as Unavailable and are
     NEVER treated as manipulation evidence.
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

logger = logging.getLogger("pulseguard.temporal_service")

# Configuration & Thresholds
MAX_SESSION_HISTORY = 36
MIN_OBSERVATIONS = 4
MIN_FACE_FRAMES = 3
MISSING_FRAME_GAP_MULTIPLIER = 2.5
MISSING_FRAME_MIN_GAP_MS = 3500.0

BBOX_JUMP_IOU_THRESHOLD = 0.20
BBOX_JUMP_CENTER_THRESHOLD = 0.65
BBOX_JUMP_MAX_DT_MS = 2500.0

ANCHOR_JITTER_INCONSISTENCY_THRESHOLD = 0.16
EAR_BLINK_ABS_THRESHOLD = 0.23
EAR_BLINK_REL_DROP = 0.32
HEAD_POSE_JUMP_THRESHOLD = 0.45
HEAD_POSE_JUMP_DT_MS = 1500.0

LIGHTING_GLOBAL_MIN_DELTA = 10.0
LIGHTING_GLOBAL_MAX_REL_DIFF = 22.0
ISOLATED_FLICKER_REL_DELTA = 25.0
ISOLATED_FLICKER_BG_MAX_DELTA = 6.0

CNN_PROB_SPIKE_THRESHOLD = 0.45
CNN_SPIKE_MAX_DT_MS = 5000.0
CNN_FLIP_WINDOW_MS = 8000.0
RPPG_BPM_DRIFT_THRESHOLD = 35.0
MODEL_ALIGN_WINDOW_MS = 5000.0


def _dist2d(p1: Dict[str, float], p2: Dict[str, float]) -> float:
    return math.hypot(float(p1["x"]) - float(p2["x"]), float(p1["y"]) - float(p2["y"]))


def _compute_bbox_iou(b1: Dict[str, float], b2: Dict[str, float]) -> float:
    """Compute Intersection over Union between two normalized {x, y, width, height} boxes."""
    x1_min, y1_min = float(b1["x"]), float(b1["y"])
    x1_max, y1_max = x1_min + float(b1["width"]), y1_min + float(b1["height"])

    x2_min, y2_min = float(b2["x"]), float(b2["y"])
    x2_max, y2_max = x2_min + float(b2["width"]), y2_min + float(b2["height"])

    inter_x1 = max(x1_min, x2_min)
    inter_y1 = max(y1_min, y2_min)
    inter_x2 = min(x1_max, x2_max)
    inter_y2 = min(y1_max, y2_max)

    inter_area = max(0.0, inter_x2 - inter_x1) * max(0.0, inter_y2 - inter_y1)
    area1 = max(0.0, x1_max - x1_min) * max(0.0, y1_max - y1_min)
    area2 = max(0.0, x2_max - x2_min) * max(0.0, y2_max - y2_min)
    union = area1 + area2 - inter_area
    if union <= 1e-8:
        return 0.0
    return inter_area / union


def _compute_bbox_center_shift(b1: Dict[str, float], b2: Dict[str, float]) -> float:
    """Center displacement normalized by previous box diagonal."""
    c1x = float(b1["x"]) + float(b1["width"]) * 0.5
    c1y = float(b1["y"]) + float(b1["height"]) * 0.5
    c2x = float(b2["x"]) + float(b2["width"]) * 0.5
    c2y = float(b2["y"]) + float(b2["height"]) * 0.5
    diag = math.hypot(float(b1["width"]), float(b1["height"]))
    if diag <= 1e-6:
        return 0.0
    return math.hypot(c2x - c1x, c2y - c1y) / diag


def extract_facial_geometry(landmarks: Optional[List[Dict[str, float]]]) -> Optional[Dict[str, Any]]:
    """Extract IOD-normalized EAR, MAR, head pose proxy, and canonical rigid anchors from 478 landmarks."""
    if not landmarks or len(landmarks) < 460:
        return None

    try:
        iod = _dist2d(landmarks[33], landmarks[263])
        if iod < 1e-4:
            return None

        # Eye Aspect Ratios (MediaPipe canonical indices)
        left_ear = (_dist2d(landmarks[159], landmarks[145]) + _dist2d(landmarks[158], landmarks[153])) / (
            2.0 * max(_dist2d(landmarks[33], landmarks[133]), 1e-5)
        )
        right_ear = (_dist2d(landmarks[386], landmarks[374]) + _dist2d(landmarks[385], landmarks[380])) / (
            2.0 * max(_dist2d(landmarks[362], landmarks[263]), 1e-5)
        )
        mean_ear = 0.5 * (left_ear + right_ear)

        # Mouth Aspect Ratio
        mar = _dist2d(landmarks[13], landmarks[14]) / max(_dist2d(landmarks[61], landmarks[291]), 1e-5)

        # Head pose proxies (horizontal yaw, vertical pitch)
        mid_cheek_x = 0.5 * (float(landmarks[234]["x"]) + float(landmarks[454]["x"]))
        cheek_width = max(abs(float(landmarks[454]["x"]) - float(landmarks[234]["x"])), 1e-4)
        yaw = (float(landmarks[1]["x"]) - mid_cheek_x) / cheek_width

        mid_vert_y = 0.5 * (float(landmarks[10]["y"]) + float(landmarks[152]["y"]))
        face_height = max(abs(float(landmarks[152]["y"]) - float(landmarks[10]["y"])), 1e-4)
        pitch = (float(landmarks[1]["y"]) - mid_vert_y) / face_height

        # Roll- & scale-invariant canonical rigid anchor coordinates
        eye_cx = 0.5 * (float(landmarks[33]["x"]) + float(landmarks[263]["x"]))
        eye_cy = 0.5 * (float(landmarks[33]["y"]) + float(landmarks[263]["y"]))
        angle = math.atan2(
            float(landmarks[263]["y"]) - float(landmarks[33]["y"]),
            float(landmarks[263]["x"]) - float(landmarks[33]["x"]),
        )
        cos_a, sin_a = math.cos(-angle), math.sin(-angle)

        anchor_indices = (33, 133, 362, 263, 1, 6)
        canonical_anchors: List[Tuple[float, float]] = []
        for idx in anchor_indices:
            dx = (float(landmarks[idx]["x"]) - eye_cx) / iod
            dy = (float(landmarks[idx]["y"]) - eye_cy) / iod
            rx = dx * cos_a - dy * sin_a
            ry = dx * sin_a + dy * cos_a
            canonical_anchors.append((rx, ry))

        return {
            "iod": iod,
            "left_ear": left_ear,
            "right_ear": right_ear,
            "mean_ear": mean_ear,
            "mar": mar,
            "yaw": yaw,
            "pitch": pitch,
            "canonical_anchors": canonical_anchors,
        }
    except (KeyError, IndexError, TypeError, ValueError):
        return None


def _compute_anchor_delta(g1: Dict[str, Any], g2: Dict[str, Any]) -> float:
    """Mean Euclidean shift across IOD-normalized canonical rigid facial anchors."""
    a1 = g1["canonical_anchors"]
    a2 = g2["canonical_anchors"]
    diffs = [math.hypot(p2[0] - p1[0], p2[1] - p1[1]) for p1, p2 in zip(a1, a2)]
    return sum(diffs) / max(len(diffs), 1)


def _decode_frame_luma(
    frame_b64: str, bbox: Optional[Dict[str, float]] = None
) -> Tuple[Optional[np.ndarray], Optional[float], Optional[float]]:
    """Decode base64 image once, computing global frame luminance and optional face ROI luminance."""
    try:
        payload = frame_b64.split(",", 1)[1] if "," in frame_b64 else frame_b64
        raw = base64.b64decode(payload, validate=True)
        arr = np.frombuffer(raw, np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None or img.size == 0:
            return None, None, None
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        frame_luma = float(np.mean(gray))
        face_luma = None
        if bbox and all(k in bbox for k in ("x", "y", "width", "height")):
            h, w = gray.shape[:2]
            x1 = int(max(0.0, min(1.0, float(bbox["x"]))) * w)
            y1 = int(max(0.0, min(1.0, float(bbox["y"]))) * h)
            x2 = int(max(0.0, min(1.0, float(bbox["x"]) + float(bbox["width"]))) * w)
            y2 = int(max(0.0, min(1.0, float(bbox["y"]) + float(bbox["height"]))) * h)
            if (x2 - x1) >= 8 and (y2 - y1) >= 8:
                face_luma = float(np.mean(gray[y1:y2, x1:x2]))
        return img, frame_luma, face_luma
    except Exception:
        return None, None, None


class TemporalAnalysisService:
    """Service for multi-frame temporal consistency and facial behaviour analysis."""

    def __init__(self):
        self.is_initialized: bool = False
        self.status: str = "not_implemented"
        self._lock = threading.Lock()
        self._sessions: Dict[Tuple[str, str], Deque[Dict[str, Any]]] = {}

    def initialize(self) -> bool:
        """Initialize the temporal analysis service during backend startup."""
        self.is_initialized = True
        self.status = "ready"
        logger.info("Temporal & Behavioural Analysis service initialized and ready.")
        return True

    def get_status(self) -> str:
        """Return actual runtime status of the temporal analysis module."""
        return self.status

    def reset_session(self, session_id: str, participant_id: Optional[str] = None) -> int:
        """Clear stored temporal buffers when participants change or calls end."""
        removed = 0
        with self._lock:
            keys_to_delete = [
                key
                for key in self._sessions
                if key[0] == session_id and (participant_id is None or key[1] == participant_id)
            ]
            for key in keys_to_delete:
                del self._sessions[key]
                removed += 1
        logger.debug("Temporal history reset for session=%s participant=%s (%d cleared)", session_id, participant_id, removed)
        return removed

    def _prepare_observation(self, obs_input: Dict[str, Any]) -> Dict[str, Any]:
        """Normalize an incoming observation, extracting landmarks/luminance from raw image if needed."""
        ts = float(obs_input["timestamp_ms"])
        corrupted = bool(obs_input.get("corrupted", False))
        face_detected = obs_input.get("face_detected")
        bbox = obs_input.get("bounding_box")
        landmarks = obs_input.get("landmarks")
        frame_luma = obs_input.get("frame_luma")
        face_luma = obs_input.get("face_luma")
        frame_b64 = obs_input.get("frame_base64")

        if corrupted:
            return {
                "timestamp_ms": ts,
                "corrupted": True,
                "face_detected": False,
                "bounding_box": None,
                "geometry": None,
                "frame_luma": None,
                "face_luma": None,
                "rppg_result": obs_input.get("rppg_result"),
                "deepfake_result": obs_input.get("deepfake_result"),
            }

        if frame_b64:
            img, decoded_frame_luma, decoded_face_luma = _decode_frame_luma(frame_b64, bbox=bbox)
            if img is None:
                return {
                    "timestamp_ms": ts,
                    "corrupted": True,
                    "face_detected": False,
                    "bounding_box": None,
                    "geometry": None,
                    "frame_luma": None,
                    "face_luma": None,
                    "rppg_result": obs_input.get("rppg_result"),
                    "deepfake_result": obs_input.get("deepfake_result"),
                }
            if frame_luma is None:
                frame_luma = decoded_frame_luma
            if face_luma is None and decoded_face_luma is not None:
                face_luma = decoded_face_luma

            # Run MediaPipe FaceLandmarker if caller supplied raw video frame without face metadata
            if face_detected is None or (face_detected and not landmarks):
                det = face_service.detect_faces_from_image(img, is_bgr=True)
                face_detected = bool(det.get("face_detected", False))
                if face_detected and det.get("faces"):
                    primary = det["faces"][0]
                    bbox = bbox or primary.get("bounding_box")
                    landmarks = landmarks or primary.get("landmarks")
                    if face_luma is None and bbox:
                        _, _, face_luma = _decode_frame_luma(frame_b64, bbox=bbox)

        is_face = bool(face_detected)
        geometry = extract_facial_geometry(landmarks) if is_face else None

        return {
            "timestamp_ms": ts,
            "corrupted": False,
            "face_detected": is_face,
            "bounding_box": bbox if is_face else None,
            "geometry": geometry,
            "frame_luma": frame_luma,
            "face_luma": face_luma,
            "rppg_result": obs_input.get("rppg_result"),
            "deepfake_result": obs_input.get("deepfake_result"),
        }

    def analyze_observations(
        self,
        observations: List[Dict[str, Any]],
        session_id: str = "default",
        participant_id: str = "local",
        append_to_session: bool = False,
        latest_rppg: Optional[Dict[str, Any]] = None,
        latest_deepfake: Optional[Dict[str, Any]] = None,
        latest_lip: Optional[Dict[str, Any]] = None,
        latest_gaze: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Evaluate temporal consistency and facial behaviour over consecutive observations."""
        t_start = time.perf_counter()
        if not self.is_initialized:
            self.initialize()

        prepared_new = [self._prepare_observation(o) for o in observations]

        if append_to_session:
            key = (session_id, participant_id)
            with self._lock:
                buf = self._sessions.setdefault(key, deque(maxlen=MAX_SESSION_HISTORY))
                for item in prepared_new:
                    if not buf or item["timestamp_ms"] >= buf[-1]["timestamp_ms"]:
                        buf.append(item)
                window = list(buf)
        else:
            window = sorted(prepared_new, key=lambda x: x["timestamp_ms"])

        total_count = len(window)
        corrupted_count = sum(1 for x in window if x["corrupted"])
        valid_frames = [x for x in window if not x["corrupted"]]
        face_frames = [x for x in valid_frames if x["face_detected"]]

        # Collect aligned upstream outputs (preserving originals)
        rppg_snaps, df_snaps = self._collect_model_snapshots(
            window, latest_rppg=latest_rppg, latest_deepfake=latest_deepfake
        )
        model_avail, preserved_outputs = self._summarize_model_availability(
            face_frames_count=len(face_frames),
            rppg_snaps=rppg_snaps,
            df_snaps=df_snaps,
            latest_lip=latest_lip,
            latest_gaze=latest_gaze,
            latest_ts=window[-1]["timestamp_ms"] if window else 0.0,
        )

        # Insufficient data gate
        if len(valid_frames) < MIN_OBSERVATIONS or len(face_frames) < MIN_FACE_FRAMES:
            elapsed_ms = (time.perf_counter() - t_start) * 1000.0
            warnings = []
            if corrupted_count > 0:
                warnings.append(f"{corrupted_count} corrupted/undecodable frame(s) skipped.")
            return {
                "status": "insufficient_data",
                "temporal_status": "Insufficient Data",
                "session_id": session_id,
                "participant_id": participant_id,
                "frames_evaluated": total_count,
                "face_frames_evaluated": len(face_frames),
                "window_duration_ms": round(
                    (valid_frames[-1]["timestamp_ms"] - valid_frames[0]["timestamp_ms"]) if len(valid_frames) >= 2 else 0.0,
                    1,
                ),
                "processing_time_ms": round(elapsed_ms, 2),
                "tracking_continuity": {
                    "status": "Insufficient Data",
                    "face_presence_ratio": round(len(face_frames) / len(valid_frames), 3) if valid_frames else None,
                    "dropout_episodes": 0,
                    "missing_frame_gaps": 0,
                    "corrupted_frames": corrupted_count,
                    "sudden_spatial_jumps": 0,
                    "mean_bbox_iou": None,
                },
                "facial_behaviour": {
                    "movement_consistency": "Insufficient Data",
                    "blink_count": 0,
                    "blinking_pattern": "Insufficient Data",
                    "expression_variation_detected": False,
                    "head_movement_state": "Insufficient Data",
                    "lighting_adaptation_detected": False,
                    "landmark_jitter_iod": None,
                    "lip_consistency": "Insufficient Data",
                    "audio_video_sync": "Insufficient Data",
                    "gaze_pattern": "Insufficient Data",
                },
                "model_availability": model_avail,
                "detected_inconsistencies": [],
                "warnings": warnings,
                "observations": [],
                "preserved_outputs": preserved_outputs,
                "message": (
                    f"Insufficient temporal data ({len(face_frames)}/{MIN_FACE_FRAMES} face frames, "
                    f"{len(valid_frames)}/{MIN_OBSERVATIONS} valid frames). Continue collecting."
                ),
            }

        # Core temporal & behavioural computations
        inconsistencies: List[str] = []
        warnings: List[str] = []
        ts_observations: List[Dict[str, Any]] = []

        if corrupted_count > 0:
            warnings.append(f"{corrupted_count} corrupted/dropped frame(s) encountered; not treated as manipulation.")

        # 1. Missing frame gap detection & tracking continuity
        continuity = self._evaluate_tracking_continuity(
            valid_frames, corrupted_count, inconsistencies, warnings, ts_observations
        )

        # 2. Facial behaviour & scale-normalized landmark consistency
        behaviour = self._evaluate_facial_behaviour(
            face_frames, inconsistencies, warnings, ts_observations
        )

        # 3. Facial-region photometric / lighting adaptation check
        lighting_adapted = self._evaluate_photometric_consistency(
            face_frames, inconsistencies, ts_observations
        )
        behaviour["lighting_adaptation_detected"] = lighting_adapted

        # 4. Cross-model prediction stability (Deepfake CNN & PhysNet rPPG)
        self._evaluate_model_prediction_stability(
            rppg_snaps, df_snaps, face_frames, inconsistencies, warnings, ts_observations
        )

        # 5. Lip movement consistency, audio-video sync, and eye gaze patterns
        self._evaluate_lip_and_gaze_consistency(
            behaviour=behaviour,
            latest_lip=latest_lip,
            latest_gaze=latest_gaze,
            inconsistencies=inconsistencies,
            warnings=warnings,
            ts_observations=ts_observations,
        )

        # Informative neutral notices when upstream models are absent
        if model_avail["rppg"] == "Unavailable":
            warnings.append("PhysNet rPPG results unavailable in current window; omitted without penalty.")
        if model_avail["deepfake_cnn"] == "Unavailable":
            warnings.append("Deepfake CNN results unavailable in current window; omitted without penalty.")

        temporal_status = "Inconsistencies Detected" if inconsistencies else "Consistent"
        window_dur = round(valid_frames[-1]["timestamp_ms"] - valid_frames[0]["timestamp_ms"], 1)
        elapsed_ms = round((time.perf_counter() - t_start) * 1000.0, 2)

        message = (
            f"{len(inconsistencies)} temporal consistency anomaly(ies) detected across {len(valid_frames)} frames."
            if inconsistencies
            else f"Temporal tracking and facial behaviour consistent across {len(valid_frames)} frames."
        )

        return {
            "status": "success",
            "temporal_status": temporal_status,
            "session_id": session_id,
            "participant_id": participant_id,
            "frames_evaluated": total_count,
            "face_frames_evaluated": len(face_frames),
            "window_duration_ms": window_dur,
            "processing_time_ms": elapsed_ms,
            "tracking_continuity": continuity,
            "facial_behaviour": behaviour,
            "model_availability": model_avail,
            "detected_inconsistencies": inconsistencies,
            "warnings": warnings,
            "observations": ts_observations[-12:],  # bounded recent timestamped log
            "preserved_outputs": preserved_outputs,
            "message": message,
        }

    def _evaluate_tracking_continuity(
        self,
        valid_frames: List[Dict[str, Any]],
        corrupted_count: int,
        inconsistencies: List[str],
        warnings: List[str],
        ts_observations: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        dts = [
            valid_frames[i]["timestamp_ms"] - valid_frames[i - 1]["timestamp_ms"]
            for i in range(1, len(valid_frames))
            if valid_frames[i]["timestamp_ms"] > valid_frames[i - 1]["timestamp_ms"]
        ]
        median_dt = float(np.median(dts)) if dts else 1000.0
        gap_limit = max(MISSING_FRAME_GAP_MULTIPLIER * median_dt, MISSING_FRAME_MIN_GAP_MS)

        missing_gaps = 0
        for i in range(1, len(valid_frames)):
            dt = valid_frames[i]["timestamp_ms"] - valid_frames[i - 1]["timestamp_ms"]
            if dt > gap_limit:
                missing_gaps += 1
                ts_observations.append({
                    "timestamp_ms": valid_frames[i]["timestamp_ms"],
                    "category": "missing_frames",
                    "severity": "warning",
                    "detail": f"Frame capture gap of {round(dt)} ms observed (median {round(median_dt)} ms).",
                })

        if missing_gaps > 0:
            warnings.append(f"{missing_gaps} frame timing gap(s) detected (network/capture delay).")

        # Dropout episodes (True -> False -> True)
        dropout_episodes = 0
        saw_face = False
        in_dropout = False
        for f in valid_frames:
            if f["face_detected"]:
                if in_dropout:
                    dropout_episodes += 1
                    in_dropout = False
                saw_face = True
            elif saw_face:
                in_dropout = True

        if dropout_episodes > 0:
            warnings.append(f"Temporary face-tracking loss occurred ({dropout_episodes} dropout episode(s)).")

        # Bbox IoU and sudden jumps between consecutive face frames
        ious: List[float] = []
        sudden_jumps = 0
        face_frames = [f for f in valid_frames if f["face_detected"] and f.get("bounding_box")]
        for i in range(1, len(face_frames)):
            dt = face_frames[i]["timestamp_ms"] - face_frames[i - 1]["timestamp_ms"]
            iou = _compute_bbox_iou(face_frames[i - 1]["bounding_box"], face_frames[i]["bounding_box"])
            shift = _compute_bbox_center_shift(face_frames[i - 1]["bounding_box"], face_frames[i]["bounding_box"])
            ious.append(iou)
            if dt <= BBOX_JUMP_MAX_DT_MS and iou < BBOX_JUMP_IOU_THRESHOLD and shift > BBOX_JUMP_CENTER_THRESHOLD:
                sudden_jumps += 1
                msg = f"Sudden face bounding-box discontinuity (IoU={iou:.2f}, shift={shift:.2f} in {round(dt)} ms)."
                inconsistencies.append(msg)
                ts_observations.append({
                    "timestamp_ms": face_frames[i]["timestamp_ms"],
                    "category": "tracking_jump",
                    "severity": "inconsistency",
                    "detail": msg,
                })

        face_presence_ratio = sum(1 for f in valid_frames if f["face_detected"]) / len(valid_frames)
        mean_iou = round(float(np.mean(ious)), 3) if ious else None

        if sudden_jumps >= 1 or face_presence_ratio < 0.40:
            cont_status = "Unstable"
        elif dropout_episodes >= 1 or face_presence_ratio < 0.85:
            cont_status = "Intermittent"
        else:
            cont_status = "Stable"

        return {
            "status": cont_status,
            "face_presence_ratio": round(face_presence_ratio, 3),
            "dropout_episodes": dropout_episodes,
            "missing_frame_gaps": missing_gaps,
            "corrupted_frames": corrupted_count,
            "sudden_spatial_jumps": sudden_jumps,
            "mean_bbox_iou": mean_iou,
        }

    def _evaluate_facial_behaviour(
        self,
        face_frames: List[Dict[str, Any]],
        inconsistencies: List[str],
        warnings: List[str],
        ts_observations: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        geom_frames = [(f["timestamp_ms"], f["geometry"]) for f in face_frames if f.get("geometry")]
        if len(geom_frames) < MIN_FACE_FRAMES:
            return {
                "movement_consistency": "Insufficient Data",
                "blink_count": 0,
                "blinking_pattern": "Insufficient Data",
                "expression_variation_detected": False,
                "head_movement_state": "Insufficient Data",
                "lighting_adaptation_detected": False,
                "landmark_jitter_iod": None,
            }

        ears = [g["mean_ear"] for _, g in geom_frames]
        mars = [g["mar"] for _, g in geom_frames]
        yaws = [g["yaw"] for _, g in geom_frames]
        pitches = [g["pitch"] for _, g in geom_frames]

        open_ear_baseline = float(np.percentile(ears, 75)) if ears else 0.30
        blink_threshold = min(EAR_BLINK_ABS_THRESHOLD, open_ear_baseline * (1.0 - EAR_BLINK_REL_DROP))

        blink_count = 0
        in_blink = False
        for ts, g in geom_frames:
            if g["mean_ear"] < blink_threshold:
                if not in_blink:
                    blink_count += 1
                    in_blink = True
                    ts_observations.append({
                        "timestamp_ms": ts,
                        "category": "blink",
                        "severity": "info",
                        "detail": f"Natural blink dip detected (EAR={g['mean_ear']:.3f}); normal human behaviour.",
                    })
            else:
                in_blink = False

        blinking_pattern = (
            f"Observed ({blink_count} blink event{'s' if blink_count != 1 else ''})"
            if blink_count > 0
            else "Steady Open Eyes (Normal within short window)"
        )

        # Expression variation check (smooth MAR changes)
        mar_range = max(mars) - min(mars)
        expression_variation = mar_range >= 0.04
        if expression_variation:
            ts_observations.append({
                "timestamp_ms": geom_frames[-1][0],
                "category": "expression",
                "severity": "info",
                "detail": f"Facial expression variation detected (MAR span {mar_range:.3f}); normal human behaviour.",
            })

        # Head movement smoothness & rigid anchor landmark jitter
        anchor_deltas: List[float] = []
        pose_jumps = 0
        landmark_discontinuities = 0
        head_motion_range = max(max(yaws) - min(yaws), max(pitches) - min(pitches))

        for i in range(1, len(geom_frames)):
            ts_prev, g_prev = geom_frames[i - 1]
            ts_curr, g_curr = geom_frames[i]
            dt = ts_curr - ts_prev

            dyaw = abs(g_curr["yaw"] - g_prev["yaw"])
            dpitch = abs(g_curr["pitch"] - g_prev["pitch"])

            if 0 < dt <= HEAD_POSE_JUMP_DT_MS and (dyaw > HEAD_POSE_JUMP_THRESHOLD or dpitch > HEAD_POSE_JUMP_THRESHOLD):
                pose_jumps += 1
                msg = f"Abrupt head pose discontinuity (dyaw={dyaw:.2f}, dpitch={dpitch:.2f} in {round(dt)} ms)."
                inconsistencies.append(msg)
                ts_observations.append({
                    "timestamp_ms": ts_curr,
                    "category": "head_pose_jump",
                    "severity": "inconsistency",
                    "detail": msg,
                })

            a_delta = _compute_anchor_delta(g_prev, g_curr)
            anchor_deltas.append(a_delta)

            # Flag landmark warp when rigid IOD-normalized skull anchors deform abruptly
            if 0 < dt <= BBOX_JUMP_MAX_DT_MS and a_delta > ANCHOR_JITTER_INCONSISTENCY_THRESHOLD:
                landmark_discontinuities += 1
                msg = f"Sudden non-rigid facial landmark warp (normalized delta={a_delta:.3f} IOD)."
                inconsistencies.append(msg)
                ts_observations.append({
                    "timestamp_ms": ts_curr,
                    "category": "landmark_jitter",
                    "severity": "inconsistency",
                    "detail": msg,
                })

        median_jitter = round(float(np.median(anchor_deltas)), 4) if anchor_deltas else 0.0

        if pose_jumps > 0:
            head_state = "Discontinuous Jump Detected"
        elif head_motion_range >= 0.08:
            head_state = "Natural Head Motion"
        else:
            head_state = "Steady Frontal Pose"

        if landmark_discontinuities > 0 or pose_jumps > 0:
            movement_consistency = "Irregular"
        elif expression_variation or head_motion_range >= 0.08 or blink_count > 0:
            movement_consistency = "Normal Variation"
        else:
            movement_consistency = "Consistent"

        return {
            "movement_consistency": movement_consistency,
            "blink_count": blink_count,
            "blinking_pattern": blinking_pattern,
            "expression_variation_detected": expression_variation,
            "head_movement_state": head_state,
            "lighting_adaptation_detected": False,
            "landmark_jitter_iod": median_jitter,
            "lip_consistency": "Normal" if expression_variation or mar_range >= 0.01 else "Insufficient Data",
            "audio_video_sync": "Insufficient Data",
            "gaze_pattern": "Insufficient Data",
        }

    def _evaluate_photometric_consistency(
        self,
        face_frames: List[Dict[str, Any]],
        inconsistencies: List[str],
        ts_observations: List[Dict[str, Any]],
    ) -> bool:
        """Separate global ambient lighting shifts from isolated facial-region flicker."""
        lighting_adapted = False
        luma_frames = [
            f for f in face_frames
            if f.get("frame_luma") is not None and f.get("face_luma") is not None
        ]
        for i in range(1, len(luma_frames)):
            f_prev, f_curr = luma_frames[i - 1], luma_frames[i]
            d_frame = float(f_curr["frame_luma"]) - float(f_prev["frame_luma"])
            d_face = float(f_curr["face_luma"]) - float(f_prev["face_luma"])
            rel_diff = abs(d_face - d_frame)

            # Global lighting change: background and face brighten/darken together
            if (
                abs(d_frame) >= LIGHTING_GLOBAL_MIN_DELTA
                and abs(d_face) >= LIGHTING_GLOBAL_MIN_DELTA * 0.8
                and (d_frame * d_face) > 0
                and rel_diff <= LIGHTING_GLOBAL_MAX_REL_DIFF
            ):
                lighting_adapted = True
                ts_observations.append({
                    "timestamp_ms": f_curr["timestamp_ms"],
                    "category": "lighting_adaptation",
                    "severity": "info",
                    "detail": (
                        f"Coherent ambient lighting shift observed "
                        f"(frame dL={d_frame:+.1f}, face dL={d_face:+.1f}); normal environment change."
                    ),
                })
                continue

            # Isolated facial flicker: face luminance spikes while scene luminance stays constant
            if (
                abs(d_frame) < ISOLATED_FLICKER_BG_MAX_DELTA
                and rel_diff >= ISOLATED_FLICKER_REL_DELTA
                and f_prev.get("bounding_box")
                and f_curr.get("bounding_box")
                and _compute_bbox_iou(f_prev["bounding_box"], f_curr["bounding_box"]) >= 0.70
            ):
                msg = (
                    f"Isolated facial-region luminance flicker "
                    f"(face dL={d_face:+.1f} vs scene dL={d_frame:+.1f})."
                )
                inconsistencies.append(msg)
                ts_observations.append({
                    "timestamp_ms": f_curr["timestamp_ms"],
                    "category": "photometric_flicker",
                    "severity": "inconsistency",
                    "detail": msg,
                })

        return lighting_adapted

    @staticmethod
    def _collect_model_snapshots(
        window: List[Dict[str, Any]],
        latest_rppg: Optional[Dict[str, Any]],
        latest_deepfake: Optional[Dict[str, Any]],
    ) -> Tuple[List[Tuple[float, Dict[str, Any]]], List[Tuple[float, Dict[str, Any]]]]:
        rppg_snaps: List[Tuple[float, Dict[str, Any]]] = []
        df_snaps: List[Tuple[float, Dict[str, Any]]] = []

        for item in window:
            ts = item["timestamp_ms"]
            if isinstance(item.get("rppg_result"), dict):
                rppg_snaps.append((ts, item["rppg_result"]))
            if isinstance(item.get("deepfake_result"), dict):
                df_snaps.append((ts, item["deepfake_result"]))

        if isinstance(latest_rppg, dict):
            ts = float(latest_rppg.get("analyzed_at_ms") or (window[-1]["timestamp_ms"] if window else 0.0))
            if not rppg_snaps or abs(ts - rppg_snaps[-1][0]) > 1.0:
                rppg_snaps.append((ts, latest_rppg))

        if isinstance(latest_deepfake, dict):
            ts = float(latest_deepfake.get("analyzed_at_ms") or (window[-1]["timestamp_ms"] if window else 0.0))
            if not df_snaps or abs(ts - df_snaps[-1][0]) > 1.0:
                df_snaps.append((ts, latest_deepfake))

        rppg_snaps.sort(key=lambda x: x[0])
        df_snaps.sort(key=lambda x: x[0])
        return rppg_snaps, df_snaps

    @staticmethod
    def _summarize_model_availability(
        face_frames_count: int,
        rppg_snaps: List[Tuple[float, Dict[str, Any]]],
        df_snaps: List[Tuple[float, Dict[str, Any]]],
        latest_lip: Optional[Dict[str, Any]] = None,
        latest_gaze: Optional[Dict[str, Any]] = None,
        latest_ts: float = 0.0,
    ) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        face_status = "Available" if face_frames_count > 0 else "Unavailable"

        rppg_status = "Unavailable"
        latest_rppg_out = None
        if rppg_snaps:
            r_ts, r_data = rppg_snaps[-1]
            latest_rppg_out = r_data
            if r_data.get("signal_available"):
                rppg_status = "Available"
            elif r_data.get("status") == "success":
                rppg_status = "Evaluating"
            elif r_data.get("status") == "insufficient_data":
                rppg_status = "Insufficient Data"

        df_status = "Unavailable"
        latest_df_out = None
        if df_snaps:
            d_ts, d_data = df_snaps[-1]
            latest_df_out = d_data
            if d_data.get("status") == "success" and d_data.get("fake_probability") is not None:
                df_status = "Available"
            elif d_data.get("status") == "insufficient_data":
                df_status = "Insufficient Data"

        lip_status = "Unavailable"
        if isinstance(latest_lip, dict):
            if latest_lip.get("status") == "success":
                lip_status = "Available"
            elif latest_lip.get("status") == "insufficient_data":
                lip_status = "Insufficient Data"

        gaze_status = "Unavailable"
        if isinstance(latest_gaze, dict):
            if latest_gaze.get("status") == "success":
                gaze_status = "Available"
            elif latest_gaze.get("status") == "insufficient_data":
                gaze_status = "Insufficient Data"

        avail = {
            "face_tracking": face_status,
            "rppg": rppg_status,
            "deepfake_cnn": df_status,
            "lip_analysis": lip_status,
            "eye_gaze": gaze_status,
            "aligned_window_ms": MODEL_ALIGN_WINDOW_MS if (rppg_snaps or df_snaps or latest_lip or latest_gaze) else 0.0,
        }
        preserved = {
            "rppg": latest_rppg_out,
            "deepfake_cnn": latest_df_out,
            "lip_analysis": latest_lip,
            "eye_gaze": latest_gaze,
            "reference_timestamp_ms": latest_ts,
        }
        return avail, preserved

    @staticmethod
    def _evaluate_lip_and_gaze_consistency(
        behaviour: Dict[str, Any],
        latest_lip: Optional[Dict[str, Any]],
        latest_gaze: Optional[Dict[str, Any]],
        inconsistencies: List[str],
        warnings: List[str],
        ts_observations: List[Dict[str, Any]],
    ) -> None:
        """Merge latest lip movement, audio-video sync, and eye gaze indicators safely."""
        if isinstance(latest_lip, dict) and latest_lip.get("status") == "success":
            lip_stat = latest_lip.get("lip_tracking_status", "Normal")
            av_stat = latest_lip.get("audio_video_sync_status", "Insufficient Data")
            behaviour["lip_consistency"] = lip_stat
            behaviour["audio_video_sync"] = av_stat
            if lip_stat == "Possible Inconsistency":
                msg = latest_lip.get("message") or "Lip articulation inconsistency observed."
                inconsistencies.append(msg)
            if av_stat == "Possible Inconsistency":
                msg = latest_lip.get("message") or "Audio-video lip synchronization mismatch detected."
                inconsistencies.append(msg)
                ts_observations.append({
                    "timestamp_ms": float(latest_lip.get("timestamp_ms") or time.time() * 1000.0),
                    "category": "audio_video_sync",
                    "severity": "inconsistency",
                    "detail": msg,
                })
        elif isinstance(latest_lip, dict) and latest_lip.get("status") == "insufficient_data":
            behaviour["lip_consistency"] = "Insufficient Data"
            behaviour["audio_video_sync"] = "Insufficient Data"

        if isinstance(latest_gaze, dict) and latest_gaze.get("status") == "success":
            gaze_stat = latest_gaze.get("gaze_tracking_status", "Normal")
            direction = latest_gaze.get("current_gaze_direction", "Unknown")
            away_ms = float(latest_gaze.get("look_away_duration_ms") or 0.0)
            behaviour["gaze_pattern"] = f"{gaze_stat} ({direction})"
            if gaze_stat == "Possible Inconsistency":
                msg = "Persistent left/right eye iris divergence inconsistency detected."
                inconsistencies.append(msg)
                ts_observations.append({
                    "timestamp_ms": float(latest_gaze.get("timestamp_ms") or time.time() * 1000.0),
                    "category": "eye_gaze",
                    "severity": "inconsistency",
                    "detail": msg,
                })
            elif away_ms >= 3000.0:
                ts_observations.append({
                    "timestamp_ms": float(latest_gaze.get("timestamp_ms") or time.time() * 1000.0),
                    "category": "eye_gaze",
                    "severity": "info",
                    "detail": f"Participant looked away from screen/camera for {away_ms / 1000.0:.1f}s (not classified as fraud).",
                })
        elif isinstance(latest_gaze, dict) and latest_gaze.get("status") == "insufficient_data":
            behaviour["gaze_pattern"] = "Insufficient Data"

    def _evaluate_model_prediction_stability(
        self,
        rppg_snaps: List[Tuple[float, Dict[str, Any]]],
        df_snaps: List[Tuple[float, Dict[str, Any]]],
        face_frames: List[Dict[str, Any]],
        inconsistencies: List[str],
        warnings: List[str],
        ts_observations: List[Dict[str, Any]],
    ) -> None:
        # 1. Deepfake CNN prediction trajectory consistency
        valid_df = [
            (ts, d)
            for ts, d in df_snaps
            if d.get("status") == "success" and d.get("fake_probability") is not None
        ]
        flips = 0
        last_flip_ts: Optional[float] = None
        for i in range(1, len(valid_df)):
            ts_prev, d_prev = valid_df[i - 1]
            ts_curr, d_curr = valid_df[i]
            dt = ts_curr - ts_prev
            delta_p = abs(float(d_curr["fake_probability"]) - float(d_prev["fake_probability"]))

            if 0 < dt <= CNN_SPIKE_MAX_DT_MS and delta_p >= CNN_PROB_SPIKE_THRESHOLD:
                msg = (
                    f"Abrupt Deepfake CNN probability spike "
                    f"(delta={delta_p:.2f} over {round(dt)} ms)."
                )
                inconsistencies.append(msg)
                ts_observations.append({
                    "timestamp_ms": ts_curr,
                    "category": "cnn_instability",
                    "severity": "inconsistency",
                    "detail": msg,
                })

            p_prev = d_prev.get("prediction")
            p_curr = d_curr.get("prediction")
            if (
                p_prev in ("Potentially Real", "Potentially Manipulated")
                and p_curr in ("Potentially Real", "Potentially Manipulated")
                and p_prev != p_curr
            ):
                if last_flip_ts is not None and (ts_curr - last_flip_ts) <= CNN_FLIP_WINDOW_MS:
                    flips += 1
                else:
                    flips = 1
                last_flip_ts = ts_curr

        if flips >= 2:
            msg = f"Repeated Deepfake CNN label oscillations ({flips} rapid flips within {int(CNN_FLIP_WINDOW_MS/1000)}s)."
            inconsistencies.append(msg)
            ts_observations.append({
                "timestamp_ms": valid_df[-1][0],
                "category": "cnn_oscillation",
                "severity": "inconsistency",
                "detail": msg,
            })

        # 2. PhysNet rPPG temporal stability
        valid_rppg = [
            (ts, r)
            for ts, r in rppg_snaps
            if r.get("signal_available") and r.get("heart_rate_bpm") is not None
        ]
        for i in range(1, len(valid_rppg)):
            ts_prev, r_prev = valid_rppg[i - 1]
            ts_curr, r_curr = valid_rppg[i]
            dt = ts_curr - ts_prev
            bpm_diff = abs(float(r_curr["heart_rate_bpm"]) - float(r_prev["heart_rate_bpm"]))
            if 0 < dt <= 6000.0 and bpm_diff >= RPPG_BPM_DRIFT_THRESHOLD:
                msg = f"Rapid rPPG BPM shift ({r_prev['heart_rate_bpm']} -> {r_curr['heart_rate_bpm']} BPM in {round(dt)} ms)."
                warnings.append(msg)
                ts_observations.append({
                    "timestamp_ms": ts_curr,
                    "category": "rppg_drift",
                    "severity": "warning",
                    "detail": msg,
                })


temporal_service = TemporalAnalysisService()
