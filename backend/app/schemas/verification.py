"""Schemas for Pre-Interview Voice Baseline Verification."""
from typing import Optional
from pydantic import BaseModel, Field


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
