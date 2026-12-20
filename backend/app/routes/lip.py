"""PulseGuard AI - Lip Movement & Audio-Video Sync API Route (Step 5)."""
import asyncio
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.permissions import verify_active_analysis_target, verify_room_security_access
from app.db.models import User
from app.routes.auth import get_current_user
from app.schemas.lip import LipAnalyzeRequest, LipAnalyzeResponse, LipResetRequest
from app.services.lip_analysis_service import lip_analysis_service

router = APIRouter(prefix="/lip", tags=["Lip Movement & A/V Sync"])

MAX_LIP_FRAMES = 128


@router.post(
    "/analyze",
    response_model=LipAnalyzeResponse,
    status_code=status.HTTP_200_OK,
    summary="Analyze Lip Movement & Audio-Video Synchronization",
    description=(
        "Tracks mouth and lip landmark kinematics across consecutive frames and compares "
        "opening/closing motion envelopes against microphone audio RMS energy."
    ),
)
async def analyze_lip(
    payload: LipAnalyzeRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LipAnalyzeResponse:
    verify_room_security_access(db, current_user, payload.session_id)
    verify_active_analysis_target(db, payload.session_id, payload.participant_id)
    if not payload.frames:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The 'frames' array cannot be empty.",
        )
    if len(payload.frames) > MAX_LIP_FRAMES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Frame sequence exceeds maximum limit of {MAX_LIP_FRAMES} frames.",
        )

    result = await asyncio.to_thread(
        lip_analysis_service.analyze_sequence,
        frames=[f.model_dump() for f in payload.frames],
        audio_samples=[a.model_dump() for a in payload.audio_samples] if payload.audio_samples else None,
        audio_available=payload.audio_available,
        audio_muted=payload.audio_muted,
        session_id=payload.session_id,
        participant_id=payload.participant_id,
        append_to_session=payload.append_to_session,
    )
    return LipAnalyzeResponse(**result)


@router.post("/reset", status_code=status.HTTP_200_OK, summary="Reset Session Lip/Audio Buffer")
async def reset_lip_history(
    payload: LipResetRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_room_security_access(db, current_user, payload.session_id)
    cleared = lip_analysis_service.reset_session(
        session_id=payload.session_id,
        participant_id=payload.participant_id,
    )
    return {"status": "ok", "session_id": payload.session_id, "cleared_buffers": cleared}
