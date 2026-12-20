"""PulseGuard AI - Temporal & Behavioural Analysis API Routes (Step 5)."""
import asyncio
import logging
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.permissions import verify_active_analysis_target, verify_room_security_access
from app.db.models import User
from app.routes.auth import get_current_user
from app.schemas.temporal import (
    TemporalAnalyzeRequest,
    TemporalAnalyzeResponse,
    TemporalResetRequest,
)
from app.services.temporal_analysis_service import temporal_service

logger = logging.getLogger("pulseguard.routes.temporal")

router = APIRouter(prefix="/temporal", tags=["Temporal & Behavioural Analysis"])

MAX_TEMPORAL_FRAMES_PER_REQUEST = 128


@router.post(
    "/analyze",
    response_model=TemporalAnalyzeResponse,
    status_code=status.HTTP_200_OK,
    summary="Analyze Temporal Frame Continuity & Facial Behaviour",
    description=(
        "Evaluates consecutive timestamped facial observations, landmarks, rPPG snapshots, "
        "and Deepfake CNN outputs to distinguish normal human behaviour from temporal inconsistencies."
    ),
)
async def analyze_temporal(
    payload: TemporalAnalyzeRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TemporalAnalyzeResponse:
    """Performs bounded sliding-window temporal and behavioural consistency analysis."""
    verify_room_security_access(db, current_user, payload.session_id)
    verify_active_analysis_target(db, payload.session_id, payload.participant_id)
    if not payload.frames or len(payload.frames) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The 'frames' array cannot be empty. Provide timestamped observations.",
        )

    if len(payload.frames) > MAX_TEMPORAL_FRAMES_PER_REQUEST:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Frame sequence exceeds maximum limit of {MAX_TEMPORAL_FRAMES_PER_REQUEST} observations.",
        )

    obs_dicts = [f.model_dump() for f in payload.frames]

    result = await asyncio.to_thread(
        temporal_service.analyze_observations,
        obs_dicts,
        session_id=payload.session_id,
        participant_id=payload.participant_id,
        append_to_session=payload.append_to_session,
        latest_rppg=payload.latest_rppg,
        latest_deepfake=payload.latest_deepfake,
        latest_lip=payload.latest_lip,
    )
    return TemporalAnalyzeResponse(**result)


@router.post(
    "/reset",
    status_code=status.HTTP_200_OK,
    summary="Reset Session Temporal History",
    description="Clears bounded temporal tracking history when participants change or a video call ends.",
)
async def reset_temporal_history(
    payload: TemporalResetRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Clears temporal buffer for a session/participant."""
    verify_room_security_access(db, current_user, payload.session_id)
    cleared = temporal_service.reset_session(
        session_id=payload.session_id,
        participant_id=payload.participant_id,
    )
    return {
        "status": "ok",
        "session_id": payload.session_id,
        "participant_id": payload.participant_id,
        "cleared_buffers": cleared,
    }
