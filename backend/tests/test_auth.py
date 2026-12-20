"""Automated MySQL-backed tests for PulseGuard AI authentication endpoints."""
import time
from starlette.testclient import TestClient

from app.core.database import SessionLocal, init_db
from app.core.security import hash_password
from app.db.models import User, UserSession
from app.main import app

init_db()
client = TestClient(app)


def _cleanup_user_by_email(email: str):
    with SessionLocal() as db:
        user = db.query(User).filter(User.email == email.lower()).first()
        if user is not None:
            db.delete(user)
            db.commit()


def test_login_demo_account_success():
    """Verify demo examiner login succeeds against MySQL and returns no password hash."""
    payload = {
        "email": "dr.jane.doe@pulseguard.ai",
        "password": "PulseGuard2026!",
    }
    response = client.post("/api/auth/login", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "success"
    assert "token" in data
    assert "password_hash" not in data["user"]
    assert data["user"]["name"] == "Dr. Jane Doe"
    assert data["user"]["role"] == "Lead Examiner / Host"

    # GET /api/auth/me returns profile without exposing password hash
    me_res = client.get("/api/auth/me", headers={"Authorization": f"Bearer {data['token']}"})
    assert me_res.status_code == 200
    me_data = me_res.json()
    assert me_data["email"] == "dr.jane.doe@pulseguard.ai"
    assert "password_hash" not in me_data


def test_login_demo_account_invalid_password():
    """Verify incorrect password returns 401 'Incorrect password'."""
    payload = {
        "email": "dr.jane.doe@pulseguard.ai",
        "password": "WrongPassword123!",
    }
    response = client.post("/api/auth/login", json=payload)
    assert response.status_code == 401
    assert response.json()["detail"] == "Incorrect password"


def test_login_unregistered_account_not_found():
    """Verify unregistered email returns 'Account not found'."""
    response = client.post(
        "/api/auth/login",
        json={"email": "nobody.registered.999@example.com", "password": "SomePassword123!"},
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "Account not found"


def test_register_duplicate_and_login_new_user():
    """Verify registration hashes password with Argon2 in MySQL, blocks duplicates, and allows login."""
    test_email = "sarah.connor.mysql@cyberdyne.org"
    _cleanup_user_by_email(test_email)

    try:
        reg_payload = {
            "name": "Sarah Connor",
            "email": test_email,
            "password": "TerminatorFree2026!",
            "role": "Security / Compliance Analyst",
        }
        reg_res = client.post("/api/auth/register", json=reg_payload)
        assert reg_res.status_code == 201
        reg_data = reg_res.json()
        assert reg_data["status"] == "success"
        assert reg_data["user"]["name"] == "Sarah Connor"
        assert "password_hash" not in reg_data["user"]

        # Confirm Argon2 hash is persisted in MySQL (never plaintext)
        with SessionLocal() as db:
            db_user = db.query(User).filter(User.email == test_email).first()
            assert db_user is not None
            assert db_user.password_hash.startswith("$argon2")
            assert db_user.password_hash != "TerminatorFree2026!"

        # Duplicate registration rejected cleanly
        dup_res = client.post("/api/auth/register", json=reg_payload)
        assert dup_res.status_code == 409
        assert dup_res.json()["detail"] == "Account already exists"

        # Login with new credentials succeeds
        login_res = client.post(
            "/api/auth/login",
            json={"email": test_email, "password": "TerminatorFree2026!"},
        )
        assert login_res.status_code == 200
        assert login_res.json()["user"]["name"] == "Sarah Connor"
    finally:
        _cleanup_user_by_email(test_email)


def test_register_invalid_short_password():
    """Verify registration with password < 8 characters returns 422 Unprocessable Entity."""
    reg_payload = {
        "name": "John Doe",
        "email": "john.short@example.com",
        "password": "short",
        "role": "Participant",
    }
    response = client.post("/api/auth/register", json=reg_payload)
    assert response.status_code == 422


def test_forgot_and_reset_password_flow():
    """Verify forgot password OTP flow updates the hashed password in MySQL and revokes old sessions."""
    from app.routes.auth import OTP_STORE

    reset_email = "reset.flow.test@pulseguard.ai"
    _cleanup_user_by_email(reset_email)

    try:
        reg_res = client.post(
            "/api/auth/register",
            json={
                "name": "Reset Tester",
                "email": reset_email,
                "password": "OldPassword2026!",
                "role": "Participant",
            },
        )
        assert reg_res.status_code == 201
        old_token = reg_res.json()["token"]

        forgot_res = client.post("/api/auth/forgot-password", json={"email": reset_email})
        assert forgot_res.status_code == 200
        assert reset_email in OTP_STORE
        otp = OTP_STORE[reset_email]["otp"]

        verify_res = client.post(
            "/api/auth/verify-otp",
            json={"email": reset_email, "otp": otp},
        )
        assert verify_res.status_code == 200
        token = verify_res.json()["reset_token"]

        reset_res = client.post(
            "/api/auth/reset-password",
            json={"token": token, "new_password": "BrandNewSecret2026#"},
        )
        assert reset_res.status_code == 200

        # Old session token should now be revoked
        assert client.get("/api/auth/verify", headers={"Authorization": f"Bearer {old_token}"}).status_code == 401

        login_res = client.post(
            "/api/auth/login",
            json={"email": reset_email, "password": "BrandNewSecret2026#"},
        )
        assert login_res.status_code == 200
        assert login_res.json()["user"]["name"] == "Reset Tester"
    finally:
        OTP_STORE.pop(reset_email, None)
        _cleanup_user_by_email(reset_email)


def test_session_verify_logout_and_expiration():
    """Verify MySQL session validation succeeds, rejects expired tokens, and honors logout."""
    login_res = client.post(
        "/api/auth/login",
        json={"email": "candidate.alex@example.com", "password": "SecureVerify2026#"},
    )
    assert login_res.status_code == 200
    token = login_res.json()["token"]

    ver_ok = client.get("/api/auth/verify", headers={"Authorization": f"Bearer {token}"})
    assert ver_ok.status_code == 200
    assert ver_ok.json()["authenticated"] is True
    assert ver_ok.json()["user"]["email"] == "candidate.alex@example.com"

    # Missing token fails cleanly with 401
    assert client.get("/api/auth/verify").status_code == 401
    assert client.get("/api/auth/me").status_code == 401

    # Expired session fails cleanly with 401 and marks revoked in MySQL
    with SessionLocal() as db:
        row = db.query(UserSession).filter(UserSession.token == token).first()
        assert row is not None
        row.expires_at = time.time() - 15.0
        db.commit()

    ver_exp = client.get("/api/auth/verify", headers={"Authorization": f"Bearer {token}"})
    assert ver_exp.status_code == 401
    assert "expired" in ver_exp.json()["detail"].lower()

    # Re-login and explicit logout revokes token in MySQL
    login2 = client.post(
        "/api/auth/login",
        json={"email": "candidate.alex@example.com", "password": "SecureVerify2026#"},
    ).json()["token"]
    logout_res = client.post("/api/auth/logout", headers={"Authorization": f"Bearer {login2}"})
    assert logout_res.status_code == 200
    assert logout_res.json()["revoked"] is True
    assert client.get("/api/auth/verify", headers={"Authorization": f"Bearer {login2}"}).status_code == 401


def test_login_remember_me_ttl_and_smtp_failure_status(monkeypatch):
    """Verify remember_me adjusts session TTL (30d vs 24h) and SMTP failure reports status='error'."""
    now = time.time()
    long_res = client.post(
        "/api/auth/login",
        json={
            "email": "dr.jane.doe@pulseguard.ai",
            "password": "PulseGuard2026!",
            "remember_me": True,
        },
    )
    assert long_res.status_code == 200
    long_exp = long_res.json()["expires_at"]
    assert 29 * 86400 <= (long_exp - now) <= 31 * 86400

    short_res = client.post(
        "/api/auth/login",
        json={
            "email": "dr.jane.doe@pulseguard.ai",
            "password": "PulseGuard2026!",
            "remember_me": False,
        },
    )
    assert short_res.status_code == 200
    short_exp = short_res.json()["expires_at"]
    assert 23 * 3600 <= (short_exp - now) <= 25 * 3600

    import app.routes.auth as auth_routes

    monkeypatch.setattr(
        auth_routes,
        "send_otp_email",
        lambda to_email, otp: {"sent": False, "mode": "smtp_error", "message": "SMTP connection refused"},
    )
    forgot_fail = client.post("/api/auth/forgot-password", json={"email": "dr.jane.doe@pulseguard.ai"})
    assert forgot_fail.status_code == 200
    body = forgot_fail.json()
    assert body["sent"] is False
    assert body["status"] == "error"
    assert "SMTP" in body["message"]
