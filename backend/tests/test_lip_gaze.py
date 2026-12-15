"""Tests for Lip Movement, Audio-Video Sync, Eye Gaze Tracking, and Integrated Temporal Analysis (Step 5).

Covers:
1. Normal speaking with synchronized audio & video (slow & fast speaking speeds)
2. Mouth movement with missing / muted audio
3. Audio-video delay (~450 ms offset) and frozen-lip mismatch
4. Looking toward camera / screen vs looking away (Left, Right, Up, Down) & look-away duration
5. Glasses, low lighting, extreme head rotation, blinks, and tracking loss
6. Integrated Temporal Analysis merging Lip, A/V Sync, Gaze, rPPG, and Deepfake CNN
"""
import os
import base64
import math
import cv2
import numpy as np
from starlette.testclient import TestClient

from app.core.database import init_db
from app.main import app
from app.services.face_service import face_service
from app.services.lip_analysis_service import lip_analysis_service
from app.services.eye_gaze_service import eye_gaze_service

init_db()
client = TestClient(app)
_login = client.post("/api/auth/login", json={"email": "dr.jane.doe@pulseguard.ai", "password": "PulseGuard2026!"})
if _login.status_code == 200:
    client.headers.update({"Authorization": f"Bearer {_login.json()['token']}"})
SAMPLE_FACE_PATH = os.path.join(os.path.dirname(__file__), "sample_face.jpg")


def _get_base_landmarks():
    face_service.initialize()
    img = cv2.imread(SAMPLE_FACE_PATH)
    assert img is not None
    det = face_service.detect_faces_from_image(img, is_bgr=True)
    assert det["face_detected"] is True
    return det["faces"][0]["bounding_box"], det["faces"][0]["landmarks"]


def _make_lip_landmarks(base_lms, mar_opening=0.02):
    lms = [{"x": p["x"], "y": p["y"], "z": p["z"]} for p in base_lms]
    mouth_w = math.hypot(lms[61]["x"] - lms[291]["x"], lms[61]["y"] - lms[291]["y"])
    half_h = 0.5 * mar_opening * mouth_w
    for up, dn in ((13, 14), (82, 87), (312, 317)):
        mid_y = 0.5 * (lms[up]["y"] + lms[dn]["y"])
        lms[up]["y"] = mid_y - half_h
        lms[dn]["y"] = mid_y + half_h
    return {str(idx): lms[idx] for idx in (61, 291, 13, 14, 82, 87, 312, 317, 0, 17, 33, 263)}


def _make_gaze_landmarks(base_lms, iris_h_norm=0.5, iris_v_offset=0.0, closed_eye=False, yaw_offset=0.0):
    lms = [{"x": p["x"], "y": p["y"], "z": p["z"]} for p in base_lms]
    # Center eyes horizontally/vertically around straight baseline
    for c_l, c_r, up, dn, iris_idx in (
        (33, 133, 159, 145, 468),
        (362, 263, 386, 374, 473),
    ):
        lx, ly = lms[c_l]["x"], lms[c_l]["y"]
        rx, ry = lms[c_r]["x"], lms[c_r]["y"]
        lms[iris_idx]["x"] = lx + (rx - lx) * iris_h_norm
        lid_mid_y = 0.5 * (lms[up]["y"] + lms[dn]["y"])
        half_lid = abs(lms[dn]["y"] - lms[up]["y"]) * 0.5
        if closed_eye:
            lms[up]["y"] = lid_mid_y - 0.0005
            lms[dn]["y"] = lid_mid_y + 0.0005
        lms[iris_idx]["y"] = lid_mid_y + iris_v_offset * half_lid

    if yaw_offset != 0.0:
        lms[1]["x"] = 0.5 * (lms[234]["x"] + lms[454]["x"]) + yaw_offset * abs(lms[454]["x"] - lms[234]["x"])
    else:
        # Center nose pose neutrally
        lms[1]["x"] = 0.5 * (lms[234]["x"] + lms[454]["x"])
        lms[1]["y"] = 0.5 * (lms[10]["y"] + lms[152]["y"]) + 0.04 * abs(lms[152]["y"] - lms[10]["y"])

    keys = (33, 133, 159, 145, 158, 153, 362, 263, 386, 374, 385, 380, 468, 473, 1, 10, 152, 234, 454)
    return {str(k): lms[k] for k in keys}


def test_lip_gaze_module_status_ready():
    lip_analysis_service.initialize()
    eye_gaze_service.initialize()
    res = client.get("/api/status")
    assert res.status_code == 200
    mods = res.json()["modules"]
    assert mods["lip_analysis"] == "ready"
    assert mods["eye_gaze"] == "ready"


def test_lip_sync_normal_speaking_multiple_speeds():
    """Verify synchronized speaking at normal and faster articulation rates is classified Normal."""
    _, lms = _get_base_landmarks()

    for freq_hz in (1.5, 3.2):  # slower vs brisk syllable cadence
        frames = []
        audio = []
        for i in range(25):
            t_ms = 1000.0 + i * 100.0
            t_s = i * 0.1
            burst = max(0.0, math.sin(2.0 * math.pi * freq_hz * t_s))
            frames.append({
                "timestamp_ms": t_ms,
                "face_detected": True,
                "lip_landmarks": _make_lip_landmarks(lms, mar_opening=0.03 + 0.22 * burst),
            })
            audio.append({
                "timestamp_ms": t_ms,
                "rms_level": 0.02 + 0.35 * burst,
                "speech_active": burst > 0.25,
            })

        res = client.post(
            "/api/lip/analyze",
            json={
                "session_id": f"sync-{freq_hz}",
                "frames": frames,
                "audio_samples": audio,
                "audio_available": True,
                "audio_muted": False,
            },
        )
        assert res.status_code == 200
        data = res.json()
        assert data["status"] == "success"
        assert data["lip_tracking_status"] == "Normal"
        assert data["audio_video_sync_status"] == "Normal"
        assert data["mouth_activity_state"] == "Speaking / Active"
        assert data["sync_consistent"] is True
        assert data["av_correlation"] >= 0.30
        assert data["pretrained_av_model_used"] is False


def test_lip_sync_missing_or_muted_audio():
    """Mouth movement with missing or muted mic must NEVER claim Possible Inconsistency."""
    _, lms = _get_base_landmarks()
    frames = [
        {
            "timestamp_ms": 1000.0 + i * 150.0,
            "face_detected": True,
            "lip_landmarks": _make_lip_landmarks(lms, mar_opening=0.03 + 0.18 * max(0.0, math.sin(i * 0.8))),
        }
        for i in range(12)
    ]

    r_missing = client.post("/api/lip/analyze", json={"frames": frames, "audio_available": False})
    assert r_missing.status_code == 200
    d1 = r_missing.json()
    assert d1["lip_tracking_status"] == "Normal"
    assert d1["audio_video_sync_status"] == "Insufficient Data"
    assert d1["sync_consistent"] is None

    r_muted = client.post("/api/lip/analyze", json={"frames": frames, "audio_available": True, "audio_muted": True})
    assert r_muted.status_code == 200
    d2 = r_muted.json()
    assert d2["audio_video_sync_status"] == "Insufficient Data"


def test_lip_sync_detects_audio_video_delay_and_frozen_mismatch():
    """Verify clear audio-video timing offset (500 ms lag) and static lips vs speech are flagged."""
    _, lms = _get_base_landmarks()

    # Audio delayed relative to lip bursts by 500 ms over a non-periodic speech envelope
    # (speech active 1.0-2.0s visually vs 1.5-2.5s in audio, silent elsewhere)
    frames = []
    audio = []
    for i in range(32):
        t_ms = i * 100.0
        vis_speech = 1.0 if (6 <= i <= 15) else 0.0
        aud_speech = 1.0 if (11 <= i <= 20) else 0.0
        vis_burst = vis_speech * abs(math.sin(i * 0.9))
        aud_burst = aud_speech * abs(math.sin((i - 5) * 0.9))
        frames.append({
            "timestamp_ms": t_ms,
            "face_detected": True,
            "lip_landmarks": _make_lip_landmarks(lms, mar_opening=0.02 + 0.24 * vis_burst),
        })
        audio.append({"timestamp_ms": t_ms, "rms_level": 0.015 + 0.40 * aud_burst})

    r_delay = client.post(
        "/api/lip/analyze",
        json={"frames": frames, "audio_samples": audio, "audio_available": True, "audio_muted": False},
    )
    assert r_delay.status_code == 200
    d_delay = r_delay.json()
    assert d_delay["audio_video_sync_status"] == "Possible Inconsistency"
    assert d_delay["sync_consistent"] is False
    assert d_delay["estimated_av_offset_ms"] is not None
    assert abs(d_delay["estimated_av_offset_ms"]) >= 250.0

    # Static lips with active speech audio
    frozen_frames = [
        {"timestamp_ms": i * 150.0, "face_detected": True, "lip_landmarks": _make_lip_landmarks(lms, mar_opening=0.02)}
        for i in range(15)
    ]
    loud_audio = [{"timestamp_ms": i * 150.0, "rms_level": 0.28, "speech_active": True} for i in range(15)]
    r_frozen = client.post(
        "/api/lip/analyze",
        json={"frames": frozen_frames, "audio_samples": loud_audio, "audio_available": True, "audio_muted": False},
    )
    assert r_frozen.status_code == 200
    assert r_frozen.json()["audio_video_sync_status"] == "Possible Inconsistency"


def test_lip_and_gaze_end_to_end_raw_images_and_blur():
    """Verify raw base64 frame extraction works for both lip and gaze endpoints."""
    img = cv2.resize(cv2.imread(SAMPLE_FACE_PATH), (320, 240))
    _, buf = cv2.imencode(".jpg", img)
    b64 = base64.b64encode(buf.tobytes()).decode("utf-8")

    # Also test blurry image warning on 1 frame
    blur_img = cv2.GaussianBlur(img, (35, 35), 10)
    _, buf_b = cv2.imencode(".jpg", blur_img)
    b64_blur = base64.b64encode(buf_b.tobytes()).decode("utf-8")

    frames_lip = [{"timestamp_ms": i * 300.0, "frame_base64": b64} for i in range(4)]
    frames_lip.append({"timestamp_ms": 1200.0, "frame_base64": b64_blur})
    r_lip = client.post("/api/lip/analyze", json={"frames": frames_lip, "audio_available": False})
    assert r_lip.status_code == 200
    assert r_lip.json()["status"] == "success"
    assert r_lip.json()["low_quality_frames"] >= 1

    r_gaze = client.post("/api/gaze/analyze", json={"frames": [{"timestamp_ms": i * 300.0, "frame_base64": b64} for i in range(4)]})
    assert r_gaze.status_code == 200
    assert r_gaze.json()["status"] == "success"
    assert r_gaze.json()["gaze_tracking_status"] == "Normal"


def test_eye_gaze_directions_and_look_away_duration():
    """Verify camera/screen gaze vs Left/Right/Up/Down look-away calculation without cheating flags."""
    _, lms = _get_base_landmarks()

    # 1. Looking toward camera
    cam_frames = [
        {"timestamp_ms": i * 300.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.5, iris_v_offset=0.0)}
        for i in range(5)
    ]
    r_cam = client.post("/api/gaze/analyze", json={"frames": cam_frames})
    assert r_cam.status_code == 200
    d_cam = r_cam.json()
    assert d_cam["current_gaze_direction"] == "Toward Camera"
    assert d_cam["on_expected_area"] is True
    assert d_cam["look_away_duration_ms"] == 0.0
    assert d_cam["gaze_tracking_status"] == "Normal"

    # 2. Mix of Toward Camera (2 intervals = 1000ms) and Left (3 intervals = 1500ms) -> right/left transitions
    mixed_frames = [
        {"timestamp_ms": 0.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.5)},
        {"timestamp_ms": 500.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.5)},
        {"timestamp_ms": 1000.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.18)},  # Left
        {"timestamp_ms": 1500.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.18)},
        {"timestamp_ms": 2000.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.82)},  # Right
        {"timestamp_ms": 2500.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.5, iris_v_offset=-0.85)},  # Up
    ]
    r_mix = client.post("/api/gaze/analyze", json={"frames": mixed_frames, "glasses_hint": False})
    assert r_mix.status_code == 200
    d_mix = r_mix.json()
    assert d_mix["status"] == "success"
    assert d_mix["look_away_duration_ms"] >= 1500.0
    assert d_mix["gaze_changes_count"] >= 2
    assert d_mix["gaze_tracking_status"] == "Normal"  # Looking away is NOT marked cheating/inconsistent!


def test_eye_gaze_occlusion_glasses_extreme_turn_and_loss():
    """Verify blinks, extreme head turns, glasses glare hints, and tracking loss are handled safely."""
    _, lms = _get_base_landmarks()

    frames = [
        {"timestamp_ms": 0.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.5), "glasses_hint": True},
        {"timestamp_ms": 300.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, closed_eye=True), "glasses_hint": True},
        {"timestamp_ms": 600.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, yaw_offset=0.50), "glasses_hint": True},
        {"timestamp_ms": 900.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.5), "glasses_hint": True},
        {"timestamp_ms": 1200.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(lms, iris_h_norm=0.5), "glasses_hint": True},
    ]
    res = client.post("/api/gaze/analyze", json={"frames": frames})
    assert res.status_code == 200
    d = res.json()
    assert d["status"] == "success"
    assert d["blink_or_occlusion_frames"] == 1
    assert d["extreme_head_turn_frames"] == 1
    assert any("eyewear" in w.lower() or "turn" in w.lower() for w in d["warnings"])

    # Full face loss
    lost = [{"timestamp_ms": i * 300.0, "face_detected": False} for i in range(4)]
    r_lost = client.post("/api/gaze/analyze", json={"frames": lost})
    assert r_lost.status_code == 200
    assert r_lost.json()["gaze_tracking_status"] == "Tracking Unavailable"


def test_temporal_integrates_lip_gaze_rppg_deepfake():
    """Verify temporal analysis consumes Lip & Gaze alongside Face, rPPG, and Deepfake CNN."""
    bbox, lms = _get_base_landmarks()
    frames = [
        {"timestamp_ms": i * 800.0, "face_detected": True, "bounding_box": bbox, "landmarks": lms}
        for i in range(5)
    ]

    lip_ok = {"status": "success", "lip_tracking_status": "Normal", "audio_video_sync_status": "Normal", "timestamp_ms": 3200.0}
    gaze_away = {"status": "success", "gaze_tracking_status": "Normal", "current_gaze_direction": "Left", "look_away_duration_ms": 3500.0, "timestamp_ms": 3200.0}
    rppg_ok = {"status": "success", "signal_available": True, "heart_rate_bpm": 70.0, "analyzed_at_ms": 3200.0}
    df_ok = {"status": "success", "prediction": "Potentially Real", "fake_probability": 0.12, "analyzed_at_ms": 3200.0}

    r_ok = client.post(
        "/api/temporal/analyze",
        json={
            "session_id": "test-integ",
            "frames": frames,
            "latest_rppg": rppg_ok,
            "latest_deepfake": df_ok,
            "latest_lip": lip_ok,
            "latest_gaze": gaze_away,
        },
    )
    assert r_ok.status_code == 200
    d = r_ok.json()
    assert d["temporal_status"] == "Consistent"
    assert d["model_availability"]["lip_analysis"] == "Available"
    assert d["model_availability"]["eye_gaze"] == "Available"
    assert d["facial_behaviour"]["lip_consistency"] == "Normal"
    assert d["facial_behaviour"]["audio_video_sync"] == "Normal"
    assert "Left" in d["facial_behaviour"]["gaze_pattern"]

    # Now supply an A/V sync mismatch -> temporal flags inconsistency
    lip_bad = {
        "status": "success",
        "lip_tracking_status": "Normal",
        "audio_video_sync_status": "Possible Inconsistency",
        "message": "Possible audio-video delay detected (~480 ms).",
        "timestamp_ms": 3200.0,
    }
    r_bad = client.post(
        "/api/temporal/analyze",
        json={"session_id": "test-integ-bad", "frames": frames, "latest_lip": lip_bad},
    )
    assert r_bad.status_code == 200
    assert r_bad.json()["temporal_status"] == "Inconsistencies Detected"
