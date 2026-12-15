"""PulseGuard AI - Eye Gaze Tracking Service (Step 5).

Estimates approximate eye gaze direction using MediaPipe FaceLandmarker's
478 3D landmarks (specifically iris centers 468 & 473, eye sockets 33/133 &
362/263, eyelids, and head pose anchors).

Scientific & Ethical Boundaries:
- Gaze estimation from 2D monocular webcams is approximate and affected by
  glasses glare, poor lighting, head movement, and eye occlusion.
- Computes duration spent looking away from the expected camera/screen viewing
  area without ever classifying looking away as cheating, fraud, or manipulation.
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

logger = logging.getLogger("pulseguard.gaze_service")

MAX_SESSION_HISTORY = 48
MIN_GAZE_FRAMES = 3
BLINK_EAR_THRESHOLD = 0.145
EXTREME_YAW_THRESHOLD = 0.36
CAMERA_H_THRESHOLD = 0.16
CAMERA_V_THRESHOLD = 0.16
SCREEN_H_THRESHOLD = 0.24
SCREEN_V_UP_THRESHOLD = -0.22
SCREEN_V_DOWN_THRESHOLD = 0.28
BINOCULAR_DIVERGENCE_THRESHOLD = 0.45


def _dist2d(p1: Dict[str, float], p2: Dict[str, float]) -> float:
    return math.hypot(float(p1["x"]) - float(p2["x"]), float(p1["y"]) - float(p2["y"]))


def _project_iris_in_eye(
    outer_l: Dict[str, float],
    outer_r: Dict[str, float],
    upper_lid: Dict[str, float],
    lower_lid: Dict[str, float],
    iris_pt: Dict[str, float],
    upper_aux: Optional[Dict[str, float]] = None,
    lower_aux: Optional[Dict[str, float]] = None,
    iris_ring: Optional[List[Dict[str, float]]] = None,
) -> Optional[Tuple[float, float, float]]:
    """Compute roll-invariant horizontal [-1, 1] and vertical [-1, 1] iris offset + multi-chord EAR."""
    eye_w = _dist2d(outer_l, outer_r)
    if eye_w < 1e-4 or not iris_pt or not upper_lid or not lower_lid:
        return None

    ix = float(iris_pt["x"])
    iy = float(iris_pt["y"])
    if iris_ring and len(iris_ring) >= 3:
        rx_mean = sum(float(p["x"]) for p in iris_ring) / len(iris_ring)
        ry_mean = sum(float(p["y"]) for p in iris_ring) / len(iris_ring)
        ix = 0.65 * ix + 0.35 * rx_mean
        iy = 0.65 * iy + 0.35 * ry_mean

    ux = (float(outer_r["x"]) - float(outer_l["x"])) / eye_w
    uy = (float(outer_r["y"]) - float(outer_l["y"])) / eye_w

    # Horizontal projection ratio [0, 1] along eye axis, mapped to [-1, +1]
    proj_h = (ix - float(outer_l["x"])) * ux + (iy - float(outer_l["y"])) * uy
    h_ratio = float(np.clip(proj_h / eye_w, 0.0, 1.0))
    h_offset = (h_ratio - 0.5) * 2.0

    # Primary pupil chord vertical aperture along perpendicular axis (-uy, ux)
    vx, vy = -uy, ux
    lid_span = abs(
        (float(lower_lid["x"]) - float(upper_lid["x"])) * vx
        + (float(lower_lid["y"]) - float(upper_lid["y"])) * vy
    )
    ear_primary = lid_span / eye_w

    if upper_aux is not None and lower_aux is not None:
        aux_span = abs(
            (float(lower_aux["x"]) - float(upper_aux["x"])) * vx
            + (float(lower_aux["y"]) - float(upper_aux["y"])) * vy
        )
        ear = min(ear_primary, 0.5 * (ear_primary + (aux_span / eye_w)))
    else:
        ear = ear_primary

    if ear < BLINK_EAR_THRESHOLD or lid_span < 1e-4:
        return h_offset, 0.0, ear

    lid_mid_x = 0.5 * (float(upper_lid["x"]) + float(lower_lid["x"]))
    lid_mid_y = 0.5 * (float(upper_lid["y"]) + float(lower_lid["y"]))
    proj_v = (ix - lid_mid_x) * vx + (iy - lid_mid_y) * vy

    # Combine lid-normalized ratio and eye-width-anchored ratio (resists eyelid droop compression on Down gaze)
    v_lid = float(np.clip((proj_v / (lid_span * 0.5)), -1.0, 1.0))
    v_eye_w = float(np.clip((proj_v / (eye_w * 0.21)), -1.0, 1.0))
    v_offset = float(np.clip(0.55 * v_lid + 0.45 * v_eye_w, -1.0, 1.0))
    return h_offset, v_offset, ear


def extract_gaze_sample(
    landmarks: Optional[List[Dict[str, float]]] = None,
    eye_landmarks: Optional[Dict[str, Dict[str, float]]] = None,
) -> Optional[Dict[str, Any]]:
    """Estimate single-frame horizontal/vertical gaze coordinates and occlusion status."""
    def get_pt(idx: int) -> Optional[Dict[str, float]]:
        if eye_landmarks is not None:
            return eye_landmarks.get(str(idx)) or eye_landmarks.get(idx)
        if landmarks is not None and 0 <= idx < len(landmarks):
            return landmarks[idx]
        return None

    # Head pose proxy (horizontal yaw, vertical pitch) used for occlusion gating & VOR damping
    yaw = 0.0
    pitch = 0.0
    nose, lc, rc = get_pt(1), get_pt(234), get_pt(454)
    if nose and lc and rc:
        cheek_w = max(abs(float(rc["x"]) - float(lc["x"])), 1e-4)
        yaw = (float(nose["x"]) - 0.5 * (float(lc["x"]) + float(rc["x"]))) / cheek_w
    fh, ch = get_pt(10), get_pt(152)
    if nose and fh and ch:
        face_h = max(abs(float(ch["y"]) - float(fh["y"])), 1e-4)
        pitch = ((float(nose["y"]) - 0.5 * (float(fh["y"]) + float(ch["y"]))) / face_h) - 0.04

    if abs(yaw) > EXTREME_YAW_THRESHOLD:
        return {"valid": False, "reason": "extreme_head_turn", "yaw": yaw, "pitch": pitch}

    # Right eye (image left): 33 -> 133, lids 159/145 (aux 158/153), iris center 468 + ring 469..472
    r_iris = get_pt(468)
    r_ring = [pt for pt in (get_pt(469), get_pt(470), get_pt(471), get_pt(472)) if pt]
    r_res = None
    if all(get_pt(i) for i in (33, 133, 159, 145)) and r_iris:
        r_res = _project_iris_in_eye(
            get_pt(33), get_pt(133), get_pt(159), get_pt(145), r_iris, get_pt(158), get_pt(153), r_ring
        )

    # Left eye (image right): 362 -> 263, lids 386/374 (aux 385/380), iris center 473 + ring 474..477
    l_iris = get_pt(473)
    l_ring = [pt for pt in (get_pt(474), get_pt(475), get_pt(476), get_pt(477)) if pt]
    l_res = None
    if all(get_pt(i) for i in (362, 263, 386, 374)) and l_iris:
        l_res = _project_iris_in_eye(
            get_pt(362), get_pt(263), get_pt(386), get_pt(374), l_iris, get_pt(385), get_pt(380), l_ring
        )

    if r_res is None and l_res is None:
        return {"valid": False, "reason": "occlusion_or_missing_iris", "yaw": yaw, "pitch": pitch}

    ears = [res[2] for res in (r_res, l_res) if res is not None]
    mean_ear = sum(ears) / len(ears)
    if mean_ear < BLINK_EAR_THRESHOLD:
        return {"valid": False, "reason": "blink_or_closed_eyes", "yaw": yaw, "pitch": pitch, "ear": mean_ear}

    valid_eyes = [res for res in (r_res, l_res) if res is not None and res[2] >= BLINK_EAR_THRESHOLD]
    if not valid_eyes:
        return {"valid": False, "reason": "blink_or_closed_eyes", "yaw": yaw, "pitch": pitch}

    h_raw = sum(e[0] for e in valid_eyes) / len(valid_eyes)
    v_raw = sum(e[1] for e in valid_eyes) / len(valid_eyes)

    binocular_diff = abs(r_res[0] - l_res[0]) if (r_res and l_res) else 0.0

    # Estimate per-sample geometric reliability confidence in [0.2, 0.98]
    ear_score = float(np.clip((mean_ear - BLINK_EAR_THRESHOLD) / 0.14, 0.25, 1.0))
    bino_score = float(np.clip(1.0 - (binocular_diff / 0.55), 0.35, 1.0))
    pose_score = float(np.clip(1.0 - (abs(yaw) / (EXTREME_YAW_THRESHOLD * 1.1)), 0.4, 1.0))
    sample_conf = round(0.4 * ear_score + 0.35 * bino_score + 0.25 * pose_score, 3)

    # Pure eye-in-socket signal is primary; light head damping resists minor natural head movement
    h_combined = float(np.clip(h_raw + 0.18 * yaw, -1.0, 1.0))
    v_combined = float(np.clip(v_raw + 0.15 * pitch, -1.0, 1.0))

    if abs(h_combined) <= CAMERA_H_THRESHOLD and abs(v_combined) <= CAMERA_V_THRESHOLD:
        direction = "Toward Camera"
        on_expected = True
    elif abs(h_combined) <= SCREEN_H_THRESHOLD and SCREEN_V_UP_THRESHOLD <= v_combined <= SCREEN_V_DOWN_THRESHOLD:
        direction = "Toward Screen"
        on_expected = True
    elif abs(h_combined) >= abs(v_combined) * 0.85 and abs(h_combined) > SCREEN_H_THRESHOLD:
        direction = "Left" if h_combined < 0 else "Right"
        on_expected = False
    else:
        direction = "Up" if v_combined < 0 else "Down"
        on_expected = False

    return {
        "valid": True,
        "direction": direction,
        "on_expected_area": on_expected,
        "h_ratio": round(h_combined, 3),
        "v_ratio": round(v_combined, 3),
        "iris_h_ratio": round(h_raw, 4),
        "iris_v_ratio": round(v_raw, 4),
        "binocular_diff": round(binocular_diff, 3),
        "ear": round(mean_ear, 3),
        "yaw": round(yaw, 3),
        "pitch": round(pitch, 3),
        "confidence": sample_conf,
    }


class EyeGazeService:
    """Service for continuous eye & iris gaze direction estimation and look-away duration tracking."""

    def __init__(self):
        self.is_initialized: bool = False
        self.status: str = "not_implemented"
        self._lock = threading.Lock()
        self._sessions: Dict[Tuple[str, str], Deque[Dict[str, Any]]] = {}

    def initialize(self) -> bool:
        self.is_initialized = True
        self.status = "ready"
        logger.info("Eye Gaze Tracking service initialized and ready.")
        return True

    def get_status(self) -> str:
        return self.status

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

    def _prepare_frame(self, item: Dict[str, Any]) -> Dict[str, Any]:
        ts = float(item["timestamp_ms"])
        face_detected = item.get("face_detected")
        landmarks = item.get("landmarks")
        eye_landmarks = item.get("eye_landmarks")
        glasses_hint = bool(item.get("glasses_hint", False))
        frame_b64 = item.get("frame_base64")
        poor_lighting = False

        if frame_b64:
            try:
                payload = frame_b64.split(",", 1)[1] if "," in frame_b64 else frame_b64
                raw = base64.b64decode(payload, validate=True)
                img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
                if img is None or img.size == 0:
                    return {"timestamp_ms": ts, "face_detected": False, "gaze": None, "glasses": glasses_hint, "poor_lighting": False}
                gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
                if float(np.mean(gray)) < 32.0:
                    poor_lighting = True
                if face_detected is None or (face_detected and not landmarks and not eye_landmarks):
                    det = face_service.detect_faces_from_image(img, is_bgr=True)
                    face_detected = bool(det.get("face_detected", False))
                    if face_detected and det.get("faces"):
                        landmarks = det["faces"][0].get("landmarks")
            except Exception:
                return {"timestamp_ms": ts, "face_detected": False, "gaze": None, "glasses": glasses_hint, "poor_lighting": False}

        is_face = bool(face_detected) if face_detected is not None else bool(landmarks or eye_landmarks)
        gaze = extract_gaze_sample(landmarks=landmarks, eye_landmarks=eye_landmarks) if is_face else None

        return {
            "timestamp_ms": ts,
            "face_detected": is_face,
            "gaze": gaze,
            "glasses": glasses_hint,
            "poor_lighting": poor_lighting,
        }

    def analyze_sequence(
        self,
        frames: List[Dict[str, Any]],
        session_id: str = "default",
        participant_id: str = "local",
        append_to_session: bool = False,
    ) -> Dict[str, Any]:
        """Estimate gaze trajectory, transitions, and cumulative look-away duration."""
        if not self.is_initialized:
            self.initialize()

        prepared = [self._prepare_frame(f) for f in frames]

        if append_to_session:
            key = (session_id, participant_id)
            with self._lock:
                buf = self._sessions.setdefault(key, deque(maxlen=MAX_SESSION_HISTORY))
                for pf in prepared:
                    if not buf or pf["timestamp_ms"] >= buf[-1]["timestamp_ms"]:
                        buf.append(pf)
                window = list(buf)
        else:
            window = sorted(prepared, key=lambda x: x["timestamp_ms"])

        total_frames = len(window)
        face_frames = [f for f in window if f["face_detected"]]
        valid_gaze_frames = [f for f in face_frames if f["gaze"] and f["gaze"].get("valid")]
        blink_occ_count = sum(
            1 for f in face_frames
            if f["gaze"] and f["gaze"].get("reason") in ("blink_or_closed_eyes", "occlusion_or_missing_iris")
        )
        extreme_turn_count = sum(
            1 for f in face_frames
            if f["gaze"] and f["gaze"].get("reason") == "extreme_head_turn"
        )
        poor_light_count = sum(1 for f in window if f["poor_lighting"])
        glasses_present = any(f["glasses"] for f in window)
        now_ms = round(time.time() * 1000.0, 1)

        warnings: List[str] = []
        if glasses_present:
            warnings.append("Eyewear indicator reported; reflections may soften iris boundary precision.")
        if poor_light_count > 0:
            warnings.append(f"Low illumination detected in {poor_light_count} frame(s); iris tracking confidence reduced.")
        if extreme_turn_count > 0:
            warnings.append(f"Extreme head rotation occluded eye corner(s) in {extreme_turn_count} frame(s).")

        # Complete tracking unavailability
        if total_frames >= MIN_GAZE_FRAMES and len(face_frames) == 0:
            return {
                "status": "unavailable",
                "gaze_tracking_status": "Tracking Unavailable",
                "current_gaze_direction": "Tracking Unavailable",
                "on_expected_area": None,
                "look_away_duration_ms": 0.0,
                "look_away_percentage": None,
                "total_tracked_duration_ms": 0.0,
                "gaze_changes_count": 0,
                "blink_or_occlusion_frames": 0,
                "extreme_head_turn_frames": 0,
                "horizontal_gaze_ratio": None,
                "vertical_gaze_ratio": None,
                "confidence": None,
                "gaze_timeline": [],
                "frames_evaluated": total_frames,
                "valid_gaze_frames": 0,
                "timestamp_ms": now_ms,
                "warnings": warnings + ["No face or iris landmarks detected across evaluated frames."],
                "message": "Eye gaze tracking unavailable due to missing face/iris landmarks.",
            }

        # Insufficient valid open-eye gaze samples
        if len(valid_gaze_frames) < MIN_GAZE_FRAMES:
            return {
                "status": "insufficient_data",
                "gaze_tracking_status": "Insufficient Data",
                "current_gaze_direction": "Insufficient Data",
                "on_expected_area": None,
                "look_away_duration_ms": 0.0,
                "look_away_percentage": None,
                "total_tracked_duration_ms": 0.0,
                "gaze_changes_count": 0,
                "blink_or_occlusion_frames": blink_occ_count,
                "extreme_head_turn_frames": extreme_turn_count,
                "horizontal_gaze_ratio": None,
                "vertical_gaze_ratio": None,
                "confidence": None,
                "gaze_timeline": [],
                "frames_evaluated": total_frames,
                "valid_gaze_frames": len(valid_gaze_frames),
                "timestamp_ms": now_ms,
                "warnings": warnings,
                "message": f"Insufficient open-eye iris frames ({len(valid_gaze_frames)}/{MIN_GAZE_FRAMES} required).",
            }

        # Compute cumulative look-away time, transitions, and binocular consistency
        look_away_ms = 0.0
        total_tracked_ms = 0.0
        gaze_changes = 0
        divergent_frames = 0
        timeline: List[Dict[str, Any]] = []

        for i, item in enumerate(valid_gaze_frames):
            g = item["gaze"]
            timeline.append({
                "timestamp_ms": item["timestamp_ms"],
                "direction": g["direction"],
                "on_expected_area": g["on_expected_area"],
            })
            if g.get("binocular_diff", 0.0) > BINOCULAR_DIVERGENCE_THRESHOLD:
                divergent_frames += 1

            if i > 0:
                prev_g = valid_gaze_frames[i - 1]["gaze"]
                dt = max(0.0, min(item["timestamp_ms"] - valid_gaze_frames[i - 1]["timestamp_ms"], 3000.0))
                total_tracked_ms += dt
                if not g["on_expected_area"]:
                    look_away_ms += dt
                if g["direction"] != prev_g["direction"]:
                    gaze_changes += 1

        look_away_pct = round((look_away_ms / total_tracked_ms) * 100.0, 1) if total_tracked_ms > 0 else 0.0
        latest = valid_gaze_frames[-1]["gaze"]

        gaze_status = "Normal"
        if divergent_frames >= max(2, len(valid_gaze_frames) // 2):
            gaze_status = "Possible Inconsistency"
            warnings.append("Persistent asymmetric left/right iris divergence detected on frontal pose.")

        # Confidence degrades cleanly with lighting, glasses glare, and occlusions
        conf = 0.82
        if glasses_present:
            conf -= 0.12
        if poor_light_count > 0:
            conf -= 0.15
        if extreme_turn_count > 0:
            conf -= 0.10
        conf = round(max(0.25, min(0.95, conf)), 3)

        msg = (
            f"Gaze currently {latest['direction']}"
            + (f" ({round(look_away_ms / 1000.0, 1)}s away in window)." if look_away_ms > 0 else " within expected viewing area.")
        )

        return {
            "status": "success",
            "gaze_tracking_status": gaze_status,
            "current_gaze_direction": latest["direction"],
            "on_expected_area": latest["on_expected_area"],
            "look_away_duration_ms": round(look_away_ms, 1),
            "look_away_percentage": look_away_pct,
            "total_tracked_duration_ms": round(total_tracked_ms, 1),
            "gaze_changes_count": gaze_changes,
            "blink_or_occlusion_frames": blink_occ_count,
            "extreme_head_turn_frames": extreme_turn_count,
            "horizontal_gaze_ratio": latest["h_ratio"],
            "vertical_gaze_ratio": latest["v_ratio"],
            "confidence": conf,
            "gaze_timeline": timeline[-12:],
            "frames_evaluated": total_frames,
            "valid_gaze_frames": len(valid_gaze_frames),
            "timestamp_ms": now_ms,
            "warnings": warnings,
            "message": msg,
        }


eye_gaze_service = EyeGazeService()
