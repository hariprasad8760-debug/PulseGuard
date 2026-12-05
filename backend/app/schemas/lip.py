"""PulseGuard AI - Lip Movement & Audio-Video Synchronization Schemas (Step 5)."""
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class LipFrameInput(BaseModel):
    """Timestamped facial observation for lip movement tracking."""
    timestamp_ms: float = Field(..., description="Frame capture timestamp in milliseconds")
    frame_base64: Optional[str] = Field(
        default=None,
        description="Optional base64 JPEG/PNG frame when landmarks are not pre-extracted"
    )
    face_detected: Optional[bool] = Field(default=None)
    landmarks: Optional[List[Dict[str, float]]] = Field(
        default=None,
        description="Full 478-point MediaPipe landmarks"
    )
    lip_landmarks: Optional[Dict[str, Dict[str, float]]] = Field(
        default=None,
        description="Compact key landmark subset indexed by string ID (61, 291, 13, 14, 82, 87, 312, 317, 0, 17, 33, 263)"
    )
    mouth_opening: Optional[float] = Field(
        default=None,
        description="Optional precomputed inner Mouth Aspect Ratio"
    )
    blur_score: Optional[float] = Field(
        default=None,
        description="Optional image sharpness (Laplacian variance)"
    )


class AudioSampleInput(BaseModel):
    """Timestamped microphone RMS energy observation (never stores raw audio)."""
    timestamp_ms: float = Field(..., description="Audio energy sample timestamp in ms")
    rms_level: float = Field(..., ge=0.0, le=1.0, description="Normalized RMS audio level in [0, 1]")
    speech_active: Optional[bool] = Field(default=None)


class LipAnalyzeRequest(BaseModel):
    """Request payload for POST /api/lip/analyze."""
    session_id: str = Field(default="default", description="Room or call session identifier")
    participant_id: str = Field(default="local", description="Participant identifier")
    frames: List[LipFrameInput] = Field(..., description="Chronological visual observations")
    audio_samples: Optional[List[AudioSampleInput]] = Field(
        default=None,
        description="Corresponding microphone RMS energy samples"
    )
    audio_available: bool = Field(default=False, description="Whether live microphone track is available")
    audio_muted: bool = Field(default=False, description="Whether local microphone is currently muted")
    append_to_session: bool = Field(
        default=False,
        description="Append observations into bounded server session buffer"
    )


class LipResetRequest(BaseModel):
    """Reset request for session lip/audio buffer."""
    session_id: str = Field(default="default")
    participant_id: Optional[str] = Field(default=None)


class LipAnalyzeResponse(BaseModel):
    """Structured response for POST /api/lip/analyze."""
    status: str = Field(..., description="success, insufficient_data, unavailable, or error")
    lip_tracking_status: str = Field(
        ...,
        description="Normal, Possible Inconsistency, Insufficient Data, or Tracking Unavailable"
    )
    audio_video_sync_status: str = Field(
        ...,
        description="Normal, Possible Inconsistency, Insufficient Data, or Tracking Unavailable"
    )
    mouth_activity_state: str = Field(
        ...,
        description="Speaking / Active, Silent / Static, Insufficient Data, or Tracking Unavailable"
    )
    lip_movement_score: Optional[float] = Field(
        default=None,
        description="Normalized lip articulation velocity/activity metric"
    )
    mean_mouth_opening: Optional[float] = Field(
        default=None,
        description="Mean inner Mouth Aspect Ratio across valid face frames"
    )
    opening_closing_cycles: int = Field(default=0)
    speaking_rate_hz: Optional[float] = Field(default=None)
    audio_active_ratio: Optional[float] = Field(default=None)
    av_correlation: Optional[float] = Field(
        default=None,
        description="Envelope normalized cross-correlation in [-1, 1], or null if audio unavailable"
    )
    estimated_av_offset_ms: Optional[float] = Field(
        default=None,
        description="Estimated audio-visual lag in milliseconds (+ means visual lags audio)"
    )
    sync_consistent: Optional[bool] = Field(default=None)
    confidence: Optional[float] = Field(default=None)
    pretrained_av_model_used: bool = Field(
        default=False,
        description="Whether a phoneme-viseme neural model is loaded (False: uses kinematics + RMS correlation)"
    )
    model_info: str = Field(
        default="MediaPipe-478 Lip Kinematics + Envelope Cross-Correlation (CPU)",
        description="Algorithm and landmark method used"
    )
    frames_evaluated: int = Field(default=0)
    face_frames_evaluated: int = Field(default=0)
    low_quality_frames: int = Field(default=0)
    window_duration_ms: float = Field(default=0.0)
    timestamp_ms: float
    warnings: List[str] = Field(default_factory=list)
    scientific_note: str = Field(
        default=(
            "Compares macro mouth opening/closing envelopes against audio RMS energy. "
            "No phoneme-viseme speech verification model is loaded; does not verify exact spoken words."
        )
    )
    message: str
