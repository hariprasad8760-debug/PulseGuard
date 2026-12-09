"""Automated MySQL integration tests for Interview Rooms and Interview History."""
import time
from starlette.testclient import TestClient

from app.core.database import SessionLocal, init_db
from app.db.models import InterviewHistory, InterviewRoom, RoomParticipant, User
from app.main import app

init_db()
client = TestClient(app)


def _register_or_login(name: str, email: str, password: str, role: str):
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


def test_room_lifecycle_interview_history_and_isolation():
    """Test MySQL room creation, valid/invalid join, interview completion, history order, and auth isolation."""
    host_email = "test.host.mysql@pulseguard.ai"
    cand_email = "test.cand.mysql@pulseguard.ai"
    outsider_email = "test.outsider.mysql@pulseguard.ai"

    for e in (host_email, cand_email, outsider_email):
        _cleanup_user(e)

    try:
        # 1. Unauthorized requests must fail cleanly with 401
        assert client.post("/api/rooms/create", json={"max_participants": 3}).status_code == 401
        assert client.post("/api/rooms/join", json={"room_code": "PG-XXXXXX"}).status_code == 401
        assert client.get("/api/rooms/my-rooms").status_code == 401
        assert client.get("/api/interviews/history").status_code == 401
        assert client.get("/api/interviews/1").status_code == 401

        # 2. Authenticate Host, Candidate, and Unrelated Outsider
        host_auth = _register_or_login("Test Host", host_email, "HostPassword99!", "Interviewer")
        cand_auth = _register_or_login("Test Candidate", cand_email, "CandPassword99!", "Participant")
        outsider_auth = _register_or_login("Outsider User", outsider_email, "OutPassword99!", "Participant")

        host_hdr = {"Authorization": f"Bearer {host_auth['token']}"}
        cand_hdr = {"Authorization": f"Bearer {cand_auth['token']}"}
        out_hdr = {"Authorization": f"Bearer {outsider_auth['token']}"}

        # 3. Host creates room -> stored in MySQL interview_rooms, room_participants, interview_history
        create_res = client.post(
            "/api/rooms/create",
            json={"user_name": "Test Host", "max_participants": 3},
            headers=host_hdr,
        )
        assert create_res.status_code == 201
        room_data = create_res.json()
        room_code = room_data["room_code"]
        room_id = room_data["room_id"]
        interview_id = room_data["interview_id"]
        assert room_code.startswith("PG-")
        assert room_data["room_status"] == "active"

        # Verify in MySQL directly
        with SessionLocal() as db:
            db_room = db.query(InterviewRoom).filter(InterviewRoom.id == room_id).first()
            assert db_room is not None
            assert db_room.room_code == room_code
            assert db_room.creator_id == host_auth["user"]["id"]

        # 4. Candidate joining non-existent room -> 'Invalid Room Code' (404)
        invalid_res = client.post(
            "/api/rooms/join",
            json={"room_code": "PG-000000", "user_name": "Test Candidate"},
            headers=cand_hdr,
        )
        assert invalid_res.status_code == 404
        assert invalid_res.json()["detail"] == "Invalid Room Code"

        # 5. Candidate joins real room -> saved in room_participants + linked into interview_history
        join_res = client.post(
            "/api/rooms/join",
            json={"room_code": room_code, "user_name": "Test Candidate"},
            headers=cand_hdr,
        )
        assert join_res.status_code == 200
        join_data = join_res.json()
        assert join_data["room_code"] == room_code
        assert join_data["participant_count"] == 2
        assert join_data["interview_id"] == interview_id

        with SessionLocal() as db:
            members = db.query(RoomParticipant).filter(RoomParticipant.room_id == room_id).all()
            assert len(members) == 2

        # Allow measurable elapsed second before leaving
        time.sleep(1.5)

        # 6. Host ends/leaves room -> finalizes duration, end_time, and 'completed' status
        leave_res = client.post(
            "/api/rooms/leave",
            json={"room_code": room_code, "end_room": True},
            headers=host_hdr,
        )
        assert leave_res.status_code == 200
        assert leave_res.json()["room_status"] == "ended"

        # Joining ended room must fail
        ended_join = client.post(
            "/api/rooms/join",
            json={"room_code": room_code, "user_name": "Test Candidate"},
            headers=cand_hdr,
        )
        assert ended_join.status_code == 400

        # 7. Create a second room so we verify latest-first ordering
        create_res2 = client.post(
            "/api/rooms/create",
            json={"user_name": "Test Host", "max_participants": 2},
            headers=host_hdr,
        )
        assert create_res2.status_code == 201
        room_code2 = create_res2.json()["room_code"]

        # 8. Host and Candidate view their interview histories
        host_hist = client.get("/api/interviews/history", headers=host_hdr)
        assert host_hist.status_code == 200
        h_body = host_hist.json()
        assert h_body["total_interviews"] == 2
        assert h_body["interviews"][0]["room_code"] == room_code2  # latest first
        assert h_body["interviews"][1]["room_code"] == room_code
        assert h_body["interviews"][1]["interview_status"] == "completed"
        assert h_body["interviews"][1]["duration_seconds"] >= 1

        cand_hist = client.get("/api/interviews/history", headers=cand_hdr)
        assert cand_hist.status_code == 200
        assert cand_hist.json()["total_interviews"] == 1
        assert cand_hist.json()["interviews"][0]["room_code"] == room_code

        # Host's my-rooms returns both created rooms
        my_rooms = client.get("/api/rooms/my-rooms", headers=host_hdr)
        assert my_rooms.status_code == 200
        assert my_rooms.json()["total"] == 2

        # 9. Detail endpoint succeeds for participant & forbids unrelated user
        detail_ok = client.get(f"/api/interviews/{interview_id}", headers=cand_hdr)
        assert detail_ok.status_code == 200
        assert detail_ok.json()["room_code"] == room_code

        detail_forbidden = client.get(f"/api/interviews/{interview_id}", headers=out_hdr)
        assert detail_forbidden.status_code == 403

        out_hist = client.get("/api/interviews/history", headers=out_hdr)
        assert out_hist.status_code == 200
        assert out_hist.json()["total_interviews"] == 0
    finally:
        for e in (host_email, cand_email, outsider_email):
            _cleanup_user(e)
