"""Tests for Pre-Interview Voice Baseline Verification."""
import base64
import math
import numpy as np
from starlette.testclient import TestClient

from app.main import app
from app.services.voice_verification_service import voice_verification_service

client = TestClient(app)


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


def test_eye_calibration_endpoints_removed():
    """Verify removed eye calibration routes return 404 and are absent from /api/status."""
    assert client.post("/api/calibration/eye/step", json={}).status_code == 404
    assert client.post("/api/calibration/eye/monitor", json={}).status_code == 404
    assert client.post("/api/calibration/eye/reset", json={}).status_code == 404
    status_mods = client.get("/api/status").json()["modules"]
    assert "voice_verification" not in status_mods
    assert "eye_calibration" not in status_mods
    assert "eye_gaze" not in status_mods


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
        assert ed["clarity_score_pct"] >= 60
        assert ed["clarity_label"] in ("Crystal Clear", "Clear Voice Baseline", "Acceptable Clarity")
        assert ed["candidate_name"] == "Alex Vance"

        # 3. Natural loudness, speed & pitch variation from same speaker -> verified, NO false alert
        spk_a_var = _synth_voice_pcm_b64(126.0, [(510, 125), (1470, 185), (2460, 225)], dur=2.5, gain=0.70, speed=1.4, vibrato=0.04)
        same_res = client.post(
            "/api/voice/verify",
            json={"session_id": sid, "participant_id": pid, "sample_rate": 16000, "pcm_f32_base64": spk_a_var},
        )
        assert same_res.status_code == 200
        sd = same_res.json()
        assert sd["verified"] is True
        assert sd["voice_match_detected"] is True
        assert sd["match_label"] == "Voice Matched"
        assert sd["similarity_pct"] >= 65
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
        assert d2["voice_match_detected"] is False
        assert d2["match_label"] == "Other Voice Detected"
        assert d2["should_alert"] is True
        assert d2["alert_type"] == "speaker_mismatch"
        assert d2["alert_message"] == "Voice Alert: The detected speaker voice does not match the initial voice baseline."
    finally:
        voice_verification_service.reset_session(sid, pid)
