"""PulseGuard AI - Temporal & Behavioural Consistency Service alias export.

Re-exports the production implementation from `temporal_analysis_service.py`
to maintain backward compatibility with `app.services.temporal_service` imports.
"""
from app.services.temporal_analysis_service import (
    TemporalAnalysisService,
    extract_facial_geometry,
    temporal_service,
)

__all__ = ["TemporalAnalysisService", "extract_facial_geometry", "temporal_service"]
