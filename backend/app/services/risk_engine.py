"""PulseGuard AI - Multi-Signal Risk Assessment Engine alias export.

Re-exports the Step 6 unified implementation from `risk_assessment_service.py`
so `app.services.risk_engine` and `/api/status` reflect active readiness.
"""
from app.services.risk_assessment_service import (
    RiskAssessmentService,
    risk_assessment_service,
)

risk_engine = risk_assessment_service

__all__ = ["RiskAssessmentService", "risk_assessment_service", "risk_engine"]
