"""Role-based access control helpers for Host-Only AI Security & Participant Permissions."""
from typing import Optional
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.db.models import InterviewRoom, RoomParticipant, User


def user_has_host_capability(db: Session, user: User) -> bool:
    """Return True if the user carries a host/examiner role or owns at least one created room."""
    role_lower = (user.role or "").lower()
    if any(tok in role_lower for tok in ("host", "examiner", "interviewer", "admin")):
        return True
    owns_room = (
        db.query(InterviewRoom.id)
        .filter(InterviewRoom.creator_id == user.id)
        .first()
    )
    return owns_room is not None


def require_room_host(db: Session, user: User, room_code: str) -> InterviewRoom:
    """Verify the room exists and the authenticated user is its authoritative creator/host."""
    formatted_code = (room_code or "").strip().upper()
    room = db.query(InterviewRoom).filter(InterviewRoom.room_code == formatted_code).first()
    if room is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Interview room not found.",
        )
    if room.creator_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: only the meeting host can perform this action.",
        )
    return room


def verify_room_security_access(
    db: Session,
    user: User,
    session_id: Optional[str] = None,
) -> bool:
    """Enforce backend authorization before evaluating or returning AI security information.

    - Hosts (room creators) always have access.
    - Joined participants are denied (403 Forbidden) by default unless granted active
      `can_view_security = True` by the host in MySQL.
    - Unscoped/synthetic non-PG session IDs are restricted to accounts with host capability
      or an active granted security permission.
    """
    cleaned_code = (session_id or "").strip().upper()
    if cleaned_code and cleaned_code != "DEFAULT":
        room = (
            db.query(InterviewRoom)
            .filter(InterviewRoom.room_code == cleaned_code)
            .first()
        )
        if room is not None:
            if room.creator_id == user.id:
                return True
            member = (
                db.query(RoomParticipant)
                .filter(
                    RoomParticipant.room_id == room.id,
                    RoomParticipant.user_id == user.id,
                    RoomParticipant.is_active.is_(True),
                    RoomParticipant.can_view_security.is_(True),
                )
                .first()
            )
            if member is not None:
                return True
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied: AI Security information is restricted to the host and authorized participants.",
            )

        if cleaned_code.startswith("PG-"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied: interview room not found or security access unauthorized.",
            )

    if user_has_host_capability(db, user):
        return True

    active_grant = (
        db.query(RoomParticipant.id)
        .filter(
            RoomParticipant.user_id == user.id,
            RoomParticipant.is_active.is_(True),
            RoomParticipant.can_view_security.is_(True),
        )
        .first()
    )
    if active_grant is not None:
        return True

    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Access denied: AI Security access is restricted to the host and authorized participants.",
    )
