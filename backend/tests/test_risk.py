"""Tests for Unified AI Risk Assessment Engine and API (Step 6).

Covers:
1. All modules reporting normal results -> LOW RISK
2. Insufficient modules / no face -> INCONCLUSIVE (never penalizes missing models)
3. Deepfake model unavailable + rPPG insufficient data -> still LOW RISK if valid remaining modules normal
4. One isolated unusual CNN/sync event -> remains LOW RISK (single-frame guard)
5. Repeated unusual events -> escalates to MEDIUM RISK with explanation & duration
6. Multiple strong independent indicators -> HIGH RISK
7. Lip-audio mismatch, extended head rotation, extended look-away events
8. Risk category transition tracking (`risk_changed`) & deduplication
9. GET /api/risk/latest/{session_id} and POST /api/risk/reset
"""
from starlette.testclient import TestClient
from app.core.database import init_db
from app.main import app
from app.services.risk_assessment_service import risk_assessment_service

init_db()
client = TestClient(app)
_login = client.post("/api/auth/login", json={"email": "dr.jane.doe@pulseguard.ai", "password": "PulseGuard2026!"})
if _login.status_code == 200:
    client.headers.update({"Authorization": f"Bearer {_login.json()['token']}"})


def _normal_payload(session_id="risk-test", participant_id="cand-1", ts=1000.0):
    return {
        "session_id": session_id,
        "participant_id": participant_id,
        "participant_name": "Candidate A",
        "role": "candidate",
        "timestamp_ms": ts,
        "face_detection": {"face_detected": True, "face_count": 1, "faces": [{"landmark_count": 478}], "timestamp": ts / 1000.0},
        "facial_landmarks": {"landmark_count": 478},
        "rppg": {"status": "success", "signal_available": True, "heart_rate_bpm": 72.0, "signal_quality": "high", "confidence": 0.78, "analyzed_at_ms": ts},
        "deepfake_cnn": {"status": "success", "prediction": "Potentially Real", "real_probability": 0.94, "fake_probability": 0.06, "confidence": 0.94, "confidence_calibrated": False, "analyzed_at_ms": ts},
        "head_rotation": {"head_movement_state": "Steady Frontal Pose", "extreme_head_turn_frames": 0},
        "lip_audio_sync": {"status": "success", "lip_tracking_status": "Normal", "audio_video_sync_status": "Normal", "mouth_activity_state": "Speaking / Active", "av_correlation": 0.65, "estimated_av_offset_ms": 50.0, "confidence": 0.85, "window_duration_ms": 2000.0, "timestamp_ms": ts},
        "eye_gaze": {"status": "success", "gaze_tracking_status": "Normal", "current_gaze_direction": "Toward Camera", "look_away_duration_ms": 0.0, "look_away_percentage": 0.0, "confidence": 0.82, "timestamp_ms": ts},
        "temporal_analysis": {"status": "success", "temporal_status": "Consistent", "tracking_continuity": {"status": "Stable", "face_presence_ratio": 1.0}, "facial_behaviour": {"head_movement_state": "Steady Frontal Pose", "landmark_jitter_iod": 0.01}, "detected_inconsistencies": [], "face_frames_evaluated": 8},
    }


def test_risk_service_status_ready():
    risk_assessment_service.initialize()
    res = client.get("/api/status")
    assert res.status_code == 200
    assert res.json()["modules"]["risk_assessment"] == "ready"


def test_risk_all_normal_returns_low_risk():
    sid = "test-normal"
    client.post("/api/risk/reset", json={"session_id": sid})
    res = client.post("/api/risk/assess", json=_normal_payload(sid))
    assert res.status_code == 200
    d = res.json()
    assert d["risk_level"] == "LOW RISK"
    assert d["score_calibrated"] is True
    assert isinstance(d["risk_score_pct"], (int, float))
    assert 0 <= d["risk_score_pct"] <= 32
    assert d["assessment_status"] == "ready"
    assert d["event_count"] == 0
    assert len(d["module_status"]) == 8
    assert len(d["analysis_summary"]["normal_observations"]) >= 5


def test_risk_insufficient_and_missing_modules_never_penalized():
    sid = "test-missing"
    client.post("/api/risk/reset", json={"session_id": sid})

    # 1. No face & no modules -> INCONCLUSIVE
    r_inc = client.post("/api/risk/assess", json={"session_id": sid, "timestamp_ms": 1000.0})
    assert r_inc.status_code == 200
    assert r_inc.json()["risk_level"] == "INCONCLUSIVE"
    assert r_inc.json()["risk_score_pct"] is None
    assert r_inc.json()["event_count"] == 0

    # 2. Deepfake model unavailable + rPPG insufficient_data, remaining modules normal -> LOW RISK (not penalized!)
    p = _normal_payload(sid, ts=2000.0)
    p["deepfake_cnn"] = {"status": "error", "prediction": "Model Unavailable"}
    p["rppg"] = {"status": "insufficient_data", "signal_available": False}
    r_partial = client.post("/api/risk/assess", json=p)
    assert r_partial.status_code == 200
    d = r_partial.json()
    assert d["risk_level"] == "LOW RISK"
    assert d["module_status"]["deepfake_cnn"]["status"] == "Unavailable"
    assert d["module_status"]["rppg"]["status"] == "Insufficient Data"
    assert len(d["analysis_summary"]["unavailable_analysis"]) >= 2


def test_risk_isolated_vs_repeated_cnn_and_multi_indicator_escalation():
    sid = "test-escalate"
    client.post("/api/risk/reset", json={"session_id": sid})

    # 1. Baseline LOW RISK
    r0 = client.post("/api/risk/assess", json=_normal_payload(sid, ts=1000.0)).json()
    assert r0["risk_level"] == "LOW RISK"
    assert r0["risk_changed"] is False

    # 2. ONE isolated unusual CNN frame -> stays LOW RISK (single-frame guard!)
    p1 = _normal_payload(sid, ts=2500.0)
    p1["deepfake_cnn"] = {"status": "success", "prediction": "Potentially Manipulated", "fake_probability": 0.85, "real_probability": 0.15, "confidence": 0.85, "confidence_calibrated": False, "analyzed_at_ms": 2500.0}
    r1 = client.post("/api/risk/assess", json=p1).json()
    assert r1["risk_level"] == "LOW RISK"
    assert r1["score_calibrated"] is True
    assert 0 <= r1["risk_score_pct"] <= 32
    assert r1["risk_score_pct"] > r0["risk_score_pct"]
    assert r1["risk_changed"] is False

    # 3. Repeated CNN manipulation on second frame -> MEDIUM RISK & risk_changed=True
    p2 = _normal_payload(sid, ts=4200.0)
    p2["deepfake_cnn"] = {"status": "success", "prediction": "Potentially Manipulated", "fake_probability": 0.88, "real_probability": 0.12, "confidence": 0.88, "confidence_calibrated": False, "analyzed_at_ms": 4200.0}
    r2 = client.post("/api/risk/assess", json=p2).json()
    assert r2["risk_level"] == "MEDIUM RISK"
    assert r2["score_calibrated"] is True
    assert 35 <= r2["risk_score_pct"] <= 68
    assert r2["risk_changed"] is True
    assert r2["previous_risk_level"] == "LOW RISK"
    assert r2["change_reason"] is not None

    # Same state repeated -> risk_changed=False (prevents notification spam!)
    r2_same = client.post("/api/risk/assess", json={**p2, "timestamp_ms": 5800.0}).json()
    assert r2_same["risk_level"] == "MEDIUM RISK"
    assert r2_same["risk_changed"] is False

    # 4. Add independent Lip-Audio Mismatch (repeated) -> HIGH RISK
    p3 = {**p2, "timestamp_ms": 7000.0}
    p3["lip_audio_sync"] = {"status": "success", "lip_tracking_status": "Normal", "audio_video_sync_status": "Possible Inconsistency", "estimated_av_offset_ms": 450.0, "av_correlation": 0.45, "confidence": 0.8, "window_duration_ms": 2200.0, "timestamp_ms": 7000.0, "message": "Audio-video delay detected (~450 ms)."}
    r3 = client.post("/api/risk/assess", json=p3).json()
    assert r3["risk_level"] == "HIGH RISK"
    assert r3["score_calibrated"] is True
    assert 70 <= r3["risk_score_pct"] <= 99
    assert r3["risk_changed"] is True
    assert r3["event_count"] >= 2


def test_risk_deduplication_and_behavioural_events():
    """Verify A/V mismatch isn't double-counted by temporal and extended look-away/head-rotation escalate cleanly."""
    sid = "test-behav"
    client.post("/api/risk/reset", json={"session_id": sid})

    # Extended looking-away (6.0s) + Extended head rotation (5.0s) -> MEDIUM RISK, 2 distinct events
    p = _normal_payload(sid, ts=1000.0)
    p["eye_gaze"] = {"status": "success", "gaze_tracking_status": "Normal", "current_gaze_direction": "Left", "look_away_duration_ms": 6200.0, "look_away_percentage": 68.0, "confidence": 0.82, "timestamp_ms": 1000.0}
    p["head_rotation"] = {"head_movement_state": "Natural Head Motion", "extreme_head_turn_frames": 4, "extended_rotation_ms": 5200.0}
    # Temporal echoes both A/V and gaze wording — ensure temporal doesn't duplicate
    p["lip_audio_sync"] = {"status": "success", "lip_tracking_status": "Normal", "audio_video_sync_status": "Possible Inconsistency", "estimated_av_offset_ms": 400.0, "window_duration_ms": 2000.0, "timestamp_ms": 1000.0}
    p["temporal_analysis"] = {"status": "success", "temporal_status": "Inconsistencies Detected", "tracking_continuity": {"status": "Stable"}, "facial_behaviour": {"head_movement_state": "Natural Head Motion"}, "detected_inconsistencies": ["Possible audio-video delay detected (~400 ms)."]}

    res = client.post("/api/risk/assess", json=p).json()
    # Lip-audio mismatch + extended look-away + extended head rotation (still only 1 strong manipulation/sync category, so MEDIUM RISK)
    assert res["risk_level"] == "MEDIUM RISK"
    cats = [e["category"] for e in res["detected_events"]]
    assert "extended_look_away" in cats
    assert "extended_head_rotation" in cats
    assert "lip_audio_mismatch" in cats
    assert "temporal_photometric_warp" not in cats  # deduplicated cleanly!

    # Check GET /api/risk/latest/{session_id} and POST /api/risk/reset
    latest = client.get(f"/api/risk/latest/{sid}").json()
    assert latest["risk_level"] == "MEDIUM RISK"
    assert len(latest["event_history"]) >= 3

    reset = client.post("/api/risk/reset", json={"session_id": sid}).json()
    assert reset["status"] == "ok"
    assert reset["cleared_sessions"] == 1
    after = client.get(f"/api/risk/latest/{sid}").json()
    assert after["risk_level"] == "INCONCLUSIVE"
