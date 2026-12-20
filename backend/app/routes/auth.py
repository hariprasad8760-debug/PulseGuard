"""MySQL-backed Authentication API routes for PulseGuard AI."""
import random
import secrets
import time
from typing import Optional, Tuple

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import hash_password, verify_password
from app.db.models import User, UserSession, to_iso_utc
from app.schemas.auth import (
    AuthResponse,
    ForgotPasswordRequest,
    ForgotPasswordResponse,
    LoginRequest,
    MeResponse,
    RegisterRequest,
    ResetPasswordRequest,
    ResetPasswordResponse,
    SessionVerifyResponse,
    UserProfile,
    VerifyOtpRequest,
    VerifyOtpResponse,
)
from app.services.email_service import send_otp_email

router = APIRouter(prefix="/auth", tags=["Authentication"])

# OTP store: email -> { otp, expires_at } (5 minutes)
OTP_STORE: dict = {}

# Short-lived reset tokens: token -> { email, expires_at } (15 minutes)
VERIFIED_TOKENS: dict = {}

SESSION_TTL_SECONDS = 86400  # 24 hours
REMEMBER_ME_TTL_SECONDS = 30 * 86400  # 30 days


def _serialize_user(user: User) -> UserProfile:
    return UserProfile(
        id=user.id,
        name=user.full_name,
        email=user.email,
        role=user.role,
        account_status=user.account_status,
        created_at=to_iso_utc(user.created_at),
    )


def _create_db_session(db: Session, user: User, ttl_seconds: int = SESSION_TTL_SECONDS) -> Tuple[str, float]:
    """Issue a cryptographically random Bearer session token persisted in MySQL."""
    expires_at = time.time() + ttl_seconds
    token = f"pg_sec_{secrets.token_hex(16)}"
    db_session = UserSession(
        token=token,
        user_id=user.id,
        expires_at=expires_at,
        revoked=False,
    )
    db.add(db_session)
    db.commit()
    return token, expires_at


def _extract_bearer_token(authorization: Optional[str], query_token: Optional[str] = None) -> Optional[str]:
    if authorization:
        parts = authorization.strip().split(" ", 1)
        if len(parts) == 2 and parts[0].lower() == "bearer":
            return parts[1].strip()
        return authorization.strip()
    if query_token:
        return query_token.strip()
    return None


def validate_db_session(db: Session, token: Optional[str]) -> Tuple[User, UserSession]:
    """Validate Bearer token against MySQL user_sessions + users tables."""
    if not token or token.startswith("pg_guest_"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please log in.",
        )

    session_row = (
        db.query(UserSession)
        .filter(UserSession.token == token)
        .first()
    )
    if not session_row or session_row.revoked:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or logged-out session. Please log in again.",
        )

    if time.time() > session_row.expires_at:
        session_row.revoked = True
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired. Please log in again.",
        )

    user = db.query(User).filter(User.id == session_row.user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Account not found for session.",
        )
    if user.account_status != "active":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is inactive or suspended.",
        )

    return user, session_row


def get_current_user_and_session(
    authorization: Optional[str] = Header(default=None),
    token: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
) -> Tuple[User, UserSession]:
    raw_token = _extract_bearer_token(authorization, token)
    return validate_db_session(db, raw_token)


def get_current_user(
    auth_ctx: Tuple[User, UserSession] = Depends(get_current_user_and_session),
) -> User:
    return auth_ctx[0]


# ─────────────────────────────────────────────────────────────────────────
# REGISTER
# ─────────────────────────────────────────────────────────────────────────
@router.post(
    "/register",
    response_model=AuthResponse,
    status_code=status.HTTP_201_CREATED,
    summary="User Registration",
    description="Creates a new account in MySQL with Argon2 password hashing and returns session token.",
)
async def register(payload: RegisterRequest, db: Session = Depends(get_db)):
    email_key = payload.email.strip().lower()
    clean_name = payload.name.strip()

    if not email_key or "@" not in email_key:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please enter a valid email address.",
        )

    existing = db.query(User).filter(User.email == email_key).first()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Account already exists",
        )

    new_user = User(
        full_name=clean_name,
        email=email_key,
        password_hash=hash_password(payload.password),
        role=(payload.role or "Participant").strip(),
        account_status="active",
    )

    try:
        db.add(new_user)
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Account already exists",
        )

    ttl_seconds = REMEMBER_ME_TTL_SECONDS if payload.remember_me else SESSION_TTL_SECONDS
    token, expires_at = _create_db_session(db, new_user, ttl_seconds=ttl_seconds)
    profile = _serialize_user(new_user)

    return AuthResponse(
        status="success",
        token=token,
        user=profile,
        expires_at=expires_at,
        message=f"Registration successful! Welcome, {clean_name}.",
    )


# ─────────────────────────────────────────────────────────────────────────
# LOGIN
# ─────────────────────────────────────────────────────────────────────────
@router.post(
    "/login",
    response_model=AuthResponse,
    status_code=status.HTTP_200_OK,
    summary="User Login",
    description="Verifies user credentials against MySQL Argon2 hashes and returns a session token.",
)
async def login(credentials: LoginRequest, db: Session = Depends(get_db)):
    email_key = credentials.email.strip().lower()
    user = db.query(User).filter(User.email == email_key).first()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Account not found",
        )

    if user.account_status != "active":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is inactive or suspended.",
        )

    if not verify_password(credentials.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect password",
        )

    ttl_seconds = REMEMBER_ME_TTL_SECONDS if credentials.remember_me else SESSION_TTL_SECONDS
    token, expires_at = _create_db_session(db, user, ttl_seconds=ttl_seconds)
    profile = _serialize_user(user)

    return AuthResponse(
        status="success",
        token=token,
        user=profile,
        expires_at=expires_at,
        message=f"Welcome back, {user.full_name}!",
    )


# ─────────────────────────────────────────────────────────────────────────
# CURRENT USER (/me & /verify) & LOGOUT
# ─────────────────────────────────────────────────────────────────────────
@router.get(
    "/me",
    response_model=MeResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Current Authenticated User",
    description="Returns the authenticated user's profile from MySQL without password hash.",
)
async def get_me(current_user: User = Depends(get_current_user)):
    profile = _serialize_user(current_user)
    return MeResponse(
        status="ok",
        id=current_user.id,
        name=current_user.full_name,
        email=current_user.email,
        role=current_user.role,
        account_status=current_user.account_status,
        created_at=profile.created_at,
        user=profile,
    )


@router.get(
    "/verify",
    response_model=SessionVerifyResponse,
    status_code=status.HTTP_200_OK,
    summary="Verify Active Authentication Session",
    description="Validates Bearer token against MySQL user_sessions and rejects expired tokens.",
)
async def verify_session(
    auth_ctx: Tuple[User, UserSession] = Depends(get_current_user_and_session),
):
    user, session_row = auth_ctx
    return SessionVerifyResponse(
        status="ok",
        authenticated=True,
        user=_serialize_user(user),
        expires_at=session_row.expires_at,
    )


@router.post(
    "/logout",
    status_code=status.HTTP_200_OK,
    summary="Logout & Invalidate Session Token",
    description="Revokes the active authentication token immediately in MySQL.",
)
async def logout_session(
    authorization: Optional[str] = Header(default=None),
    token: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
):
    raw_token = _extract_bearer_token(authorization, token)
    revoked = False
    if raw_token:
        session_row = (
            db.query(UserSession)
            .filter(UserSession.token == raw_token, UserSession.revoked.is_(False))
            .first()
        )
        if session_row is not None:
            session_row.revoked = True
            db.commit()
            revoked = True
    return {"status": "ok", "revoked": revoked}


# ─────────────────────────────────────────────────────────────────────────
# FORGOT PASSWORD / OTP / RESET PASSWORD
# ─────────────────────────────────────────────────────────────────────────
@router.post(
    "/forgot-password",
    response_model=ForgotPasswordResponse,
    status_code=status.HTTP_200_OK,
    summary="Forgot Password — Send OTP",
    description="Generates a 4-digit OTP valid for 5 minutes and sends it to the user's email.",
)
async def forgot_password(req: ForgotPasswordRequest, db: Session = Depends(get_db)):
    email = req.email.strip().lower()
    if not email or "@" not in email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A valid email address is required.",
        )

    user = db.query(User).filter(User.email == email).first()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Account not found",
        )

    otp = f"{random.randint(0, 9999):04d}"
    expires_at = time.time() + 300
    OTP_STORE[email] = {"otp": otp, "expires_at": expires_at}

    result = send_otp_email(to_email=email, otp=otp)
    sent = bool(result.get("sent", True))

    return ForgotPasswordResponse(
        status="success" if sent else "error",
        email=email,
        sent=sent,
        message=result.get("message", f"OTP dispatched to {email}. Valid for 5 minutes."),
    )


@router.post(
    "/verify-otp",
    response_model=VerifyOtpResponse,
    status_code=status.HTTP_200_OK,
    summary="Verify 4-digit OTP",
    description="Validates the OTP sent by email. Returns a short-lived reset token on success.",
)
async def verify_otp(req: VerifyOtpRequest):
    email = req.email.strip().lower()
    provided = req.otp.strip()

    record = OTP_STORE.get(email)
    if not record:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No OTP was requested for this email. Please request a new OTP.",
        )

    if time.time() > record["expires_at"]:
        OTP_STORE.pop(email, None)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This OTP has expired. Please request a new one.",
        )

    if provided != record["otp"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Incorrect OTP. Please check your email and try again.",
        )

    OTP_STORE.pop(email, None)
    reset_token = f"rst_{secrets.token_urlsafe(24)}"
    VERIFIED_TOKENS[reset_token] = {"email": email, "expires_at": time.time() + 900}

    return VerifyOtpResponse(
        status="success",
        message="OTP verified. You may now set a new password.",
        reset_token=reset_token,
    )


@router.post(
    "/reset-password",
    response_model=ResetPasswordResponse,
    status_code=status.HTTP_200_OK,
    summary="Reset Password",
    description="Applies a new Argon2-hashed password in MySQL using the verified reset token.",
)
async def reset_password(req: ResetPasswordRequest, db: Session = Depends(get_db)):
    token = req.token.strip()

    token_data = VERIFIED_TOKENS.get(token)
    if not token_data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or already-used reset token. Please request a new OTP.",
        )

    if time.time() > token_data["expires_at"]:
        VERIFIED_TOKENS.pop(token, None)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This reset token has expired. Please request a new OTP.",
        )

    if len(req.new_password) < 8:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must be at least 8 characters long.",
        )

    email = token_data["email"]
    user = db.query(User).filter(User.email == email).first()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Account not found",
        )

    user.password_hash = hash_password(req.new_password)
    db.query(UserSession).filter(
        UserSession.user_id == user.id,
        UserSession.revoked.is_(False),
    ).update({"revoked": True})
    db.commit()
    VERIFIED_TOKENS.pop(token, None)

    return ResetPasswordResponse(
        status="success",
        message="Your password has been updated successfully. You can now sign in.",
    )
