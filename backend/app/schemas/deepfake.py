"""PulseGuard AI - Deepfake Detection Schemas."""
from typing import Dict, Optional
from pydantic import BaseModel, Field


class DeepfakeAnalyzeRequest(BaseModel):
    """Request payload for CNN-based deepfake frame analysis."""
    frame_base64: str = Field(..., description="Base64 encoded JPEG or PNG image frame")
    bounding_box: Optional[Dict[str, float]] = Field(
        default=None,
        description="Optional normalized face bounding box {x, y, width, height} in [0, 1]"
    )
    session_id: Optional[str] = Field(
        default=None,
        description="Optional room or call identifier"
    )
    participant_id: Optional[str] = Field(
        default=None,
        description="Optional unique participant identifier"
    )


class DeepfakeAnalyzeResponse(BaseModel):
    """Structured response for POST /api/deepfake/analyze."""
    status: str = Field(..., description="Analysis status: success, insufficient_data, error")
    model_status: str = Field(..., description="CNN status: ready, missing_weights, error, uninitialized")
    model_name: str = Field(
        default="EfficientNet-B4 (Fealtyy/deepfake-detector-efficientnet-b4)",
        description="Pretrained CNN architecture and checkpoint identifier"
    )
    face_detected: bool = Field(..., description="Whether a valid face ROI was located in the frame")
    prediction: str = Field(
        ...,
        description="Human-readable label: Potentially Real, Potentially Manipulated, Inconclusive, Model Unavailable"
    )
    real_probability: Optional[float] = Field(
        default=None,
        description="Raw softmax probability for class 0 (real) in [0, 1], or null if unavailable"
    )
    fake_probability: Optional[float] = Field(
        default=None,
        description="Raw softmax probability for class 1 (fake/manipulated) in [0, 1], or null if unavailable"
    )
    manipulation_score: Optional[float] = Field(
        default=None,
        description="Manipulation likelihood score equal to fake_probability in [0, 1]"
    )
    confidence: Optional[float] = Field(
        default=None,
        description="Winning softmax probability (uncalibrated) in [0, 1], or null if inconclusive/unavailable"
    )
    confidence_calibrated: bool = Field(
        default=False,
        description="Whether softmax confidence is temperature/domain calibrated (False: raw CNN softmax)"
    )
    processing_time_ms: float = Field(default=0.0, description="CPU preprocessing and CNN inference latency in ms")
    analyzed_at_ms: Optional[float] = Field(default=None, description="Server completion epoch timestamp in ms")
    scientific_note: str = Field(
        default=(
            "Single-frame CNN softmax scores are uncalibrated indicators trained on FaceForensics++, "
            "StyleGAN2, and 140k Real/Fake Faces. They do not guarantee authenticity or prove manipulation alone."
        ),
        description="Scientific limitations and uncertainty notice"
    )
    message: str = Field(..., description="Human-readable summary of the deepfake analysis result")
