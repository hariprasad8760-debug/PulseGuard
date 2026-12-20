"""SQLAlchemy database engine, session management, and schema initialization for MySQL."""
import logging
import re
import threading
from typing import Dict, Generator, Optional

import pymysql
from fastapi import HTTPException, status
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings
from app.core.security import hash_password
from app.db.models import Base, User

logger = logging.getLogger("pulseguard.database")

_init_lock = threading.Lock()
_db_initialized = False
_last_db_error: Optional[str] = None

DEFAULT_SEED_USERS = [
    {
        "full_name": "Dr. Jane Doe",
        "email": "dr.jane.doe@pulseguard.ai",
        "role": "Lead Examiner / Host",
        "password": "PulseGuard2026!",
    },
    {
        "full_name": "Alex Vance",
        "email": "candidate.alex@example.com",
        "role": "Candidate / Participant",
        "password": "SecureVerify2026#",
    },
]


def _validate_db_name(name: str) -> str:
    cleaned = (name or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_]{1,64}", cleaned):
        raise ValueError("Invalid MYSQL_DATABASE identifier.")
    return cleaned


def ensure_database_exists() -> None:
    """Connect to MySQL server and ensure the configured database exists."""
    url_obj = make_url(settings.build_mysql_url(include_database=True))
    db_name = _validate_db_name(url_obj.database or settings.MYSQL_DATABASE)
    host = url_obj.host or settings.MYSQL_HOST
    port = int(url_obj.port or settings.MYSQL_PORT or 3306)
    user = url_obj.username or settings.MYSQL_USER
    password = url_obj.password if url_obj.password is not None else settings.MYSQL_PASSWORD

    # First try connecting directly to target DB (required on some managed MySQL hosts like Aiven/Railway)
    try:
        direct_conn = pymysql.connect(
            host=host,
            port=port,
            user=user,
            password=password,
            database=db_name,
            charset="utf8mb4",
            connect_timeout=5,
        )
        direct_conn.close()
        return
    except pymysql.err.OperationalError as exc:
        # 1049 = Unknown database; try creating it with server-level credentials
        if exc.args and exc.args[0] != 1049:
            raise

    conn = None
    try:
        conn = pymysql.connect(
            host=host,
            port=port,
            user=user,
            password=password,
            charset="utf8mb4",
            connect_timeout=5,
        )
        with conn.cursor() as cursor:
            cursor.execute(
                f"CREATE DATABASE IF NOT EXISTS `{db_name}` "
                "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
            )
        conn.commit()
    finally:
        if conn is not None:
            conn.close()


engine = create_engine(
    settings.build_mysql_url(include_database=True),
    pool_pre_ping=True,
    pool_recycle=3600,
    pool_size=10,
    max_overflow=20,
    future=True,
)

SessionLocal = sessionmaker(
    autocommit=False,
    autoflush=False,
    bind=engine,
    expire_on_commit=False,
    future=True,
)


def seed_default_users(db: Session) -> None:
    """Insert seeded demo users if they are not yet present in MySQL."""
    for entry in DEFAULT_SEED_USERS:
        email = entry["email"].lower().strip()
        existing = db.query(User).filter(User.email == email).first()
        if existing is None:
            db.add(
                User(
                    full_name=entry["full_name"],
                    email=email,
                    password_hash=hash_password(entry["password"]),
                    role=entry["role"],
                    account_status="active",
                )
            )
    db.commit()


def init_db(force: bool = False) -> bool:
    """Create MySQL database/tables automatically and verify ORM readiness."""
    global _db_initialized, _last_db_error
    with _init_lock:
        if _db_initialized and not force:
            return True
        try:
            ensure_database_exists()
            Base.metadata.create_all(bind=engine)
            with SessionLocal() as db:
                db.execute(text("SELECT 1"))
                db.execute(text("ALTER TABLE user_sessions MODIFY COLUMN expires_at DOUBLE NOT NULL"))
                rp_cols = {c["name"] for c in inspect(engine).get_columns("room_participants")}
                if "can_view_security" not in rp_cols:
                    db.execute(
                        text("ALTER TABLE room_participants ADD COLUMN can_view_security TINYINT(1) NOT NULL DEFAULT 0")
                    )
                if "is_blocked" not in rp_cols:
                    db.execute(
                        text("ALTER TABLE room_participants ADD COLUMN is_blocked TINYINT(1) NOT NULL DEFAULT 0")
                    )
                if "participant_uid" not in rp_cols:
                    db.execute(
                        text("ALTER TABLE room_participants ADD COLUMN participant_uid VARCHAR(48) NULL")
                    )
                    db.execute(
                        text("CREATE INDEX idx_rp_participant_uid ON room_participants (participant_uid)")
                    )
                if "client_session_id" not in rp_cols:
                    db.execute(
                        text("ALTER TABLE room_participants ADD COLUMN client_session_id VARCHAR(64) NULL")
                    )
                    db.execute(
                        text("CREATE INDEX idx_rp_client_session_id ON room_participants (client_session_id)")
                    )
                db.execute(
                    text(
                        "UPDATE room_participants "
                        "SET participant_uid = CONCAT('P-', LPAD(id, 6, '0')) "
                        "WHERE participant_uid IS NULL OR participant_uid = ''"
                    )
                )
                ir_cols = {c["name"] for c in inspect(engine).get_columns("interview_rooms")}
                if "room_mode" not in ir_cols:
                    db.execute(
                        text("ALTER TABLE interview_rooms ADD COLUMN room_mode VARCHAR(24) NOT NULL DEFAULT 'interview'")
                    )
                if "enabled_analyses" not in ir_cols:
                    db.execute(
                        text("ALTER TABLE interview_rooms ADD COLUMN enabled_analyses VARCHAR(512) NULL")
                    )
                db.commit()
                seed_default_users(db)
            _db_initialized = True
            _last_db_error = None
            logger.info(
                "MySQL database '%s' initialized on %s:%s",
                settings.MYSQL_DATABASE,
                settings.MYSQL_HOST,
                settings.MYSQL_PORT,
            )
            return True
        except Exception as exc:
            _db_initialized = False
            _last_db_error = str(exc)
            logger.error(
                "MySQL database initialization error (%s:%s/%s): %s",
                settings.MYSQL_HOST,
                settings.MYSQL_PORT,
                settings.MYSQL_DATABASE,
                exc,
            )
            return False


def get_db_status() -> Dict[str, object]:
    """Return live MySQL connection and table diagnostics."""
    try:
        if not _db_initialized:
            init_db()
        with SessionLocal() as db:
            db.execute(text("SELECT 1"))
        tables = sorted(inspect(engine).get_table_names())
        return {
            "connected": True,
            "database": settings.MYSQL_DATABASE,
            "host": settings.MYSQL_HOST,
            "port": int(settings.MYSQL_PORT),
            "tables": tables,
            "error": None,
        }
    except Exception as exc:
        return {
            "connected": False,
            "database": settings.MYSQL_DATABASE,
            "host": settings.MYSQL_HOST,
            "port": int(settings.MYSQL_PORT),
            "tables": [],
            "error": _last_db_error or str(exc),
        }


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding an active SQLAlchemy MySQL session."""
    if not _db_initialized:
        ok = init_db()
        if not ok:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Database connection error. Unable to reach MySQL server.",
            )

    db = SessionLocal()
    try:
        yield db
    except SQLAlchemyError as exc:
        db.rollback()
        logger.error("Database operation failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database error occurred while processing the request.",
        ) from exc
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
