"""Room management Pydantic schemas for PulseGuard AI."""
from typing import List, Optional
from pydantic import BaseModel, Field


class CreateRoomRequest(BaseModel):
    user_name: Optional[str] = Field(default=None, max_length=120)
    max_participants: int = Field(default=5, ge=1, le=5)


class CreateRoomResponse(BaseModel):
    status: str = "success"
    room_id: int
    room_code: str
    creator_id: int
    creator_name: str
    max_participants: int
    room_status: str
    created_at: Optional[str] = None
    start_time: Optional[str] = None
    interview_id: Optional[int] = None


class JoinRoomRequest(BaseModel):
    room_code: str = Field(..., min_length=3, max_length=24)
    user_name: Optional[str] = Field(default=None, max_length=120)


class JoinRoomResponse(BaseModel):
    status: str = "success"
    room_id: int
    room_code: str
    creator_id: int
    max_participants: int
    room_status: str
    participant_count: int
    interview_id: Optional[int] = None
    is_host: bool = False


class LeaveRoomRequest(BaseModel):
    room_code: str = Field(..., min_length=3, max_length=24)
    end_room: bool = False


class RoomSummaryItem(BaseModel):
    room_id: int
    room_code: str
    creator_id: int
    creator_name: str
    is_creator: bool
    max_participants: int
    participant_count: int
    room_status: str
    created_at: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None


class MyRoomsResponse(BaseModel):
    status: str = "ok"
    total: int
    rooms: List[RoomSummaryItem]
