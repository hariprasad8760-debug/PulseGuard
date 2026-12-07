"""PulseGuard AI - Visual Screen Analysis Service.

Inspects ONLY frames captured from the interviewer-selected shared-screen WebRTC source
without storing raw frames on disk. Uses OpenCV/NumPy structural visual diffs, edge
distribution, luminance shifts, and split/overlay seam analysis to detect visible screen
changes or external overlays cleanly on CPU.
"""
import base64
import logging
import threading
import time
from collections import deque
from typing import Any, Deque, Dict, List, Optional, Tuple

import cv2
import numpy as np

logger = logging.getLogger("pulseguard.screen_analysis")

# Documented thresholds
MAX_WINDOW_FRAMES = 30
SWITCH_DIFF_THRESHOLD = 0.085
UNEXPECTED_CHANGE_THRESHOLD = 0.24
TOP_CHROME_CHANGE_THRESHOLD = 0.14
MIN_FRAME_STDDEV = 3.5


class ScreenAnalysisService:
    """Thread-safe visual screen-change and layout analyzer keyed per (session_id, source_id)."""

    def __init__(self):
        self.is_initialized: bool = False
        self.status: str = "not_implemented"
        self._lock = threading.Lock()
        self._sources: Dict[Tuple[str, str], Dict[str, Any]] = {}

    def initialize(self) -> bool:
        self.is_initialized = True
        self.status = "ready"
        logger.info("Visual Screen Analysis service initialized and ready.")
        return True

    def get_status(self) -> str:
        return self.status

    def reset_source(self, session_id: str, source_id: Optional[str] = None) -> int:
        """Clear stateful baseline when selection changes, screen stops, or call ends."""
        cleared = 0
        with self._lock:
            keys = [
                k for k in self._sources
                if k[0] == session_id and (source_id is None or k[1] == source_id)
            ]
            for k in keys:
                del self._sources[k]
                cleared += 1
        return cleared

    @staticmethod
    def _decode_frame(frame_base64: str) -> Optional[np.ndarray]:
        if not frame_base64 or not isinstance(frame_base64, str):
            return None
        try:
            payload = frame_base64.split(",", 1)[1] if "," in frame_base64 else frame_base64
            raw = base64.b64decode(payload, validate=True)
            arr = np.frombuffer(raw, dtype=np.uint8)
            if arr.size == 0:
                return None
            img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            return img
        except Exception:
            return None

    def analyze_frame(
        self,
        *,
        session_id: str,
        source_id: str,
        source_label: str,
        frame_base64: str,
        display_surface: Optional[str] = None,
        timestamp_ms: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Analyze a single frame for the actively selected shared screen source."""
        if not self.is_initialized:
            self.initialize()

        now_ms = float(timestamp_ms or round(time.time() * 1000.0, 1))
        img = self._decode_frame(frame_base64)
        if img is None or img.size == 0:
            return {
                "status": "unavailable",
                "source_id": source_id,
                "source_label": source_label,
                "analysis_status_label": "SCREEN UNAVAILABLE",
                "activity_state": "Screen Unavailable",
                "unexpected_change_detected": False,
                "application_switch_detected": False,
                "external_overlay_or_split_detected": False,
                "visual_content_profile": "Unavailable",
                "frame_change_score": None,
                "edge_density_score": None,
                "switch_count_in_window": 0,
                "resolution": None,
                "observations": ["Selected shared screen frame could not be decoded or stream ended."],
                "timestamp_ms": now_ms,
            }

        h, w = img.shape[:2]
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        std_val = float(np.std(gray))

        if std_val < MIN_FRAME_STDDEV:
            return {
                "status": "insufficient_data",
                "source_id": source_id,
                "source_label": source_label,
                "analysis_status_label": "ANALYZING",
                "activity_state": "Blank or Static Frame",
                "unexpected_change_detected": False,
                "application_switch_detected": False,
                "external_overlay_or_split_detected": False,
                "visual_content_profile": "Uniform / Blank Screen",
                "frame_change_score": 0.0,
                "edge_density_score": 0.0,
                "switch_count_in_window": 0,
                "resolution": {"width": int(w), "height": int(h)},
                "observations": ["Shared frame is nearly uniform (minimized or idle display)."],
                "timestamp_ms": now_ms,
            }

        # Compact normalized signature (96x54 grayscale + edges) — discarded from memory after window rolls
        small = cv2.resize(gray, (96, 54), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
        edges = cv2.Canny(cv2.resize(gray, (192, 108), interpolation=cv2.INTER_AREA), 60, 160)
        edge_density = float(np.mean(edges > 0))
        mean_luma = float(np.mean(small))

        # HSV saturation to distinguish bright documents / text editors vs rich video/media
        hsv_small = cv2.cvtColor(cv2.resize(img, (96, 54), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2HSV)
        mean_sat = float(np.mean(hsv_small[:, :, 1])) / 255.0

        # Detect prominent vertical split divider (side-by-side windows) or strong floating box edges
        mid_strip = edges[:, 68:124]
        col_edge_profile = np.mean(mid_strip > 0, axis=0)
        vertical_seam_peak = float(np.max(col_edge_profile)) if col_edge_profile.size > 0 else 0.0

        # Detect top window header / tab bar area shift
        top_strip = small[:10, :]

        with self._lock:
            key = (session_id or "default", source_id)
            if key not in self._sources:
                self._sources[key] = {
                    "prev_small": None,
                    "prev_top": None,
                    "switches": deque(maxlen=MAX_WINDOW_FRAMES),
                    "frames_seen": 0,
                }
            state = self._sources[key]
            state["frames_seen"] += 1

            prev_small = state["prev_small"]
            prev_top = state["prev_top"]

            if prev_small is not None and prev_small.shape == small.shape:
                frame_diff = float(np.mean(np.abs(small - prev_small)))
                top_diff = float(np.mean(np.abs(top_strip - prev_top))) if prev_top is not None else frame_diff
            else:
                frame_diff = 0.0
                top_diff = 0.0

            state["prev_small"] = small
            state["prev_top"] = top_strip

            app_switch = frame_diff >= SWITCH_DIFF_THRESHOLD and top_diff >= TOP_CHROME_CHANGE_THRESHOLD
            unexpected_change = frame_diff >= UNEXPECTED_CHANGE_THRESHOLD
            split_or_overlay = vertical_seam_peak >= 0.42

            state["switches"].append(1 if (app_switch or unexpected_change) else 0)
            switch_count = int(sum(state["switches"]))

        if mean_luma >= 0.62 and edge_density >= 0.07:
            content_profile = "Document / Text / Browser Page"
        elif mean_luma < 0.35 and edge_density >= 0.05:
            content_profile = "Dark IDE / Code / Terminal View"
        elif mean_sat >= 0.32:
            content_profile = "Rich Media / Visual External Content"
        else:
            content_profile = "Desktop / General Application UI"

        observations: List[str] = []
        if unexpected_change:
            activity_state = "Unexpected Screen Change"
            observations.append(
                f"Major visible layout transition detected (diff={frame_diff:.2f}); window or view changed."
            )
        elif app_switch:
            activity_state = "Application / Tab Switch Observed"
            observations.append(
                f"Visible window/tab switch observed (frame diff={frame_diff:.2f}, header shift={top_diff:.2f})."
            )
        elif split_or_overlay:
            activity_state = "Split-View / Secondary Window Visible"
            observations.append("Dual-pane split layout or secondary overlay boundary visible on shared screen.")
        else:
            activity_state = "Stable Shared Screen"
            observations.append("Shared display content remains structurally steady.")

        if switch_count >= 3:
            observations.append(f"Multiple visible screen switches ({switch_count}) observed in recent window.")

        surface_txt = f" ({display_surface})" if display_surface else ""
        observations.append(f"Visible profile{surface_txt}: {content_profile} ({w}x{h}).")

        return {
            "status": "success",
            "source_id": source_id,
            "source_label": source_label,
            "analysis_status_label": "ANALYSIS ACTIVE",
            "activity_state": activity_state,
            "unexpected_change_detected": unexpected_change,
            "application_switch_detected": app_switch,
            "external_overlay_or_split_detected": split_or_overlay,
            "visual_content_profile": content_profile,
            "frame_change_score": round(frame_diff, 4),
            "edge_density_score": round(edge_density, 4),
            "switch_count_in_window": switch_count,
            "resolution": {"width": int(w), "height": int(h)},
            "observations": observations,
            "timestamp_ms": now_ms,
        }


screen_analysis_service = ScreenAnalysisService()
