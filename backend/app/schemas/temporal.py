"""PulseGuard AI - Temporal & Behavioural Analysis Schemas (Step 5)."""
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class TemporalObservationInput(BaseModel):
    """Single timestamped frame or pre-extracted face/model observation."""
    timestamp_ms: float = Field(..., description="Client or server capture timestamp in milliseconds")
    frame_base64: Optional[str] = Field(
        default=None,
        description="Optional base64 JPEG/PNG frame when landmarks or luminance are not pre-extracted"
    )
    face_detected: Optional[bool] = Field(
        default=None,
        description="Whether a face was detected in this frame"
    )
    bounding_box: Optional[Dict[str, float]] = Field(
        default=None,
        description="Normalized face bounding box {x, y, width, height}"
    )
    landmarks: Optional[List[Dict[str, float]]] = Field(
        default=None,
        description="MediaPipe 3D facial landmarks [{x, y, z}, ...]"
    )
    frame_luma: Optional[float] = Field(
        default=None,
        description="Optional global frame mean luminance [0, 255]"
    )
    face_luma: Optional[float] = Field(
        default=None,
        description="Optional face ROI mean luminance [0, 255]"
    )
    rppg_result: Optional[Dict[str, Any]] = Field(
        default=None,
        description="Timestamp-aligned PhysNet rPPG observation payload"
    )
    deepfake_result: Optional[Dict[str, Any]] = Field(
        default=None,
        description="Timestamp-aligned Deepfake CNN observation payload"
    )
    corrupted: bool = Field(
        default=False,
        description="Explicit flag indicating a corrupted or dropped frame"
    )


class TemporalAnalyzeRequest(BaseModel):
    """Request payload for POST /api/temporal/analyze."""
    session_id: str = Field(default="default", description="Room or call session identifier")
    participant_id: str = Field(default="local", description="Tracked participant identifier")
    frames: List[TemporalObservationInput] = Field(
        ...,
        description="One or more chronological frame/feature observations"
    )
    append_to_session: bool = Field(
        default=False,
        description="If true, appends incoming observations to the bounded server-side session buffer"
    )
    latest_rppg: Optional[Dict[str, Any]] = Field(
        default=None,
        description="Latest PhysNet rPPG analysis payload with timestamp metadata"
    )
    latest_deepfake: Optional[Dict[str, Any]] = Field(
        default=None,
        description="Latest Deepfake CNN analysis payload with timestamp metadata"
    )
    latest_lip: Optional[Dict[str, Any]] = Field(
        default=None,
        description="Latest Lip Movement & A/V Sync analysis payload"
    )
    latest_gaze: Optional[Dict[str, Any]] = Field(
        default=None,
        description="Latest Eye Gaze Tracking analysis payload"
    )


class TemporalResetRequest(BaseModel):
    """Request payload for POST /api/temporal/reset."""
    session_id: str = Field(default="default", description="Session identifier to clear")
    participant_id: Optional[str] = Field(
        default=None,
        description="Optional specific participant to reset; clears entire session if omitted"
    )


class TrackingContinuitySummary(BaseModel):
    """Participant face tracking continuity metrics."""
    status: str = Field(..., description="Stable, Intermittent, Unstable, or Insufficient Data")
    face_presence_ratio: Optional[float] = Field(default=None)
    dropout_episodes: int = Field(default=0)
    missing_frame_gaps: int = Field(default=0)
    corrupted_frames: int = Field(default=0)
    sudden_spatial_jumps: int = Field(default=0)
    mean_bbox_iou: Optional[float] = Field(default=None)


class BehaviouralSummary(BaseModel):
    """Facial behaviour observations across eye, expression, and head pose trajectories."""
    movement_consistency: str = Field(
        ...,
        description="Consistent, Normal Variation, Irregular, or Insufficient Data"
    )
    blink_count: int = Field(default=0)
    blinking_pattern: str = Field(default="Insufficient Data")
    expression_variation_detected: bool = Field(default=False)
    head_movement_state: str = Field(default="Insufficient Data")
    lighting_adaptation_detected: bool = Field(default=False)
    landmark_jitter_iod: Optional[float] = Field(
        default=None,
        description="Median rigid-anchor landmark jitter normalized by Inter-Ocular Distance"
    )
    lip_consistency: str = Field(default="Insufficient Data")
    audio_video_sync: str = Field(default="Insufficient Data")
    gaze_pattern: str = Field(default="Insufficient Data")


class ModelAvailabilitySummary(BaseModel):
    """Explicit availability and alignment status of upstream AI modules."""
    face_tracking: str = Field(..., description="Available or Unavailable")
    rppg: str = Field(..., description="Available, Evaluating, Insufficient Data, or Unavailable")
    deepfake_cnn: str = Field(..., description="Available, Insufficient Data, or Unavailable")
    lip_analysis: str = Field(default="Unavailable", description="Available, Insufficient Data, or Unavailable")
    eye_gaze: str = Field(default="Unavailable", description="Available, Insufficient Data, or Unavailable")
    aligned_window_ms: float = Field(default=0.0)


class TimestampedObservation(BaseModel):
    """Individual timestamped behavioural or consistency finding."""
    timestamp_ms: float
    category: str
    severity: str  # "info" | "warning" | "inconsistency"
    detail: str


class TemporalAnalyzeResponse(BaseModel):
    """Structured response for POST /api/temporal/analyze."""
    status: str = Field(..., description="success, insufficient_data, or error")
    temporal_status: str = Field(
        ...,
        description="Consistent, Inconsistencies Detected, or Insufficient Data"
    )
    session_id: str
    participant_id: str
    frames_evaluated: int = Field(default=0)
    face_frames_evaluated: int = Field(default=0)
    window_duration_ms: float = Field(default=0.0)
    processing_time_ms: float = Field(default=0.0)
    tracking_continuity: TrackingContinuitySummary
    facial_behaviour: BehaviouralSummary
    model_availability: ModelAvailabilitySummary
    detected_inconsistencies: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    observations: List[TimestampedObservation] = Field(default_factory=list)
    preserved_outputs: Dict[str, Any] = Field(
        default_factory=dict,
        description="Original preserved outputs from aligned rPPG, Deepfake CNN, and face tracking"
    )
    scientific_note: str = Field(
        default=(
            "Normal blinking, facial expressions, natural head motion, and uniform lighting shifts "
            "are NOT treated as manipulation evidence. Eye blinking or motion alone does not prove authenticity, "
            "and unavailable upstream models are never scored as manipulation."
        )
    )
    message: str
