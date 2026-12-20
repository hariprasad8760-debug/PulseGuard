"""Authentication schemas for PulseGuard AI."""
from typing import Optional
from pydantic import BaseModel, Field


class UserProfile(BaseModel):
    """User profile data returned upon successful authentication (never includes password hash)."""
    id: Optional[int] = Field(default=None, description="Unique database user ID")
    name: str = Field(..., description="Display name of the user")
    email: str = Field(..., description="User email address")
    role: str = Field(default="Participant", description="User role in calls")
    account_status: Optional[str] = Field(default="active", description="Account status")
    created_at: Optional[str] = Field(default=None, description="Account creation ISO UTC timestamp")


class LoginRequest(BaseModel):
    """User login request payload."""
    email: str = Field(..., description="Registered email address")
    password: str = Field(..., min_length=1, description="Account password")
    remember_me: bool = Field(default=True, description="Extend session validity to 30 days")


class RegisterRequest(BaseModel):
    """User registration request payload."""
    name: str = Field(..., min_length=2, max_length=120, description="Full name")
    email: str = Field(..., description="Email address")
    password: str = Field(..., min_length=8, description="Account password")
    role: str = Field(default="Examiner / Call Host", description="Platform role")
    remember_me: bool = Field(default=True, description="Extend session validity to 30 days")


class AuthResponse(BaseModel):
    """Authentication success response."""
    status: str = Field(default="success")
    token: str = Field(..., description="Bearer session token")
    user: UserProfile
    expires_at: Optional[float] = Field(default=None, description="Unix timestamp when the session expires")
    message: str = Field(default="Authentication successful")


class MeResponse(BaseModel):
    """Current authenticated user response for GET /api/auth/me."""
    status: str = Field(default="ok")
    id: int
    name: str
    email: str
    role: str
    account_status: str
    created_at: Optional[str] = None
    user: UserProfile


class SessionVerifyResponse(BaseModel):
    """Session verification response returned by GET /api/auth/verify."""
    status: str = Field(default="ok")
    authenticated: bool = Field(default=True)
    user: UserProfile
    expires_at: float


class ForgotPasswordRequest(BaseModel):
    """Payload to request OTP password reset."""
    email: str = Field(..., description="Target Gmail or email address")


class ForgotPasswordResponse(BaseModel):
    """Response returned upon dispatching OTP email."""
    status: str = Field(default="success")
    email: str
    message: str
    sent: bool = Field(default=True)


class VerifyOtpRequest(BaseModel):
    """Payload to verify the 4-digit OTP."""
    email: str = Field(..., description="Email the OTP was sent to")
    otp: str = Field(..., min_length=4, max_length=4, description="4-digit OTP code")


class VerifyOtpResponse(BaseModel):
    """Response after OTP verification."""
    status: str = Field(default="success")
    message: str
    reset_token: str = Field(default="", description="Short-lived token to authorise password reset")


class ResetPasswordRequest(BaseModel):
    """Payload to apply new password with reset token."""
    token: str = Field(..., description="Reset authorisation token from OTP verification")
    new_password: str = Field(..., min_length=8, description="New strong password")


class ResetPasswordResponse(BaseModel):
    """Response returned upon password reset completion."""
    status: str = Field(default="success")
    message: str = Field(default="Password has been reset successfully.")
