"""PulseGuard AI - Shared Screen Analysis API Routes."""
import asyncio
from fastapi import APIRouter, HTTPException, status

from app.schemas.screen import (
    ScreenAnalyzeRequest,
    ScreenAnalyzeResponse,
    ScreenResetRequest,
)
from app.services.screen_analysis_service import screen_analysis_service

router = APIRouter(prefix="/screen", tags=["Shared Screen Analysis"])


@router.post(
    "/analyze",
    response_model=ScreenAnalyzeResponse,
    status_code=status.HTTP_200_OK,
    summary="Analyze Actively Selected Shared Screen Frame",
    description=(
        "Inspects visible visual changes, unexpected layout switches, and content profile for "
        "ONLY the interviewer-selected active WebRTC shared-screen source."
    ),
)
async def analyze_screen(payload: ScreenAnalyzeRequest) -> ScreenAnalyzeResponse:
    if not payload.source_id or not payload.source_id.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="source_id cannot be empty.",
        )

    result = await asyncio.to_thread(
        screen_analysis_service.analyze_frame,
        session_id=payload.session_id,
        source_id=payload.source_id,
        source_label=payload.source_label,
        frame_base64=payload.frame_base64,
        display_surface=payload.display_surface,
        timestamp_ms=payload.timestamp_ms,
    )
    return ScreenAnalyzeResponse(**result)


@router.post(
    "/reset",
    status_code=status.HTTP_200_OK,
    summary="Reset Screen Analysis State",
    description="Clears baseline frame hashes when selected source changes or screen sharing stops.",
)
async def reset_screen_state(payload: ScreenResetRequest):
    cleared = screen_analysis_service.reset_source(
        session_id=payload.session_id,
        source_id=payload.source_id,
    )
    return {
        "status": "ok",
        "session_id": payload.session_id,
        "source_id": payload.source_id,
        "cleared_sources": cleared,
    }
