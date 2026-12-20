"""Role-based access control & single-target analysis controller for PulseGuard AI."""
import threading
from typing import Dict, Optional
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.db.models import InterviewRoom, RoomParticipant, User


class RoomAnalysisController:
    """Thread-safe tracker enforcing at most one active candidate AI analysis target per room."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._active_targets: Dict[str, Optional[str]] = {}

    def _norm(self, room_code: Optional[str]) -> str:
        return (room_code or "").strip().upper()

    def set_active_target(self, room_code: str, participant_uid: Optional[str]) -> Optional[str]:
        code = self._norm(room_code)
        if not code:
            return None
        cleaned_pid = (participant_uid or "").strip() or None
        with self._lock:
            previous = self._active_targets.get(code)
            if cleaned_pid is None:
                self._active_targets.pop(code, None)
            else:
                self._active_targets[code] = cleaned_pid
            return previous

    def get_active_target(self, room_code: str) -> Optional[str]:
        code = self._norm(room_code)
        if not code:
            return None
        with self._lock:
            return self._active_targets.get(code)

    def clear_active_target(self, room_code: str) -> Optional[str]:
        code = self._norm(room_code)
        if not code:
            return None
        with self._lock:
            return self._active_targets.pop(code, None)

    def clear_if_matches(self, room_code: str, participant_uid: Optional[str]) -> bool:
        code = self._norm(room_code)
        cleaned_pid = (participant_uid or "").strip()
        if not code or not cleaned_pid:
            return False
        with self._lock:
            if self._active_targets.get(code) == cleaned_pid:
                self._active_targets.pop(code, None)
                return True
            return False


room_analysis_controller = RoomAnalysisController()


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


def require_room_moderator(db: Session, user: User, room_code: str) -> tuple[InterviewRoom, bool]:
    """Legacy helper retained for non-privileged checks; host-only controls use require_room_host."""
    formatted_code = (room_code or "").strip().upper()
    room = db.query(InterviewRoom).filter(InterviewRoom.room_code == formatted_code).first()
    if room is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Interview room not found.",
        )
    if room.creator_id == user.id:
        return room, True

    privileged_member = (
        db.query(RoomParticipant)
        .filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.user_id == user.id,
            RoomParticipant.is_active.is_(True),
            RoomParticipant.is_blocked.is_(False),
            RoomParticipant.can_view_security.is_(True),
        )
        .first()
    )
    if privileged_member is not None:
        return room, False

    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Access denied: only the meeting host can perform this action.",
    )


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
                    RoomParticipant.is_blocked.is_(False),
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
            RoomParticipant.is_blocked.is_(False),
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


def verify_active_analysis_target(
    db: Session,
    session_id: Optional[str],
    participant_id: Optional[str],
) -> None:
    """Enforce candidate-wise single-target AI analysis control on the backend.

    Applies strictly when analyzing a room-scoped candidate participant ID (`P-...`)
    inside a real PulseGuard room (`PG-...`), preserving legacy `"local"` calls.
    """
    cleaned_code = (session_id or "").strip().upper()
    cleaned_pid = (participant_id or "").strip()
    if not cleaned_code or not cleaned_code.startswith("PG-"):
        return
    if not cleaned_pid or not cleaned_pid.startswith("P-"):
        return

    room = (
        db.query(InterviewRoom)
        .filter(InterviewRoom.room_code == cleaned_code)
        .first()
    )
    if room is None:
        return

    member = (
        db.query(RoomParticipant)
        .filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.participant_uid == cleaned_pid,
        )
        .first()
    )
    if member is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Participant {cleaned_pid} was not found in room {cleaned_code}.",
        )
    if member.participant_role == "host":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Candidate AI analysis target must be a joined candidate, not the host.",
        )
    if member.is_blocked or not member.is_active:
        room_analysis_controller.clear_if_matches(cleaned_code, cleaned_pid)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Participant {cleaned_pid} is no longer active or has been blocked.",
        )
    if not member.can_view_security:
        room_analysis_controller.clear_if_matches(cleaned_code, cleaned_pid)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"AI security monitoring permission is disabled for participant {cleaned_pid}.",
        )

    active_pid = room_analysis_controller.get_active_target(cleaned_code)
    if active_pid != cleaned_pid:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Active analysis target is currently {active_pid or 'none'}. "
                f"Skipping request for {cleaned_pid}."
            ),
        )
