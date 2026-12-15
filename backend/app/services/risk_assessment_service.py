"""PulseGuard AI - Unified AI Risk Assessment Engine (Step 6).

Correlates outputs from all 8 detection modules over time without blindly averaging
incompatible numerical scores, tracking duration and repetition while preventing
double-counting, single-frame false positives, or penalties for missing models.

Integrated Modules:
1. Face Detection and Tracking (`face_detection`)
2. Facial Landmark Analysis (`facial_landmarks`)
3. PhysNet rPPG (`rppg`)
4. Deepfake CNN Detection (`deepfake_cnn`)
5. Head Rotation Analysis (`head_rotation`)
6. Lip Movement and Audio Synchronization (`lip_audio_sync`)
7. Eye Gaze / Screen Attention Tracking (`eye_gaze`)
8. Temporal Analysis (`temporal_analysis`)

Risk Screening Levels:
- `INCONCLUSIVE`: Insufficient active modules or tracking unavailable.
- `LOW RISK`: Sufficient evidence with no significant sustained inconsistencies.
- `MEDIUM RISK`: One strong sustained indicator or repeated unusual behaviour requiring review.
- `HIGH RISK`: Multiple strong and independent indicators sustained over time requiring review.
"""
import logging
import threading
import time
from collections import deque
from typing import Any, Deque, Dict, List, Optional, Tuple

logger = logging.getLogger("pulseguard.risk_assessment")

# Documented configurable thresholds
MAX_EVENT_HISTORY = 50
MIN_ANALYTICAL_MODULES = 2
REPETITION_THRESHOLD = 2
EXTENDED_BEHAVIOUR_MS = 4500.0
EXTENDED_LOOK_AWAY_MS = 5000.0
DEEPFAKE_CNN_CONFIRMED_PROB = 0.68
DEEPFAKE_SUSTAINED_MS = 2200.0
EVENT_STALE_CLOSE_MS = 10000.0


class RiskAssessmentService:
    """Unified multi-signal risk engine with temporal hysteresis and event deduplication."""

    def __init__(self):
        self.is_initialized: bool = False
        self.status: str = "not_implemented"
        self._lock = threading.Lock()
        # Session storage keyed by (session_id, participant_id)
        self._sessions: Dict[Tuple[str, str], Dict[str, Any]] = {}

    def initialize(self) -> bool:
        self.is_initialized = True
        self.status = "ready"
        logger.info("Unified AI Risk Assessment Engine initialized and ready.")
        return True

    def get_status(self) -> str:
        return self.status

    def reset_session(self, session_id: str, participant_id: Optional[str] = None) -> int:
        """Reset risk state and bounded event history when a new interview starts or ends."""
        cleared = 0
        with self._lock:
            keys = [
                k for k in self._sessions
                if k[0] == session_id and (participant_id is None or k[1] == participant_id)
            ]
            for k in keys:
                del self._sessions[k]
                cleared += 1
        logger.debug("Reset risk state for session=%s participant=%s (%d cleared)", session_id, participant_id, cleared)
        return cleared

    def get_latest_assessment(
        self, session_id: str, participant_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        """Retrieve latest cached risk assessment and event history for a session."""
        with self._lock:
            if participant_id:
                state = self._sessions.get((session_id, participant_id))
                return state.get("latest_response") if state else None
            # Find most recently updated participant assessment in the session
            latest: Optional[Dict[str, Any]] = None
            for (sid, _pid), state in self._sessions.items():
                if sid == session_id and state.get("latest_response"):
                    resp = state["latest_response"]
                    if latest is None or resp["timestamp_ms"] >= latest["timestamp_ms"]:
                        latest = resp
            return latest

    def _get_or_create_state(self, session_id: str, participant_id: str) -> Dict[str, Any]:
        key = (session_id, participant_id)
        if key not in self._sessions:
            self._sessions[key] = {
                "active_events": {},  # category -> dict
                "event_history": deque(maxlen=MAX_EVENT_HISTORY),
                "last_risk_level": None,
                "latest_response": None,
                "clean_streaks": {},  # category -> consecutive clean cycles
                "event_seq": 0,
            }
        return self._sessions[key]

    @staticmethod
    def _classify_strong_category(category: str) -> bool:
        return category in {
            "deepfake_cnn_sustained",
            "lip_audio_mismatch",
            "temporal_photometric_warp",
            "temporal_cnn_instability",
            "gaze_binocular_divergence",
            "face_tracking_unstable",
        }

    def _record_observation(
        self,
        state: Dict[str, Any],
        *,
        category: str,
        event_name: str,
        source_module: str,
        evidence: str,
        reason: str,
        confidence: Optional[float],
        confidence_calibrated: bool,
        now_ms: float,
        measured_duration_ms: Optional[float] = None,
        force_severity: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Update active deduplicated incident tracker with repetition & duration tracking."""
        active_map = state["active_events"]
        state["clean_streaks"][category] = 0

        if category in active_map:
            ev = active_map[category]
            ev["last_seen_ms"] = now_ms
            ev["occurrence_count"] += 1
            elapsed = max(0.0, now_ms - ev["detection_time_ms"])
            ev["duration_ms"] = round(
                max(elapsed, float(measured_duration_ms or 0.0)), 1
            )
            ev["evidence"] = evidence
            ev["reason"] = reason
            ev["confidence"] = confidence
            ev["confidence_calibrated"] = confidence_calibrated
        else:
            state["event_seq"] += 1
            ev = {
                "event_id": f"{category}-{state['event_seq']}",
                "event_name": event_name,
                "category": category,
                "source_module": source_module,
                "severity": "info",
                "detection_time_ms": now_ms,
                "last_seen_ms": now_ms,
                "duration_ms": round(float(measured_duration_ms or 0.0), 1),
                "occurrence_count": 1,
                "evidence": evidence,
                "confidence": confidence,
                "confidence_calibrated": confidence_calibrated,
                "reason": reason,
                "active": True,
            }
            active_map[category] = ev
            state["event_history"].append(ev)

        # Assign severity based on repetition & duration (prevent single-frame escalation)
        if force_severity:
            ev["severity"] = force_severity
        elif category == "deepfake_cnn_sustained":
            if ev["occurrence_count"] >= REPETITION_THRESHOLD or ev["duration_ms"] >= DEEPFAKE_SUSTAINED_MS:
                ev["severity"] = "high"
            else:
                ev["severity"] = "info"
        elif self._classify_strong_category(category):
            if ev["occurrence_count"] >= REPETITION_THRESHOLD or ev["duration_ms"] >= 1500.0:
                ev["severity"] = "medium"
            else:
                ev["severity"] = "info"
        else:
            # Behavioural attention items (extended look-away / head rotation)
            if ev["duration_ms"] >= EXTENDED_BEHAVIOUR_MS or ev["occurrence_count"] >= REPETITION_THRESHOLD:
                ev["severity"] = "low"
            else:
                ev["severity"] = "info"

        return ev

    def _decay_inactive_events(self, state: Dict[str, Any], seen_categories: set, now_ms: float) -> None:
        """Close active incidents cleanly after consecutive clean cycles (hysteresis)."""
        to_close = []
        for cat, ev in state["active_events"].items():
            if cat not in seen_categories:
                streak = state["clean_streaks"].get(cat, 0) + 1
                state["clean_streaks"][cat] = streak
                if streak >= 2 or (now_ms - ev["last_seen_ms"]) >= EVENT_STALE_CLOSE_MS:
                    ev["active"] = False
                    to_close.append(cat)
        for cat in to_close:
            del state["active_events"][cat]

    def assess(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        """Correlate all 8 module outputs into an explainable unified risk assessment."""
        if not self.is_initialized:
            self.initialize()

        session_id = payload.get("session_id") or "default"
        participant_id = payload.get("participant_id") or "local"
        participant_name = payload.get("participant_name") or "Participant"
        role = payload.get("role") or "candidate"
        now_ms = float(payload.get("timestamp_ms") or round(time.time() * 1000.0, 1))

        face_in = payload.get("face_detection")
        lm_in = payload.get("facial_landmarks")
        rppg_in = payload.get("rppg")
        df_in = payload.get("deepfake_cnn")
        head_in = payload.get("head_rotation")
        lip_in = payload.get("lip_audio_sync")
        gaze_in = payload.get("eye_gaze")
        temp_in = payload.get("temporal_analysis")

        # 1. Inspect each of the 8 modules independently without inventing missing metrics
        mod_statuses: Dict[str, Dict[str, Any]] = {}
        normal_obs: List[str] = []
        unavailable_obs: List[str] = []
        triggered: List[Dict[str, Any]] = []

        # --- Module 1: Face Detection and Tracking ---
        face_detected = bool(isinstance(face_in, dict) and face_in.get("face_detected"))
        face_count = int(face_in.get("face_count", 0)) if isinstance(face_in, dict) else 0
        if not isinstance(face_in, dict):
            mod_statuses["face_detection"] = self._mod_item(
                "face_detection", "Face Detection & Tracking", "Unavailable", False,
                "No face detection data supplied."
            )
            unavailable_obs.append("Face Detection & Tracking: No frames supplied.")
        elif face_detected:
            mod_statuses["face_detection"] = self._mod_item(
                "face_detection", "Face Detection & Tracking", "Normal", True,
                f"Tracking {face_count} active face(s).", ts=face_in.get("timestamp")
            )
            normal_obs.append(f"Face Detection: Active tracking ({face_count} face detected).")
        else:
            mod_statuses["face_detection"] = self._mod_item(
                "face_detection", "Face Detection & Tracking", "Attention", False,
                "No face currently visible in frame.", ts=face_in.get("timestamp")
            )
            unavailable_obs.append("Face Detection: Participant face not currently visible.")

        # --- Module 2: Facial Landmark Analysis ---
        lm_count = 0
        if isinstance(lm_in, dict) and lm_in.get("landmark_count"):
            lm_count = int(lm_in["landmark_count"])
        elif isinstance(face_in, dict) and face_in.get("faces"):
            lm_count = int(face_in["faces"][0].get("landmark_count", 0))

        lm_jitter = None
        if isinstance(temp_in, dict) and isinstance(temp_in.get("facial_behaviour"), dict):
            lm_jitter = temp_in["facial_behaviour"].get("landmark_jitter_iod")

        if lm_count >= 400 and face_detected:
            mod_statuses["facial_landmarks"] = self._mod_item(
                "facial_landmarks", "Facial Landmark Analysis", "Normal", True,
                f"Tracking {lm_count} 3D landmarks" + (f" (jitter={lm_jitter} IOD)." if lm_jitter is not None else ".")
            )
            normal_obs.append(f"Facial Landmarks: {lm_count} 3D landmarks aligned cleanly.")
        else:
            mod_statuses["facial_landmarks"] = self._mod_item(
                "facial_landmarks", "Facial Landmark Analysis",
                "Unavailable" if not face_in else "Insufficient Data", False,
                "Insufficient facial mesh landmarks available."
            )
            unavailable_obs.append("Facial Landmark Analysis: Insufficient landmarks.")

        # --- Module 3: PhysNet rPPG ---
        if isinstance(rppg_in, dict) and rppg_in.get("status") == "success" and rppg_in.get("signal_available"):
            bpm = rppg_in.get("heart_rate_bpm")
            qual = rppg_in.get("signal_quality", "available")
            conf = rppg_in.get("confidence")
            mod_statuses["rppg"] = self._mod_item(
                "rppg", "PhysNet rPPG Pulse", "Normal", True,
                f"Pulse signal {bpm} BPM ({qual} quality).", conf=conf, calibrated=True,
                ts=rppg_in.get("analyzed_at_ms")
            )
            normal_obs.append(f"PhysNet rPPG: Physiological pulse detected ({bpm} BPM, {qual} quality).")
        else:
            reason_rppg = (
                "Signal unavailable or collecting buffered frames (not penalized)."
                if isinstance(rppg_in, dict) else "rPPG service data unavailable."
            )
            mod_statuses["rppg"] = self._mod_item(
                "rppg", "PhysNet rPPG Pulse",
                "Insufficient Data" if isinstance(rppg_in, dict) else "Unavailable",
                False, reason_rppg, ts=rppg_in.get("analyzed_at_ms") if isinstance(rppg_in, dict) else None
            )
            unavailable_obs.append(f"PhysNet rPPG: {reason_rppg}")

        # --- Module 4: Deepfake CNN Detection ---
        if isinstance(df_in, dict) and df_in.get("status") == "success" and df_in.get("fake_probability") is not None:
            pred = df_in.get("prediction", "Inconclusive")
            fake_p = float(df_in["fake_probability"])
            real_p = float(df_in.get("real_probability", 1.0 - fake_p))
            conf = df_in.get("confidence")
            df_ts = df_in.get("analyzed_at_ms")
            if pred == "Potentially Manipulated" and fake_p >= DEEPFAKE_CNN_CONFIRMED_PROB:
                mod_statuses["deepfake_cnn"] = self._mod_item(
                    "deepfake_cnn", "Deepfake CNN Detection", "Inconsistency", True,
                    f"Potentially Manipulated ({fake_p * 100:.1f}% fake softmax).",
                    conf=conf, calibrated=bool(df_in.get("confidence_calibrated", False)), ts=df_ts
                )
                triggered.append({
                    "category": "deepfake_cnn_sustained",
                    "event_name": "Deepfake CNN Spatial Manipulation Indicator",
                    "source_module": "Deepfake CNN Detection (EfficientNet-B4)",
                    "evidence": f"Fake probability {fake_p * 100:.1f}% (Real {real_p * 100:.1f}%)",
                    "reason": "CNN detected recurring facial spatial manipulation indicators across frames.",
                    "confidence": conf,
                    "confidence_calibrated": bool(df_in.get("confidence_calibrated", False)),
                })
            elif pred == "Inconclusive":
                mod_statuses["deepfake_cnn"] = self._mod_item(
                    "deepfake_cnn", "Deepfake CNN Detection", "Insufficient Data", True,
                    f"Softmax near boundary (Fake {fake_p * 100:.1f}% | Real {real_p * 100:.1f}%).",
                    conf=conf, calibrated=False, ts=df_ts
                )
                unavailable_obs.append("Deepfake CNN: Prediction currently Inconclusive near decision boundary.")
            else:
                mod_statuses["deepfake_cnn"] = self._mod_item(
                    "deepfake_cnn", "Deepfake CNN Detection", "Normal", True,
                    f"Potentially Real (Real {real_p * 100:.1f}%).",
                    conf=conf, calibrated=False, ts=df_ts
                )
                normal_obs.append(f"Deepfake CNN: Potentially Real ({real_p * 100:.1f}% real softmax).")
        else:
            df_reason = (
                "CNN weights or frame inference currently unavailable."
                if not isinstance(df_in, dict) or df_in.get("status") == "error"
                else "Awaiting active face crop for CNN inference."
            )
            mod_statuses["deepfake_cnn"] = self._mod_item(
                "deepfake_cnn", "Deepfake CNN Detection",
                "Unavailable" if (not isinstance(df_in, dict) or df_in.get("status") == "error") else "Insufficient Data",
                False, df_reason
            )
            unavailable_obs.append(f"Deepfake CNN: {df_reason}")

        # --- Module 5: Head Rotation Analysis ---
        head_state = None
        extreme_turns = 0
        if isinstance(head_in, dict) and head_in.get("head_movement_state"):
            head_state = head_in["head_movement_state"]
            extreme_turns = int(head_in.get("extreme_head_turn_frames", 0))
        elif isinstance(temp_in, dict) and isinstance(temp_in.get("facial_behaviour"), dict) and temp_in["status"] == "success":
            head_state = temp_in["facial_behaviour"].get("head_movement_state")
        if isinstance(gaze_in, dict) and gaze_in.get("extreme_head_turn_frames"):
            extreme_turns = max(extreme_turns, int(gaze_in["extreme_head_turn_frames"]))

        if head_state and head_state != "Insufficient Data":
            if head_state == "Discontinuous Jump Detected":
                mod_statuses["head_rotation"] = self._mod_item(
                    "head_rotation", "Head Rotation Analysis", "Inconsistency", True,
                    "Abrupt discontinuous head pose jump detected."
                )
                triggered.append({
                    "category": "head_rotation_discontinuity",
                    "event_name": "Abrupt Head Pose Jump",
                    "source_module": "Head Rotation Analysis",
                    "evidence": "Head pose changed abruptly without smooth intermediate frames",
                    "reason": "Sudden head pose jump observed across consecutive frames.",
                    "confidence": None,
                    "confidence_calibrated": False,
                    "force_severity": "medium",
                })
            elif extreme_turns >= 3 or (isinstance(head_in, dict) and float(head_in.get("extended_rotation_ms", 0.0)) >= EXTENDED_BEHAVIOUR_MS):
                rot_ms = float(head_in.get("extended_rotation_ms", extreme_turns * 1500.0)) if isinstance(head_in, dict) else float(extreme_turns * 1500.0)
                mod_statuses["head_rotation"] = self._mod_item(
                    "head_rotation", "Head Rotation Analysis", "Attention", True,
                    f"Extended or repeated head rotation ({extreme_turns} turned frame(s))."
                )
                triggered.append({
                    "category": "extended_head_rotation",
                    "event_name": "Extended Head Rotation",
                    "source_module": "Head Rotation Analysis",
                    "evidence": f"Extended head turn ({extreme_turns} frame(s), ~{rot_ms/1000.0:.1f}s)",
                    "reason": "Head direction changed repeatedly or remained turned away.",
                    "confidence": None,
                    "confidence_calibrated": False,
                    "measured_duration_ms": rot_ms,
                })
            else:
                mod_statuses["head_rotation"] = self._mod_item(
                    "head_rotation", "Head Rotation Analysis", "Normal", True,
                    f"{head_state}."
                )
                normal_obs.append(f"Head Rotation: {head_state}.")
        else:
            mod_statuses["head_rotation"] = self._mod_item(
                "head_rotation", "Head Rotation Analysis", "Insufficient Data", False,
                "Insufficient consecutive head pose samples."
            )
            unavailable_obs.append("Head Rotation Analysis: Insufficient consecutive frames.")

        # --- Module 6: Lip Movement & Audio Synchronization ---
        if isinstance(lip_in, dict) and lip_in.get("status") == "success":
            lip_stat = lip_in.get("lip_tracking_status", "Normal")
            av_stat = lip_in.get("audio_video_sync_status", "Insufficient Data")
            av_corr = lip_in.get("av_correlation")
            av_off = lip_in.get("estimated_av_offset_ms")
            lip_ts = lip_in.get("timestamp_ms")
            lip_conf = lip_in.get("confidence")

            if av_stat == "Possible Inconsistency" or lip_stat == "Possible Inconsistency":
                mod_statuses["lip_audio_sync"] = self._mod_item(
                    "lip_audio_sync", "Lip-Audio Synchronization", "Inconsistency", True,
                    lip_in.get("message") or "Audio-video timing mismatch observed.",
                    conf=lip_conf, calibrated=False, ts=lip_ts
                )
                ev_str = f"A/V sync status={av_stat}"
                if av_off is not None:
                    ev_str += f", offset={av_off:+.0f} ms"
                if av_corr is not None:
                    ev_str += f", correlation={av_corr:.2f}"
                triggered.append({
                    "category": "lip_audio_mismatch",
                    "event_name": "Audio-Video Synchronization Inconsistency",
                    "source_module": "Lip Movement & Audio Sync",
                    "evidence": ev_str,
                    "reason": "Audio-video synchronization inconsistency observed between lip motion and microphone speech.",
                    "confidence": lip_conf,
                    "confidence_calibrated": False,
                    "measured_duration_ms": float(lip_in.get("window_duration_ms") or 0.0),
                })
            elif av_stat == "Insufficient Data":
                mod_statuses["lip_audio_sync"] = self._mod_item(
                    "lip_audio_sync", "Lip-Audio Synchronization", "Normal", True,
                    f"Lip tracking Normal ({lip_in.get('mouth_activity_state', 'Active')}); mic muted/insufficient audio.",
                    conf=lip_conf, calibrated=False, ts=lip_ts
                )
                normal_obs.append("Lip Movement: Normal articulation (microphone muted/unavailable for A/V sync).")
            else:
                mod_statuses["lip_audio_sync"] = self._mod_item(
                    "lip_audio_sync", "Lip-Audio Synchronization", "Normal", True,
                    f"Synchronized ({lip_in.get('mouth_activity_state', 'Normal')}).",
                    conf=lip_conf, calibrated=False, ts=lip_ts
                )
                normal_obs.append("Lip-Audio Synchronization: Normal alignment between lips and audio.")
        else:
            lip_unavail = isinstance(lip_in, dict) and lip_in.get("status") == "unavailable"
            mod_statuses["lip_audio_sync"] = self._mod_item(
                "lip_audio_sync", "Lip-Audio Synchronization",
                "Unavailable" if (not isinstance(lip_in, dict) or lip_unavail) else "Insufficient Data",
                False,
                "Lip/audio tracking unavailable." if (not isinstance(lip_in, dict) or lip_unavail) else "Collecting lip/audio frames."
            )
            unavailable_obs.append("Lip-Audio Synchronization: Insufficient or unavailable stream.")

        # --- Module 7: Eye Gaze / Screen Attention Tracking ---
        if isinstance(gaze_in, dict) and gaze_in.get("status") == "success":
            gaze_stat = gaze_in.get("gaze_tracking_status", "Normal")
            gaze_dir = gaze_in.get("current_gaze_direction", "Unknown")
            away_ms = float(gaze_in.get("look_away_duration_ms") or 0.0)
            away_pct = gaze_in.get("look_away_percentage")
            gaze_conf = gaze_in.get("confidence")
            gaze_ts = gaze_in.get("timestamp_ms")

            if gaze_stat == "Possible Inconsistency":
                mod_statuses["eye_gaze"] = self._mod_item(
                    "eye_gaze", "Eye Gaze Tracking", "Inconsistency", True,
                    "Asymmetric iris divergence observed.", conf=gaze_conf, calibrated=False, ts=gaze_ts
                )
                triggered.append({
                    "category": "gaze_binocular_divergence",
                    "event_name": "Binocular Gaze Divergence",
                    "source_module": "Eye Gaze Tracking",
                    "evidence": "Persistent left/right iris asymmetry on frontal pose",
                    "reason": "Left and right iris landmarks diverged unusually across open-eye frames.",
                    "confidence": gaze_conf,
                    "confidence_calibrated": False,
                })
            elif away_ms >= EXTENDED_LOOK_AWAY_MS:
                mod_statuses["eye_gaze"] = self._mod_item(
                    "eye_gaze", "Eye Gaze Tracking", "Attention", True,
                    f"Looked away {away_ms / 1000.0:.1f}s ({away_pct or 0}% of window); currently {gaze_dir}.",
                    conf=gaze_conf, calibrated=False, ts=gaze_ts
                )
                triggered.append({
                    "category": "extended_look_away",
                    "event_name": "Extended Looking-Away Period",
                    "source_module": "Eye Gaze Tracking",
                    "evidence": f"Look-away duration {away_ms/1000.0:.1f}s ({away_pct or 0}%), latest={gaze_dir}",
                    "reason": "Candidate looked away from the expected camera/screen area for an extended period (behavioural review indicator, not fraud proof).",
                    "confidence": gaze_conf,
                    "confidence_calibrated": False,
                    "measured_duration_ms": away_ms,
                })
            else:
                mod_statuses["eye_gaze"] = self._mod_item(
                    "eye_gaze", "Eye Gaze Tracking", "Normal", True,
                    f"Gaze {gaze_dir} ({away_ms/1000.0:.1f}s away).", conf=gaze_conf, calibrated=False, ts=gaze_ts
                )
                normal_obs.append(f"Eye Gaze: {gaze_dir} within normal attention bounds.")
        else:
            gaze_unavail = isinstance(gaze_in, dict) and gaze_in.get("status") == "unavailable"
            mod_statuses["eye_gaze"] = self._mod_item(
                "eye_gaze", "Eye Gaze Tracking",
                "Unavailable" if (not isinstance(gaze_in, dict) or gaze_unavail) else "Insufficient Data",
                False,
                "Eye/iris tracking unavailable." if (not isinstance(gaze_in, dict) or gaze_unavail) else "Collecting open-eye iris frames."
            )
            unavailable_obs.append("Eye Gaze Tracking: Insufficient or unavailable iris data.")

        # --- Module 8: Temporal Analysis (with explicit deduplication) ---
        if isinstance(temp_in, dict) and temp_in.get("status") == "success":
            t_stat = temp_in.get("temporal_status", "Consistent")
            cont_stat = (temp_in.get("tracking_continuity") or {}).get("status", "Stable")
            raw_incons = temp_in.get("detected_inconsistencies") or []

            # Deduplicate items already owned by lip_audio_sync, eye_gaze, or head_rotation
            dedup_incons = [
                msg for msg in raw_incons
                if not any(tok in msg.lower() for tok in ("audio-video", "lip", "iris divergence", "head pose"))
            ]

            if dedup_incons:
                mod_statuses["temporal_analysis"] = self._mod_item(
                    "temporal_analysis", "Temporal Analysis", "Inconsistency", True,
                    dedup_incons[0]
                )
                has_cnn_osc = any("cnn" in m.lower() for m in dedup_incons)
                has_photometric = any(k in m.lower() for m in dedup_incons for k in ("flicker", "landmark", "bounding-box"))
                if has_photometric:
                    triggered.append({
                        "category": "temporal_photometric_warp",
                        "event_name": "Temporal Visual / Landmark Discontinuity",
                        "source_module": "Temporal Analysis",
                        "evidence": "; ".join(dedup_incons[:2]),
                        "reason": "Frame-to-frame facial lighting flicker, bounding-box jump, or landmark warp detected.",
                        "confidence": None,
                        "confidence_calibrated": False,
                        "measured_duration_ms": float(temp_in.get("window_duration_ms") or 0.0),
                    })
                if has_cnn_osc:
                    triggered.append({
                        "category": "temporal_cnn_instability",
                        "event_name": "Abrupt Model Prediction Oscillation",
                        "source_module": "Temporal Analysis",
                        "evidence": "; ".join([m for m in dedup_incons if "cnn" in m.lower()][:2]),
                        "reason": "Deepfake CNN predictions shifted abruptly across consecutive frames.",
                        "confidence": None,
                        "confidence_calibrated": False,
                    })
            elif cont_stat == "Unstable":
                mod_statuses["temporal_analysis"] = self._mod_item(
                    "temporal_analysis", "Temporal Analysis", "Attention", True,
                    "Tracking continuity unstable across recent window."
                )
                triggered.append({
                    "category": "face_tracking_unstable",
                    "event_name": "Unstable Face Tracking Continuity",
                    "source_module": "Temporal Analysis",
                    "evidence": f"Face presence ratio={(temp_in.get('tracking_continuity') or {}).get('face_presence_ratio')}",
                    "reason": "Repeated face tracking interruptions or discontinuities occurred.",
                    "confidence": None,
                    "confidence_calibrated": False,
                })
            else:
                mod_statuses["temporal_analysis"] = self._mod_item(
                    "temporal_analysis", "Temporal Analysis", "Normal", True,
                    f"Consistent ({cont_stat} continuity across {temp_in.get('face_frames_evaluated', 0)} frames)."
                )
                normal_obs.append(f"Temporal Analysis: {t_stat} tracking & facial continuity.")
        else:
            mod_statuses["temporal_analysis"] = self._mod_item(
                "temporal_analysis", "Temporal Analysis", "Insufficient Data", False,
                "Accumulating temporal window observations."
            )
            unavailable_obs.append("Temporal Analysis: Insufficient consecutive frames.")

        # 2. Update bounded stateful event tracker with hysteresis & compute classification
        with self._lock:
            state = self._get_or_create_state(session_id, participant_id)
            seen_cats = set()
            for item in triggered:
                cat = item["category"]
                seen_cats.add(cat)
                self._record_observation(state, now_ms=now_ms, **item)

            self._decay_inactive_events(state, seen_cats, now_ms)

            active_events = list(state["active_events"].values())
            event_history = list(state["event_history"])

            # Count analytical modules with usable signals (excluding face_detection baseline)
            analytical_keys = ("facial_landmarks", "rppg", "deepfake_cnn", "head_rotation", "lip_audio_sync", "eye_gaze", "temporal_analysis")
            active_analytical = sum(1 for k in analytical_keys if mod_statuses[k]["available"])

            strong_escalated = [
                ev for ev in active_events
                if self._classify_strong_category(ev["category"]) and ev["severity"] in ("medium", "high")
            ]
            behavioural_escalated = [
                ev for ev in active_events
                if not self._classify_strong_category(ev["category"]) and ev["severity"] in ("low", "medium", "high")
            ]
            transient_only = [ev for ev in active_events if ev["severity"] == "info"]

            if not face_detected or active_analytical < MIN_ANALYTICAL_MODULES:
                # Only allow escalation if there are ALREADY corroborated strong anomalies despite temporary drop
                if len(strong_escalated) >= 2:
                    risk_level = "HIGH RISK"
                    assess_status = "ready"
                else:
                    risk_level = "INCONCLUSIVE"
                    assess_status = "insufficient_data"
            elif len(strong_escalated) >= 2 or (len(strong_escalated) >= 1 and len(behavioural_escalated) >= 2 and any(e["severity"] == "high" for e in strong_escalated)):
                risk_level = "HIGH RISK"
                assess_status = "ready"
            elif len(strong_escalated) >= 1 or len(behavioural_escalated) >= 1:
                risk_level = "MEDIUM RISK"
                assess_status = "ready"
            else:
                risk_level = "LOW RISK"
                assess_status = "ready"

            prev_level = state["last_risk_level"]
            risk_changed = prev_level is not None and prev_level != risk_level
            # Also mark initial transition out of INCONCLUSIVE into MEDIUM/HIGH RISK as noteworthy
            if prev_level is None and risk_level in ("MEDIUM RISK", "HIGH RISK"):
                risk_changed = True

            state["last_risk_level"] = risk_level

            # Build strictly evidence-backed explanations & summary
            possible_incons = [
                f"{ev['event_name']} ({ev['source_module']}): {ev['evidence']}"
                for ev in active_events
                if ev["severity"] != "info"
            ]
            for tev in transient_only:
                possible_incons.append(
                    f"Transient single-cycle observation — {tev['event_name']}: {tev['evidence']} (monitoring before escalating)."
                )

            explanations = self._build_explanations(
                risk_level=risk_level,
                active_events=active_events,
                active_analytical=active_analytical,
                face_detected=face_detected,
                unavailable_obs=unavailable_obs,
            )

            change_reason = None
            if risk_changed:
                change_reason = explanations[0] if explanations else f"Risk category updated to {risk_level}."

            review_rec = self._build_recommendation(risk_level, active_events)

            risk_score_pct, score_calibrated = self._compute_subanalysis_risk_pct(
                risk_level=risk_level,
                df_in=df_in,
                rppg_in=rppg_in,
                lip_in=lip_in,
                head_in=head_in,
                head_state=head_state,
                extreme_turns=extreme_turns,
                gaze_in=gaze_in,
                lm_jitter=lm_jitter,
                mod_statuses=mod_statuses,
                strong_escalated=strong_escalated,
                behavioural_escalated=behavioural_escalated,
                transient_only=transient_only,
            )

            response = {
                "session_id": session_id,
                "participant_id": participant_id,
                "participant_name": participant_name,
                "role": role,
                "risk_level": risk_level,
                "risk_score_pct": risk_score_pct,
                "score_calibrated": score_calibrated,
                "assessment_status": assess_status,
                "risk_changed": risk_changed,
                "previous_risk_level": prev_level,
                "change_reason": change_reason,
                "active_modules_count": active_analytical + (1 if face_detected else 0),
                "detected_events": active_events,
                "event_history": list(reversed(event_history[-25:])),  # most recent first
                "event_count": len(active_events),
                "module_status": mod_statuses,
                "analysis_summary": {
                    "normal_observations": normal_obs,
                    "possible_inconsistencies": possible_incons,
                    "unavailable_analysis": unavailable_obs,
                    "recommended_manual_review": review_rec,
                },
                "explanations": explanations,
                "timestamp_ms": now_ms,
            }
            state["latest_response"] = response
            return response

    @staticmethod
    def _mod_item(
        key: str,
        name: str,
        status: str,
        available: bool,
        summary: str,
        conf: Optional[float] = None,
        calibrated: bool = False,
        ts: Optional[float] = None,
    ) -> Dict[str, Any]:
        return {
            "module_key": key,
            "module_name": name,
            "status": status,
            "available": available,
            "summary": summary,
            "confidence": round(float(conf), 4) if conf is not None else None,
            "confidence_calibrated": calibrated,
            "timestamp_ms": ts,
        }

    @staticmethod
    def _build_explanations(
        *,
        risk_level: str,
        active_events: List[Dict[str, Any]],
        active_analytical: int,
        face_detected: bool,
        unavailable_obs: List[str],
    ) -> List[str]:
        significant = [ev for ev in active_events if ev["severity"] != "info"]
        if risk_level == "INCONCLUSIVE":
            reasons = []
            if not face_detected:
                reasons.append("No active face detected; sufficient visual evidence is unavailable.")
            else:
                reasons.append(
                    f"Only {active_analytical} analytical module(s) ready (minimum {MIN_ANALYTICAL_MODULES} required for screening)."
                )
            if unavailable_obs:
                reasons.append("Unavailable modules are never penalized as suspicion.")
            return reasons

        if risk_level == "LOW RISK":
            if active_events:
                return [
                    "No sustained inconsistencies detected across active modules (isolated transient variance remains under observation)."
                ]
            return [
                f"All {active_analytical} active screening modules report normal consistency with zero detected anomalies."
            ]

        reasons = [ev["reason"] for ev in significant]
        if not reasons:
            reasons.append("Review triggered due to sustained unusual behavioural or signal observations.")
        return reasons

    @staticmethod
    def _build_recommendation(risk_level: str, active_events: List[Dict[str, Any]]) -> str:
        if risk_level == "HIGH RISK":
            return (
                "High-priority human review recommended: multiple independent biometric or synchronization "
                "indicators recurred over time. Do not rely on automated screening alone."
            )
        if risk_level == "MEDIUM RISK":
            return (
                "Manual interviewer observation recommended: sustained unusual behaviour or single-channel "
                "inconsistency detected. Verify naturally through conversation."
            )
        if risk_level == "LOW RISK":
            return "No immediate manual escalation required; continue standard interview monitoring."
        return "Gather additional unobstructed camera/audio frames before forming any screening judgement."

    @staticmethod
    def _compute_subanalysis_risk_pct(
        *,
        risk_level: str,
        df_in: Any,
        rppg_in: Any,
        lip_in: Any,
        head_in: Any,
        head_state: Optional[str],
        extreme_turns: int,
        gaze_in: Any,
        lm_jitter: Any,
        mod_statuses: Dict[str, Dict[str, Any]],
        strong_escalated: List[Dict[str, Any]],
        behavioural_escalated: List[Dict[str, Any]],
        transient_only: List[Dict[str, Any]],
    ) -> tuple[Optional[float], bool]:
        """Compute deterministic quantitative risk percentage strictly from active sub-analyses."""
        if risk_level == "INCONCLUSIVE":
            return None, False

        score = 0.0

        # 1. Deepfake CNN softmax probability
        if isinstance(df_in, dict) and df_in.get("status") == "success" and df_in.get("fake_probability") is not None:
            fake_p = max(0.0, min(1.0, float(df_in["fake_probability"])))
            if fake_p <= 0.35:
                score += fake_p * 30.0
            else:
                score += fake_p * 52.0

        # 2. PhysNet rPPG physiological confidence variance (never penalize missing)
        if isinstance(rppg_in, dict) and rppg_in.get("status") == "success" and rppg_in.get("signal_available"):
            r_conf = max(0.0, min(1.0, float(rppg_in.get("confidence") if rppg_in.get("confidence") is not None else 0.75)))
            score += (1.0 - r_conf) * 5.0

        # 3. Lip-Audio Synchronization variance
        if isinstance(lip_in, dict) and lip_in.get("status") == "success":
            lip_stat = lip_in.get("lip_tracking_status", "Normal")
            av_stat = lip_in.get("audio_video_sync_status", "Insufficient Data")
            if av_stat == "Possible Inconsistency" or lip_stat == "Possible Inconsistency":
                score += 20.0
            elif lip_in.get("av_correlation") is not None:
                av_corr = max(-1.0, min(1.0, float(lip_in["av_correlation"])))
                score += max(0.0, (1.0 - abs(av_corr)) * 3.0)

        # 4. Facial landmark stability jitter
        if lm_jitter is not None:
            try:
                score += min(6.0, max(0.0, float(lm_jitter)) * 80.0)
            except (TypeError, ValueError):
                pass

        # 5. Head rotation behaviour
        if head_state == "Discontinuous Jump Detected":
            score += 18.0
        elif extreme_turns > 0:
            score += min(14.0, extreme_turns * 3.5)

        # 6. Eye gaze dispersion
        if isinstance(gaze_in, dict) and gaze_in.get("status") == "success":
            look_pct = float(gaze_in.get("look_away_percentage") or 0.0)
            gaze_status = mod_statuses.get("eye_gaze", {}).get("status")
            if gaze_status in ("Inconsistency", "Attention"):
                score += min(14.0, look_pct * 0.25)
            else:
                score += min(3.0, look_pct * 0.05)

        # 7. Temporal & behavioural / strong escalated events
        temp_status = mod_statuses.get("temporal_analysis", {}).get("status")
        if temp_status == "Inconsistency":
            score += 18.0
        elif temp_status == "Attention":
            score += 9.0

        for ev in strong_escalated:
            score += 32.0 if ev.get("severity") == "high" else 24.0
        for ev in behavioural_escalated:
            score += 20.0 if ev.get("severity") in ("medium", "high") else 14.0
        for _ in transient_only:
            score += 6.0

        pct = int(round(score))
        if risk_level == "HIGH RISK":
            pct = max(70, min(99, pct))
        elif risk_level == "MEDIUM RISK":
            pct = max(35, min(68, pct))
        else:
            pct = max(0, min(32, pct))

        return float(pct), True


risk_assessment_service = RiskAssessmentService()
