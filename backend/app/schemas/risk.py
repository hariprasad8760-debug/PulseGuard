"""PulseGuard AI - Unified AI Risk Assessment Schemas (Step 6)."""
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class ModuleSignalInput(BaseModel):
    """Normalized container preserving an individual module's actual output."""
    status: Optional[str] = Field(default=None, description="Module status e.g. success, available, unavailable, insufficient_data")
    timestamp_ms: Optional[float] = Field(default=None)
    confidence: Optional[float] = Field(default=None)
    data: Optional[Dict[str, Any]] = Field(default=None, description="Raw module payload")


class RiskAssessRequest(BaseModel):
    """Request payload for POST /api/risk/assess."""
    session_id: str = Field(default="default", description="Room or interview session identifier")
    participant_id: str = Field(default="local", description="Tracked participant identifier")
    participant_name: str = Field(default="Participant", description="Human-readable participant name")
    role: str = Field(default="candidate", description="candidate or interviewer")
    timestamp_ms: Optional[float] = Field(default=None, description="Client assessment evaluation timestamp")

    face_detection: Optional[Dict[str, Any]] = None
    facial_landmarks: Optional[Dict[str, Any]] = None
    rppg: Optional[Dict[str, Any]] = None
    deepfake_cnn: Optional[Dict[str, Any]] = None
    head_rotation: Optional[Dict[str, Any]] = None
    lip_audio_sync: Optional[Dict[str, Any]] = None
    eye_gaze: Optional[Dict[str, Any]] = None
    temporal_analysis: Optional[Dict[str, Any]] = None


class RiskResetRequest(BaseModel):
    """Request payload for POST /api/risk/reset."""
    session_id: str = Field(default="default")
    participant_id: Optional[str] = Field(default=None)


class DetectedEventItem(BaseModel):
    """Single deduplicated risk/behavioural event tracked over time."""
    event_id: str
    event_name: str
    category: str
    source_module: str
    severity: str  # "info" | "low" | "medium" | "high"
    detection_time_ms: float
    last_seen_ms: float
    duration_ms: float = 0.0
    occurrence_count: int = 1
    evidence: str
    confidence: Optional[float] = None
    confidence_calibrated: bool = False
    reason: str
    active: bool = True


class ModuleStatusItem(BaseModel):
    """Status snapshot for a single pipeline module in the unified dashboard."""
    module_key: str
    module_name: str
    status: str  # "Normal" | "Attention" | "Inconsistency" | "Unavailable" | "Insufficient Data"
    available: bool
    summary: str
    confidence: Optional[float] = None
    confidence_calibrated: bool = False
    timestamp_ms: Optional[float] = None


class AnalysisSummaryModel(BaseModel):
    """Human-readable four-part summary for reviewers."""
    normal_observations: List[str] = Field(default_factory=list)
    possible_inconsistencies: List[str] = Field(default_factory=list)
    unavailable_analysis: List[str] = Field(default_factory=list)
    recommended_manual_review: str


class RiskAssessResponse(BaseModel):
    """Structured response for POST /api/risk/assess and GET /api/risk/latest/{session_id}."""
    session_id: str
    participant_id: str
    participant_name: str
    role: str = "candidate"
    risk_level: str = Field(..., description="LOW RISK, MEDIUM RISK, HIGH RISK, or INCONCLUSIVE")
    risk_score_pct: Optional[float] = Field(default=None, description="Calibrated probability percentage (0-100) only when score_calibrated=True; null otherwise")
    score_calibrated: bool = Field(default=False, description="Whether risk_score_pct represents a calibrated statistical risk score")
    assessment_status: str = Field(..., description="ready or insufficient_data")
    risk_changed: bool = False
    previous_risk_level: Optional[str] = None
    change_reason: Optional[str] = None
    active_modules_count: int = 0
    detected_events: List[DetectedEventItem] = Field(default_factory=list)
    event_history: List[DetectedEventItem] = Field(default_factory=list)
    event_count: int = 0
    module_status: Dict[str, ModuleStatusItem] = Field(default_factory=dict)
    analysis_summary: AnalysisSummaryModel
    explanations: List[str] = Field(default_factory=list)
    timestamp_ms: float
    limitations: str = Field(
        default=(
            "Risk categories are screening indicators intended to assist manual human review—not definitive proof "
            "of deepfake use or dishonesty. Missing or unavailable models are excluded and never penalized."
        )
    )
