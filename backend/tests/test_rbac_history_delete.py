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
            json={"user_name": "RBAC Host", "room_mode": "interview", "enabled_analyses": ["deepfake", "lip", "voice"]},
            headers=host_hdr,
        )
        assert sel_res.status_code == 201
        sel_data = sel_res.json()
        assert sel_data["room_mode"] == "interview"
        assert sel_data["enabled_analyses"] == ["deepfake", "lip", "voice"]
        sel_join = client.post(
            "/api/rooms/join",
            json={"room_code": sel_data["room_code"], "user_name": "RBAC Candidate"},
            headers=cand_hdr,
        )
        assert sel_join.status_code == 200
        assert sel_join.json()["enabled_analyses"] == ["deepfake", "lip", "voice"]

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


def test_privileged_candidate_cut_and_room_account_block():
    host_email = "mod.host.test@pulseguard.ai"
    cand1_email = "mod.cand1.test@pulseguard.ai"
    cand2_email = "mod.cand2.test@pulseguard.ai"

    for e in (host_email, cand1_email, cand2_email):
        _cleanup_user(e)

    try:
        host = _reg_or_login("Mod Host", host_email, "HostPass99!", "Host")
        cand1 = _reg_or_login("Mod Candidate 1", cand1_email, "CandPass99!", "Participant")
        cand2 = _reg_or_login("Mod Candidate 2", cand2_email, "CandPass99!", "Participant")

        host_hdr = {"Authorization": f"Bearer {host['token']}"}
        c1_hdr = {"Authorization": f"Bearer {cand1['token']}"}
        c2_hdr = {"Authorization": f"Bearer {cand2['token']}"}

        r1 = client.post("/api/rooms/create", json={"user_name": "Mod Host", "max_participants": 5}, headers=host_hdr)
        assert r1.status_code == 201
        code1 = r1.json()["room_code"]

        r2 = client.post("/api/rooms/create", json={"user_name": "Mod Host", "max_participants": 5}, headers=host_hdr)
        assert r2.status_code == 201
        code2 = r2.json()["room_code"]

        assert client.post("/api/rooms/join", json={"room_code": code1, "user_name": "Mod Candidate 1"}, headers=c1_hdr).status_code == 200
        assert client.post("/api/rooms/join", json={"room_code": code1, "user_name": "Mod Candidate 2"}, headers=c2_hdr).status_code == 200

        # Non-privileged candidate cannot kick/block
        assert client.post(f"/api/rooms/{code1}/kick", json={"target_user_id": cand2["user"]["id"]}, headers=c1_hdr).status_code == 403
        assert client.post(f"/api/rooms/{code1}/block", json={"target_user_id": cand2["user"]["id"]}, headers=c1_hdr).status_code == 403

        # Grant Access Privilege ON to cand1 -> cand1 receives AI Security viewing privileges ONLY (NOT Host moderation)
        grant = client.post(
            f"/api/rooms/{code1}/permissions",
            json={"target_user_id": cand1["user"]["id"], "can_view_security": True},
            headers=host_hdr,
        )
        assert grant.status_code == 200
        assert grant.json()["target_participant_id"].startswith("P-")

        # Privileged cand1 CAN view own permissions & risk dashboard, but CANNOT list/modify permissions, moderate, or switch analysis target
        assert client.get(f"/api/rooms/{code1}/my-permissions", headers=c1_hdr).json()["can_view_security"] is True
        assert client.get(f"/api/risk/latest/{code1}", headers=c1_hdr).status_code == 200
        assert client.get(f"/api/rooms/{code1}/participants", headers=c1_hdr).status_code == 403
        assert client.post(
            f"/api/rooms/{code1}/permissions",
            json={"target_user_id": cand2["user"]["id"], "can_view_security": True},
            headers=c1_hdr,
        ).status_code == 403
        assert client.post(
            f"/api/rooms/{code1}/kick",
            json={"target_user_id": cand2["user"]["id"]},
            headers=c1_hdr,
        ).status_code == 403
        assert client.post(
            f"/api/rooms/{code1}/block",
            json={"target_user_id": host["user"]["id"]},
            headers=c1_hdr,
        ).status_code == 403
        assert client.post(
            f"/api/rooms/{code1}/active-analysis-target",
            json={"target_participant_id": None},
            headers=c1_hdr,
        ).status_code == 403

        # Host CAN protect self from block/kick
        assert client.post(
            f"/api/rooms/{code1}/block",
            json={"target_user_id": host["user"]["id"]},
            headers=host_hdr,
        ).status_code == 400

        # Step 2A: CUT cand2 from call -> active/security cleared, yet cand2 CAN rejoin same room code
        kick_res = client.post(
            f"/api/rooms/{code1}/kick",
            json={"target_user_id": cand2["user"]["id"]},
            headers=host_hdr,
        )
        assert kick_res.status_code == 200
        assert kick_res.json()["removed"] is True
        assert kick_res.json()["is_blocked"] is False
        assert client.get(f"/api/rooms/{code1}/my-permissions", headers=c2_hdr).json()["can_view_security"] is False
        assert client.get(f"/api/rooms/validate/{code1}", headers=c2_hdr).status_code == 200
        assert client.post("/api/rooms/join", json={"room_code": code1, "user_name": "Mod Candidate 2"}, headers=c2_hdr).status_code == 200

        # Step 2B: BLOCK cand2 -> kicked & blocked from same room code for that account ONLY
        block_res = client.post(
            f"/api/rooms/{code1}/block",
            json={"target_user_id": cand2["user"]["id"]},
            headers=host_hdr,
        )
        assert block_res.status_code == 200
        assert block_res.json()["removed"] is True
        assert block_res.json()["is_blocked"] is True

        # Blocked cand2 account CANNOT validate, join, view permissions, or assess risk on code1
        assert client.get(f"/api/rooms/validate/{code1}", headers=c2_hdr).status_code == 403
        assert client.post("/api/rooms/join", json={"room_code": code1, "user_name": "Mod Candidate 2"}, headers=c2_hdr).status_code == 403
        assert client.get(f"/api/rooms/{code1}/my-permissions", headers=c2_hdr).status_code == 403
        assert client.get(f"/api/risk/latest/{code1}", headers=c2_hdr).status_code == 403

        # Granting privilege to a blocked user fails until unblocked
        assert client.post(
            f"/api/rooms/{code1}/permissions",
            json={"target_user_id": cand2["user"]["id"], "can_view_security": True},
            headers=host_hdr,
        ).status_code == 400

        # Same blocked cand2 account CAN still validate & join a DIFFERENT room code (code2)!
        assert client.get(f"/api/rooms/validate/{code2}", headers=c2_hdr).status_code == 200
        assert client.post("/api/rooms/join", json={"room_code": code2, "user_name": "Mod Candidate 2"}, headers=c2_hdr).status_code == 200

        # Another account (cand1) is still allowed in code1
        assert client.get(f"/api/rooms/validate/{code1}", headers=c1_hdr).status_code == 200

        # Unblocking cand2 restores ability to validate & join code1
        unblock_res = client.post(
            f"/api/rooms/{code1}/unblock",
            json={"target_user_id": cand2["user"]["id"]},
            headers=host_hdr,
        )
        assert unblock_res.status_code == 200
        assert unblock_res.json()["is_blocked"] is False
        assert client.get(f"/api/rooms/validate/{code1}", headers=c2_hdr).status_code == 200
        assert client.post("/api/rooms/join", json={"room_code": code1, "user_name": "Mod Candidate 2"}, headers=c2_hdr).status_code == 200
    finally:
        for e in (host_email, cand1_email, cand2_email):
            _cleanup_user(e)


def test_same_account_participants_and_single_target_analysis():
    host_email = "single.host.test@pulseguard.ai"
    cand_a_email = "single.canda.test@pulseguard.ai"
    cand_b_email = "single.candb.test@pulseguard.ai"

    for e in (host_email, cand_a_email, cand_b_email):
        _cleanup_user(e)

    try:
        host = _reg_or_login("Harish", host_email, "HostPass99!", "Host")
        cand_a = _reg_or_login("Cand Alpha", cand_a_email, "CandPass99!", "Participant")
        cand_b = _reg_or_login("Cand Beta", cand_b_email, "CandPass99!", "Participant")

        host_hdr = {"Authorization": f"Bearer {host['token']}"}
        ca_hdr = {"Authorization": f"Bearer {cand_a['token']}"}
        cb_hdr = {"Authorization": f"Bearer {cand_b['token']}"}

        # 1. Host creates room and gets unique host_participant_id
        r = client.post("/api/rooms/create", json={"user_name": "Harish", "max_participants": 5}, headers=host_hdr)
        assert r.status_code == 201
        code = r.json()["room_code"]
        host_pid = r.json()["host_participant_id"]
        assert host_pid and host_pid.startswith("P-")

        # 2. Same account joins as a Candidate tab (force_participant=True) with unique client_session_id
        same_join = client.post(
            "/api/rooms/join",
            json={
                "room_code": code,
                "user_name": "Har",
                "force_participant": True,
                "client_session_id": "tab-same-acct-001",
            },
            headers=host_hdr,
        )
        assert same_join.status_code == 200
        same_data = same_join.json()
        same_pid = same_data["participant_id"]
        assert same_pid and same_pid.startswith("P-")
        assert same_pid != host_pid
        assert same_data["is_host"] is False
        assert same_data["can_view_security"] is False

        # Exact my-permissions lookup for same-account candidate tab MUST NOT inherit Host rights
        same_perm = client.get(
            f"/api/rooms/{code}/my-permissions?participant_id={same_pid}",
            headers=host_hdr,
        )
        assert same_perm.status_code == 200
        assert same_perm.json()["is_host"] is False
        assert same_perm.json()["can_view_security"] is False

        # 3. Distinct candidates A and B join
        ja = client.post(
            "/api/rooms/join",
            json={"room_code": code, "user_name": "Cand Alpha", "force_participant": True, "client_session_id": "tab-a"},
            headers=ca_hdr,
        )
        jb = client.post(
            "/api/rooms/join",
            json={"room_code": code, "user_name": "Cand Beta", "force_participant": True, "client_session_id": "tab-b"},
            headers=cb_hdr,
        )
        assert ja.status_code == 200 and jb.status_code == 200
        pid_a = ja.json()["participant_id"]
        pid_b = jb.json()["participant_id"]
        assert len({host_pid, same_pid, pid_a, pid_b}) == 4

        # Host roster lists ALL 4 participants with unique IDs
        roster = client.get(f"/api/rooms/{code}/participants", headers=host_hdr)
        assert roster.status_code == 200
        items = roster.json()["participants"]
        assert len(items) == 4
        assert {item["participant_id"] for item in items} == {host_pid, same_pid, pid_a, pid_b}
        assert any(i["participant_id"] == host_pid and i["is_host"] is True for i in items)
        assert any(i["participant_id"] == same_pid and i["is_host"] is False and i["display_name"] == "Har" for i in items)

        # 4. Same-account candidate tab leaving MUST NOT close the room or affect the Host
        lv = client.post(
            "/api/rooms/leave",
            json={"room_code": code, "participant_id": same_pid, "client_session_id": "tab-same-acct-001"},
            headers=host_hdr,
        )
        assert lv.status_code == 200
        assert lv.json()["room_status"] == "active"

        # Same-account candidate tab rejoin & block MUST NOT block Host
        same_join2 = client.post(
            "/api/rooms/join",
            json={"room_code": code, "user_name": "Har", "force_participant": True, "client_session_id": "tab-same-acct-002"},
            headers=host_hdr,
        )
        assert same_join2.status_code == 200
        same_pid2 = same_join2.json()["participant_id"]
        blk_same = client.post(
            f"/api/rooms/{code}/block",
            json={"target_participant_id": same_pid2},
            headers=host_hdr,
        )
        assert blk_same.status_code == 200 and blk_same.json()["is_blocked"] is True
        assert client.get(f"/api/rooms/{code}/my-permissions?participant_id={host_pid}", headers=host_hdr).json()["is_host"] is True
        assert client.get(
            f"/api/rooms/validate/{code}?force_participant=true&client_session_id=tab-same-acct-002",
            headers=host_hdr,
        ).status_code == 403

        # 5. Single-target active candidate screen selection enforcement (Host selects ANY active non-blocked candidate screen)
        # Host can select self for self-analysis (200), cannot select blocked candidate (403); unprivileged candidate still cannot call AI risk endpoint directly
        sel_self = client.post(f"/api/rooms/{code}/active-analysis-target", json={"target_participant_id": host_pid}, headers=host_hdr)
        assert sel_self.status_code == 200 and sel_self.json()["active_participant_id"] == host_pid
        assert client.post(f"/api/rooms/{code}/active-analysis-target", json={"target_participant_id": same_pid2}, headers=host_hdr).status_code == 403
        assert client.post(
            "/api/risk/assess",
            json={"session_id": code, "participant_id": pid_a, "participant_name": "Cand Alpha", "role": "candidate"},
            headers=ca_hdr,
        ).status_code == 403

        # Select Candidate A directly (without needing Access Privilege ON for candidate viewer) -> A succeeds (200), B is rejected (409)
        sel_a = client.post(f"/api/rooms/{code}/active-analysis-target", json={"target_participant_id": pid_a}, headers=host_hdr)
        assert sel_a.status_code == 200 and sel_a.json()["active_participant_id"] == pid_a

        assert client.post(
            "/api/risk/assess",
            json={"session_id": code, "participant_id": pid_a, "participant_name": "Cand Alpha", "role": "candidate"},
            headers=host_hdr,
        ).status_code == 200
        assert client.post(
            "/api/risk/assess",
            json={"session_id": code, "participant_id": pid_b, "participant_name": "Cand Beta", "role": "candidate"},
            headers=host_hdr,
        ).status_code == 409

        # Switch to Candidate B -> B succeeds (200), A is rejected (409)
        sel_b = client.post(f"/api/rooms/{code}/active-analysis-target", json={"target_participant_id": pid_b}, headers=host_hdr)
        assert sel_b.status_code == 200 and sel_b.json()["active_participant_id"] == pid_b

        assert client.post(
            "/api/risk/assess",
            json={"session_id": code, "participant_id": pid_b, "participant_name": "Cand Beta", "role": "candidate"},
            headers=host_hdr,
        ).status_code == 200
        assert client.post(
            "/api/risk/assess",
            json={"session_id": code, "participant_id": pid_a, "participant_name": "Cand Alpha", "role": "candidate"},
            headers=host_hdr,
        ).status_code == 409

        # Cut Candidate B -> active target auto-clears & B returns 403
        kick_b = client.post(f"/api/rooms/{code}/kick", json={"target_participant_id": pid_b}, headers=host_hdr)
        assert kick_b.status_code == 200
        assert kick_b.json()["active_analysis_target_id"] is None
        assert client.get(f"/api/rooms/{code}/active-analysis-target", headers=host_hdr).json()["active_participant_id"] is None
        assert client.post(
            "/api/risk/assess",
            json={"session_id": code, "participant_id": pid_b, "participant_name": "Cand Beta", "role": "candidate"},
            headers=host_hdr,
        ).status_code == 403
    finally:
        for e in (host_email, cand_a_email, cand_b_email):
            _cleanup_user(e)
