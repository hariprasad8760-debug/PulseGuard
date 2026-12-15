"""Tests for Temporal & Behavioural Analysis Service and API (Step 5).

Covers all required scenarios:
1. Normal continuous face movement
2. Blinking and facial expressions (not flagged as manipulation)
3. Smooth natural head movement vs abrupt pose discontinuities
4. Temporary face-tracking loss (dropout tolerance)
5. Ambient lighting changes vs isolated facial-region flicker
6. Missing frames (timing gaps) and corrupted frames
7. Unavailable rPPG results
8. Unavailable Deepfake CNN results
9. End-to-end raw video frame testing (coherent sequence vs synthetic flicker)
10. Insufficient data, session buffering/reset, and status endpoint
"""
import os
import base64
import cv2
import numpy as np
from starlette.testclient import TestClient

from app.core.database import init_db
from app.main import app
from app.services.face_service import face_service
from app.services.temporal_analysis_service import temporal_service

init_db()
client = TestClient(app)
_login = client.post("/api/auth/login", json={"email": "dr.jane.doe@pulseguard.ai", "password": "PulseGuard2026!"})
if _login.status_code == 200:
    client.headers.update({"Authorization": f"Bearer {_login.json()['token']}"})

SAMPLE_FACE_PATH = os.path.join(os.path.dirname(__file__), "sample_face.jpg")


def _load_base_landmarks():
    """Extract canonical 478 landmarks from sample_face.jpg for realistic geometric tests."""
    face_service.initialize()
    img = cv2.imread(SAMPLE_FACE_PATH)
    assert img is not None, "sample_face.jpg must exist"
    det = face_service.detect_faces_from_image(img, is_bgr=True)
    assert det["face_detected"] is True
    face = det["faces"][0]
    return face["bounding_box"], face["landmarks"]


def _clone_landmarks(lms, dx=0.0, dy=0.0, blink=False, open_mouth=False, yaw_shift=0.0, warp_eye=False):
    cloned = [{"x": p["x"] + dx, "y": p["y"] + dy, "z": p["z"]} for p in lms]
    if blink:
        # Bring upper/lower eyelids together for natural blink (EAR drops below threshold)
        for up, dn in ((159, 145), (158, 153), (386, 374), (385, 380)):
            mid_y = 0.5 * (cloned[up]["y"] + cloned[dn]["y"])
            cloned[up]["y"] = mid_y - 0.001
            cloned[dn]["y"] = mid_y + 0.001
    if open_mouth:
        cloned[13]["y"] -= 0.015
        cloned[14]["y"] += 0.018
    if yaw_shift != 0.0:
        cloned[1]["x"] += yaw_shift
        cloned[6]["x"] += yaw_shift * 0.5
    if warp_eye:
        # Sudden unnatural non-rigid warp of rigid eye/nose anchors
        cloned[33]["y"] -= 0.06
        cloned[263]["y"] += 0.06
        cloned[1]["x"] += 0.08
    return cloned


def test_temporal_service_status():
    """Verify GET /api/status reports temporal_analysis as ready."""
    temporal_service.initialize()
    res = client.get("/api/status")
    assert res.status_code == 200
    assert res.json()["modules"]["temporal_analysis"] == "ready"


def test_temporal_insufficient_data_and_empty_validation():
    """Verify < 4 frames returns Insufficient Data and empty frames returns 400."""
    r_empty = client.post("/api/temporal/analyze", json={"frames": []})
    assert r_empty.status_code == 400

    bbox, lms = _load_base_landmarks()
    r_short = client.post(
        "/api/temporal/analyze",
        json={
            "session_id": "test-short",
            "frames": [
                {"timestamp_ms": 1000.0 + i * 1000.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms}
                for i in range(2)
            ],
        },
    )
    assert r_short.status_code == 200
    data = r_short.json()
    assert data["status"] == "insufficient_data"
    assert data["temporal_status"] == "Insufficient Data"
    assert data["tracking_continuity"]["status"] == "Insufficient Data"
    assert data["facial_behaviour"]["movement_consistency"] == "Insufficient Data"


def test_temporal_normal_continuous_movement():
    """1. Smooth continuous face movement must remain Consistent with Stable tracking."""
    bbox, lms = _load_base_landmarks()
    frames = []
    for i in range(6):
        shift = i * 0.015
        b = {**bbox, "x": round(bbox["x"] + shift, 4)}
        frames.append({
            "timestamp_ms": 1000.0 + i * 1000.0,
            "face_detected": True,
            "bounding_box": b,
            "landmarks": _clone_landmarks(lms, dx=shift),
            "frame_luma": 120.0,
            "face_luma": 135.0,
        })

    res = client.post("/api/temporal/analyze", json={"session_id": "test-move", "frames": frames})
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "success"
    assert data["temporal_status"] == "Consistent"
    assert data["tracking_continuity"]["status"] == "Stable"
    assert data["detected_inconsistencies"] == []


def test_temporal_blinking_and_expressions_normal():
    """2. Natural blinking and mouth expressions must NOT be treated as manipulation."""
    bbox, lms = _load_base_landmarks()
    frames = []
    for i in range(7):
        is_blink = (i == 2 or i == 5)
        is_mouth = (i == 3 or i == 4)
        frames.append({
            "timestamp_ms": 1000.0 + i * 500.0,
            "face_detected": True,
            "bounding_box": bbox,
            "landmarks": _clone_landmarks(lms, blink=is_blink, open_mouth=is_mouth),
        })

    res = client.post("/api/temporal/analyze", json={"session_id": "test-blink", "frames": frames})
    assert res.status_code == 200
    data = res.json()
    assert data["temporal_status"] == "Consistent"
    assert data["facial_behaviour"]["blink_count"] >= 1
    assert data["facial_behaviour"]["expression_variation_detected"] is True
    assert data["facial_behaviour"]["movement_consistency"] == "Normal Variation"
    assert data["detected_inconsistencies"] == []


def test_temporal_smooth_head_movement():
    """3. Smooth natural head turn must be reported as Natural Head Motion and Consistent."""
    bbox, lms = _load_base_landmarks()
    frames = []
    for i in range(6):
        yaw_step = i * 0.008
        frames.append({
            "timestamp_ms": 1000.0 + i * 600.0,
            "face_detected": True,
            "bounding_box": bbox,
            "landmarks": _clone_landmarks(lms, yaw_shift=yaw_step),
        })

    res = client.post("/api/temporal/analyze", json={"session_id": "test-head", "frames": frames})
    assert res.status_code == 200
    data = res.json()
    assert data["temporal_status"] == "Consistent"
    assert data["facial_behaviour"]["head_movement_state"] == "Natural Head Motion"
    assert data["detected_inconsistencies"] == []


def test_temporal_temporary_tracking_loss():
    """4. Temporary face-tracking loss sets Continuity=Intermittent with warning, NOT deepfake alarm."""
    bbox, lms = _load_base_landmarks()
    frames = [
        {"timestamp_ms": 1000.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms},
        {"timestamp_ms": 2000.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms},
        {"timestamp_ms": 3000.0, "face_detected": False},
        {"timestamp_ms": 4000.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms},
        {"timestamp_ms": 5000.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms},
    ]

    res = client.post("/api/temporal/analyze", json={"session_id": "test-dropout", "frames": frames})
    assert res.status_code == 200
    data = res.json()
    assert data["temporal_status"] == "Consistent"
    assert data["tracking_continuity"]["status"] == "Intermittent"
    assert data["tracking_continuity"]["dropout_episodes"] == 1
    assert any("dropout" in w.lower() for w in data["warnings"])
    assert data["detected_inconsistencies"] == []


def test_temporal_ambient_lighting_vs_isolated_flicker():
    """5. Coherent global lighting shifts are Consistent; isolated face-ROI flicker is flagged."""
    bbox, lms = _load_base_landmarks()

    # Coherent ambient lighting adaptation
    coherent_frames = [
        {
            "timestamp_ms": 1000.0 + i * 1000.0,
            "face_detected": True,
            "bounding_box": bbox,
            "landmarks": lms,
            "frame_luma": 100.0 + (22.0 if i >= 3 else 0.0),
            "face_luma": 115.0 + (20.0 if i >= 3 else 0.0),
        }
        for i in range(6)
    ]
    res_coherent = client.post("/api/temporal/analyze", json={"session_id": "test-light-ok", "frames": coherent_frames})
    assert res_coherent.status_code == 200
    d_ok = res_coherent.json()
    assert d_ok["temporal_status"] == "Consistent"
    assert d_ok["facial_behaviour"]["lighting_adaptation_detected"] is True
    assert d_ok["detected_inconsistencies"] == []

    # Isolated face-region photometric flicker while background stays steady
    flicker_frames = [
        {
            "timestamp_ms": 1000.0 + i * 1000.0,
            "face_detected": True,
            "bounding_box": bbox,
            "landmarks": lms,
            "frame_luma": 105.0,
            "face_luma": 115.0 + (38.0 if i == 3 else 0.0),
        }
        for i in range(6)
    ]
    res_flicker = client.post("/api/temporal/analyze", json={"session_id": "test-flicker", "frames": flicker_frames})
    assert res_flicker.status_code == 200
    d_bad = res_flicker.json()
    assert d_bad["temporal_status"] == "Inconsistencies Detected"
    assert any("luminance flicker" in inc.lower() for inc in d_bad["detected_inconsistencies"])


def test_temporal_missing_corrupted_and_unavailable_models():
    """6, 7, 8. Missing timing gaps, corrupted frames, and unavailable rPPG/CNN must NOT fake anomalies."""
    bbox, lms = _load_base_landmarks()
    frames = [
        {"timestamp_ms": 1000.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms},
        {"timestamp_ms": 2000.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms},
        {"timestamp_ms": 2500.0, "corrupted": True},
        {"timestamp_ms": 7500.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms},  # 5.5s missing gap
        {"timestamp_ms": 8500.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms},
    ]

    res = client.post(
        "/api/temporal/analyze",
        json={
            "session_id": "test-unavail",
            "frames": frames,
            "latest_rppg": None,
            "latest_deepfake": None,
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["temporal_status"] == "Consistent"
    assert data["tracking_continuity"]["corrupted_frames"] == 1
    assert data["tracking_continuity"]["missing_frame_gaps"] >= 1
    assert data["model_availability"]["rppg"] == "Unavailable"
    assert data["model_availability"]["deepfake_cnn"] == "Unavailable"
    assert data["detected_inconsistencies"] == []


def test_temporal_detects_landmark_warp_and_cnn_instability():
    """9. Abrupt landmark warp & CNN probability oscillation are flagged as inconsistencies."""
    bbox, lms = _load_base_landmarks()
    frames = [
        {
            "timestamp_ms": 1000.0,
            "face_detected": True,
            "bounding_box": bbox,
            "landmarks": lms,
            "deepfake_result": {"status": "success", "prediction": "Potentially Real", "fake_probability": 0.08},
        },
        {
            "timestamp_ms": 2000.0,
            "face_detected": True,
            "bounding_box": bbox,
            "landmarks": _clone_landmarks(lms, warp_eye=True),
            "deepfake_result": {"status": "success", "prediction": "Potentially Manipulated", "fake_probability": 0.89},
        },
        {
            "timestamp_ms": 3000.0,
            "face_detected": True,
            "bounding_box": bbox,
            "landmarks": lms,
            "deepfake_result": {"status": "success", "prediction": "Potentially Real", "fake_probability": 0.12},
        },
        {
            "timestamp_ms": 4000.0,
            "face_detected": True,
            "bounding_box": bbox,
            "landmarks": lms,
            "deepfake_result": {"status": "success", "prediction": "Potentially Manipulated", "fake_probability": 0.85},
        },
    ]

    res = client.post("/api/temporal/analyze", json={"session_id": "test-anom", "frames": frames})
    assert res.status_code == 200
    data = res.json()
    assert data["temporal_status"] == "Inconsistencies Detected"
    assert data["facial_behaviour"]["movement_consistency"] == "Irregular"
    assert len(data["detected_inconsistencies"]) >= 2


def test_temporal_end_to_end_raw_frames_and_session_reset():
    """9 & 10. End-to-end streaming raw base64 frames + session reset lifecycle."""
    img = cv2.imread(SAMPLE_FACE_PATH)
    assert img is not None
    small = cv2.resize(img, (320, 240))
    _, buf = cv2.imencode(".jpg", small)
    b64 = base64.b64encode(buf.tobytes()).decode("utf-8")

    sid = "test-live-session"
    client.post("/api/temporal/reset", json={"session_id": sid})

    # Stream 4 incremental frames using append_to_session=True
    last_data = None
    for i in range(4):
        r = client.post(
            "/api/temporal/analyze",
            json={
                "session_id": sid,
                "participant_id": "peer-a",
                "append_to_session": True,
                "frames": [{"timestamp_ms": 1000.0 + i * 1000.0, "frame_base64": b64}],
            },
        )
        assert r.status_code == 200
        last_data = r.json()

    assert last_data is not None
    assert last_data["status"] == "success"
    assert last_data["frames_evaluated"] == 4
    assert last_data["face_frames_evaluated"] == 4
    assert last_data["temporal_status"] == "Consistent"

    # Reset history cleanly
    reset_res = client.post("/api/temporal/reset", json={"session_id": sid})
    assert reset_res.status_code == 200
    assert reset_res.json()["cleared_buffers"] == 1
