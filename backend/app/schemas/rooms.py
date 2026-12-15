"""Room management Pydantic schemas for PulseGuard AI."""
from typing import List, Optional
from pydantic import BaseModel, Field


ALL_ANALYSIS_KEYS = (
    "face_liveness",
    "deepfake",
    "temporal",
    "lip",
    "screen",
    "eye",
    "voice",
)


class CreateRoomRequest(BaseModel):
    user_name: Optional[str] = Field(default=None, max_length=120)
    max_participants: int = Field(default=5, ge=1, le=5)
    room_mode: str = Field(default="interview", description="normal | interview")
    enabled_analyses: Optional[List[str]] = Field(default=None)


class CreateRoomResponse(BaseModel):
    status: str = "success"
    room_id: int
    room_code: str
    creator_id: int
    creator_name: str
    max_participants: int
    room_mode: str = "interview"
    enabled_analyses: List[str] = Field(default_factory=lambda: list(ALL_ANALYSIS_KEYS))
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
    room_mode: str = "interview"
    enabled_analyses: List[str] = Field(default_factory=lambda: list(ALL_ANALYSIS_KEYS))
    room_status: str
    participant_count: int
    interview_id: Optional[int] = None
    is_host: bool = False
    can_view_security: bool = False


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
    room_mode: str = "interview"
    enabled_analyses: List[str] = Field(default_factory=lambda: list(ALL_ANALYSIS_KEYS))
    room_status: str
    created_at: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None


class MyRoomsResponse(BaseModel):
    status: str = "ok"
    total: int
    rooms: List[RoomSummaryItem]


class RoomParticipantPermissionItem(BaseModel):
    participant_record_id: int
    user_id: int
    display_name: str
    email: Optional[str] = None
    participant_role: str
    is_host: bool = False
    is_active: bool = True
    can_view_security: bool = False
    joined_at: Optional[str] = None


class RoomParticipantsResponse(BaseModel):
    status: str = "ok"
    room_code: str
    participants: List[RoomParticipantPermissionItem]


class UpdateSecurityPermissionRequest(BaseModel):
    target_user_id: int
    can_view_security: bool


class UpdateSecurityPermissionResponse(BaseModel):
    status: str = "ok"
    room_code: str
    target_user_id: int
    can_view_security: bool
    message: str


class MyRoomPermissionsResponse(BaseModel):
    status: str = "ok"
    room_code: str
    is_host: bool
    can_view_security: bool
