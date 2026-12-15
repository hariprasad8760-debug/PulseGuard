"""Tests for Shared Screen Analysis Engine and API."""
import base64
import cv2
import numpy as np
from starlette.testclient import TestClient

from app.core.database import init_db
from app.main import app
from app.services.screen_analysis_service import screen_analysis_service

init_db()
client = TestClient(app)
_login = client.post("/api/auth/login", json={"email": "dr.jane.doe@pulseguard.ai", "password": "PulseGuard2026!"})
if _login.status_code == 200:
    client.headers.update({"Authorization": f"Bearer {_login.json()['token']}"})


def _encode_bgr(img: np.ndarray) -> str:
    _, buf = cv2.imencode(".jpg", img)
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("utf-8")


def _make_workspace_image(mode: str = "editor", seed: int = 0) -> np.ndarray:
    img = np.zeros((180, 320, 3), dtype=np.uint8)
    if mode == "editor":
        img[:, :] = (32, 36, 44)
        img[:22, :] = (24, 26, 32)
        for y in range(36, 165, 16):
            length = 80 + ((y + seed * 17) % 140)
            cv2.rectangle(img, (24, y), (24 + length, y + 6), (170, 210, 240), -1)
    elif mode == "browser":
        img[:, :] = (242, 244, 248)
        img[:28, :] = (210, 216, 226)
        cv2.rectangle(img, (20, 42), (300, 155), (255, 255, 255), -1)
        for y in range(52, 145, 14):
            cv2.rectangle(img, (32, y), (270, y + 6), (60, 70, 90), -1)
    elif mode == "split":
        img[:, :] = (240, 242, 246)
        img[:, 160:] = (28, 32, 42)
        cv2.line(img, (160, 0), (160, 180), (255, 255, 255), 3)
        for y in range(25, 165, 18):
            cv2.rectangle(img, (18, y), (140, y + 7), (70, 80, 95), -1)
            cv2.rectangle(img, (176, y), (295, y + 7), (150, 220, 255), -1)
    elif mode == "blank":
        img[:, :] = (20, 20, 20)
    return img


def test_screen_status_ready():
    screen_analysis_service.initialize()
    res = client.get("/api/status")
    assert res.status_code == 200
    assert res.json()["modules"]["screen_analysis"] == "ready"


def test_screen_steady_then_unexpected_switch_and_source_isolation():
    sid = "screen-test-1"
    client.post("/api/screen/reset", json={"session_id": sid})

    f1 = _encode_bgr(_make_workspace_image("editor", seed=1))
    r1 = client.post(
        "/api/screen/analyze",
        json={
            "session_id": sid,
            "source_id": "src-1",
            "source_label": "Screen 1",
            "display_surface": "monitor",
            "frame_base64": f1,
            "timestamp_ms": 1000.0,
        },
    )
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["status"] == "success"
    assert d1["source_id"] == "src-1"
    assert d1["analysis_status_label"] == "ANALYSIS ACTIVE"
    assert d1["unexpected_change_detected"] is False

    # Same workspace slightly updated -> steady
    f2 = _encode_bgr(_make_workspace_image("editor", seed=2))
    r2 = client.post(
        "/api/screen/analyze",
        json={
            "session_id": sid,
            "source_id": "src-1",
            "source_label": "Screen 1",
            "frame_base64": f2,
            "timestamp_ms": 3000.0,
        },
    )
    assert r2.status_code == 200
    assert r2.json()["unexpected_change_detected"] is False

    # Switch to completely different external bright browser document -> detects unexpected change
    f3 = _encode_bgr(_make_workspace_image("browser"))
    r3 = client.post(
        "/api/screen/analyze",
        json={
            "session_id": sid,
            "source_id": "src-1",
            "source_label": "Screen 1",
            "frame_base64": f3,
            "timestamp_ms": 5000.0,
        },
    ).json()
    assert r3["unexpected_change_detected"] is True
    assert r3["switch_count_in_window"] >= 1
    assert "Document" in r3["visual_content_profile"]

    # Analyzing a DIFFERENT source_id ("src-2") keeps independent baseline (no false switch alert!)
    r_src2 = client.post(
        "/api/screen/analyze",
        json={
            "session_id": sid,
            "source_id": "src-2",
            "source_label": "Screen 2",
            "frame_base64": _encode_bgr(_make_workspace_image("editor", seed=1)),
            "timestamp_ms": 5500.0,
        },
    ).json()
    assert r_src2["source_id"] == "src-2"
    assert r_src2["unexpected_change_detected"] is False


def test_screen_split_view_blank_and_unavailable_handling():
    sid = "screen-test-edge"
    client.post("/api/screen/reset", json={"session_id": sid})

    # Split-pane detection
    r_split = client.post(
        "/api/screen/analyze",
        json={
            "session_id": sid,
            "source_id": "src-split",
            "source_label": "Monitor Screen 1",
            "frame_base64": _encode_bgr(_make_workspace_image("split")),
            "timestamp_ms": 1000.0,
        },
    ).json()
    assert r_split["status"] == "success"
    assert r_split["external_overlay_or_split_detected"] is True

    # Blank / minimized frame
    r_blank = client.post(
        "/api/screen/analyze",
        json={
            "session_id": sid,
            "source_id": "src-split",
            "source_label": "Monitor Screen 1",
            "frame_base64": _encode_bgr(_make_workspace_image("blank")),
            "timestamp_ms": 2000.0,
        },
    ).json()
    assert r_blank["status"] == "insufficient_data"
    assert r_blank["analysis_status_label"] == "ANALYZING"

    # Corrupted frame -> SCREEN UNAVAILABLE
    r_bad = client.post(
        "/api/screen/analyze",
        json={
            "session_id": sid,
            "source_id": "src-split",
            "source_label": "Monitor Screen 1",
            "frame_base64": "data:image/jpeg;base64,NOTVALID",
            "timestamp_ms": 3000.0,
        },
    ).json()
    assert r_bad["status"] == "unavailable"
    assert r_bad["analysis_status_label"] == "SCREEN UNAVAILABLE"

    # Reset clears session state cleanly
    reset_res = client.post("/api/screen/reset", json={"session_id": sid}).json()
    assert reset_res["status"] == "ok"
    assert reset_res["cleared_sources"] == 1
