"""SQLAlchemy ORM database models for PulseGuard AI."""
from datetime import datetime, timezone
from typing import Optional
from sqlalchemy import (
    Boolean,
    DateTime,
    Double,
    ForeignKey,
    Integer,
    String,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utc_now() -> datetime:
    """Return naive whole-second UTC datetime aligned with MySQL DATETIME precision."""
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


def to_iso_utc(dt: Optional[datetime]) -> Optional[str]:
    """Serialize naive UTC datetime into explicit ISO-8601 UTC string."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


class Base(DeclarativeBase):
    """Base class for all SQLAlchemy ORM models."""


class User(Base):
    """Registered platform user account stored in MySQL."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    full_name: Mapped[str] = mapped_column(String(120), nullable=False)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(80), nullable=False, default="Participant")
    account_status: Mapped[str] = mapped_column(String(32), nullable=False, default="active")
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)

    sessions = relationship("UserSession", back_populates="user", cascade="all, delete-orphan")
    created_rooms = relationship("InterviewRoom", back_populates="creator", cascade="all, delete-orphan")
    room_memberships = relationship("RoomParticipant", back_populates="user", cascade="all, delete-orphan")
    hosted_interviews = relationship(
        "InterviewHistory",
        foreign_keys="InterviewHistory.interviewer_id",
        back_populates="interviewer",
    )
    participated_interviews = relationship(
        "InterviewHistory",
        foreign_keys="InterviewHistory.participant_id",
        back_populates="participant",
    )


class UserSession(Base):
    """Persistent backend authentication session linked to a verified user."""

    __tablename__ = "user_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    token: Mapped[str] = mapped_column(String(128), unique=True, index=True, nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)
    expires_at: Mapped[float] = mapped_column(Double, nullable=False)
    revoked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    user = relationship("User", back_populates="sessions")


class InterviewRoom(Base):
    """Interview room metadata managed and persisted in MySQL."""

    __tablename__ = "interview_rooms"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    room_code: Mapped[str] = mapped_column(String(24), unique=True, index=True, nullable=False)
    creator_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    max_participants: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    room_mode: Mapped[str] = mapped_column(String(24), nullable=False, default="interview")
    enabled_analyses: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)
    room_status: Mapped[str] = mapped_column(String(32), nullable=False, default="active")
    start_time: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True, default=utc_now)
    end_time: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    creator = relationship("User", back_populates="created_rooms")
    participants = relationship("RoomParticipant", back_populates="room", cascade="all, delete-orphan")
    interviews = relationship("InterviewHistory", back_populates="room", cascade="all, delete-orphan")


class RoomParticipant(Base):
    """Room membership record tracking user entry and departure."""

    __tablename__ = "room_participants"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("interview_rooms.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    participant_uid: Mapped[Optional[str]] = mapped_column(String(48), nullable=True, index=True)
    client_session_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
    participant_role: Mapped[str] = mapped_column(String(32), nullable=False, default="participant")
    joined_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)
    left_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    can_view_security: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_blocked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    room = relationship("InterviewRoom", back_populates="participants")
    user = relationship("User", back_populates="room_memberships")


class InterviewHistory(Base):
    """Interview session lifecycle & duration history per room and participants."""

    __tablename__ = "interview_history"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("interview_rooms.id", ondelete="CASCADE"), nullable=False, index=True)
    room_code: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    interviewer_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    participant_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    interview_date: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)
    start_time: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)
    end_time: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    interview_duration_seconds: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    interview_status: Mapped[str] = mapped_column(String(32), nullable=False, default="active")

    room = relationship("InterviewRoom", back_populates="interviews")
    interviewer = relationship("User", foreign_keys=[interviewer_id], back_populates="hosted_interviews")
    participant = relationship("User", foreign_keys=[participant_id], back_populates="participated_interviews")
