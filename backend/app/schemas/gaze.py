"""PulseGuard AI - Eye Gaze Tracking Schemas (Step 5)."""
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class GazeFrameInput(BaseModel):
    """Timestamped facial/iris observation for eye gaze tracking."""
    timestamp_ms: float = Field(..., description="Frame capture timestamp in milliseconds")
    frame_base64: Optional[str] = Field(
        default=None,
        description="Optional base64 JPEG/PNG frame when landmarks are not pre-extracted"
    )
    face_detected: Optional[bool] = Field(default=None)
    bounding_box: Optional[Dict[str, float]] = Field(default=None)
    landmarks: Optional[List[Dict[str, float]]] = Field(
        default=None,
        description="Full 478-point MediaPipe landmarks including irises (468-477)"
    )
    eye_landmarks: Optional[Dict[str, Dict[str, float]]] = Field(
        default=None,
        description="Compact key eye, iris, and head-pose landmarks indexed by string ID"
    )
    glasses_hint: Optional[bool] = Field(
        default=None,
        description="Optional indicator for eyewear/glare detection"
    )


class GazeAnalyzeRequest(BaseModel):
    """Request payload for POST /api/gaze/analyze."""
    session_id: str = Field(default="default")
    participant_id: str = Field(default="local")
    frames: List[GazeFrameInput]
    append_to_session: bool = Field(default=False)


class GazeResetRequest(BaseModel):
    """Reset request for session eye gaze buffer."""
    session_id: str = Field(default="default")
    participant_id: Optional[str] = Field(default=None)


class GazeAnalyzeResponse(BaseModel):
    """Structured response for POST /api/gaze/analyze."""
    status: str = Field(..., description="success, insufficient_data, unavailable, or error")
    gaze_tracking_status: str = Field(
        ...,
        description="Normal, Possible Inconsistency, Insufficient Data, or Tracking Unavailable"
    )
    current_gaze_direction: str = Field(
        ...,
        description="Toward Camera, Toward Screen, Left, Right, Up, Down, Tracking Unavailable, or Insufficient Data"
    )
    on_expected_area: Optional[bool] = Field(
        default=None,
        description="True when gaze is Toward Camera or Toward Screen"
    )
    look_away_duration_ms: float = Field(
        default=0.0,
        description="Cumulative time spent looking Left, Right, Up, or Down in window"
    )
    look_away_percentage: Optional[float] = Field(default=None)
    total_tracked_duration_ms: float = Field(default=0.0)
    gaze_changes_count: int = Field(default=0)
    blink_or_occlusion_frames: int = Field(default=0)
    extreme_head_turn_frames: int = Field(default=0)
    horizontal_gaze_ratio: Optional[float] = Field(default=None)
    vertical_gaze_ratio: Optional[float] = Field(default=None)
    confidence: Optional[float] = Field(default=None)
    gaze_timeline: List[Dict[str, Any]] = Field(default_factory=list)
    frames_evaluated: int = Field(default=0)
    valid_gaze_frames: int = Field(default=0)
    timestamp_ms: float
    warnings: List[str] = Field(default_factory=list)
    scientific_note: str = Field(
        default=(
            "Eye gaze direction is an approximate geometric estimate from 2D webcam iris/eyelid landmarks. "
            "Looking away may reflect normal multitasking, lighting glare, or head movement and is NEVER proof of cheating or fraud."
        )
    )
    message: str
