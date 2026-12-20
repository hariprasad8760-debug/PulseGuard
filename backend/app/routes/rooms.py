"""MySQL-backed Interview Room Management routes for PulseGuard AI."""
import json
import secrets
from typing import List, Optional
from sqlalchemy import or_
from sqlalchemy.orm import Session
from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.core.database import get_db
from app.core.permissions import (
    require_room_host,
    room_analysis_controller,
    verify_room_security_access,
)
from app.services.lip_analysis_service import lip_analysis_service
from app.services.risk_assessment_service import risk_assessment_service
from app.services.temporal_analysis_service import temporal_service
from app.db.models import (
    InterviewHistory,
    InterviewRoom,
    RoomParticipant,
    User,
    to_iso_utc,
    utc_now,
)
from app.routes.auth import get_current_user
from app.schemas.rooms import (
    ALL_ANALYSIS_KEYS,
    ActiveAnalysisTargetRequest,
    ActiveAnalysisTargetResponse,
    CreateRoomRequest,
    CreateRoomResponse,
    JoinRoomRequest,
    JoinRoomResponse,
    LeaveRoomRequest,
    ModerateParticipantRequest,
    ModerateParticipantResponse,
    MyRoomPermissionsResponse,
    MyRoomsResponse,
    RoomParticipantPermissionItem,
    RoomParticipantsResponse,
    RoomSummaryItem,
    UpdateSecurityPermissionRequest,
    UpdateSecurityPermissionResponse,
)

router = APIRouter(prefix="/rooms", tags=["Interview Rooms"])

ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"


def _generate_unique_room_code(db: Session) -> str:
    """Generate a collision-free PG-XXXXXX room code verified against MySQL."""
    for _ in range(25):
        suffix = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(6))
        candidate = f"PG-{suffix}"
        exists = db.query(InterviewRoom.id).filter(InterviewRoom.room_code == candidate).first()
        if exists is None:
            return candidate
    raise HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail="Unable to allocate a unique room code. Please try again.",
    )


def _generate_unique_participant_uid(db: Session) -> str:
    """Generate a collision-free unique participant ID (P-XXXXXX) verified against MySQL."""
    for _ in range(30):
        suffix = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(6))
        candidate = f"P-{suffix}"
        exists = (
            db.query(RoomParticipant.id)
            .filter(RoomParticipant.participant_uid == candidate)
            .first()
        )
        if exists is None:
            return candidate
    raise HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail="Unable to allocate a unique participant ID. Please try again.",
    )


def _ensure_row_uid(db: Session, row: RoomParticipant) -> str:
    """Return a non-empty unique participant_uid, backfilling legacy rows if needed."""
    uid = (getattr(row, "participant_uid", None) or "").strip()
    if not uid:
        uid = f"P-{row.id:06d}"
        row.participant_uid = uid
        db.flush()
    return uid


def _active_participant_count(db: Session, room_id: int) -> int:
    return (
        db.query(RoomParticipant)
        .filter(RoomParticipant.room_id == room_id, RoomParticipant.is_active.is_(True))
        .count()
    )


def _is_user_blocked_from_room(
    db: Session,
    room_id: int,
    user_id: int,
    *,
    client_session_id: Optional[str] = None,
    same_account_candidate: bool = False,
) -> bool:
    q = db.query(RoomParticipant.id).filter(
        RoomParticipant.room_id == room_id,
        RoomParticipant.user_id == user_id,
        RoomParticipant.participant_role != "host",
        RoomParticipant.is_blocked.is_(True),
    )
    if same_account_candidate:
        clean_csid = (client_session_id or "").strip()
        if not clean_csid:
            return False
        q = q.filter(RoomParticipant.client_session_id == clean_csid)
    return q.first() is not None


def _reset_participant_ai_buffers(room_code: str, participant_uid: Optional[str]) -> None:
    if not room_code or not participant_uid:
        return
    try:
        temporal_service.reset_session(session_id=room_code, participant_id=participant_uid)
    except Exception:
        pass
    try:
        lip_analysis_service.reset_session(session_id=room_code, participant_id=participant_uid)
    except Exception:
        pass
    try:
        risk_assessment_service.reset_session(session_id=room_code, participant_id=participant_uid)
    except Exception:
        pass


def _get_validated_active_target(db: Session, room: InterviewRoom) -> Optional[RoomParticipant]:
    active_pid = room_analysis_controller.get_active_target(room.room_code)
    if not active_pid:
        return None
    row = (
        db.query(RoomParticipant)
        .filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.participant_uid == active_pid,
            RoomParticipant.participant_role != "host",
            RoomParticipant.is_active.is_(True),
            RoomParticipant.is_blocked.is_(False),
            RoomParticipant.can_view_security.is_(True),
        )
        .first()
    )
    if row is None:
        room_analysis_controller.clear_if_matches(room.room_code, active_pid)
        return None
    return row


def _get_moderation_target_rows(
    db: Session,
    room: InterviewRoom,
    *,
    target_participant_id: Optional[str] = None,
    target_record_id: Optional[int] = None,
    target_user_id: Optional[int] = None,
) -> tuple[RoomParticipant, List[RoomParticipant]]:
    clean_pid = (target_participant_id or "").strip() or None
    primary: Optional[RoomParticipant] = None

    if clean_pid:
        primary = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.participant_uid == clean_pid,
            )
            .first()
        )
    elif target_record_id is not None:
        primary = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.id == int(target_record_id),
            )
            .first()
        )
    elif target_user_id is not None:
        if int(target_user_id) == room.creator_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot revoke, remove, or block the meeting host. Specify target_participant_id for a candidate session.",
            )
        primary = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.user_id == int(target_user_id),
                RoomParticipant.participant_role != "host",
            )
            .order_by(RoomParticipant.is_active.desc(), RoomParticipant.id.desc())
            .first()
        )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A valid target_participant_id, target_record_id, or target_user_id is required.",
        )

    if primary is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Target participant was not found in this interview room.",
        )

    if primary.participant_role == "host":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot revoke, remove, or block the meeting host.",
        )

    # Distinct accounts: affect ALL non-host rows for that user in this room (room-wide account block)
    if primary.user_id != room.creator_id:
        rows = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.user_id == primary.user_id,
                RoomParticipant.participant_role != "host",
            )
            .all()
        )
        return primary, rows

    # Same-account candidate tab: affect ONLY that candidate participant row so the Host stays untouched
    return primary, [primary]


def _normalize_room_mode_and_analyses(
    room_mode: Optional[str],
    enabled_analyses: Optional[List[str]],
) -> tuple[str, List[str]]:
    """Validate and normalize Normal vs Interview mode and enabled analysis modules."""
    mode = (room_mode or "interview").strip().lower()
    if mode not in ("normal", "interview"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="room_mode must be either 'normal' or 'interview'.",
        )
    if mode == "normal":
        return "normal", []

    if enabled_analyses is None:
        return "interview", list(ALL_ANALYSIS_KEYS)

    valid_set = set(ALL_ANALYSIS_KEYS)
    normalized: List[str] = []
    for item in enabled_analyses:
        key = str(item).strip().lower()
        if key in valid_set and key not in normalized:
            normalized.append(key)

    if not normalized:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please select at least one analysis option for Interview Mode, or choose Normal Mode.",
        )
    return "interview", normalized


def _decode_room_mode_and_analyses(room: InterviewRoom) -> tuple[str, List[str]]:
    """Decode persisted room_mode and enabled_analyses safely."""
    mode = (getattr(room, "room_mode", None) or "interview").strip().lower()
    if mode == "normal":
        return "normal", []
    raw_json = getattr(room, "enabled_analyses", None)
    if raw_json is None or raw_json == "":
        return "interview", list(ALL_ANALYSIS_KEYS)
    try:
        parsed = json.loads(raw_json)
        if isinstance(parsed, list):
            valid_set = set(ALL_ANALYSIS_KEYS)
            cleaned = [str(x).strip().lower() for x in parsed if str(x).strip().lower() in valid_set]
            return "interview", cleaned
    except Exception:
        pass
    return "interview", list(ALL_ANALYSIS_KEYS)


@router.post(
    "/create",
    response_model=CreateRoomResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create Interview Room",
    description="Creates a persistent MySQL interview room linked to the authenticated creator.",
)
async def create_room(
    payload: CreateRoomRequest = CreateRoomRequest(),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    now = utc_now()
    norm_mode, norm_analyses = _normalize_room_mode_and_analyses(payload.room_mode, payload.enabled_analyses)
    room_code = _generate_unique_room_code(db)
    clean_name = (payload.user_name or current_user.full_name or "Host").strip()

    room = InterviewRoom(
        room_code=room_code,
        creator_id=current_user.id,
        max_participants=payload.max_participants,
        room_mode=norm_mode,
        enabled_analyses=json.dumps(norm_analyses),
        room_status="active",
        created_at=now,
        start_time=now,
    )
    db.add(room)
    db.flush()

    host_uid = _generate_unique_participant_uid(db)
    host_member = RoomParticipant(
        room_id=room.id,
        user_id=current_user.id,
        participant_uid=host_uid,
        display_name=clean_name,
        participant_role="host",
        joined_at=now,
        is_active=True,
        can_view_security=True,
        is_blocked=False,
    )
    db.add(host_member)

    history_row = InterviewHistory(
        room_id=room.id,
        room_code=room.room_code,
        interviewer_id=current_user.id,
        participant_id=None,
        interview_date=now,
        start_time=now,
        interview_status="active",
    )
    db.add(history_row)
    db.commit()
    db.refresh(room)
    db.refresh(host_member)
    db.refresh(history_row)

    return CreateRoomResponse(
        status="success",
        room_id=room.id,
        room_code=room.room_code,
        creator_id=room.creator_id,
        creator_name=clean_name,
        host_participant_id=host_uid,
        host_participant_record_id=host_member.id,
        max_participants=room.max_participants,
        room_mode=norm_mode,
        enabled_analyses=norm_analyses,
        room_status=room.room_status,
        created_at=to_iso_utc(room.created_at),
        start_time=to_iso_utc(room.start_time),
        interview_id=history_row.id,
    )


@router.post(
    "/join",
    response_model=JoinRoomResponse,
    status_code=status.HTTP_200_OK,
    summary="Join Interview Room",
    description="Validates room code and active status in MySQL and persists participant entry.",
)
async def join_room(
    payload: JoinRoomRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    formatted_code = payload.room_code.strip().upper()
    clean_name = (payload.user_name or current_user.full_name or "Participant").strip()

    room = db.query(InterviewRoom).filter(InterviewRoom.room_code == formatted_code).first()
    if room is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Invalid Room Code",
        )

    if room.room_status != "active":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Room is no longer active.",
        )

    is_creator = current_user.id == room.creator_id
    force_participant = bool(payload.force_participant)
    is_host = bool(is_creator and not force_participant)
    clean_csid = (payload.client_session_id or "").strip() or None

    if not is_host and _is_user_blocked_from_room(
        db,
        room.id,
        current_user.id,
        client_session_id=clean_csid,
        same_account_candidate=is_creator,
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You have been blocked by the host from joining this room.",
        )

    existing_active: Optional[RoomParticipant] = None
    if is_host:
        existing_active = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.user_id == current_user.id,
                RoomParticipant.participant_role == "host",
                RoomParticipant.is_active.is_(True),
            )
            .order_by(RoomParticipant.id.asc())
            .first()
        )
    elif clean_csid:
        existing_active = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.user_id == current_user.id,
                RoomParticipant.participant_role != "host",
                RoomParticipant.client_session_id == clean_csid,
                RoomParticipant.is_active.is_(True),
            )
            .first()
        )
    elif not is_creator:
        existing_active = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.user_id == current_user.id,
                RoomParticipant.participant_role != "host",
                RoomParticipant.is_active.is_(True),
            )
            .first()
        )

    now = utc_now()
    can_view_security = bool(is_host)
    if existing_active is None:
        current_count = _active_participant_count(db, room.id)
        if current_count >= room.max_participants:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"This room is already full (maximum {room.max_participants} participants).",
            )

        member_uid = _generate_unique_participant_uid(db)
        member = RoomParticipant(
            room_id=room.id,
            user_id=current_user.id,
            participant_uid=member_uid,
            client_session_id=clean_csid,
            display_name=clean_name,
            participant_role="host" if is_host else "participant",
            joined_at=now,
            is_active=True,
            can_view_security=bool(is_host),
            is_blocked=False,
        )
        db.add(member)
        db.flush()
    else:
        member = existing_active
        member_uid = _ensure_row_uid(db, member)
        if clean_csid and not member.client_session_id:
            member.client_session_id = clean_csid
        if clean_name and not is_host:
            member.display_name = clean_name
        can_view_security = bool(is_host or member.can_view_security)

    # Link authenticated participant into InterviewHistory cleanly
    if not is_host:
        history_row = (
            db.query(InterviewHistory)
            .filter(
                InterviewHistory.room_id == room.id,
                InterviewHistory.participant_id == current_user.id,
            )
            .order_by(InterviewHistory.id.desc())
            .first()
        )
        if history_row is None:
            waiting_row = (
                db.query(InterviewHistory)
                .filter(
                    InterviewHistory.room_id == room.id,
                    InterviewHistory.participant_id.is_(None),
                )
                .order_by(InterviewHistory.id.asc())
                .first()
            )
            if waiting_row is not None:
                waiting_row.participant_id = current_user.id
                waiting_row.interview_status = "active"
                history_row = waiting_row
            else:
                history_row = InterviewHistory(
                    room_id=room.id,
                    room_code=room.room_code,
                    interviewer_id=room.creator_id,
                    participant_id=current_user.id,
                    interview_date=now,
                    start_time=now,
                    interview_status="active",
                )
                db.add(history_row)
    else:
        history_row = (
            db.query(InterviewHistory)
            .filter(InterviewHistory.room_id == room.id)
            .order_by(InterviewHistory.id.asc())
            .first()
        )

    db.commit()
    db.refresh(member)
    participant_count = _active_participant_count(db, room.id)
    r_mode, r_analyses = _decode_room_mode_and_analyses(room)

    return JoinRoomResponse(
        status="success",
        room_id=room.id,
        room_code=room.room_code,
        creator_id=room.creator_id,
        participant_id=member_uid,
        participant_record_id=member.id,
        max_participants=room.max_participants,
        room_mode=r_mode,
        enabled_analyses=r_analyses,
        room_status=room.room_status,
        participant_count=participant_count,
        interview_id=history_row.id if history_row is not None else None,
        is_host=is_host,
        can_view_security=can_view_security,
    )


@router.post(
    "/leave",
    status_code=status.HTTP_200_OK,
    summary="Leave or End Interview Room",
    description="Marks participant departure and finalizes interview duration and status in MySQL.",
)
async def leave_room(
    payload: LeaveRoomRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    formatted_code = payload.room_code.strip().upper()
    room = db.query(InterviewRoom).filter(InterviewRoom.room_code == formatted_code).first()
    if room is None:
        return {"status": "ok", "ended": False, "room_status": "missing"}

    now = utc_now()
    clean_pid = (payload.participant_id or "").strip() or None
    clean_csid = (payload.client_session_id or "").strip() or None

    row_q = db.query(RoomParticipant).filter(
        RoomParticipant.room_id == room.id,
        RoomParticipant.user_id == current_user.id,
        RoomParticipant.is_active.is_(True),
    )
    if clean_pid:
        row_q = row_q.filter(RoomParticipant.participant_uid == clean_pid)
    elif clean_csid:
        row_q = row_q.filter(RoomParticipant.client_session_id == clean_csid)

    active_rows = row_q.all()
    host_row_leaving = False
    for member in active_rows:
        member.is_active = False
        member.left_at = now
        if member.participant_role == "host":
            host_row_leaving = True
        else:
            member.can_view_security = False
            if room_analysis_controller.clear_if_matches(room.room_code, member.participant_uid):
                _reset_participant_ai_buffers(room.room_code, member.participant_uid)

    db.flush()
    remaining = _active_participant_count(db, room.id)
    explicit_non_host_leave = bool(
        (clean_pid or clean_csid) and not host_row_leaving and not payload.end_room
    )
    should_close_room = (
        payload.end_room
        or host_row_leaving
        or (not explicit_non_host_leave and current_user.id == room.creator_id)
        or remaining == 0
    )

    if should_close_room:
        room.room_status = "ended"
        if room.end_time is None:
            room.end_time = now
        prev_target = room_analysis_controller.clear_active_target(room.room_code)
        if prev_target:
            _reset_participant_ai_buffers(room.room_code, prev_target)

        open_histories = (
            db.query(InterviewHistory)
            .filter(
                InterviewHistory.room_id == room.id,
                InterviewHistory.interview_status != "completed",
            )
            .all()
        )
        for hist in open_histories:
            hist.end_time = now
            hist.interview_duration_seconds = max(0, int((now - hist.start_time).total_seconds()))
            hist.interview_status = "completed"
    else:
        user_histories = (
            db.query(InterviewHistory)
            .filter(
                InterviewHistory.room_id == room.id,
                InterviewHistory.participant_id == current_user.id,
                InterviewHistory.interview_status != "completed",
            )
            .all()
        )
        for hist in user_histories:
            hist.end_time = now
            hist.interview_duration_seconds = max(0, int((now - hist.start_time).total_seconds()))
            hist.interview_status = "completed"

    db.commit()
    return {
        "status": "ok",
        "room_code": room.room_code,
        "room_status": room.room_status,
        "remaining_participants": remaining,
    }


@router.get(
    "/validate/{room_code}",
    status_code=status.HTTP_200_OK,
    summary="Validate Room Code Before Pre-Interview Checks",
    description="Checks room existence, active status, and capacity without prematurely recording participant join.",
)
async def validate_room_code(
    room_code: str,
    client_session_id: Optional[str] = Query(default=None),
    force_participant: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    formatted_code = room_code.strip().upper()
    room = db.query(InterviewRoom).filter(InterviewRoom.room_code == formatted_code).first()
    if room is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Invalid Room Code",
        )
    if room.room_status != "active":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Room is no longer active.",
        )

    is_creator = current_user.id == room.creator_id
    is_host = bool(is_creator and not force_participant)
    clean_csid = (client_session_id or "").strip() or None

    if not is_host and _is_user_blocked_from_room(
        db,
        room.id,
        current_user.id,
        client_session_id=clean_csid,
        same_account_candidate=is_creator,
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You have been blocked by the host from joining this room.",
        )

    existing_active = None
    if is_host:
        existing_active = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.user_id == current_user.id,
                RoomParticipant.participant_role == "host",
                RoomParticipant.is_active.is_(True),
            )
            .first()
        )
    elif clean_csid:
        existing_active = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.user_id == current_user.id,
                RoomParticipant.participant_role != "host",
                RoomParticipant.client_session_id == clean_csid,
                RoomParticipant.is_active.is_(True),
            )
            .first()
        )
    elif not is_creator:
        existing_active = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.user_id == current_user.id,
                RoomParticipant.participant_role != "host",
                RoomParticipant.is_active.is_(True),
            )
            .first()
        )

    active_count = _active_participant_count(db, room.id)
    if existing_active is None and active_count >= room.max_participants:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"This room is already full (maximum {room.max_participants} participants).",
        )

    r_mode, r_analyses = _decode_room_mode_and_analyses(room)
    return {
        "status": "ok",
        "valid": True,
        "room_id": room.id,
        "room_code": room.room_code,
        "max_participants": room.max_participants,
        "room_mode": r_mode,
        "enabled_analyses": r_analyses,
        "participant_count": active_count,
        "is_host": is_host,
    }


@router.get(
    "/my-rooms",
    response_model=MyRoomsResponse,
    status_code=status.HTTP_200_OK,
    summary="List Authenticated User's Rooms",
    description="Returns interview rooms created or joined by the current authenticated user.",
)
async def list_my_rooms(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    participant_room_ids = [
        row[0]
        for row in db.query(RoomParticipant.room_id)
        .filter(RoomParticipant.user_id == current_user.id)
        .distinct()
        .all()
    ]

    room_query = db.query(InterviewRoom).filter(
        or_(
            InterviewRoom.creator_id == current_user.id,
            InterviewRoom.id.in_(participant_room_ids) if participant_room_ids else False,
        )
    )
    rooms = room_query.order_by(InterviewRoom.created_at.desc(), InterviewRoom.id.desc()).limit(50).all()

    creator_ids = {r.creator_id for r in rooms}
    creator_map = {
        u.id: u.full_name
        for u in (db.query(User).filter(User.id.in_(creator_ids)).all() if creator_ids else [])
    }

    items = []
    for room in rooms:
        p_count = db.query(RoomParticipant).filter(RoomParticipant.room_id == room.id).count()
        r_mode, r_analyses = _decode_room_mode_and_analyses(room)
        items.append(
            RoomSummaryItem(
                room_id=room.id,
                room_code=room.room_code,
                creator_id=room.creator_id,
                creator_name=creator_map.get(room.creator_id, "Host"),
                is_creator=room.creator_id == current_user.id,
                max_participants=room.max_participants,
                participant_count=p_count,
                room_mode=r_mode,
                enabled_analyses=r_analyses,
                room_status=room.room_status,
                created_at=to_iso_utc(room.created_at),
                start_time=to_iso_utc(room.start_time),
                end_time=to_iso_utc(room.end_time),
            )
        )

    return MyRoomsResponse(status="ok", total=len(items), rooms=items)


@router.get(
    "/{room_code}/participants",
    response_model=RoomParticipantsResponse,
    status_code=status.HTTP_200_OK,
    summary="List Room Participants & AI Security Permissions (Host Only)",
    description="Returns the host and every joined candidate with unique participant IDs, Access Privileges, and block state. Restricted strictly to the room host.",
)
async def list_room_participants(
    room_code: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room = require_room_host(db, current_user, room_code)
    rows = (
        db.query(RoomParticipant)
        .filter(RoomParticipant.room_id == room.id)
        .order_by(RoomParticipant.is_active.desc(), RoomParticipant.id.desc())
        .all()
    )

    user_ids = {r.user_id for r in rows}
    user_map = {
        u.id: u
        for u in (db.query(User).filter(User.id.in_(user_ids)).all() if user_ids else [])
    }

    seen_keys = set()
    dirty = False
    participants: list[RoomParticipantPermissionItem] = []

    # Sort host row first, then active candidates, then blocked/left
    rows_sorted = sorted(
        rows,
        key=lambda r: (
            0 if r.participant_role == "host" else 1,
            0 if r.is_active and not r.is_blocked else (1 if r.is_blocked else 2),
            -r.id,
        ),
    )

    for row in rows_sorted:
        is_row_host = row.participant_role == "host"
        uid = (row.participant_uid or "").strip()
        if not uid:
            uid = f"P-{row.id:06d}"
            row.participant_uid = uid
            dirty = True

        if is_row_host:
            dedup_key = ("host", row.user_id)
        elif row.user_id == room.creator_id:
            # Same-account candidate tab: keep distinct per client_session_id or participant_uid
            dedup_key = ("same_acct_cand", row.client_session_id or uid)
        else:
            dedup_key = ("user", row.user_id)

        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)

        u = user_map.get(row.user_id)
        if is_row_host:
            is_blocked = False
        elif row.user_id == room.creator_id:
            is_blocked = bool(row.is_blocked)
        else:
            is_blocked = _is_user_blocked_from_room(db, room.id, row.user_id)

        participants.append(
            RoomParticipantPermissionItem(
                participant_record_id=row.id,
                participant_id=uid,
                user_id=row.user_id,
                display_name=row.display_name,
                email=u.email if u else None,
                participant_role=row.participant_role,
                is_host=is_row_host,
                is_active=False if is_blocked else bool(row.is_active),
                can_view_security=True if is_row_host else (False if is_blocked else bool(row.can_view_security)),
                is_blocked=is_blocked,
                joined_at=to_iso_utc(row.joined_at),
            )
        )

    active_target_row = _get_validated_active_target(db, room)
    if dirty:
        db.commit()

    return RoomParticipantsResponse(
        status="ok",
        room_code=room.room_code,
        active_analysis_target_id=active_target_row.participant_uid if active_target_row else None,
        participants=participants,
    )


@router.post(
    "/{room_code}/permissions",
    response_model=UpdateSecurityPermissionResponse,
    status_code=status.HTTP_200_OK,
    summary="Grant or Revoke Individual Candidate AI Security Privilege (Host Only)",
    description="Allows only the meeting host to enable or revoke AI Security Bar access and monitoring eligibility for an individual candidate.",
)
async def update_room_security_permission(
    room_code: str,
    payload: UpdateSecurityPermissionRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room = require_room_host(db, current_user, room_code)

    if (
        payload.target_participant_id is None
        and payload.target_record_id is None
        and payload.target_user_id == room.creator_id
    ):
        if not payload.can_view_security:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot revoke AI Security access from the meeting host.",
            )
        host_row = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.participant_role == "host",
            )
            .first()
        )
        host_uid = _ensure_row_uid(db, host_row) if host_row else None
        db.commit()
        active_target_row = _get_validated_active_target(db, room)
        return UpdateSecurityPermissionResponse(
            status="ok",
            room_code=room.room_code,
            target_user_id=room.creator_id,
            target_participant_id=host_uid,
            can_view_security=True,
            active_analysis_target_id=active_target_row.participant_uid if active_target_row else None,
            message="Meeting host always retains full AI Security privileges.",
        )

    primary, member_rows = _get_moderation_target_rows(
        db,
        room,
        target_participant_id=payload.target_participant_id,
        target_record_id=payload.target_record_id,
        target_user_id=payload.target_user_id,
    )
    primary_uid = _ensure_row_uid(db, primary)
    if any(bool(row.is_blocked) for row in member_rows) and payload.can_view_security:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot grant privileges to a blocked user. Unblock the account first.",
        )

    new_flag = bool(payload.can_view_security)
    for row in member_rows:
        row.can_view_security = new_flag
        if not new_flag:
            uid = _ensure_row_uid(db, row)
            if room_analysis_controller.clear_if_matches(room.room_code, uid):
                _reset_participant_ai_buffers(room.room_code, uid)
    db.commit()
    active_target_row = _get_validated_active_target(db, room)

    return UpdateSecurityPermissionResponse(
        status="ok",
        room_code=room.room_code,
        target_user_id=primary.user_id,
        target_participant_id=primary_uid,
        can_view_security=new_flag,
        active_analysis_target_id=active_target_row.participant_uid if active_target_row else None,
        message=(
            f"Access privilege {'enabled for' if new_flag else 'revoked for'} {primary.display_name} ({primary_uid})."
        ),
    )


@router.post(
    "/{room_code}/kick",
    response_model=ModerateParticipantResponse,
    status_code=status.HTTP_200_OK,
    summary="Cut Participant from Active Call (Host Only)",
    description="Immediately removes an active candidate from the current call without blocking them from rejoining.",
)
async def kick_room_participant(
    room_code: str,
    payload: ModerateParticipantRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room = require_room_host(db, current_user, room_code)
    primary, member_rows = _get_moderation_target_rows(
        db,
        room,
        target_participant_id=payload.target_participant_id,
        target_record_id=payload.target_record_id,
        target_user_id=payload.target_user_id,
    )
    primary_uid = _ensure_row_uid(db, primary)
    now = utc_now()
    for row in member_rows:
        if row.is_active:
            row.is_active = False
            row.left_at = now
        row.can_view_security = False
        uid = _ensure_row_uid(db, row)
        if room_analysis_controller.clear_if_matches(room.room_code, uid):
            _reset_participant_ai_buffers(room.room_code, uid)
    db.commit()
    active_target_row = _get_validated_active_target(db, room)

    return ModerateParticipantResponse(
        status="ok",
        room_code=room.room_code,
        target_user_id=primary.user_id,
        target_participant_id=primary_uid,
        action="kick",
        removed=True,
        is_blocked=any(bool(r.is_blocked) for r in member_rows),
        active_analysis_target_id=active_target_row.participant_uid if active_target_row else None,
        message=f"{primary.display_name} ({primary_uid}) was cut from room {room.room_code}.",
    )


@router.post(
    "/{room_code}/block",
    response_model=ModerateParticipantResponse,
    status_code=status.HTTP_200_OK,
    summary="Block Candidate from Room Code (Host Only)",
    description="Removes the candidate from the active call and enforces a backend block preventing rejoin to this room code.",
)
async def block_room_participant(
    room_code: str,
    payload: ModerateParticipantRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room = require_room_host(db, current_user, room_code)
    primary, member_rows = _get_moderation_target_rows(
        db,
        room,
        target_participant_id=payload.target_participant_id,
        target_record_id=payload.target_record_id,
        target_user_id=payload.target_user_id,
    )
    primary_uid = _ensure_row_uid(db, primary)
    now = utc_now()
    for row in member_rows:
        row.is_blocked = True
        if row.is_active:
            row.is_active = False
            row.left_at = now
        row.can_view_security = False
        uid = _ensure_row_uid(db, row)
        if room_analysis_controller.clear_if_matches(room.room_code, uid):
            _reset_participant_ai_buffers(room.room_code, uid)
    db.commit()
    active_target_row = _get_validated_active_target(db, room)

    return ModerateParticipantResponse(
        status="ok",
        room_code=room.room_code,
        target_user_id=primary.user_id,
        target_participant_id=primary_uid,
        action="block",
        removed=True,
        is_blocked=True,
        active_analysis_target_id=active_target_row.participant_uid if active_target_row else None,
        message=f"{primary.display_name} ({primary_uid}) has been blocked from room {room.room_code}.",
    )


@router.post(
    "/{room_code}/unblock",
    response_model=ModerateParticipantResponse,
    status_code=status.HTTP_200_OK,
    summary="Unblock Candidate for Room Code (Host Only)",
    description="Clears a room-specific block so the participant can rejoin with the room code.",
)
async def unblock_room_participant(
    room_code: str,
    payload: ModerateParticipantRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room = require_room_host(db, current_user, room_code)
    primary, member_rows = _get_moderation_target_rows(
        db,
        room,
        target_participant_id=payload.target_participant_id,
        target_record_id=payload.target_record_id,
        target_user_id=payload.target_user_id,
    )
    primary_uid = _ensure_row_uid(db, primary)
    for row in member_rows:
        row.is_blocked = False
    db.commit()
    active_target_row = _get_validated_active_target(db, room)

    return ModerateParticipantResponse(
        status="ok",
        room_code=room.room_code,
        target_user_id=primary.user_id,
        target_participant_id=primary_uid,
        action="unblock",
        removed=False,
        is_blocked=False,
        active_analysis_target_id=active_target_row.participant_uid if active_target_row else None,
        message=f"{primary.display_name} ({primary_uid}) has been unblocked for room {room.room_code}.",
    )


@router.post(
    "/{room_code}/active-analysis-target",
    response_model=ActiveAnalysisTargetResponse,
    status_code=status.HTTP_200_OK,
    summary="Select or Clear Single Active AI Analysis Candidate (Host Only)",
    description="Switches backend-enforced single-target AI analysis to one permitted active candidate, stopping the previous candidate.",
)
async def set_active_analysis_target(
    room_code: str,
    payload: ActiveAnalysisTargetRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room = require_room_host(db, current_user, room_code)
    clean_pid = (payload.target_participant_id or "").strip() or None

    if clean_pid is None:
        prev_pid = room_analysis_controller.clear_active_target(room.room_code)
        if prev_pid:
            _reset_participant_ai_buffers(room.room_code, prev_pid)
        return ActiveAnalysisTargetResponse(
            status="ok",
            room_code=room.room_code,
            active_participant_id=None,
            message="Active candidate AI analysis stopped.",
        )

    member = (
        db.query(RoomParticipant)
        .filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.participant_uid == clean_pid,
        )
        .first()
    )
    if member is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Candidate {clean_pid} was not found in room {room.room_code}.",
        )
    if member.participant_role == "host":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only joined candidates with AI security permission can be selected for candidate analysis.",
        )
    if member.is_blocked or not member.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"{member.display_name} ({clean_pid}) is no longer active or has been blocked.",
        )
    if not member.can_view_security:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Grant AI security permission to {member.display_name} ({clean_pid}) before running live analysis.",
        )

    prev_pid = room_analysis_controller.set_active_target(room.room_code, clean_pid)
    if prev_pid and prev_pid != clean_pid:
        _reset_participant_ai_buffers(room.room_code, prev_pid)

    user_row = db.query(User).filter(User.id == member.user_id).first()
    return ActiveAnalysisTargetResponse(
        status="ok",
        room_code=room.room_code,
        active_participant_id=clean_pid,
        display_name=member.display_name,
        email=user_row.email if user_row else None,
        user_id=member.user_id,
        participant_record_id=member.id,
        message=f"Active AI analysis switched to {member.display_name} ({clean_pid}).",
    )


@router.get(
    "/{room_code}/active-analysis-target",
    response_model=ActiveAnalysisTargetResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Active AI Analysis Candidate",
    description="Returns the single currently selected eligible candidate undergoing live AI analysis in this room.",
)
async def get_active_analysis_target(
    room_code: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    formatted_code = room_code.strip().upper()
    verify_room_security_access(db, current_user, formatted_code)
    room = db.query(InterviewRoom).filter(InterviewRoom.room_code == formatted_code).first()
    if room is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Interview room not found.",
        )
    active_row = _get_validated_active_target(db, room)
    if active_row is None:
        return ActiveAnalysisTargetResponse(
            status="ok",
            room_code=room.room_code,
            active_participant_id=None,
            message="No candidate currently selected for active AI analysis.",
        )
    user_row = db.query(User).filter(User.id == active_row.user_id).first()
    return ActiveAnalysisTargetResponse(
        status="ok",
        room_code=room.room_code,
        active_participant_id=active_row.participant_uid,
        display_name=active_row.display_name,
        email=user_row.email if user_row else None,
        user_id=active_row.user_id,
        participant_record_id=active_row.id,
        message=f"Currently analyzing {active_row.display_name} ({active_row.participant_uid}).",
    )


@router.get(
    "/{room_code}/my-permissions",
    response_model=MyRoomPermissionsResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Current Authenticated Member's Room Security Permissions",
    description="Returns the caller's unique participant ID and whether they are permitted to access AI Security data in the room.",
)
async def get_my_room_permissions(
    room_code: str,
    participant_id: Optional[str] = Query(default=None),
    client_session_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    formatted_code = room_code.strip().upper()
    room = db.query(InterviewRoom).filter(InterviewRoom.room_code == formatted_code).first()
    if room is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Interview room not found.",
        )

    clean_pid = (participant_id or "").strip() or None
    clean_csid = (client_session_id or "").strip() or None

    # Exact participant row lookup (prevents same-account candidate tabs from inheriting Host permissions)
    if clean_pid or clean_csid:
        rq = db.query(RoomParticipant).filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.user_id == current_user.id,
        )
        if clean_pid:
            rq = rq.filter(RoomParticipant.participant_uid == clean_pid)
        elif clean_csid:
            rq = rq.filter(RoomParticipant.client_session_id == clean_csid)
        member = rq.order_by(RoomParticipant.is_active.desc(), RoomParticipant.id.desc()).first()
        if member is not None:
            member_uid = _ensure_row_uid(db, member)
            db.commit()
            is_row_host = member.participant_role == "host"
            if not is_row_host and member.is_blocked:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="You have been blocked by the host from this interview room.",
                )
            return MyRoomPermissionsResponse(
                status="ok",
                room_code=room.room_code,
                participant_id=member_uid,
                is_host=is_row_host,
                can_view_security=True if is_row_host else bool(member.is_active and not member.is_blocked and member.can_view_security),
                is_blocked=bool(member.is_blocked),
            )

    is_host = room.creator_id == current_user.id
    if is_host:
        host_row = (
            db.query(RoomParticipant)
            .filter(
                RoomParticipant.room_id == room.id,
                RoomParticipant.participant_role == "host",
            )
            .order_by(RoomParticipant.id.asc())
            .first()
        )
        host_uid = _ensure_row_uid(db, host_row) if host_row else None
        if host_row:
            db.commit()
        return MyRoomPermissionsResponse(
            status="ok",
            room_code=room.room_code,
            participant_id=host_uid,
            is_host=True,
            can_view_security=True,
            is_blocked=False,
        )

    if _is_user_blocked_from_room(db, room.id, current_user.id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You have been blocked by the host from this interview room.",
        )

    member = (
        db.query(RoomParticipant)
        .filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.user_id == current_user.id,
        )
        .order_by(RoomParticipant.is_active.desc(), RoomParticipant.id.desc())
        .first()
    )
    if member is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: you are not a participant of this interview room.",
        )

    member_uid = _ensure_row_uid(db, member)
    db.commit()
    return MyRoomPermissionsResponse(
        status="ok",
        room_code=room.room_code,
        participant_id=member_uid,
        is_host=False,
        can_view_security=bool(member.is_active and not member.is_blocked and member.can_view_security),
        is_blocked=bool(member.is_blocked),
    )
