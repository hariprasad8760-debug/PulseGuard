"""Interview history Pydantic schemas for PulseGuard AI."""
from typing import List, Optional
from pydantic import BaseModel, Field


class InterviewHistoryItem(BaseModel):
    interview_id: int
    room_id: int
    room_code: str
    interviewer_id: int
    interviewer_name: str
    participant_id: Optional[int] = None
    participant_name: Optional[str] = None
    user_role_in_interview: str
    interview_date: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    duration_seconds: Optional[int] = None
    duration_formatted: str
    interview_status: str


class InterviewHistoryResponse(BaseModel):
    status: str = "ok"
    total_interviews: int
    completed_interviews: int
    active_interviews: int
    interviews: List[InterviewHistoryItem]


class BulkDeleteInterviewsRequest(BaseModel):
    interview_ids: List[int] = Field(..., min_length=1)
