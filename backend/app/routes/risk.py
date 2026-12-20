"""PulseGuard AI - Unified Risk Assessment API Routes (Step 6)."""
import asyncio
import time
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.permissions import verify_active_analysis_target, verify_room_security_access
from app.db.models import User
from app.routes.auth import get_current_user
from app.schemas.risk import (
    AnalysisSummaryModel,
    RiskAssessRequest,
    RiskAssessResponse,
    RiskResetRequest,
)
from app.services.risk_assessment_service import risk_assessment_service

router = APIRouter(prefix="/risk", tags=["Unified AI Risk Assessment"])


@router.post(
    "/assess",
    response_model=RiskAssessResponse,
    status_code=status.HTTP_200_OK,
    summary="Evaluate Unified AI Risk Assessment",
    description=(
        "Correlates real outputs from Face Detection, Facial Landmarks, PhysNet rPPG, "
        "Deepfake CNN, Head Rotation, Lip-Audio Sync, and Temporal Analysis into "
        "explainable screening categories without fabricating missing results."
    ),
)
async def assess_risk(
    payload: RiskAssessRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RiskAssessResponse:
    """Computes or updates session risk assessment across all available AI modules."""
    if not payload.session_id or not payload.session_id.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="session_id cannot be empty.",
        )

    verify_room_security_access(db, current_user, payload.session_id)
    verify_active_analysis_target(db, payload.session_id, payload.participant_id)

    result = await asyncio.to_thread(
        risk_assessment_service.assess,
        payload.model_dump(),
    )
    return RiskAssessResponse(**result)


@router.get(
    "/latest/{session_id}",
    response_model=RiskAssessResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Latest Risk Assessment & Bounded Event History",
    description="Retrieves the most recent risk assessment and chronological event timeline for a room session.",
)
async def get_latest_risk(
    session_id: str,
    participant_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RiskAssessResponse:
    verify_room_security_access(db, current_user, session_id)
    latest = risk_assessment_service.get_latest_assessment(
        session_id=session_id,
        participant_id=participant_id,
    )
    if latest is not None:
        return RiskAssessResponse(**latest)

    now_ms = round(time.time() * 1000.0, 1)
    return RiskAssessResponse(
        session_id=session_id,
        participant_id=participant_id or "local",
        participant_name="Participant",
        role="candidate",
        risk_level="INCONCLUSIVE",
        risk_score_pct=None,
        score_calibrated=False,
        assessment_status="insufficient_data",
        risk_changed=False,
        previous_risk_level=None,
        change_reason=None,
        active_modules_count=0,
        detected_events=[],
        event_history=[],
        event_count=0,
        module_status={},
        analysis_summary=AnalysisSummaryModel(
            normal_observations=[],
            possible_inconsistencies=[],
            unavailable_analysis=["All modules awaiting initial assessment cycles."],
            recommended_manual_review="Waiting for live participant analysis cycles to begin.",
        ),
        explanations=["No assessment cycles have been evaluated for this session yet."],
        timestamp_ms=now_ms,
    )


@router.post(
    "/reset",
    status_code=status.HTTP_200_OK,
    summary="Reset Session Risk State & Event History",
    description="Clears cached risk status and event history when starting a new interview or closing a call.",
)
async def reset_risk_session(
    payload: RiskResetRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_room_security_access(db, current_user, payload.session_id)
    cleared = risk_assessment_service.reset_session(
        session_id=payload.session_id,
        participant_id=payload.participant_id,
    )
    return {
        "status": "ok",
        "session_id": payload.session_id,
        "participant_id": payload.participant_id,
        "cleared_sessions": cleared,
    }
