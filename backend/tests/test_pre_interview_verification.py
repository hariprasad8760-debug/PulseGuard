"""Tests for Pre-Interview Eye Movement Calibration & Voice Baseline Verification."""
import base64
import math
import os
import cv2
import numpy as np
from starlette.testclient import TestClient

from app.main import app
from app.services.eye_calibration_service import eye_calibration_service
from app.services.face_service import face_service
from app.services.voice_verification_service import voice_verification_service

client = TestClient(app)
SAMPLE_FACE_PATH = os.path.join(os.path.dirname(__file__), "sample_face.jpg")


def _get_base_landmarks():
    face_service.initialize()
    img = cv2.imread(SAMPLE_FACE_PATH)
    det = face_service.detect_faces_from_image(img, is_bgr=True)
    assert det["face_detected"] is True
    return det["faces"][0]["landmarks"]


def _make_gaze_landmarks(base_lms, iris_h_norm=0.5, iris_v_offset=0.0, closed_eye=False):
    lms = [{"x": p["x"], "y": p["y"], "z": p["z"]} for p in base_lms]
    for c_l, c_r, up, dn, iris_idx in (
        (33, 133, 159, 145, 468),
        (362, 263, 386, 374, 473),
    ):
        lx, rx = lms[c_l]["x"], lms[c_r]["x"]
        lms[iris_idx]["x"] = lx + (rx - lx) * iris_h_norm
        lid_mid_y = 0.5 * (lms[up]["y"] + lms[dn]["y"])
        half_lid = abs(lms[dn]["y"] - lms[up]["y"]) * 0.5
        if closed_eye:
            lms[up]["y"] = lid_mid_y - 0.0005
            lms[dn]["y"] = lid_mid_y + 0.0005
        lms[iris_idx]["y"] = lid_mid_y + iris_v_offset * half_lid

    lms[1]["x"] = 0.5 * (lms[234]["x"] + lms[454]["x"])
    lms[1]["y"] = 0.5 * (lms[10]["y"] + lms[152]["y"]) + 0.04 * abs(lms[152]["y"] - lms[10]["y"])
    keys = (33, 133, 159, 145, 158, 153, 362, 263, 386, 374, 385, 380, 468, 473, 1, 10, 152, 234, 454)
    return {str(k): lms[k] for k in keys}


def _synth_voice_pcm_b64(f0, formants, dur=3.0, gain=0.25, speed=1.0, vibrato=0.0, noise_std=0.0, sr=16000):
    t = np.linspace(0, dur, int(sr * dur), endpoint=False, dtype=np.float32)
    f_t = f0 * (1.0 + vibrato * np.sin(2.0 * np.pi * 1.4 * t))
    phase = 2.0 * np.pi * np.cumsum(f_t) / sr
    sig = np.zeros_like(t)
    for k in range(1, 20):
        freq = k * f0
        amp = sum(math.exp(-0.5 * ((freq - fmt) / bw) ** 2) for fmt, bw in formants)
        sig += (amp / (k ** 0.7)) * np.sin(k * phase)
    env = 0.5 + 0.5 * np.sin(2.0 * np.pi * 2.1 * speed * t)
    wav = gain * (sig / (np.max(np.abs(sig)) + 1e-6)) * (0.2 + 0.8 * env)
    if noise_std > 0.0:
        rng = np.random.default_rng(42)
        wav = wav + rng.normal(0.0, noise_std, size=wav.size).astype(np.float32)
    return base64.b64encode(wav.astype(np.float32).tobytes()).decode("ascii")


def test_eye_calibration_9_points_and_independent_monitoring():
    """Verify 9-point sequential eye calibration, eye zoom boxes, corner/cardinal alerts, blink/confidence immunity, and Risk isolation."""
    base_lms = _get_base_landmarks()
    sid = "cal-room-1"
    pid = "candidate-test"
    eye_calibration_service.reset_session(sid, pid)

    try:
        # Wrong gaze on top_left fails cleanly and refuses to advance
        bad_tl = client.post(
            "/api/calibration/eye/step",
            json={
                "session_id": sid,
                "participant_id": pid,
                "target_direction": "top_left",
                "mirrored": False,
                "frames": [
                    {"timestamp_ms": i * 220.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.80, iris_v_offset=0.80)}
                    for i in range(3)
                ],
            },
        )
        assert bad_tl.status_code == 200
        bad_json = bad_tl.json()
        assert bad_json["verified"] is False
        assert bad_json["status"] == "retry"
        assert bad_json["eye_tracking"]["detected"] is True
        assert bad_json["eye_tracking"]["eye_region_box"] is not None

        # Complete all 9 points sequentially
        steps_9 = [
            ("top_left", 0.34, -0.42),
            ("top_center", 0.50, -0.45),
            ("top_right", 0.66, -0.42),
            ("left_center", 0.32, 0.0),
            ("center", 0.50, 0.0),
            ("right_center", 0.68, 0.0),
            ("bottom_left", 0.34, 0.45),
            ("bottom_center", 0.50, 0.48),
            ("bottom_right", 0.66, 0.45),
        ]
        for idx, (direction, h_norm, v_off) in enumerate(steps_9):
            res = client.post(
                "/api/calibration/eye/step",
                json={
                    "session_id": sid,
                    "participant_id": pid,
                    "target_direction": direction,
                    "mirrored": False,
                    "frames": [
                        {"timestamp_ms": i * 200.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=h_norm, iris_v_offset=v_off)}
                        for i in range(3)
                    ],
                },
            )
            assert res.status_code == 200
            d = res.json()
            assert d["verified"] is True, f"Point {direction} failed: {d}"
            assert direction in d["completed_directions"]
            assert d["eye_tracking"]["left_iris"] is not None
            assert d["eye_tracking"]["right_iris"] is not None
            if idx == len(steps_9) - 1:
                assert d["all_completed"] is True
                assert d["message"] == "Eye Calibration Completed Successfully."
                assert d["calibration_reference"] is not None
                assert d["calibration_reference"]["bounds"]["left"] < 0

        # Inside screen perimeter (e.g. near Top-Left of screen) + natural blink -> NO alert
        norm_res = client.post(
            "/api/calibration/eye/monitor",
            json={
                "session_id": sid,
                "participant_id": pid,
                "candidate_name": "Alex Vance",
                "include_name_in_alert": True,
                "mirrored": False,
                "look_away_threshold_ms": 1800.0,
                "frames": [
                    {"timestamp_ms": 1000.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.40, iris_v_offset=-0.25)},
                    {"timestamp_ms": 1350.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, closed_eye=True)},
                    {"timestamp_ms": 1700.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.50, iris_v_offset=0.0)},
                ],
            },
        )
        assert norm_res.status_code == 200
        assert norm_res.json()["should_alert"] is False

        # Brief look-away (< 1.8s threshold) -> NO alert
        brief_res = client.post(
            "/api/calibration/eye/monitor",
            json={
                "session_id": sid,
                "participant_id": pid,
                "candidate_name": "Alex Vance",
                "include_name_in_alert": True,
                "mirrored": False,
                "look_away_threshold_ms": 1800.0,
                "frames": [
                    {"timestamp_ms": 3000.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.10, iris_v_offset=0.0)},
                    {"timestamp_ms": 3700.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.10, iris_v_offset=0.0)},
                ],
            },
        )
        assert brief_res.json()["should_alert"] is False

        # Sustained outside-screen deviation -> triggers named corner alert cleanly, deduplicates, then clears on return
        sustained_tl = client.post(
            "/api/calibration/eye/monitor",
            json={
                "session_id": sid,
                "participant_id": pid,
                "candidate_name": "Alex Vance",
                "include_name_in_alert": True,
                "mirrored": False,
                "look_away_threshold_ms": 1800.0,
                "alert_cooldown_ms": 10000.0,
                "frames": [
                    {"timestamp_ms": 4800.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.10, iris_v_offset=-0.92)},
                    {"timestamp_ms": 5400.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.10, iris_v_offset=-0.92)},
                    {"timestamp_ms": 6000.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.10, iris_v_offset=-0.92)},
                ],
            },
        ).json()
        assert sustained_tl["should_alert"] is True
        assert sustained_tl["direction_key"] == "top_left"
        assert sustained_tl["alert_message"] == "Eye Alert: Alex Vance is looking towards the Top-Left."

        # Immediate duplicate call inside continuous event does NOT re-trigger
        dup_call = client.post(
            "/api/calibration/eye/monitor",
            json={
                "session_id": sid,
                "participant_id": pid,
                "candidate_name": "Alex Vance",
                "include_name_in_alert": True,
                "mirrored": False,
                "look_away_threshold_ms": 1800.0,
                "alert_cooldown_ms": 10000.0,
                "frames": [
                    {"timestamp_ms": 6600.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.10, iris_v_offset=-0.92)},
                ],
            },
        )
        assert dup_call.json()["should_alert"] is False

        # Looking back at screen clears alert condition immediately
        back_res = client.post(
            "/api/calibration/eye/monitor",
            json={
                "session_id": sid,
                "participant_id": pid,
                "mirrored": False,
                "look_away_threshold_ms": 1800.0,
                "frames": [
                    {"timestamp_ms": 7200.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=0.50, iris_v_offset=0.0)},
                ],
            },
        )
        assert back_res.json()["alert_cleared"] is True

        # Verify Right, Top, Bottom, Top-Right, Bottom-Right directional alerts
        for dir_key, h_n, v_o, expected_label in (
            ("right", 0.90, 0.0, "Right"),
            ("up", 0.50, -0.92, "Top"),
            ("down", 0.50, 0.95, "Bottom"),
            ("bottom_right", 0.90, 0.95, "Bottom-Right"),
        ):
            sub_pid = f"{pid}-{dir_key}"
            eye_calibration_service.reset_session(sid, sub_pid)
            for c_dir, ch, cv in steps_9:
                eye_calibration_service.calibrate_step(
                    sid,
                    sub_pid,
                    c_dir,
                    [{"timestamp_ms": i * 180.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=ch, iris_v_offset=cv)} for i in range(2)],
                    mirrored=False,
                )
            d_res = client.post(
                "/api/calibration/eye/monitor",
                json={
                    "session_id": sid,
                    "participant_id": sub_pid,
                    "candidate_name": "Priya Menon",
                    "include_name_in_alert": True,
                    "mirrored": False,
                    "look_away_threshold_ms": 1500.0,
                    "frames": [
                        {"timestamp_ms": 1000.0 + idx * 550.0, "face_detected": True, "eye_landmarks": _make_gaze_landmarks(base_lms, iris_h_norm=h_n, iris_v_offset=v_o)}
                        for idx in range(5)
                    ],
                },
            ).json()
            assert d_res["should_alert"] is True
            assert d_res["direction_key"] == dir_key
            assert d_res["alert_message"] == f"Eye Alert: Priya Menon is looking towards the {expected_label}."

        # Natural head tilt without eye look-away must stay stable on screen
        lms_tilt = _make_gaze_landmarks(base_lms, iris_h_norm=0.50, iris_v_offset=0.0)
        lms_tilt["1"]["x"] = float(lms_tilt["1"]["x"]) + 0.03 * abs(float(lms_tilt["454"]["x"]) - float(lms_tilt["234"]["x"]))
        tilt_res = eye_calibration_service.monitor_gaze(
            session_id=sid,
            participant_id=pid,
            candidate_name="Alex Vance",
            include_name_in_alert=True,
            mirrored=False,
            look_away_threshold_ms=1500.0,
            frames=[
                {"timestamp_ms": 18000.0 + idx * 500.0, "face_detected": True, "eye_landmarks": lms_tilt}
                for idx in range(5)
            ],
        )
        assert tilt_res["should_alert"] is False

        # Unreliable / missing frames return unreliable status instead of false look-away
        for ts_u in (30000.0, 31000.0, 32000.0):
            unrel_res = eye_calibration_service.monitor_gaze(
                session_id=sid,
                participant_id=pid,
                mirrored=False,
                frames=[{"timestamp_ms": ts_u, "face_detected": False}],
            )
        assert unrel_res["status"] == "unreliable"
        assert unrel_res["should_alert"] is False
        assert unrel_res["verification_status"] is not None

        # Fast single-face eye region zoom box + landmark extraction works on real sample face
        sample_img = cv2.imread(SAMPLE_FACE_PATH)
        fast_det = face_service.detect_eye_region_fast(sample_img, is_bgr=True)
        assert fast_det["face_detected"] is True
        assert fast_det["eye_landmarks"] is not None and "468" in fast_det["eye_landmarks"]
        assert fast_det["eye_region_box"] is not None
        assert fast_det["left_eye_box"] is not None and fast_det["right_eye_box"] is not None

        # Ensure /api/status Model Status modules remained completely unchanged (strict UI separation)
        status_mods = client.get("/api/status").json()["modules"]
        assert "voice_verification" not in status_mods
        assert "eye_calibration" not in status_mods
    finally:
        eye_calibration_service.reset_session(sid, pid)


def test_voice_baseline_and_speaker_verification():
    """Verify Resemblyzer GE2E voice enrollment, same-speaker tolerance, mismatch confirmation, silence & noise safety."""
    sid = "voice-room-1"
    pid = "candidate-voice"
    voice_verification_service.reset_session(sid, pid)

    try:
        # 1. Silent enrollment rejected cleanly
        silent_b64 = base64.b64encode(np.zeros(16000 * 2, dtype=np.float32).tobytes()).decode("ascii")
        bad_enroll = client.post(
            "/api/voice/baseline",
            json={"session_id": sid, "participant_id": pid, "sample_rate": 16000, "pcm_f32_base64": silent_b64},
        )
        assert bad_enroll.status_code == 200
        assert bad_enroll.json()["baseline_recorded"] is False

        # 2. Valid baseline enrollment (Speaker A)
        spk_a_base = _synth_voice_pcm_b64(118.0, [(500, 120), (1450, 180), (2450, 220)], dur=3.5, gain=0.25)
        ok_enroll = client.post(
            "/api/voice/baseline",
            json={
                "session_id": sid,
                "participant_id": pid,
                "candidate_name": "Alex Vance",
                "sample_rate": 16000,
                "pcm_f32_base64": spk_a_base,
            },
        )
        assert ok_enroll.status_code == 200
        ed = ok_enroll.json()
        assert ed["baseline_recorded"] is True
        assert ed["embedding_dim"] == 256
        assert ed["model_name"] == "Resemblyzer GE2E"
        assert ed["message"] == "Voice Baseline Successfully Recorded"

        # 3. Natural loudness, speed & pitch variation from same speaker -> verified, NO false alert
        spk_a_var = _synth_voice_pcm_b64(126.0, [(510, 125), (1470, 185), (2460, 225)], dur=2.5, gain=0.70, speed=1.4, vibrato=0.04)
        same_res = client.post(
            "/api/voice/verify",
            json={"session_id": sid, "participant_id": pid, "sample_rate": 16000, "pcm_f32_base64": spk_a_var},
        )
        assert same_res.status_code == 200
        sd = same_res.json()
        assert sd["verified"] is True
        assert sd["should_alert"] is False
        assert sd["similarity_score"] >= 0.65

        # 4. Silence during call -> ignored calmly, NO alert
        sil_ver = client.post(
            "/api/voice/verify",
            json={"session_id": sid, "participant_id": pid, "sample_rate": 16000, "pcm_f32_base64": silent_b64},
        )
        assert sil_ver.json()["status"] == "silence"
        assert sil_ver.json()["should_alert"] is False

        # 5. Severe background noise -> inconclusive (never declares speaker mismatch!)
        noisy_b64 = _synth_voice_pcm_b64(118.0, [(500, 120), (1450, 180)], dur=2.4, gain=0.06, noise_std=0.25)
        noisy_1 = client.post("/api/voice/verify", json={"session_id": sid, "participant_id": pid, "sample_rate": 16000, "pcm_f32_base64": noisy_b64})
        noisy_2 = client.post("/api/voice/verify", json={"session_id": sid, "participant_id": pid, "sample_rate": 16000, "pcm_f32_base64": noisy_b64})
        assert noisy_1.json()["status"] == "inconclusive"
        assert noisy_2.json()["status"] == "inconclusive"
        assert noisy_2.json()["should_alert"] is True
        assert noisy_2.json()["alert_type"] == "inconclusive"
        assert noisy_2.json()["alert_message"] == "Voice Verification: Unable to verify the current audio."

        # 6. Different speaker (Speaker B) requires multi-segment confirmation (no 1-segment false trigger)
        spk_b_diff = _synth_voice_pcm_b64(225.0, [(750, 140), (2100, 200), (3150, 250)], dur=2.5, gain=0.28)
        m1 = client.post("/api/voice/verify", json={"session_id": sid, "participant_id": pid, "sample_rate": 16000, "pcm_f32_base64": spk_b_diff})
        assert m1.json()["should_alert"] is False  # Single segment not enough to alert

        m2 = client.post("/api/voice/verify", json={"session_id": sid, "participant_id": pid, "sample_rate": 16000, "pcm_f32_base64": spk_b_diff})
        d2 = m2.json()
        assert d2["status"] == "mismatch"
        assert d2["should_alert"] is True
        assert d2["alert_type"] == "speaker_mismatch"
        assert d2["alert_message"] == "Voice Alert: The detected speaker voice does not match the initial voice baseline."
    finally:
        voice_verification_service.reset_session(sid, pid)
