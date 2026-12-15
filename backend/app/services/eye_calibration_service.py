"""PulseGuard AI - Pre-Interview 9-Point Eye Calibration & Real-Time Gaze Monitor.

Uses cached MediaPipe fast eye & iris landmarks (468..477, eye sockets 33/133 & 362/263,
eyelids 159/145 & 386/374) with actual iris-in-socket tracking rather than face-position
heuristics. Guides sequential 9-point visual screen calibration before the interview begins,
builds an individual calibrated screen envelope, streams compact eye-zoom bounding &
landmark coordinates, and monitors for sustained out-of-screen eye deviations during calls.

Note: Kept strictly separate from the AI Security Bar and Overall Review Risk Engine.
"""
import base64
import logging
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

from app.services.eye_gaze_service import extract_gaze_sample
from app.services.face_service import face_service

logger = logging.getLogger("pulseguard.eye_calibration")

CALIBRATION_DIRECTIONS = (
    "top_left",
    "top_center",
    "top_right",
    "left_center",
    "center",
    "right_center",
    "bottom_left",
    "bottom_center",
    "bottom_right",
)

MIN_CALIBRATION_VALID_FRAMES = 1
MIN_CALIBRATION_CONFIDENCE = 0.40
MIN_MONITOR_CONFIDENCE = 0.50
CONSECUTIVE_AWAY_FRAMES_REQUIRED = 3
EMA_ALPHA = 0.58
DEFAULT_LOOK_AWAY_THRESHOLD_MS = 2000.0
DEFAULT_ALERT_COOLDOWN_MS = 10000.0

RIGHT_EYE_CONTOUR_IDX = (33, 158, 159, 133, 153, 145)
LEFT_EYE_CONTOUR_IDX = (362, 385, 386, 263, 380, 374)

DIRECTION_PHRASE_MAP = {
    "top_left": "looking towards the Top-Left",
    "top_right": "looking towards the Top-Right",
    "bottom_left": "looking towards the Bottom-Left",
    "bottom_right": "looking towards the Bottom-Right",
    "up": "looking towards the Top",
    "down": "looking towards the Bottom",
    "left": "looking towards the Left",
    "right": "looking towards the Right",
    "outside": "looking outside the screen",
}

DIRECTION_LABEL_MAP = {
    "top_left": "Top-Left",
    "top_right": "Top-Right",
    "bottom_left": "Bottom-Left",
    "bottom_right": "Bottom-Right",
    "up": "Top",
    "down": "Bottom",
    "left": "Left",
    "right": "Right",
    "outside": "Outside Screen",
}

STEP_HINT_MAP = {
    "top_left": "Look directly at the blinking dot in the top-left corner.",
    "top_center": "Look directly at the blinking dot at the top-centre.",
    "top_right": "Look directly at the blinking dot in the top-right corner.",
    "left_center": "Look directly at the blinking dot on the left-centre edge.",
    "center": "Look directly at the blinking dot in the centre.",
    "right_center": "Look directly at the blinking dot on the right-centre edge.",
    "bottom_left": "Look directly at the blinking dot in the bottom-left corner.",
    "bottom_center": "Look directly at the blinking dot at the bottom-centre.",
    "bottom_right": "Look directly at the blinking dot in the bottom-right corner.",
}


def _compute_eye_overlay(
    landmarks: Optional[List[Dict[str, float]]] = None,
    eye_landmarks: Optional[Dict[str, Dict[str, float]]] = None,
    fast_result: Optional[Dict[str, Any]] = None,
    confidence: float = 0.0,
    iris_h: Optional[float] = None,
    iris_v: Optional[float] = None,
) -> Dict[str, Any]:
    """Build lightweight normalized eye-zoom crop & iris/contour coordinates for UI overlay."""
    def get_pt(idx: int) -> Optional[Dict[str, float]]:
        if eye_landmarks is not None:
            return eye_landmarks.get(str(idx)) or eye_landmarks.get(idx)
        if landmarks is not None and 0 <= idx < len(landmarks):
            return landmarks[idx]
        return None

    r_contour = [{"x": round(float(p["x"]), 4), "y": round(float(p["y"]), 4)} for i in RIGHT_EYE_CONTOUR_IDX if (p := get_pt(i))]
    l_contour = [{"x": round(float(p["x"]), 4), "y": round(float(p["y"]), 4)} for i in LEFT_EYE_CONTOUR_IDX if (p := get_pt(i))]
    r_iris_pt = get_pt(468)
    l_iris_pt = get_pt(473)

    eye_box = fast_result.get("eye_region_box") if fast_result else None
    r_box = fast_result.get("right_eye_box") if fast_result else None
    l_box = fast_result.get("left_eye_box") if fast_result else None

    if eye_box is None:
        all_pts = r_contour + l_contour + ([r_iris_pt] if r_iris_pt else []) + ([l_iris_pt] if l_iris_pt else [])
        if len(all_pts) >= 4:
            min_x = min(float(p["x"]) for p in all_pts)
            max_x = max(float(p["x"]) for p in all_pts)
            min_y = min(float(p["y"]) for p in all_pts)
            max_y = max(float(p["y"]) for p in all_pts)
            span_w = max(0.02, max_x - min_x)
            span_h = max(0.015, max_y - min_y)
            px = max(0.02, span_w * 0.22)
            py = max(0.025, span_h * 1.15)
            x1 = max(0.0, min_x - px)
            x2 = min(1.0, max_x + px)
            y1 = max(0.0, min_y - py)
            y2 = min(1.0, max_y + py)
            bw = max(0.24, x2 - x1)
            bh = max(0.10, y2 - y1)
            cx = 0.5 * (x1 + x2)
            cy = 0.5 * (y1 + y2)
            rx = max(0.0, min(1.0 - bw, cx - 0.5 * bw))
            ry = max(0.0, min(1.0 - bh, cy - 0.5 * bh))
            eye_box = {
                "x": round(rx, 4),
                "y": round(ry, 4),
                "width": round(min(1.0 - rx, bw), 4),
                "height": round(min(1.0 - ry, bh), 4),
            }

    return {
        "detected": bool(r_contour or l_contour),
        "eye_region_box": eye_box,
        "right_eye_box": r_box,
        "left_eye_box": l_box,
        "right_eye_contour": r_contour,
        "left_eye_contour": l_contour,
        "right_iris": (
            {"x": round(float(r_iris_pt["x"]), 4), "y": round(float(r_iris_pt["y"]), 4)}
            if r_iris_pt else None
        ),
        "left_iris": (
            {"x": round(float(l_iris_pt["x"]), 4), "y": round(float(l_iris_pt["y"]), 4)}
            if l_iris_pt else None
        ),
        "confidence": round(float(confidence), 3),
        "iris_h": round(float(iris_h), 3) if iris_h is not None else None,
        "iris_v": round(float(iris_v), 3) if iris_v is not None else None,
    }


class EyeCalibrationService:
    """Session-isolated 9-point eye movement calibration and continuous out-of-screen gaze monitor."""

    def __init__(self):
        self._lock = threading.Lock()
        self._sessions: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self.is_initialized: bool = False

    def initialize(self) -> bool:
        face_service.initialize()
        self.is_initialized = True
        return True

    def _get_or_create_state(self, session_id: str, participant_id: str) -> Dict[str, Any]:
        key = (session_id, participant_id)
        if key not in self._sessions:
            self._sessions[key] = {
                "completed": {},
                "all_completed": False,
                "center_h": 0.0,
                "center_v": 0.0,
                "bounds": {
                    "left": -0.25,
                    "right": 0.25,
                    "up": -0.20,
                    "down": 0.22,
                },
                "monitor": {
                    "away_started_ts_ms": None,
                    "away_direction": None,
                    "away_streak": 0,
                    "last_valid_ts_ms": None,
                    "last_alert_ts_ms": None,
                    "last_alert_direction": None,
                    "alert_sent_for_episode": False,
                    "is_currently_away": False,
                    "unreliable_streak": 0,
                    "ema_h": None,
                    "ema_v": None,
                },
            }
        return self._sessions[key]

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

    def _extract_sample(self, item: Dict[str, Any], mirrored: bool) -> Dict[str, Any]:
        ts = float(item.get("timestamp_ms") or time.time() * 1000.0)
        face_detected = item.get("face_detected")
        landmarks = item.get("landmarks")
        eye_landmarks = item.get("eye_landmarks")
        frame_b64 = item.get("frame_base64")
        poor_lighting = False
        fast_result: Optional[Dict[str, Any]] = None

        if frame_b64:
            try:
                payload = frame_b64.split(",", 1)[1] if "," in frame_b64 else frame_b64
                raw = base64.b64decode(payload, validate=True)
                img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
                if img is None or img.size == 0:
                    return {"timestamp_ms": ts, "valid": False, "reason": "invalid_image"}
                if not landmarks and not eye_landmarks:
                    fast_result = face_service.detect_eye_region_fast(img, is_bgr=True)
                    poor_lighting = bool(fast_result.get("poor_lighting", False))
                    if fast_result.get("poor_quality"):
                        return {
                            "timestamp_ms": ts,
                            "valid": False,
                            "reason": "poor_frame_quality",
                            "poor_lighting": poor_lighting,
                        }
                    face_detected = bool(fast_result.get("face_detected", False))
                    if face_detected and fast_result.get("eye_landmarks"):
                        eye_landmarks = fast_result["eye_landmarks"]
                    else:
                        return {
                            "timestamp_ms": ts,
                            "valid": False,
                            "reason": "no_face",
                            "poor_lighting": poor_lighting,
                        }
            except Exception:
                return {"timestamp_ms": ts, "valid": False, "reason": "decode_error"}

        has_face = bool(face_detected) if face_detected is not None else bool(landmarks or eye_landmarks)
        if not has_face:
            return {"timestamp_ms": ts, "valid": False, "reason": "no_face"}

        sample = extract_gaze_sample(landmarks=landmarks, eye_landmarks=eye_landmarks)
        if not sample or not sample.get("valid"):
            reason = sample.get("reason", "missing_iris") if sample else "missing_iris"
            overlay = _compute_eye_overlay(landmarks=landmarks, eye_landmarks=eye_landmarks, fast_result=fast_result, confidence=0.0)
            return {
                "timestamp_ms": ts,
                "valid": False,
                "reason": reason,
                "poor_lighting": poor_lighting,
                "eye_tracking": overlay if overlay.get("detected") else None,
            }

        conf = float(sample.get("confidence", 0.75))
        # Pure eye-in-socket tracking rather than face-position estimation
        raw_h = float(sample.get("iris_h_ratio", sample["h_ratio"]))
        user_h = -raw_h if mirrored else raw_h
        user_v = float(sample.get("iris_v_ratio", sample["v_ratio"]))
        overlay = _compute_eye_overlay(
            landmarks=landmarks,
            eye_landmarks=eye_landmarks,
            fast_result=fast_result,
            confidence=conf,
            iris_h=user_h,
            iris_v=user_v,
        )

        if conf < MIN_CALIBRATION_CONFIDENCE:
            return {
                "timestamp_ms": ts,
                "valid": False,
                "reason": "low_confidence",
                "confidence": conf,
                "poor_lighting": poor_lighting,
                "eye_tracking": overlay,
            }

        return {
            "timestamp_ms": ts,
            "valid": True,
            "h": user_h,
            "v": user_v,
            "ear": float(sample.get("ear", 0.3)),
            "confidence": conf,
            "poor_lighting": poor_lighting,
            "eye_tracking": overlay,
        }

    def calibrate_step(
        self,
        session_id: str,
        participant_id: str,
        target_direction: str,
        frames: List[Dict[str, Any]],
        mirrored: bool = True,
    ) -> Dict[str, Any]:
        """Validate whether candidate looked at the current calibration dot on screen."""
        if not self.is_initialized:
            self.initialize()

        target = target_direction.strip().lower()
        if target not in CALIBRATION_DIRECTIONS:
            raise ValueError(f"Unsupported direction: {target_direction}")

        samples = [self._extract_sample(f, mirrored=mirrored) for f in frames]
        valid = [s for s in samples if s.get("valid")]
        no_face = sum(1 for s in samples if s.get("reason") == "no_face")
        blinks = sum(1 for s in samples if s.get("reason") == "blink_or_closed_eyes")
        poor_qual = sum(1 for s in samples if s.get("reason") in ("poor_frame_quality", "low_confidence"))

        latest_overlay = None
        for s in reversed(samples):
            if s.get("eye_tracking"):
                latest_overlay = s["eye_tracking"]
                break

        if len(valid) < MIN_CALIBRATION_VALID_FRAMES:
            if no_face >= len(samples):
                reason = "Keep both eyes clearly inside the rectangular detection box."
            elif poor_qual > 0:
                reason = "Lighting or sharpness is too low for clear eye tracking. Adjust lighting gently."
            elif blinks >= len(valid):
                reason = "Keep your eyes open and look steadily at the blinking dot."
            else:
                reason = "Stabilizing eye landmarks. Hold your gaze steadily on the blinking dot."
            return {
                "status": "retry",
                "verified": False,
                "target_direction": target,
                "completed_directions": self._get_completed_list(session_id, participant_id),
                "all_completed": False,
                "measured_h": None,
                "measured_v": None,
                "confidence": 0.0,
                "message": reason,
                "eye_tracking": latest_overlay,
                "calibration_reference": None,
            }

        hs = [s["h"] for s in valid]
        vs = [s["v"] for s in valid]
        spread_h = float(max(hs) - min(hs))
        spread_v = float(max(vs) - min(vs))
        # When 2+ valid frames exist, prioritize the settled tail sample so fast eye arrival passes cleanly
        med_h = float(valid[-1]["h"]) if len(valid) >= 2 and (spread_h > 0.25 or spread_v > 0.25) else float(np.median(hs))
        med_v = float(valid[-1]["v"]) if len(valid) >= 2 and (spread_h > 0.25 or spread_v > 0.25) else float(np.median(vs))
        mean_conf = round(float(sum(s["confidence"] for s in valid) / len(valid)), 2)

        if len(valid) >= 2 and (spread_h > 0.55 or spread_v > 0.55):
            return {
                "status": "retry",
                "verified": False,
                "target_direction": target,
                "completed_directions": self._get_completed_list(session_id, participant_id),
                "all_completed": False,
                "measured_h": round(med_h, 3),
                "measured_v": round(med_v, 3),
                "confidence": mean_conf,
                "message": "Hold your eyes briefly on the blinking dot until it disappears.",
                "eye_tracking": latest_overlay,
                "calibration_reference": None,
            }

        cal_ref = None
        with self._lock:
            state = self._get_or_create_state(session_id, participant_id)
            comp = state["completed"]
            center_h = state["center_h"]
            center_v = state["center_v"]
            has_center = "center" in comp

            top_vals_v = [comp[d]["v"] for d in ("top_left", "top_center", "top_right") if d in comp]
            top_row_v = float(np.median(top_vals_v)) if top_vals_v else None
            est_center_h = center_h if has_center else (comp["top_center"]["h"] if "top_center" in comp else 0.0)

            h_rel = med_h - center_h if has_center and target != "center" else med_h
            v_rel = med_v - center_v if has_center and target != "center" else med_v

            verified = False
            retry_msg = STEP_HINT_MAP.get(target, "Look directly at the blinking dot.")

            if target == "top_left":
                if med_h <= 0.16 and med_v <= 0.30:
                    verified = True
            elif target == "top_center":
                top_ok = med_v <= (max(0.25, comp["top_left"]["v"] + 0.22) if "top_left" in comp else 0.25)
                x_ok = abs(med_h) <= 0.38 and (med_h >= comp["top_left"]["h"] - 0.04 if "top_left" in comp else True)
                if top_ok and x_ok:
                    verified = True
            elif target == "top_right":
                top_ok = med_v <= (max(0.25, top_row_v + 0.22) if top_row_v is not None else 0.25)
                x_anchor = comp["top_center"]["h"] + 0.015 if "top_center" in comp else 0.01
                if top_ok and med_h >= x_anchor:
                    verified = True
            elif target == "left_center":
                if med_h <= est_center_h - 0.015 and med_v <= 0.42:
                    verified = True
            elif target == "center":
                if abs(med_h) <= 0.38 and abs(med_v) <= 0.44:
                    verified = True
                    state["center_h"] = med_h
                    state["center_v"] = med_v
                    # Re-anchor previously captured points around the newly measured center baseline
                    for prev_k, prev_v in comp.items():
                        prev_v["h_rel"] = round(prev_v["h"] - med_h, 4)
                        prev_v["v_rel"] = round(prev_v["v"] - med_v, 4)
                    h_rel = 0.0
                    v_rel = 0.0
            elif target == "right_center":
                if h_rel >= 0.015 and -0.35 <= v_rel <= 0.35:
                    verified = True
            elif target == "bottom_left":
                if h_rel <= -0.015 and v_rel >= 0.01:
                    verified = True
            elif target == "bottom_center":
                if abs(h_rel) <= 0.36 and v_rel >= 0.01:
                    verified = True
            elif target == "bottom_right":
                if h_rel >= 0.015 and v_rel >= 0.01:
                    verified = True

            if verified:
                comp[target] = {
                    "h": round(med_h, 4),
                    "v": round(med_v, 4),
                    "h_rel": round(h_rel, 4),
                    "v_rel": round(v_rel, 4),
                }
                if all(d in comp for d in CALIBRATION_DIRECTIONS):
                    state["all_completed"] = True
                    left_vals = [comp[d]["h_rel"] for d in ("top_left", "left_center", "bottom_left")]
                    right_vals = [comp[d]["h_rel"] for d in ("top_right", "right_center", "bottom_right")]
                    top_vals = [comp[d]["v_rel"] for d in ("top_left", "top_center", "top_right")]
                    bot_vals = [comp[d]["v_rel"] for d in ("bottom_left", "bottom_center", "bottom_right")]

                    screen_left = min(-0.08, float(np.median(left_vals)))
                    screen_right = max(0.08, float(np.median(right_vals)))
                    screen_top = min(-0.06, float(np.median(top_vals)))
                    screen_bottom = max(0.06, float(np.median(bot_vals)))

                    state["bounds"] = {
                        "left": max(-0.36, min(-0.18, round(screen_left * 1.18 - 0.04, 4))),
                        "right": min(0.36, max(0.18, round(screen_right * 1.18 + 0.04, 4))),
                        "up": max(-0.32, min(-0.14, round(screen_top * 1.20 - 0.035, 4))),
                        "down": min(0.34, max(0.15, round(screen_bottom * 1.20 + 0.035, 4))),
                    }
                    cal_ref = {
                        "center_h": round(state["center_h"], 4),
                        "center_v": round(state["center_v"], 4),
                        "bounds": dict(state["bounds"]),
                    }

            completed_list = [d for d in CALIBRATION_DIRECTIONS if d in comp]
            all_done = state["all_completed"]

        if all_done:
            msg = "Eye Calibration Completed Successfully."
        elif verified:
            msg = f"{target.replace('_', ' ').title()} position verified."
        else:
            msg = retry_msg

        return {
            "status": "verified" if verified else "retry",
            "verified": verified,
            "target_direction": target,
            "completed_directions": completed_list,
            "all_completed": all_done,
            "measured_h": round(med_h, 3),
            "measured_v": round(med_v, 3),
            "confidence": round(min(0.98, 0.55 * mean_conf + 0.12 * len(valid)), 2) if verified else mean_conf,
            "message": msg,
            "eye_tracking": latest_overlay,
            "calibration_reference": cal_ref,
        }

    def _get_completed_list(self, session_id: str, participant_id: str) -> List[str]:
        with self._lock:
            state = self._sessions.get((session_id, participant_id))
            if not state:
                return []
            return [d for d in CALIBRATION_DIRECTIONS if d in state["completed"]]

    def _classify_offscreen_direction(self, h_rel: float, v_rel: float, bounds: Dict[str, float]) -> Optional[str]:
        """Classify gaze inside calibrated screen vs 8 directional outside-screen zones."""
        h_key: Optional[str] = None
        v_key: Optional[str] = None
        hx = 0.0
        vy = 0.0

        if h_rel < bounds["left"]:
            h_key = "left"
            hx = (bounds["left"] - h_rel) / max(0.10, abs(bounds["left"]))
        elif h_rel > bounds["right"]:
            h_key = "right"
            hx = (h_rel - bounds["right"]) / max(0.10, abs(bounds["right"]))

        if v_rel < bounds["up"]:
            v_key = "up"
            vy = (bounds["up"] - v_rel) / max(0.10, abs(bounds["up"]))
        elif v_rel > bounds["down"]:
            v_key = "down"
            vy = (v_rel - bounds["down"]) / max(0.10, abs(bounds["down"]))

        if h_key is None and v_key is None:
            return None

        # Corner classification when BOTH horizontal and vertical axes meaningfully leave the screen
        if h_key is not None and v_key is not None:
            if hx > 0.05 and vy > 0.05 and min(hx, vy) >= 0.45 * max(hx, vy):
                prefix = "top" if v_key == "up" else "bottom"
                return f"{prefix}_{h_key}"
            return h_key if hx >= vy else v_key

        if h_key is not None:
            return h_key if hx >= 0.04 else "outside"
        if v_key is not None:
            return v_key if vy >= 0.04 else "outside"
        return "outside"

    def monitor_gaze(
        self,
        session_id: str,
        participant_id: str,
        frames: List[Dict[str, Any]],
        mirrored: bool = True,
        look_away_threshold_ms: float = DEFAULT_LOOK_AWAY_THRESHOLD_MS,
        alert_cooldown_ms: float = DEFAULT_ALERT_COOLDOWN_MS,
        candidate_name: Optional[str] = None,
        include_name_in_alert: bool = False,
    ) -> Dict[str, Any]:
        """Continuously monitor eye gaze using calibrated reference with low-confidence & blink protection."""
        if not self.is_initialized:
            self.initialize()

        samples = sorted(
            [self._extract_sample(f, mirrored=mirrored) for f in frames],
            key=lambda x: x["timestamp_ms"],
        )

        # Apply strict monitoring confidence gate so low-confidence samples never trigger false alerts
        high_conf_valid = [
            s for s in samples
            if s.get("valid") and float(s.get("confidence", 0.0)) >= MIN_MONITOR_CONFIDENCE
        ]
        blink_samples = [s for s in samples if s.get("reason") == "blink_or_closed_eyes"]
        non_blink_unreliable = [
            s for s in samples
            if (not s.get("valid") or float(s.get("confidence", 0.0)) < MIN_MONITOR_CONFIDENCE)
            and s.get("reason") != "blink_or_closed_eyes"
        ]

        with self._lock:
            state = self._get_or_create_state(session_id, participant_id)
            c_h = state["center_h"]
            c_v = state["center_v"]
            bounds = state["bounds"]
            mon = state["monitor"]

            latest_dir = "On Screen"
            latest_dir_key: Optional[str] = None
            alert_cleared = False
            verification_status = "Tracking normally"

            # Never generate alerts when eye detection confidence is low or face/eyes unavailable
            if len(high_conf_valid) == 0 and len(non_blink_unreliable) > 0 and len(blink_samples) == 0:
                mon["unreliable_streak"] += 1
                if mon["unreliable_streak"] >= 2:
                    if mon["is_currently_away"] or mon["alert_sent_for_episode"]:
                        alert_cleared = True
                    mon["away_started_ts_ms"] = None
                    mon["away_direction"] = None
                    mon["away_streak"] = 0
                    mon["is_currently_away"] = False
                    mon["alert_sent_for_episode"] = False
                    mon["last_alert_direction"] = None
                    reasons = {s.get("reason") for s in non_blink_unreliable}
                    if "no_face" in reasons:
                        verification_status = "Face not reliably visible in webcam frame."
                    elif "poor_frame_quality" in reasons or any(s.get("poor_lighting") for s in non_blink_unreliable):
                        verification_status = "Eye detection confidence too low due to lighting or blur."
                    elif "extreme_head_turn" in reasons:
                        verification_status = "Face turned too far to reliably track eyes."
                    else:
                        verification_status = "Eye detection confidence low; monitoring paused."

                    return {
                        "status": "unreliable",
                        "gaze_direction": "Unavailable",
                        "direction_key": None,
                        "confidence": 0.0,
                        "verification_status": verification_status,
                        "sustained_away_ms": 0.0,
                        "threshold_ms": look_away_threshold_ms,
                        "should_alert": False,
                        "condition_active": False,
                        "alert_cleared": alert_cleared,
                        "alert_message": None,
                        "calibrated": state["all_completed"],
                    }

            if len(high_conf_valid) > 0:
                mon["unreliable_streak"] = 0

            mean_conf = (
                round(float(sum(s.get("confidence", 0.75) for s in high_conf_valid) / len(high_conf_valid)), 3)
                if high_conf_valid else 0.0
            )

            for s in high_conf_valid:
                ts = s["timestamp_ms"]
                raw_h_rel = s["h"] - c_h
                raw_v_rel = s["v"] - c_v

                if mon["ema_h"] is None:
                    mon["ema_h"] = raw_h_rel
                    mon["ema_v"] = raw_v_rel
                else:
                    mon["ema_h"] = EMA_ALPHA * raw_h_rel + (1.0 - EMA_ALPHA) * mon["ema_h"]
                    mon["ema_v"] = EMA_ALPHA * raw_v_rel + (1.0 - EMA_ALPHA) * mon["ema_v"]

                out_key = self._classify_offscreen_direction(mon["ema_h"], mon["ema_v"], bounds)

                if out_key is None:
                    latest_dir = "On Screen"
                    latest_dir_key = None
                    if mon["is_currently_away"] or mon["alert_sent_for_episode"]:
                        alert_cleared = True
                    mon["away_started_ts_ms"] = None
                    mon["away_direction"] = None
                    mon["away_streak"] = 0
                    mon["is_currently_away"] = False
                    mon["alert_sent_for_episode"] = False
                    mon["last_alert_direction"] = None
                else:
                    latest_dir_key = out_key
                    latest_dir = DIRECTION_LABEL_MAP.get(out_key, "Outside Screen")

                    if mon["last_valid_ts_ms"] is not None and (ts - mon["last_valid_ts_ms"]) > 3500.0:
                        mon["away_started_ts_ms"] = ts
                        mon["away_streak"] = 1
                    else:
                        if mon["away_started_ts_ms"] is None:
                            mon["away_started_ts_ms"] = ts
                        mon["away_streak"] += 1

                    mon["away_direction"] = out_key
                    if mon["away_streak"] >= CONSECUTIVE_AWAY_FRAMES_REQUIRED:
                        mon["is_currently_away"] = True

                mon["last_valid_ts_ms"] = ts

            sustained_ms = 0.0
            if mon["is_currently_away"] and mon["away_started_ts_ms"] is not None and mon["last_valid_ts_ms"] is not None:
                sustained_ms = max(0.0, mon["last_valid_ts_ms"] - mon["away_started_ts_ms"])

            now_ms = mon["last_valid_ts_ms"] if mon["last_valid_ts_ms"] is not None else (time.time() * 1000.0)
            threshold_exceeded = (
                mon["is_currently_away"]
                and mon["away_streak"] >= CONSECUTIVE_AWAY_FRAMES_REQUIRED
                and sustained_ms >= look_away_threshold_ms
            )
            should_alert = False
            alert_message = None

            active_dir_key = mon["away_direction"] or latest_dir_key
            cooldown_ok = (
                mon["last_alert_ts_ms"] is None
                or (now_ms - mon["last_alert_ts_ms"]) >= alert_cooldown_ms
            )
            direction_changed = (
                active_dir_key is not None
                and mon["last_alert_direction"] is not None
                and active_dir_key != mon["last_alert_direction"]
            )

            if threshold_exceeded and active_dir_key and ((not mon["alert_sent_for_episode"] and cooldown_ok) or direction_changed):
                should_alert = True
                mon["last_alert_ts_ms"] = now_ms
                mon["last_alert_direction"] = active_dir_key
                mon["alert_sent_for_episode"] = True

                clean_candidate = (candidate_name or "").strip()
                subject = clean_candidate if (include_name_in_alert and clean_candidate) else "Candidate"
                phrase = DIRECTION_PHRASE_MAP.get(active_dir_key, "looking outside the screen")
                alert_message = f"Eye Alert: {subject} is {phrase}."

            return {
                "status": "looking_away" if mon["is_currently_away"] else "normal",
                "gaze_direction": latest_dir,
                "direction_key": active_dir_key if mon["is_currently_away"] else None,
                "confidence": mean_conf,
                "verification_status": verification_status,
                "sustained_away_ms": round(sustained_ms, 1),
                "threshold_ms": look_away_threshold_ms,
                "should_alert": should_alert,
                "condition_active": threshold_exceeded,
                "alert_cleared": alert_cleared,
                "alert_message": alert_message,
                "calibrated": state["all_completed"],
            }


eye_calibration_service = EyeCalibrationService()
