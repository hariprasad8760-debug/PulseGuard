"""Comprehensive integration tests for Host-Only AI Security RBAC, Permission Control, and Interview History Deletion."""
import base64
import cv2
import numpy as np
from starlette.testclient import TestClient

from app.core.database import SessionLocal, init_db
from app.db.models import InterviewHistory, RoomParticipant, User
from app.main import app

init_db()
client = TestClient(app)


def _reg_or_login(name: str, email: str, password: str, role: str):
    res = client.post(
        "/api/auth/register",
        json={"name": name, "email": email, "password": password, "role": role},
    )
    if res.status_code == 409:
        res = client.post("/api/auth/login", json={"email": email, "password": password})
    assert res.status_code in (200, 201)
    return res.json()


def _cleanup_user(email: str):
    with SessionLocal() as db:
        u = db.query(User).filter(User.email == email.lower()).first()
        if u is not None:
            db.delete(u)
            db.commit()


def _tiny_jpeg_b64():
    img = np.full((64, 64, 3), 128, dtype=np.uint8)
    _, buf = cv2.imencode(".jpg", img)
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("utf-8")


def test_host_only_security_permissions_and_history_delete():
    host_email = "rbac.host.test@pulseguard.ai"
    cand_email = "rbac.cand.test@pulseguard.ai"
    out_email = "rbac.out.test@pulseguard.ai"

    for e in (host_email, cand_email, out_email):
        _cleanup_user(e)

    try:
        host = _reg_or_login("RBAC Host", host_email, "HostPass99!", "Host")
        cand = _reg_or_login("RBAC Candidate", cand_email, "CandPass99!", "Participant")
        outsider = _reg_or_login("RBAC Outsider", out_email, "OutPass99!", "Participant")

        host_hdr = {"Authorization": f"Bearer {host['token']}"}
        cand_hdr = {"Authorization": f"Bearer {cand['token']}"}
        out_hdr = {"Authorization": f"Bearer {outsider['token']}"}

        # Create 2 rooms for Host (for testing selective history delete)
        r1 = client.post("/api/rooms/create", json={"user_name": "RBAC Host", "max_participants": 3}, headers=host_hdr)
        assert r1.status_code == 201
        room1 = r1.json()
        code1 = room1["room_code"]
        hist1_id = room1["interview_id"]

        r2 = client.post("/api/rooms/create", json={"user_name": "RBAC Host", "max_participants": 3}, headers=host_hdr)
        assert r2.status_code == 201
        hist2_id = r2.json()["interview_id"]

        # Candidate joins room1 -> default can_view_security MUST be False
        j_res = client.post("/api/rooms/join", json={"room_code": code1, "user_name": "RBAC Candidate"}, headers=cand_hdr)
        assert j_res.status_code == 200
        assert j_res.json()["is_host"] is False
        assert j_res.json()["can_view_security"] is False

        # Verify DB default permission is False
        my_perm = client.get(f"/api/rooms/{code1}/my-permissions", headers=cand_hdr)
        assert my_perm.status_code == 200
        assert my_perm.json()["can_view_security"] is False

        b64 = _tiny_jpeg_b64()

        # 1. Unauthenticated calls MUST return 401
        assert client.get(f"/api/risk/latest/{code1}").status_code == 401
        assert client.post("/api/risk/assess", json={"session_id": code1}).status_code == 401
        assert client.post("/api/deepfake/analyze", json={"frame_base64": b64, "session_id": code1}).status_code == 401
        assert client.get(f"/api/rooms/{code1}/participants").status_code == 401
        assert client.post(f"/api/rooms/{code1}/permissions", json={"target_user_id": cand["user"]["id"], "can_view_security": True}).status_code == 401
        assert client.delete(f"/api/interviews/{hist1_id}").status_code == 401

        # 2. Candidate without permission MUST get 403 Forbidden on ALL protected security & management endpoints
        assert client.get(f"/api/risk/latest/{code1}", headers=cand_hdr).status_code == 403
        assert client.post("/api/risk/assess", json={"session_id": code1}, headers=cand_hdr).status_code == 403
        assert client.post("/api/deepfake/analyze", json={"frame_base64": b64, "session_id": code1}, headers=cand_hdr).status_code == 403
        assert client.post("/api/rppg/analyze", json={"frames": [{"frame_base64": b64}], "session_id": code1}, headers=cand_hdr).status_code == 403
        assert client.post("/api/temporal/analyze", json={"session_id": code1, "frames": [{"timestamp_ms": 1000.0, "face_detected": False}]}, headers=cand_hdr).status_code == 403
        assert client.post("/api/lip/analyze", json={"session_id": code1, "frames": [{"timestamp_ms": 1000.0, "face_detected": False}]}, headers=cand_hdr).status_code == 403
        assert client.post("/api/screen/analyze", json={"session_id": code1, "source_id": "scr-1", "frame_base64": b64}, headers=cand_hdr).status_code == 403
        assert client.post("/api/face/detect", json={"frame_base64": b64, "room_code": code1}, headers=cand_hdr).status_code == 403
        assert client.get(f"/api/rooms/{code1}/participants", headers=cand_hdr).status_code == 403
        assert client.post(
            f"/api/rooms/{code1}/permissions",
            json={"target_user_id": cand["user"]["id"], "can_view_security": True},
            headers=cand_hdr,
        ).status_code == 403

        # 3. Host can read participants, assess risk, and grant permission to Candidate
        plist = client.get(f"/api/rooms/{code1}/participants", headers=host_hdr)
        assert plist.status_code == 200
        parts = plist.json()["participants"]
        cand_row = next(p for p in parts if p["user_id"] == cand["user"]["id"])
        assert cand_row["can_view_security"] is False

        host_risk = client.post("/api/risk/assess", json={"session_id": code1, "timestamp_ms": 1000.0}, headers=host_hdr)
        assert host_risk.status_code == 200

        grant = client.post(
            f"/api/rooms/{code1}/permissions",
            json={"target_user_id": cand["user"]["id"], "can_view_security": True},
            headers=host_hdr,
        )
        assert grant.status_code == 200
        assert grant.json()["can_view_security"] is True

        # Candidate can now view security info cleanly; Outsider still 403
        assert client.get(f"/api/rooms/{code1}/my-permissions", headers=cand_hdr).json()["can_view_security"] is True
        assert client.get(f"/api/risk/latest/{code1}", headers=cand_hdr).status_code == 200
        assert client.get(f"/api/risk/latest/{code1}", headers=out_hdr).status_code == 403

        # 4. Host revokes permission -> Candidate immediately gets 403 Forbidden
        revoke = client.post(
            f"/api/rooms/{code1}/permissions",
            json={"target_user_id": cand["user"]["id"], "can_view_security": False},
            headers=host_hdr,
        )
        assert revoke.status_code == 200
        assert revoke.json()["can_view_security"] is False
        assert client.get(f"/api/rooms/{code1}/my-permissions", headers=cand_hdr).json()["can_view_security"] is False
        assert client.get(f"/api/risk/latest/{code1}", headers=cand_hdr).status_code == 403

        # Cannot revoke Host's own access
        bad_self = client.post(
            f"/api/rooms/{code1}/permissions",
            json={"target_user_id": host["user"]["id"], "can_view_security": False},
            headers=host_hdr,
        )
        assert bad_self.status_code == 400

        # 5. Interview History Delete: Unauthorized users rejected (403); Host deletes ONLY hist1_id permanently
        assert client.delete(f"/api/interviews/{hist1_id}", headers=cand_hdr).status_code == 403
        assert client.delete(f"/api/interviews/{hist1_id}", headers=out_hdr).status_code == 403

        del_res = client.delete(f"/api/interviews/{hist1_id}", headers=host_hdr)
        assert del_res.status_code == 200
        assert del_res.json()["deleted"] is True

        # Permanently gone in MySQL, while hist2_id stays intact!
        assert client.get(f"/api/interviews/{hist1_id}", headers=host_hdr).status_code == 404
        assert client.get(f"/api/interviews/{hist2_id}", headers=host_hdr).status_code == 200
        with SessionLocal() as db:
            assert db.query(InterviewHistory).filter(InterviewHistory.id == hist1_id).first() is None
            assert db.query(InterviewHistory).filter(InterviewHistory.id == hist2_id).first() is not None

        # 6. Normal Mode vs Selective Interview Mode Room Configuration & Persistence
        bad_empty_iv = client.post(
            "/api/rooms/create",
            json={"user_name": "RBAC Host", "room_mode": "interview", "enabled_analyses": []},
            headers=host_hdr,
        )
        assert bad_empty_iv.status_code == 400

        norm_res = client.post(
            "/api/rooms/create",
            json={"user_name": "RBAC Host", "room_mode": "normal", "enabled_analyses": ["deepfake"]},
            headers=host_hdr,
        )
        assert norm_res.status_code == 201
        norm_data = norm_res.json()
        assert norm_data["room_mode"] == "normal"
        assert norm_data["enabled_analyses"] == []
        norm_val = client.get(f"/api/rooms/validate/{norm_data['room_code']}", headers=cand_hdr)
        assert norm_val.status_code == 200
        assert norm_val.json()["room_mode"] == "normal"
        assert norm_val.json()["enabled_analyses"] == []

        sel_res = client.post(
            "/api/rooms/create",
            json={"user_name": "RBAC Host", "room_mode": "interview", "enabled_analyses": ["deepfake", "lip", "eye"]},
            headers=host_hdr,
        )
        assert sel_res.status_code == 201
        sel_data = sel_res.json()
        assert sel_data["room_mode"] == "interview"
        assert sel_data["enabled_analyses"] == ["deepfake", "lip", "eye"]
        sel_join = client.post(
            "/api/rooms/join",
            json={"room_code": sel_data["room_code"], "user_name": "RBAC Candidate"},
            headers=cand_hdr,
        )
        assert sel_join.status_code == 200
        assert sel_join.json()["enabled_analyses"] == ["deepfake", "lip", "eye"]

        # 7. Bulk Delete Interview History (Select All) — authorized host only
        hist_all = client.get("/api/interviews/history", headers=host_hdr).json()["interviews"]
        all_ids = [item["interview_id"] for item in hist_all]
        assert len(all_ids) == 3

        assert client.post("/api/interviews/bulk-delete", json={"interview_ids": all_ids}, headers=cand_hdr).status_code == 403
        bulk_del = client.post("/api/interviews/bulk-delete", json={"interview_ids": all_ids}, headers=host_hdr)
        assert bulk_del.status_code == 200
        bd = bulk_del.json()
        assert bd["deleted"] is True
        assert bd["deleted_count"] == 3
        assert client.get("/api/interviews/history", headers=host_hdr).json()["total_interviews"] == 0
    finally:
        for e in (host_email, cand_email, out_email):
            _cleanup_user(e)
