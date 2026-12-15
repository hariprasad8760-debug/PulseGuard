"""PulseGuard AI - Eye Gaze Tracking API Route (Step 5)."""
import asyncio
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.permissions import verify_room_security_access
from app.db.models import User
from app.routes.auth import get_current_user
from app.schemas.gaze import GazeAnalyzeRequest, GazeAnalyzeResponse, GazeResetRequest
from app.services.eye_gaze_service import eye_gaze_service

router = APIRouter(prefix="/gaze", tags=["Eye Gaze Tracking"])

MAX_GAZE_FRAMES = 128


@router.post(
    "/analyze",
    response_model=GazeAnalyzeResponse,
    status_code=status.HTTP_200_OK,
    summary="Analyze Eye & Iris Gaze Direction",
    description=(
        "Estimates approximate gaze direction (Toward Camera, Toward Screen, Left, Right, Up, Down) "
        "and tracks duration spent looking away from expected viewing area using MediaPipe iris landmarks."
    ),
)
async def analyze_gaze(
    payload: GazeAnalyzeRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> GazeAnalyzeResponse:
    verify_room_security_access(db, current_user, payload.session_id)
    if not payload.frames:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The 'frames' array cannot be empty.",
        )
    if len(payload.frames) > MAX_GAZE_FRAMES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Frame sequence exceeds maximum limit of {MAX_GAZE_FRAMES} frames.",
        )

    result = await asyncio.to_thread(
        eye_gaze_service.analyze_sequence,
        frames=[f.model_dump() for f in payload.frames],
        session_id=payload.session_id,
        participant_id=payload.participant_id,
        append_to_session=payload.append_to_session,
    )
    return GazeAnalyzeResponse(**result)


@router.post("/reset", status_code=status.HTTP_200_OK, summary="Reset Session Eye Gaze Buffer")
async def reset_gaze_history(
    payload: GazeResetRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_room_security_access(db, current_user, payload.session_id)
    cleared = eye_gaze_service.reset_session(
        session_id=payload.session_id,
        participant_id=payload.participant_id,
    )
    return {"status": "ok", "session_id": payload.session_id, "cleared_buffers": cleared}
