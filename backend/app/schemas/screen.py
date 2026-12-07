"""PulseGuard AI - Screen Analysis Schemas."""
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class ScreenAnalyzeRequest(BaseModel):
    """Request payload for POST /api/screen/analyze (single selected source only)."""
    session_id: str = Field(default="default", description="Room session identifier")
    source_id: str = Field(..., description="Unique active shared-screen source identifier")
    source_label: str = Field(default="Shared Screen", description="Human-readable selected source label")
    display_surface: Optional[str] = Field(default=None, description="Browser-reported surface e.g. monitor, window, browser")
    frame_base64: str = Field(..., description="Base64-encoded image frame from ONLY the selected shared stream")
    timestamp_ms: Optional[float] = Field(default=None, description="Client capture timestamp in milliseconds")


class ScreenResetRequest(BaseModel):
    """Request payload for POST /api/screen/reset."""
    session_id: str = Field(default="default")
    source_id: Optional[str] = Field(default=None)


class ScreenAnalyzeResponse(BaseModel):
    """Structured real-time visual screen inspection result."""
    status: str = Field(..., description="success, insufficient_data, unavailable, or error")
    source_id: str
    source_label: str
    analysis_status_label: str = Field(
        ...,
        description="ANALYSIS ACTIVE, ANALYZING, SCREEN UNAVAILABLE, or SCREEN SHARING STOPPED",
    )
    activity_state: str = Field(
        ...,
        description="Stable Workspace, Application / Tab Switch Detected, Unexpected Screen Change, Multi-Pane / Overlay Visible, or Screen Unavailable",
    )
    unexpected_change_detected: bool = False
    application_switch_detected: bool = False
    external_overlay_or_split_detected: bool = False
    visual_content_profile: str = "Unknown"
    frame_change_score: Optional[float] = None
    edge_density_score: Optional[float] = None
    switch_count_in_window: int = 0
    resolution: Optional[Dict[str, int]] = None
    observations: List[str] = Field(default_factory=list)
    timestamp_ms: float
    scientific_note: str = Field(
        default=(
            "Screen analysis inspects only pixels visible inside the actively selected shared WebRTC stream. "
            "It cannot detect hidden OS background processes or unshared monitors, and normal app switching is never proof of cheating."
        )
    )
