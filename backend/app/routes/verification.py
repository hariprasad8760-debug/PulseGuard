"""Pre-Interview Voice Baseline Verification API Routes.

Kept strictly independent from Overall Review Dashboard & Model Status modules.
"""
import asyncio
from fastapi import APIRouter, HTTPException, status

from app.schemas.verification import (
    SessionVerificationResetRequest,
    VoiceBaselineRequest,
    VoiceBaselineResponse,
    VoiceVerifyRequest,
    VoiceVerifyResponse,
)
from app.services.voice_verification_service import voice_verification_service

router = APIRouter(tags=["Pre-Interview Verification"])


@router.post(
    "/voice/baseline",
    response_model=VoiceBaselineResponse,
    status_code=status.HTTP_200_OK,
    summary="Enroll Initial Candidate Voice Baseline",
)
async def enroll_voice_baseline(payload: VoiceBaselineRequest):
    if not payload.pcm_f32_base64 and not payload.pcm_i16_base64:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Audio PCM payload is required.",
        )
    res = await asyncio.to_thread(
        voice_verification_service.enroll_baseline,
        session_id=payload.session_id,
        participant_id=payload.participant_id,
        pcm_f32_base64=payload.pcm_f32_base64,
        pcm_i16_base64=payload.pcm_i16_base64,
        sample_rate=payload.sample_rate,
        candidate_name=payload.candidate_name,
    )
    return VoiceBaselineResponse(**res)


@router.post(
    "/voice/verify",
    response_model=VoiceVerifyResponse,
    status_code=status.HTTP_200_OK,
    summary="Continuously Verify Speaker Against Session Baseline",
)
async def verify_speaker_segment(payload: VoiceVerifyRequest):
    if not payload.pcm_f32_base64 and not payload.pcm_i16_base64:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Audio PCM payload is required.",
        )
    res = await asyncio.to_thread(
        voice_verification_service.verify_segment,
        session_id=payload.session_id,
        participant_id=payload.participant_id,
        pcm_f32_base64=payload.pcm_f32_base64,
        pcm_i16_base64=payload.pcm_i16_base64,
        sample_rate=payload.sample_rate,
        alert_cooldown_ms=payload.alert_cooldown_ms,
    )
    return VoiceVerifyResponse(**res)


@router.post(
    "/voice/reset",
    status_code=status.HTTP_200_OK,
    summary="Clear Session Voice Baseline",
)
async def reset_voice_baseline(payload: SessionVerificationResetRequest):
    cleared = voice_verification_service.reset_session(
        session_id=payload.session_id,
        participant_id=payload.participant_id,
    )
    return {"status": "ok", "session_id": payload.session_id, "cleared": cleared}
