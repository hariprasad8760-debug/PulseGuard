"""Room management Pydantic schemas for PulseGuard AI."""
from typing import List, Optional
from pydantic import BaseModel, Field


ALL_ANALYSIS_KEYS = (
    "face_liveness",
    "deepfake",
    "temporal",
    "lip",
    "screen",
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
    host_participant_id: Optional[str] = None
    host_participant_record_id: Optional[int] = None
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
    force_participant: bool = False
    client_session_id: Optional[str] = Field(default=None, max_length=64)


class JoinRoomResponse(BaseModel):
    status: str = "success"
    room_id: int
    room_code: str
    creator_id: int
    participant_id: Optional[str] = None
    participant_record_id: Optional[int] = None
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
    participant_id: Optional[str] = Field(default=None, max_length=48)
    client_session_id: Optional[str] = Field(default=None, max_length=64)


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
    participant_id: str
    user_id: int
    display_name: str
    email: Optional[str] = None
    participant_role: str
    is_host: bool = False
    is_active: bool = True
    can_view_security: bool = False
    is_blocked: bool = False
    joined_at: Optional[str] = None


class RoomParticipantsResponse(BaseModel):
    status: str = "ok"
    room_code: str
    active_analysis_target_id: Optional[str] = None
    participants: List[RoomParticipantPermissionItem]


class UpdateSecurityPermissionRequest(BaseModel):
    target_user_id: Optional[int] = None
    target_participant_id: Optional[str] = Field(default=None, max_length=48)
    target_record_id: Optional[int] = None
    can_view_security: bool


class UpdateSecurityPermissionResponse(BaseModel):
    status: str = "ok"
    room_code: str
    target_user_id: int
    target_participant_id: Optional[str] = None
    can_view_security: bool
    active_analysis_target_id: Optional[str] = None
    message: str


class MyRoomPermissionsResponse(BaseModel):
    status: str = "ok"
    room_code: str
    participant_id: Optional[str] = None
    is_host: bool
    can_view_security: bool
    is_blocked: bool = False


class ModerateParticipantRequest(BaseModel):
    target_user_id: Optional[int] = None
    target_participant_id: Optional[str] = Field(default=None, max_length=48)
    target_record_id: Optional[int] = None


class ModerateParticipantResponse(BaseModel):
    status: str = "ok"
    room_code: str
    target_user_id: int
    target_participant_id: Optional[str] = None
    action: str
    removed: bool = False
    is_blocked: bool = False
    active_analysis_target_id: Optional[str] = None
    message: str


class ActiveAnalysisTargetRequest(BaseModel):
    target_participant_id: Optional[str] = Field(default=None, max_length=48)


class ActiveAnalysisTargetResponse(BaseModel):
    status: str = "ok"
    room_code: str
    active_participant_id: Optional[str] = None
    display_name: Optional[str] = None
    email: Optional[str] = None
    user_id: Optional[int] = None
    participant_record_id: Optional[int] = None
    message: str = ""
