"""MySQL-backed Interview History API routes for PulseGuard AI."""
from typing import Dict, Optional
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.db.models import InterviewHistory, User, to_iso_utc, utc_now
from app.routes.auth import get_current_user
from app.schemas.interviews import InterviewHistoryItem, InterviewHistoryResponse

router = APIRouter(prefix="/interviews", tags=["Interview History"])


def format_duration(seconds: Optional[int], status_str: str) -> str:
    """Format duration cleanly for dashboard display."""
    if seconds is None:
        return "In Progress" if status_str == "active" else "0s"
    secs = max(0, int(seconds))
    hours, rem = divmod(secs, 3600)
    minutes, rem_secs = divmod(rem, 60)
    if hours > 0:
        return f"{hours}h {minutes:02d}m {rem_secs:02d}s"
    if minutes > 0:
        return f"{minutes}m {rem_secs:02d}s"
    return f"{rem_secs}s"


def _serialize_history(
    record: InterviewHistory,
    current_user_id: int,
    user_map: Dict[int, str],
) -> InterviewHistoryItem:
    duration_secs = record.interview_duration_seconds
    if duration_secs is None and record.end_time is not None:
        duration_secs = max(0, int((record.end_time - record.start_time).total_seconds()))
    elif duration_secs is None and record.interview_status == "active":
        duration_secs = max(0, int((utc_now() - record.start_time).total_seconds()))

    user_role = "Interviewer" if record.interviewer_id == current_user_id else "Participant"

    return InterviewHistoryItem(
        interview_id=record.id,
        room_id=record.room_id,
        room_code=record.room_code,
        interviewer_id=record.interviewer_id,
        interviewer_name=user_map.get(record.interviewer_id, "Interviewer"),
        participant_id=record.participant_id,
        participant_name=user_map.get(record.participant_id) if record.participant_id else None,
        user_role_in_interview=user_role,
        interview_date=to_iso_utc(record.interview_date),
        start_time=to_iso_utc(record.start_time),
        end_time=to_iso_utc(record.end_time),
        duration_seconds=record.interview_duration_seconds if record.end_time is not None else duration_secs,
        duration_formatted=format_duration(record.interview_duration_seconds, record.interview_status),
        interview_status=record.interview_status,
    )


@router.get(
    "/history",
    response_model=InterviewHistoryResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Authenticated User Interview History",
    description="Returns previous and active interviews involving the authenticated user, newest first.",
)
async def get_interview_history(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(InterviewHistory)
        .filter(
            or_(
                InterviewHistory.interviewer_id == current_user.id,
                InterviewHistory.participant_id == current_user.id,
            )
        )
        .order_by(InterviewHistory.interview_date.desc(), InterviewHistory.id.desc())
        .all()
    )

    user_ids = set()
    for r in rows:
        user_ids.add(r.interviewer_id)
        if r.participant_id is not None:
            user_ids.add(r.participant_id)

    user_map = {
        u.id: u.full_name
        for u in (db.query(User).filter(User.id.in_(user_ids)).all() if user_ids else [])
    }

    items = [_serialize_history(r, current_user.id, user_map) for r in rows]
    completed_count = sum(1 for item in items if item.interview_status == "completed")
    active_count = sum(1 for item in items if item.interview_status == "active")

    return InterviewHistoryResponse(
        status="ok",
        total_interviews=len(items),
        completed_interviews=completed_count,
        active_interviews=active_count,
        interviews=items,
    )


@router.get(
    "/{interview_id}",
    response_model=InterviewHistoryItem,
    status_code=status.HTTP_200_OK,
    summary="Get Specific Interview Record",
    description="Returns details for a specific interview if the authenticated user participated in it.",
)
async def get_interview_detail(
    interview_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    record = db.query(InterviewHistory).filter(InterviewHistory.id == interview_id).first()
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Interview record not found.",
        )

    if record.interviewer_id != current_user.id and record.participant_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: you are not authorized to view this interview record.",
        )

    uid_set = {record.interviewer_id}
    if record.participant_id is not None:
        uid_set.add(record.participant_id)

    user_map = {
        u.id: u.full_name
        for u in db.query(User).filter(User.id.in_(uid_set)).all()
    }
    return _serialize_history(record, current_user.id, user_map)
