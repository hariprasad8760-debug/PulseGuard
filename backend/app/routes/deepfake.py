"""PulseGuard AI - Deepfake Detection CNN API Route."""
import asyncio
import logging
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.permissions import verify_active_analysis_target, verify_room_security_access
from app.db.models import User
from app.routes.auth import get_current_user
from app.schemas.deepfake import DeepfakeAnalyzeRequest, DeepfakeAnalyzeResponse
from app.services.deepfake_service import deepfake_service

logger = logging.getLogger("pulseguard.routes.deepfake")

router = APIRouter(prefix="/deepfake", tags=["Deepfake Detection"])

MAX_FRAME_PAYLOAD_BYTES = 5 * 1024 * 1024  # 5MB safeguard


@router.post(
    "/analyze",
    response_model=DeepfakeAnalyzeResponse,
    status_code=status.HTTP_200_OK,
    summary="Analyze Face Frame for Deepfake Manipulation (EfficientNet-B4 CNN)",
    description=(
        "Preprocesses a facial ROI from the live call frame and runs inference with the "
        "pretrained EfficientNet-B4 deepfake detector. Returns probabilities, prediction label, "
        "processing latency, and scientific uncertainty notes."
    ),
)
async def analyze_deepfake(
    payload: DeepfakeAnalyzeRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DeepfakeAnalyzeResponse:
    """Evaluates a single captured frame using the pretrained EfficientNet-B4 CNN."""
    verify_room_security_access(db, current_user, payload.session_id)
    verify_active_analysis_target(db, payload.session_id, payload.participant_id)
    if not payload.frame_base64 or not payload.frame_base64.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The 'frame_base64' field cannot be empty.",
        )

    if len(payload.frame_base64) > MAX_FRAME_PAYLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Frame payload exceeds maximum 5MB limit.",
        )

    result = await asyncio.to_thread(
        deepfake_service.analyze_frame_base64,
        payload.frame_base64,
        payload.bounding_box,
    )

    if result.get("status") == "error":
        msg = result.get("message", "")
        if "weights are unavailable" in msg:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=msg,
            )
        if any(tok in msg for tok in ("Unable to decode", "Invalid or empty", "too small")):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=msg,
            )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=msg or "Deepfake CNN processing error.",
        )

    return DeepfakeAnalyzeResponse(**result)
