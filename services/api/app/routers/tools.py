"""Voice assistant webhook Server Tool endpoints & direct JSON parking/hold tools."""

from __future__ import annotations

import hmac
import json
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import get_db
from app.redis_client import ParkingRedisClient, get_redis_client
from app.routers.holds import execute_hold_transition
from app.schemas import FindParkingRequest, VoiceHoldActionRequest
from app.services.parking_orchestrator import execute_find_parking

router = APIRouter(prefix="/api/v1/tools", tags=["tools"])


def _verify_voice_secret_if_present(x_voice_secret: str | None) -> None:
    """Reject requests carrying an incorrect x-voice-secret header with 401."""
    if x_voice_secret is None:
        return
    expected = get_settings().VOICE_WEBHOOK_SECRET
    if not expected or not hmac.compare_digest(x_voice_secret.strip(), expected.strip()):
        raise HTTPException(status_code=401, detail="Invalid x-voice-secret header.")


def _extract_voice_tool_call(body: dict[str, Any]) -> tuple[str | None, dict[str, Any], str | None]:
    """Extract (tool_call_id, arguments_dict, session_id) if payload is a voice tool envelope."""
    msg = body.get("message")
    if not isinstance(msg, dict):
        return None, body, None

    call_obj = msg.get("call") if isinstance(msg.get("call"), dict) else {}
    call_id = call_obj.get("id")
    overrides = (
        call_obj.get("assistantOverrides", {}).get("variableValues", {})
        if isinstance(call_obj.get("assistantOverrides"), dict)
        else {}
    )
    sess_id = overrides.get("session_id") or call_id

    tool_list = msg.get("toolCallList") or msg.get("toolCalls")
    if isinstance(tool_list, list) and tool_list:
        tc = tool_list[0]
        tc_id = tc.get("id")
        fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
        args = fn.get("arguments", {})
        if isinstance(args, str):
            args = json.loads(args)
        merged = dict(args) if isinstance(args, dict) else {}
        if sess_id and "session_id" not in merged:
            merged["session_id"] = str(sess_id)
        if "driver_lat" not in merged and overrides.get("driver_lat") is not None:
            merged["driver_lat"] = overrides["driver_lat"]
        if "driver_lng" not in merged and overrides.get("driver_lng") is not None:
            merged["driver_lng"] = overrides["driver_lng"]
        return tc_id, merged, str(sess_id) if sess_id else None

    return None, body, None


@router.post("/find-parking")
async def find_parking_tool(
    request: Request,
    x_voice_secret: str | None = Header(default=None),
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> Any:
    """Resolve landmark, enforce NMC Policy Gate, reserve atomic soft-hold, and broadcast."""
    _verify_voice_secret_if_present(x_voice_secret)

    try:
        raw_body = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=422, detail="Invalid JSON request body.") from exc

    if not isinstance(raw_body, dict):
        raise HTTPException(status_code=422, detail="Request body must be a JSON object.")

    tool_call_id, payload_dict, _ = _extract_voice_tool_call(raw_body)
    if isinstance(payload_dict.get("landmark_query"), str):
        payload_dict["landmark_query"] = payload_dict["landmark_query"].strip()

    try:
        req_model = FindParkingRequest.model_validate(payload_dict)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors()) from exc

    result = await execute_find_parking(session, redis, req_model)
    result_dict = result.model_dump()

    if tool_call_id is not None:
        return {
            "results": [
                {
                    "toolCallId": tool_call_id,
                    "result": json.dumps(result_dict),
                }
            ]
        }
    return result_dict


@router.post("/hold-action")
async def hold_action_tool(
    request: Request,
    x_voice_secret: str | None = Header(default=None),
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> Any:
    """Voice assistant confirm_or_release_hold tool endpoint."""
    _verify_voice_secret_if_present(x_voice_secret)

    try:
        raw_body = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=422, detail="Invalid JSON request body.") from exc

    if not isinstance(raw_body, dict):
        raise HTTPException(status_code=422, detail="Request body must be a JSON object.")

    tool_call_id, payload_dict, sess_id = _extract_voice_tool_call(raw_body)
    try:
        req_model = VoiceHoldActionRequest.model_validate(payload_dict)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors()) from exc

    target_action = "confirm" if req_model.action == "CONFIRM_PARKED" else "release"
    res = await execute_hold_transition(
        hold_id=req_model.hold_id,
        action=target_action,
        session_id=req_model.session_id or sess_id or "tara_voice",
        session=session,
        redis=redis,
    )
    res_dict = res.model_dump()

    if tool_call_id is not None:
        return {
            "results": [
                {
                    "toolCallId": tool_call_id,
                    "result": json.dumps(res_dict),
                }
            ]
        }
    return res_dict
