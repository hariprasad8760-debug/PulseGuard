"""MySQL-backed Interview Room Management routes for PulseGuard AI."""
import json
import secrets
from typing import List, Optional
from sqlalchemy import or_
from sqlalchemy.orm import Session
from fastapi import APIRouter, Depends, HTTPException, status

from app.core.database import get_db
from app.core.permissions import require_room_host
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
    CreateRoomRequest,
    CreateRoomResponse,
    JoinRoomRequest,
    JoinRoomResponse,
    LeaveRoomRequest,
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


def _active_participant_count(db: Session, room_id: int) -> int:
    return (
        db.query(RoomParticipant)
        .filter(RoomParticipant.room_id == room_id, RoomParticipant.is_active.is_(True))
        .count()
    )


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

    host_member = RoomParticipant(
        room_id=room.id,
        user_id=current_user.id,
        display_name=clean_name,
        participant_role="host",
        joined_at=now,
        is_active=True,
        can_view_security=True,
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
    db.refresh(history_row)

    return CreateRoomResponse(
        status="success",
        room_id=room.id,
        room_code=room.room_code,
        creator_id=room.creator_id,
        creator_name=clean_name,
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

    is_host = current_user.id == room.creator_id

    existing_active = (
        db.query(RoomParticipant)
        .filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.user_id == current_user.id,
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

        member = RoomParticipant(
            room_id=room.id,
            user_id=current_user.id,
            display_name=clean_name,
            participant_role="host" if is_host else "participant",
            joined_at=now,
            is_active=True,
            can_view_security=bool(is_host),
        )
        db.add(member)
    else:
        can_view_security = bool(is_host or existing_active.can_view_security)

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
    participant_count = _active_participant_count(db, room.id)
    r_mode, r_analyses = _decode_room_mode_and_analyses(room)

    return JoinRoomResponse(
        status="success",
        room_id=room.id,
        room_code=room.room_code,
        creator_id=room.creator_id,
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
    active_rows = (
        db.query(RoomParticipant)
        .filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.user_id == current_user.id,
            RoomParticipant.is_active.is_(True),
        )
        .all()
    )
    for member in active_rows:
        member.is_active = False
        member.left_at = now
        if member.participant_role != "host":
            member.can_view_security = False

    db.flush()
    remaining = _active_participant_count(db, room.id)
    should_close_room = payload.end_room or (current_user.id == room.creator_id) or remaining == 0

    if should_close_room:
        room.room_status = "ended"
        if room.end_time is None:
            room.end_time = now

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

    existing_active = (
        db.query(RoomParticipant)
        .filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.user_id == current_user.id,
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
        "is_host": current_user.id == room.creator_id,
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
    description="Returns participants in the room and their AI Security access permissions. Strictly restricted to the room host.",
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

    seen_users = set()
    participants: list[RoomParticipantPermissionItem] = []
    for row in rows:
        if row.user_id in seen_users:
            continue
        seen_users.add(row.user_id)
        u = user_map.get(row.user_id)
        is_row_host = row.user_id == room.creator_id or row.participant_role == "host"
        participants.append(
            RoomParticipantPermissionItem(
                participant_record_id=row.id,
                user_id=row.user_id,
                display_name=row.display_name,
                email=u.email if u else None,
                participant_role=row.participant_role,
                is_host=is_row_host,
                is_active=bool(row.is_active),
                can_view_security=True if is_row_host else bool(row.can_view_security),
                joined_at=to_iso_utc(row.joined_at),
            )
        )

    return RoomParticipantsResponse(
        status="ok",
        room_code=room.room_code,
        participants=participants,
    )


@router.post(
    "/{room_code}/permissions",
    response_model=UpdateSecurityPermissionResponse,
    status_code=status.HTTP_200_OK,
    summary="Grant or Revoke Participant AI Security Access (Host Only)",
    description="Allows the authenticated host of the room to grant or revoke AI Security dashboard access for a participant.",
)
async def update_room_security_permission(
    room_code: str,
    payload: UpdateSecurityPermissionRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room = require_room_host(db, current_user, room_code)

    if payload.target_user_id == room.creator_id and not payload.can_view_security:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot revoke AI Security access from the meeting host.",
        )

    member_rows = (
        db.query(RoomParticipant)
        .filter(
            RoomParticipant.room_id == room.id,
            RoomParticipant.user_id == payload.target_user_id,
        )
        .all()
    )
    if not member_rows:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Target participant was not found in this interview room.",
        )

    new_flag = True if payload.target_user_id == room.creator_id else bool(payload.can_view_security)
    for row in member_rows:
        row.can_view_security = new_flag
    db.commit()

    return UpdateSecurityPermissionResponse(
        status="ok",
        room_code=room.room_code,
        target_user_id=payload.target_user_id,
        can_view_security=new_flag,
        message=(
            f"AI Security access {'granted to' if new_flag else 'revoked for'} participant #{payload.target_user_id}."
        ),
    )


@router.get(
    "/{room_code}/my-permissions",
    response_model=MyRoomPermissionsResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Current Authenticated Member's Room Security Permissions",
    description="Returns whether the current user is permitted to access AI Security data in the room.",
)
async def get_my_room_permissions(
    room_code: str,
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

    is_host = room.creator_id == current_user.id
    if is_host:
        return MyRoomPermissionsResponse(
            status="ok",
            room_code=room.room_code,
            is_host=True,
            can_view_security=True,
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

    return MyRoomPermissionsResponse(
        status="ok",
        room_code=room.room_code,
        is_host=False,
        can_view_security=bool(member.is_active and member.can_view_security),
    )
