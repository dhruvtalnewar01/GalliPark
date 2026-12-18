"""End-to-end API contract tests against FastAPI ASGI app, live Supabase PostGIS, and Upstash Redis."""

from __future__ import annotations

import json
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient

from app.config import get_settings
from app.main import app
from app.redis_client import get_redis_client


@pytest.mark.asyncio
async def test_health_and_lanes_contracts():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        h = await client.get("/api/v1/health")
        assert h.status_code == 200
        h_json = h.json()
        assert h_json["status"] == "ok"
        assert h_json["db"] == "connected"
        assert h_json["redis"] == "connected"
        assert h_json["ist_parity"] in ("P1_ODD", "P2_EVEN")
        assert h_json["active_lanes"] >= 30

        all_lanes = await client.get("/api/v1/lanes?corridor=all")
        assert all_lanes.status_code == 200
        all_data = all_lanes.json()
        assert len(all_data["lanes"]) == 44

        sita_4w = await client.get("/api/v1/lanes?corridor=sitabuldi&vehicle_type=4W")
        assert sita_4w.status_code == 200
        sita_4w_data = sita_4w.json()
        assert len(sita_4w_data["lanes"]) >= 2
        assert all("4W" in ln["allowed_vehicles"] for ln in sita_4w_data["lanes"])
        assert all(ln["verification_status"] != "unverified" for ln in sita_4w_data["lanes"])

        bad_corridor = await client.get("/api/v1/lanes?corridor=invalid_zone")
        assert bad_corridor.status_code == 400


@pytest.mark.asyncio
async def test_tools_find_parking_and_hold_lifecycle():
    settings = get_settings()
    transport = ASGITransport(app=app)
    sess_id = f"sess_test_{uuid4().hex[:8]}"
    created_holds: list[str] = []

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        try:
            # 401 on wrong voice tool secret
            unauth = await client.post(
                "/api/v1/tools/find-parking",
                headers={"x-voice-secret": "wrong_secret_xyz"},
                json={
                    "session_id": sess_id,
                    "landmark_query": "Variety Chowk",
                    "vehicle_type": "2W",
                    "language": "mr",
                },
            )
            assert unauth.status_code == 401

            # 422 on missing landmark_query / vehicle_type
            bad_payload = await client.post(
                "/api/v1/tools/find-parking",
                headers={"x-voice-secret": settings.VOICE_WEBHOOK_SECRET},
                json={"session_id": sess_id, "landmark_query": ""},
            )
            assert bad_payload.status_code == 422

            # 200 direct Marathi find-parking
            ok_resp = await client.post(
                "/api/v1/tools/find-parking",
                headers={"x-voice-secret": settings.VOICE_WEBHOOK_SECRET},
                json={
                    "session_id": sess_id,
                    "landmark_query": "Variety Chowk Sitabuldi",
                    "vehicle_type": "2W",
                    "duration_mins": 45,
                    "language": "mr",
                },
            )
            assert ok_resp.status_code == 200
            body = ok_resp.json()
            assert body["status"] == "ASSIGNED"
            hold_id = body["hold_id"]
            created_holds.append(hold_id)
            assert body["assigned_lane"]["lane_id"] not in {
                "ngp-sita-excl-rajaram",
                "ngp-sita-excl-temple-bazaar",
                "ngp-sita-excl-telange-gate",
                "ngp-sita-excl-modi-entries",
            }
            assert "google.com/maps/dir/" in body["assigned_lane"]["maps_deep_link"]
            assert body["spoken_reply"]

            # Confirm hold -> ACTIVE_PARK
            conf = await client.post(
                f"/api/v1/holds/{hold_id}/confirm",
                json={"session_id": sess_id},
            )
            assert conf.status_code == 200
            assert conf.json()["state"] == "ACTIVE_PARK"

            # Release hold -> RELEASED
            rel = await client.post(
                f"/api/v1/holds/{hold_id}/release",
                json={"session_id": sess_id},
            )
            assert rel.status_code == 200
            assert rel.json()["state"] == "RELEASED"

            # Re-releasing -> 409 CONFLICT
            rel_dup = await client.post(
                f"/api/v1/holds/{hold_id}/release",
                json={"session_id": sess_id},
            )
            assert rel_dup.status_code == 409

            # Unknown hold -> 404 NOT_FOUND
            missing = await client.post(
                "/api/v1/holds/hold_does_not_exist/confirm",
                json={"session_id": sess_id},
            )
            assert missing.status_code == 404

            # Voice toolCallList envelope test (find_parking + hold-action)
            voice_env = await client.post(
                "/api/v1/tools/find-parking",
                headers={"x-voice-secret": settings.VOICE_WEBHOOK_SECRET},
                json={
                    "message": {
                        "type": "tool-calls",
                        "call": {"id": f"call_{uuid4().hex[:6]}"},
                        "toolCallList": [
                            {
                                "id": "tc_01",
                                "function": {
                                    "name": "find_parking",
                                    "arguments": {
                                        "landmark_query": "WHC road Dharampeth",
                                        "vehicle_type": "4W",
                                        "language": "en",
                                    },
                                },
                            }
                        ],
                    }
                },
            )
            assert voice_env.status_code == 200
            voice_data = voice_env.json()
            assert voice_data["results"][0]["toolCallId"] == "tc_01"
            parsed_tool_res = json.loads(voice_data["results"][0]["result"])
            assert parsed_tool_res["status"] == "ASSIGNED"
            voice_hold_id = parsed_tool_res["hold_id"]
            created_holds.append(voice_hold_id)

            # Release via voice hold-action envelope
            voice_rel = await client.post(
                "/api/v1/tools/hold-action",
                headers={"x-voice-secret": settings.VOICE_WEBHOOK_SECRET},
                json={
                    "message": {
                        "type": "tool-calls",
                        "toolCallList": [
                            {
                                "id": "tc_02",
                                "function": {
                                    "name": "confirm_or_release_hold",
                                    "arguments": {
                                        "action": "RELEASE_HOLD",
                                        "hold_id": voice_hold_id,
                                    },
                                },
                            }
                        ],
                    }
                },
            )
            assert voice_rel.status_code == 200
            rel_parsed = json.loads(voice_rel.json()["results"][0]["result"])
            assert rel_parsed["state"] == "RELEASED"
        finally:
            for hid in created_holds:
                await client.post(f"/api/v1/holds/{hid}/release", json={})


@pytest.mark.asyncio
async def test_steward_pulse_auth_rate_limit_and_block_toggle():
    transport = ASGITransport(app=app)
    redis = get_redis_client()
    steward_id = "stw_sita_04"
    lane_id = "ngp-sita-modi2-n"

    await redis.client.delete(redis.steward_rl_key(steward_id))

    try:
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            st_res = await client.get("/api/v1/stewards")
            assert st_res.status_code == 200
            stewards = st_res.json()["stewards"]
            assert len(stewards) == 8
            target = next(s for s in stewards if s["steward_id"] == steward_id)
            token = target["steward_token"]

            # 401 on missing token
            no_auth = await client.post(
                "/api/v1/stewards/pulse",
                json={
                    "steward_id": steward_id,
                    "lane_id": lane_id,
                    "signal_type": "SPOTS_OPEN",
                    "reported_free_count": 5,
                },
            )
            assert no_auth.status_code == 401

            # 401 on invalid token
            bad_auth = await client.post(
                "/api/v1/stewards/pulse",
                headers={"x-steward-token": "invalid.hmac"},
                json={
                    "steward_id": steward_id,
                    "lane_id": lane_id,
                    "signal_type": "SPOTS_OPEN",
                    "reported_free_count": 5,
                },
            )
            assert bad_auth.status_code == 401

            # 200 on valid HMAC token
            ok_pulse = await client.post(
                "/api/v1/stewards/pulse",
                headers={"x-steward-token": token},
                json={
                    "steward_id": steward_id,
                    "lane_id": lane_id,
                    "signal_type": "SPOTS_OPEN",
                    "reported_free_count": 5,
                    "raw_transcript": "Modi lane 2 madhe pach bike chi jaga aahe",
                },
            )
            assert ok_pulse.status_code == 200
            ok_body = ok_pulse.json()
            assert ok_body["accepted"] is True
            assert ok_body["trust_weight_applied"] > 0

            # 429 on immediate second pulse within 30s cooldown
            rl_pulse = await client.post(
                "/api/v1/stewards/pulse",
                headers={"x-steward-token": token},
                json={
                    "steward_id": steward_id,
                    "lane_id": lane_id,
                    "signal_type": "SPOTS_OPEN",
                    "reported_free_count": 4,
                },
            )
            assert rl_pulse.status_code == 429

            # NMC block / unblock toggle + events feed
            blk = await client.post(
                f"/api/v1/lanes/{lane_id}/block",
                json={"is_blocked": True},
            )
            assert blk.status_code == 200
            assert blk.json()["is_blocked"] is True

            unblk = await client.post(
                f"/api/v1/lanes/{lane_id}/block",
                json={"is_blocked": False},
            )
            assert unblk.status_code == 200
            assert unblk.json()["is_blocked"] is False

            events_res = await client.get("/api/v1/events?limit=5")
            assert events_res.status_code == 200
            assert len(events_res.json()["events"]) >= 1
    finally:
        await redis.client.delete(
            redis.steward_rl_key(steward_id),
            redis.pulse_key(lane_id),
        )


@pytest.mark.asyncio
async def test_voice_fallback_and_benchmark_endpoints():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 400 on empty fallback turn
        empty_fb = await client.post(
            "/api/v1/voice/fallback-turn",
            data={"session_id": "sess_fb_empty"},
        )
        assert empty_fb.status_code == 400

        # 200 on fallback turn with transcript
        ok_fb = await client.post(
            "/api/v1/voice/fallback-turn",
            data={
                "session_id": f"sess_fb_{uuid4().hex[:6]}",
                "transcript": "Residency Road Sadar near City Book Shop bike parking",
                "language_hint": "en",
                "vehicle_type": "2W",
            },
        )
        assert ok_fb.status_code == 200
        fb_json = ok_fb.json()
        assert fb_json["assignment"] is not None
        assert fb_json["assignment"]["status"] == "ASSIGNED"
        assert fb_json["tts_audio_base64"]
        await client.post(
            f"/api/v1/holds/{fb_json['assignment']['hold_id']}/release",
            json={},
        )

        # 200 on DES benchmark runner
        bench = await client.post(
            "/api/v1/benchmark/run",
            json={
                "corridor": "sitabuldi",
                "seed_start": 100,
                "seed_count": 3,
                "arrivals": 400,
            },
        )
        assert bench.status_code == 200
        b_json = bench.json()
        assert b_json["galipark_orchestrated"]["policy_violation_pct"]["mean"] == 0.0
        assert (
            b_json["galipark_orchestrated"]["search_time_sec"]["mean"]
            < b_json["baseline_status_quo"]["search_time_sec"]["mean"]
        )


def test_websocket_corridor_and_session_connect():
    with TestClient(app) as client:
        with client.websocket_connect("/ws/corridor") as ws_corr:
            assert ws_corr is not None
        with client.websocket_connect("/ws/session/sess_ws_smoke") as ws_sess:
            assert ws_sess is not None
