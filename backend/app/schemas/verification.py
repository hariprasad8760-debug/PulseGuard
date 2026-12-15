"""Schemas for Pre-Interview Eye Calibration & Voice Baseline Verification."""
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class CalibrationFrameInput(BaseModel):
    timestamp_ms: Optional[float] = None
    frame_base64: Optional[str] = None
    face_detected: Optional[bool] = None
    landmarks: Optional[List[Dict[str, float]]] = None
    eye_landmarks: Optional[Dict[str, Dict[str, float]]] = None


class EyeCalibrationStepRequest(BaseModel):
    session_id: str = Field(default="default")
    participant_id: str = Field(default="local")
    target_direction: str = Field(
        ...,
        description="top_left | top_center | top_right | left_center | center | right_center | bottom_left | bottom_center | bottom_right",
    )
    frames: List[CalibrationFrameInput]
    mirrored: bool = Field(default=True)


class EyeCalibrationStepResponse(BaseModel):
    status: str
    verified: bool
    target_direction: str
    completed_directions: List[str]
    all_completed: bool
    measured_h: Optional[float] = None
    measured_v: Optional[float] = None
    confidence: float = 0.0
    message: str
    eye_tracking: Optional[Dict[str, Any]] = None
    calibration_reference: Optional[Dict[str, Any]] = None


class EyeMonitorRequest(BaseModel):
    session_id: str = Field(default="default")
    participant_id: str = Field(default="local")
    candidate_name: Optional[str] = None
    include_name_in_alert: bool = Field(default=False)
    frames: List[CalibrationFrameInput]
    mirrored: bool = Field(default=True)
    look_away_threshold_ms: float = Field(default=2800.0, ge=500.0, le=30000.0)
    alert_cooldown_ms: float = Field(default=12000.0, ge=1000.0, le=120000.0)


class EyeMonitorResponse(BaseModel):
    status: str
    gaze_direction: str
    direction_key: Optional[str] = None
    confidence: float = 0.0
    verification_status: Optional[str] = None
    sustained_away_ms: float
    threshold_ms: float
    should_alert: bool
    condition_active: bool
    alert_cleared: bool
    alert_message: Optional[str] = None
    calibrated: bool = False


class SessionVerificationResetRequest(BaseModel):
    session_id: str = Field(default="default")
    participant_id: Optional[str] = None


class VoiceBaselineRequest(BaseModel):
    session_id: str = Field(default="default")
    participant_id: str = Field(default="local")
    candidate_name: Optional[str] = None
    sample_rate: int = Field(default=16000, ge=8000, le=96000)
    pcm_f32_base64: Optional[str] = None
    pcm_i16_base64: Optional[str] = None


class VoiceBaselineResponse(BaseModel):
    status: str
    baseline_recorded: bool
    active_speech_seconds: float = 0.0
    snr_db: float = 0.0
    estimated_pitch_hz: Optional[float] = None
    spectral_centroid_hz: Optional[float] = None
    embedding_dim: int = 0
    model_name: Optional[str] = None
    message: str


class VoiceVerifyRequest(BaseModel):
    session_id: str = Field(default="default")
    participant_id: str = Field(default="local")
    sample_rate: int = Field(default=16000, ge=8000, le=96000)
    pcm_f32_base64: Optional[str] = None
    pcm_i16_base64: Optional[str] = None
    alert_cooldown_ms: float = Field(default=15000.0, ge=1000.0, le=120000.0)


class VoiceVerifyResponse(BaseModel):
    status: str
    verified: Optional[bool] = None
    similarity_score: Optional[float] = None
    active_speech_seconds: float = 0.0
    snr_db: float = 0.0
    estimated_pitch_hz: Optional[float] = None
    spectral_centroid_hz: Optional[float] = None
    should_alert: bool = False
    alert_type: Optional[str] = None
    alert_cleared: bool = False
    alert_message: Optional[str] = None
    message: str
