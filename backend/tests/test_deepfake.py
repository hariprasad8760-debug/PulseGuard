"""Tests for Deepfake Detection CNN Service and API (Step 4).

Covers:
- Pretrained EfficientNet-B4 checkpoint loading and compatibility
- Honest behavior when checkpoint weights are missing
- Valid face frame inference (real sample face)
- Synthetic artifacted face test & CPU latency measurement
- No-face frame handling (insufficient_data / Inconclusive)
- Invalid, empty, tiny, and oversized payload error handling
- Status endpoint verification
"""
import os
import base64
import cv2
import numpy as np
from starlette.testclient import TestClient

from app.core.database import init_db
from app.main import app
from app.services.deepfake_service import DeepfakeDetectionService, deepfake_service

init_db()
client = TestClient(app)
_login = client.post("/api/auth/login", json={"email": "dr.jane.doe@pulseguard.ai", "password": "PulseGuard2026!"})
if _login.status_code == 200:
    client.headers.update({"Authorization": f"Bearer {_login.json()['token']}"})

SAMPLE_FACE_PATH = os.path.join(os.path.dirname(__file__), "sample_face.jpg")


def test_deepfake_service_initialization():
    """Verify pretrained EfficientNet-B4 checkpoint loads with strict key matching."""
    ok = deepfake_service.initialize()
    assert ok is True
    assert deepfake_service.is_initialized is True
    assert deepfake_service.get_status() == "ready"
    assert deepfake_service.model is not None
    assert deepfake_service.model_metadata["architecture"] == "timm/efficientnet_b4"
    assert deepfake_service.model_metadata["license"] == "MIT"
    assert deepfake_service.model_metadata["parameters"] == 17552202


def test_deepfake_missing_weights_behavior():
    """Verify missing weights never fall back to random weights or fabricated predictions."""
    svc = DeepfakeDetectionService(checkpoint_path="nonexistent_checkpoint_12345.safetensors")
    ok = svc.initialize()
    assert ok is False
    assert svc.is_initialized is False
    assert svc.get_status() == "missing_weights"

    blank = np.full((224, 224, 3), 120, dtype=np.uint8)
    result = svc.evaluate_image(blank)
    assert result["status"] == "error"
    assert result["prediction"] == "Model Unavailable"
    assert result["real_probability"] is None
    assert result["fake_probability"] is None
    assert result["confidence"] is None


def test_deepfake_status_endpoint():
    """Verify GET /api/status reports deepfake_detection as ready."""
    deepfake_service.initialize()
    response = client.get("/api/status")
    assert response.status_code == 200
    data = response.json()
    assert data["modules"]["deepfake_detection"] == "ready"


def test_deepfake_analyze_valid_face_frame():
    """Verify POST /api/deepfake/analyze processes a valid face frame and returns probabilities."""
    assert os.path.exists(SAMPLE_FACE_PATH), "sample_face.jpg must exist for deepfake API testing"
    with open(SAMPLE_FACE_PATH, "rb") as f:
        b64_str = base64.b64encode(f.read()).decode("utf-8")

    response = client.post(
        "/api/deepfake/analyze",
        json={"frame_base64": f"data:image/jpeg;base64,{b64_str}", "session_id": "test-room"}
    )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "success"
    assert data["model_status"] == "ready"
    assert data["face_detected"] is True
    assert data["prediction"] in ("Potentially Real", "Potentially Manipulated", "Inconclusive")
    assert 0.0 <= data["real_probability"] <= 1.0
    assert 0.0 <= data["fake_probability"] <= 1.0
    assert abs((data["real_probability"] + data["fake_probability"]) - 1.0) < 0.01
    assert data["manipulation_score"] == data["fake_probability"]
    assert 0.0 <= data["confidence"] <= 1.0
    assert data["confidence_calibrated"] is False
    assert data["processing_time_ms"] > 0.0
    assert data["analyzed_at_ms"] is not None


def test_deepfake_analyze_synthetic_boundary_artifact():
    """Verify CNN inference handles a face crop containing synthetic blending seam artifacts."""
    assert os.path.exists(SAMPLE_FACE_PATH)
    img = cv2.imread(SAMPLE_FACE_PATH)
    assert img is not None
    h, w = img.shape[:2]

    # Introduce an artificial face-swap seam & mismatched color/blur patch inside central region
    artifact_img = img.copy()
    cy1, cy2 = int(h * 0.25), int(h * 0.72)
    cx1, cx2 = int(w * 0.30), int(w * 0.70)
    patch = cv2.GaussianBlur(artifact_img[cy1:cy2, cx1:cx2], (21, 21), 8)
    patch = np.clip(patch.astype(np.int16) + np.array([25, -20, 30], dtype=np.int16), 0, 255).astype(np.uint8)
    artifact_img[cy1:cy2, cx1:cx2] = patch

    _, buf = cv2.imencode(".jpg", artifact_img)
    b64_str = base64.b64encode(buf.tobytes()).decode("utf-8")

    response = client.post(
        "/api/deepfake/analyze",
        json={
            "frame_base64": b64_str,
            "bounding_box": {"x": 0.2, "y": 0.1, "width": 0.6, "height": 0.8},
        }
    )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "success"
    assert data["face_detected"] is True
    assert data["prediction"] in ("Potentially Real", "Potentially Manipulated", "Inconclusive")
    assert 0.0 <= data["fake_probability"] <= 1.0
    assert data["processing_time_ms"] > 0.0


def test_deepfake_analyze_no_face_returns_inconclusive():
    """Verify a valid frame with no face does not force a deepfake prediction."""
    blank = np.full((240, 320, 3), 128, dtype=np.uint8)
    _, buf = cv2.imencode(".jpg", blank)
    b64_str = base64.b64encode(buf.tobytes()).decode("utf-8")

    response = client.post("/api/deepfake/analyze", json={"frame_base64": b64_str})
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "insufficient_data"
    assert data["face_detected"] is False
    assert data["prediction"] == "Inconclusive"
    assert data["real_probability"] is None
    assert data["fake_probability"] is None
    assert data["confidence"] is None


def test_deepfake_analyze_invalid_inputs():
    """Verify empty, corrupted, tiny, and oversized payloads return proper 4xx errors."""
    # Empty frame
    r1 = client.post("/api/deepfake/analyze", json={"frame_base64": ""})
    assert r1.status_code == 400

    # Invalid base64
    r2 = client.post("/api/deepfake/analyze", json={"frame_base64": "not-valid-base64!!!"})
    assert r2.status_code == 400

    # Tiny image (< 16x16)
    tiny = np.zeros((8, 8, 3), dtype=np.uint8)
    _, buf = cv2.imencode(".png", tiny)
    tiny_b64 = base64.b64encode(buf.tobytes()).decode("utf-8")
    r3 = client.post("/api/deepfake/analyze", json={"frame_base64": tiny_b64})
    assert r3.status_code == 400

    # Oversized (> 5MB)
    oversized = "A" * (6 * 1024 * 1024)
    r4 = client.post("/api/deepfake/analyze", json={"frame_base64": oversized})
    assert r4.status_code == 413
