"""Corridor workflow integration tests: 2W/4W segregation, direct holds, crowd signals, proposals, disputes, GeoJSON."""

from __future__ import annotations

import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete

from app.config import get_settings
from app.db import get_session_factory
from app.main import app
from app.models import CommunityProposal, LandmarkAlias, LaneEvent, ParkingDispute, ParkingLane
from app.redis_client import get_redis_client
from app.services.parking_orchestrator import invalidate_catalog_cache


@pytest.mark.asyncio
async def test_2w_never_assigned_4w_bay_via_api():
    settings = get_settings()
    transport = ASGITransport(app=app)
    sess_id = f"sess_v2_2w_{uuid.uuid4().hex[:8]}"
    hold_id: str | None = None

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        try:
            res = await client.post(
                "/api/v1/tools/find-parking",
                headers={"x-voice-secret": settings.VOICE_WEBHOOK_SECRET},
                json={
                    "session_id": sess_id,
                    "landmark_query": "Variety Square",
                    "vehicle_type": "2W",
                    "duration_mins": 45,
                    "language": "en",
                },
            )
            assert res.status_code == 200
            body = res.json()
            assert body["status"] == "ASSIGNED"
            hold_id = body["hold_id"]
            assigned = body["assigned_lane"]

            assert assigned["lane_id"] not in {
                "ngp-sita-bata-4w",
                "ngp-sita-bombaywala-4w",
                "ngp-dhar-canal-east-b",
                "ngp-sada-crossword-link",
                "ngp-sada-vims-lane",
            }
            assert assigned["walk_minutes"] >= 1
            assert assigned["origin_anchor"] is not None
            assert assigned["signal_source"] in ("LIVE_PULSE", "BASELINE")
            assert "near Outside" not in body["spoken_reply"]
            assert "near Beside" not in body["spoken_reply"]
        finally:
            if hold_id:
                await client.post(f"/api/v1/holds/{hold_id}/release", json={})


@pytest.mark.asyncio
async def test_direct_hold_policy_gate_and_crowd_signal():
    transport = ASGITransport(app=app)
    redis = get_redis_client()
    sess_id = f"sess_v2_dir_{uuid.uuid4().hex[:8]}"
    hold_id: str | None = None

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        try:
            # 2W cannot reserve 4W-only bay
            rej_4w = await client.post(
                "/api/v1/holds/direct",
                json={
                    "lane_id": "ngp-sita-bata-4w",
                    "vehicle_type": "2W",
                    "session_id": sess_id,
                    "duration_mins": 45,
                    "language": "en",
                },
            )
            assert rej_4w.status_code == 409

            # Cannot reserve permanent exclusion lane
            rej_excl = await client.post(
                "/api/v1/holds/direct",
                json={
                    "lane_id": "ngp-sita-excl-modi-entries",
                    "vehicle_type": "2W",
                    "session_id": sess_id,
                },
            )
            assert rej_excl.status_code == 409

            # Legal 2W lane succeeds with atomic hold
            ok_dir = await client.post(
                "/api/v1/holds/direct",
                json={
                    "lane_id": "ngp-sita-modi2-n",
                    "vehicle_type": "2W",
                    "session_id": sess_id,
                    "duration_mins": 45,
                    "language": "en",
                    "origin_lat": 21.145268,
                    "origin_lng": 79.081038,
                },
            )
            assert ok_dir.status_code == 200
            hold_id = ok_dir.json()["hold_id"]
            assert ok_dir.json()["assigned_lane"]["lane_id"] == "ngp-sita-modi2-n"

            # Crowd signal sets LIVE_PULSE with 0.65 trust weight
            crowd = await client.post(
                "/api/v1/lanes/ngp-sita-modi2-n/crowd-signal",
                json={"signal": "STILL_OPEN", "session_id": sess_id},
            )
            assert crowd.status_code == 200
            c_json = crowd.json()
            assert c_json["accepted"] is True
            assert c_json["trust_weight_applied"] == 0.65
            assert c_json["signal_source"] == "LIVE_PULSE"
            assert c_json["last_signal_age_sec"] <= 5
        finally:
            if hold_id:
                await client.post(f"/api/v1/holds/{hold_id}/release", json={})
            await redis.client.delete(redis.pulse_key("ngp-sita-modi2-n"))


@pytest.mark.asyncio
async def test_citizen_proposal_submit_vote_approve_and_route():
    settings = get_settings()
    transport = ASGITransport(app=app)
    unique_tag = uuid.uuid4().hex[:6]
    lane_name = f"Test Civic Lane {unique_tag}"
    proposal_id: str | None = None
    promoted_lane_id: str | None = None
    hold_id: str | None = None

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        try:
            create_res = await client.post(
                "/api/v1/contributions",
                json={
                    "corridor": "sitabuldi",
                    "lane_name": lane_name,
                    "landmark_anchor": "Beside Civic Test Corner, Sitabuldi",
                    "entry_point": {"lat": 21.1449, "lng": 79.0833},
                    "road_width_m": 4.2,
                    "allowed_2w": True,
                    "allowed_4w": False,
                    "estimated_capacity": 12,
                    "signage_type": "MARKED_PARKING",
                    "notes": "Corridor integration verification proposal",
                    "contributor_name": "Nagpur Tester",
                },
            )
            assert create_res.status_code == 201
            p_data = create_res.json()
            proposal_id = p_data["proposal_id"]
            assert p_data["status"] == "COMMUNITY_PENDING"

            # Pending proposal must NOT appear in live routable lanes before NMC approval
            lanes_before = await client.get("/api/v1/lanes?corridor=sitabuldi")
            assert lanes_before.status_code == 200
            assert all(ln["name"] != lane_name for ln in lanes_before.json()["lanes"])

            # Peer vote increments upvotes
            vote_res = await client.post(
                f"/api/v1/contributions/{proposal_id}/vote",
                json={"vote": "UPVOTE"},
            )
            assert vote_res.status_code == 200
            assert vote_res.json()["upvotes"] == 2

            # NMC review APPROVE promotes into parking_lanes as field_audited
            rev_res = await client.post(
                f"/api/v1/nmc/proposals/{proposal_id}/review",
                json={"decision": "APPROVE", "review_note": "Verified on field inspection"},
            )
            assert rev_res.status_code == 200
            rev_json = rev_res.json()
            assert rev_json["proposal"]["status"] == "APPROVED"
            promoted_lane_id = rev_json["promoted_lane_id"]
            assert promoted_lane_id is not None

            # Immediately routable via find-parking using the new landmark name
            find_res = await client.post(
                "/api/v1/tools/find-parking",
                headers={"x-voice-secret": settings.VOICE_WEBHOOK_SECRET},
                json={
                    "session_id": f"sess_civic_{unique_tag}",
                    "landmark_query": lane_name,
                    "vehicle_type": "2W",
                    "language": "en",
                },
            )
            assert find_res.status_code == 200
            assert find_res.json()["status"] == "ASSIGNED"
            hold_id = find_res.json()["hold_id"]
        finally:
            if hold_id:
                await client.post(f"/api/v1/holds/{hold_id}/release", json={})
            factory = get_session_factory()
            async with factory() as db_sess:
                if promoted_lane_id:
                    await db_sess.execute(
                        delete(LaneEvent).where(LaneEvent.lane_id == promoted_lane_id)
                    )
                    await db_sess.execute(
                        delete(LandmarkAlias).where(
                            LandmarkAlias.alias_text == lane_name.lower()
                        )
                    )
                    await db_sess.execute(
                        delete(ParkingLane).where(ParkingLane.lane_id == promoted_lane_id)
                    )
                if proposal_id:
                    await db_sess.execute(
                        delete(CommunityProposal).where(
                            CommunityProposal.proposal_id == uuid.UUID(proposal_id)
                        )
                    )
                await db_sess.commit()
            invalidate_catalog_cache()


@pytest.mark.asyncio
async def test_dispute_submission_and_open_geojson_export():
    transport = ASGITransport(app=app)
    sess_id = f"sess_disp_{uuid.uuid4().hex[:8]}"
    dispute_id: str | None = None

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        try:
            disp_res = await client.post(
                "/api/v1/disputes",
                json={
                    "lane_id": "ngp-sita-modi2-n",
                    "session_id": sess_id,
                    "vehicle_type": "2W",
                    "note": "Signage obscured by delivery van during inspection",
                },
            )
            assert disp_res.status_code == 201
            d_json = disp_res.json()
            dispute_id = d_json["dispute_id"]
            assert d_json["lane_id"] == "ngp-sita-modi2-n"

            list_res = await client.get("/api/v1/disputes")
            assert list_res.status_code == 200
            assert any(item["dispute_id"] == dispute_id for item in list_res.json()["disputes"])

            geo_res = await client.get("/api/v1/export/geojson")
            assert geo_res.status_code == 200
            geo = geo_res.json()
            assert geo["type"] == "FeatureCollection"
            assert geo["metadata"]["license"] == "CC-BY-4.0"
            assert len(geo["features"]) >= 36
            for feat in geo["features"]:
                assert feat["geometry"]["type"] == "LineString"
                assert feat["properties"]["verification_status"] in (
                    "nmc_notified",
                    "field_audited",
                )
        finally:
            if dispute_id:
                factory = get_session_factory()
                async with factory() as db_sess:
                    await db_sess.execute(
                        delete(ParkingDispute).where(
                            ParkingDispute.dispute_id == uuid.UUID(dispute_id)
                        )
                    )
                    await db_sess.execute(
                        delete(LaneEvent).where(
                            LaneEvent.source_id == sess_id,
                            LaneEvent.event_type == "DISPUTE_FILED",
                        )
                    )
                    await db_sess.commit()
            invalidate_catalog_cache()


@pytest.mark.asyncio
async def test_proposal_photo_upload_validation_and_defaults():
    transport = ASGITransport(app=app)
    unique_tag = uuid.uuid4().hex[:6]
    lane_name = f"Photo Bay {unique_tag}"
    sample_jpeg_b64 = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="
    proposal_id: str | None = None

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        try:
            # Reject SVG data URI
            bad_svg = await client.post(
                "/api/v1/contributions",
                json={
                    "corridor": "dharampeth",
                    "lane_name": lane_name,
                    "entry_point": {"lat": 21.1444, "lng": 79.0614},
                    "photo_data_url": "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
                },
            )
            assert bad_svg.status_code == 422

            # Reject http:// (non-https) URL
            bad_http = await client.post(
                "/api/v1/contributions",
                json={
                    "corridor": "dharampeth",
                    "lane_name": lane_name,
                    "entry_point": {"lat": 21.1444, "lng": 79.0614},
                    "photo_data_url": "http://example.com/photo.jpg",
                },
            )
            assert bad_http.status_code == 422

            # Valid JPEG base64 + minimal optional defaults (no landmark_anchor/width/capacity/signage)
            ok_res = await client.post(
                "/api/v1/contributions",
                json={
                    "corridor": "dharampeth",
                    "lane_name": lane_name,
                    "entry_point": {"lat": 21.1444, "lng": 79.0614},
                    "photo_data_url": f"  {sample_jpeg_b64}  ",
                },
            )
            assert ok_res.status_code == 201
            body = ok_res.json()
            proposal_id = body["proposal_id"]
            assert body["landmark_anchor"] == lane_name
            assert body["road_width_m"] == 4.8
            assert body["estimated_capacity"] == 12
            assert body["signage_type"] == "UNMARKED_SAFE_KERB"
            assert body["photo_data_url"] == sample_jpeg_b64

            # Persisted in GET /contributions
            listed = await client.get("/api/v1/contributions?corridor=dharampeth")
            assert listed.status_code == 200
            matched = next(
                (p for p in listed.json()["proposals"] if p["proposal_id"] == proposal_id),
                None,
            )
            assert matched is not None
            assert matched["photo_data_url"] == sample_jpeg_b64
        finally:
            if proposal_id:
                factory = get_session_factory()
                async with factory() as db_sess:
                    await db_sess.execute(
                        delete(CommunityProposal).where(
                            CommunityProposal.proposal_id == uuid.UUID(proposal_id)
                        )
                    )
                    await db_sess.commit()
            invalidate_catalog_cache()


@pytest.mark.asyncio
async def test_nmc_authority_login_and_session_verification():
    settings = get_settings()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Wrong passcode -> 401
        bad_pw = await client.post(
            "/api/v1/nmc/auth/login",
            json={
                "identifier": settings.NMC_AUTH_EMAIL,
                "password": "WrongPassword123",
            },
        )
        assert bad_pw.status_code == 401

        # Unknown identifier -> 401
        bad_id = await client.post(
            "/api/v1/nmc/auth/login",
            json={
                "identifier": "nobody@example.com",
                "password": settings.NMC_AUTH_PASSWORD,
            },
        )
        assert bad_id.status_code == 401

        # Valid login via email
        ok_email = await client.post(
            "/api/v1/nmc/auth/login",
            json={
                "identifier": f" {settings.NMC_AUTH_EMAIL.upper()} ",
                "password": settings.NMC_AUTH_PASSWORD,
            },
        )
        assert ok_email.status_code == 200
        email_json = ok_email.json()
        assert email_json["authenticated"] is True
        assert email_json["badge_id"] == settings.NMC_AUTH_BADGE_ID
        assert email_json["officer_name"] == settings.NMC_AUTH_OFFICER_NAME
        token = email_json["token"]

        # Valid login via badge ID
        ok_badge = await client.post(
            "/api/v1/nmc/auth/login",
            json={
                "identifier": settings.NMC_AUTH_BADGE_ID.lower(),
                "password": settings.NMC_AUTH_PASSWORD,
            },
        )
        assert ok_badge.status_code == 200

        # Valid session check
        sess_ok = await client.get(
            "/api/v1/nmc/auth/session",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert sess_ok.status_code == 200
        assert sess_ok.json()["authenticated"] is True
        assert sess_ok.json()["badge_id"] == settings.NMC_AUTH_BADGE_ID

        # Missing or tampered session token -> 401
        sess_missing = await client.get("/api/v1/nmc/auth/session")
        assert sess_missing.status_code == 401

        tampered = token[:-4] + ("0000" if token[-4:] != "0000" else "1111")
        sess_bad = await client.get(
            "/api/v1/nmc/auth/session",
            headers={"Authorization": f"Bearer {tampered}"},
        )
        assert sess_bad.status_code == 401
