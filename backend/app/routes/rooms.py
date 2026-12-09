"""MySQL-backed Interview Room Management routes for PulseGuard AI."""
import secrets
from sqlalchemy import or_
from sqlalchemy.orm import Session
from fastapi import APIRouter, Depends, HTTPException, status

from app.core.database import get_db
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
    CreateRoomRequest,
    CreateRoomResponse,
    JoinRoomRequest,
    JoinRoomResponse,
    LeaveRoomRequest,
    MyRoomsResponse,
    RoomSummaryItem,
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
    room_code = _generate_unique_room_code(db)
    clean_name = (payload.user_name or current_user.full_name or "Host").strip()

    room = InterviewRoom(
        room_code=room_code,
        creator_id=current_user.id,
        max_participants=payload.max_participants,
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
        )
        db.add(member)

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

    return JoinRoomResponse(
        status="success",
        room_id=room.id,
        room_code=room.room_code,
        creator_id=room.creator_id,
        max_participants=room.max_participants,
        room_status=room.room_status,
        participant_count=participant_count,
        interview_id=history_row.id if history_row is not None else None,
        is_host=is_host,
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
        items.append(
            RoomSummaryItem(
                room_id=room.id,
                room_code=room.room_code,
                creator_id=room.creator_id,
                creator_name=creator_map.get(room.creator_id, "Host"),
                is_creator=room.creator_id == current_user.id,
                max_participants=room.max_participants,
                participant_count=p_count,
                room_status=room.room_status,
                created_at=to_iso_utc(room.created_at),
                start_time=to_iso_utc(room.start_time),
                end_time=to_iso_utc(room.end_time),
            )
        )

    return MyRoomsResponse(status="ok", total=len(items), rooms=items)
