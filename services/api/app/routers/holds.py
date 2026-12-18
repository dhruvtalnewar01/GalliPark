"""Direct lane soft-hold creation plus hold check-in confirmation and release endpoints."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import get_db
from app.models import LaneEvent
from app.redis_client import LaneRedisSnapshot, ParkingRedisClient, get_redis_client
from app.routers.ws import ws_manager
from app.schemas import (
    DirectHoldRequest,
    FindParkingAssignedResponse,
    HoldActionRequest,
    HoldActionResponse,
)
from app.services.parking_orchestrator import (
    hold_direct_lane,
    load_lane_rows,
    to_lane_out_and_candidate,
)

router = APIRouter(prefix="/api/v1/holds", tags=["holds"])


@router.post("/direct", response_model=FindParkingAssignedResponse)
async def create_direct_hold(
    body: DirectHoldRequest,
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> FindParkingAssignedResponse:
    """Place a Policy-Gate-checked 10-minute soft-hold directly on an inspected map lane."""
    return await hold_direct_lane(session, redis, body)


async def execute_hold_transition(
    *,
    hold_id: str,
    action: Literal["confirm", "release"],
    session_id: str | None,
    session: AsyncSession,
    redis: ParkingRedisClient,
) -> HoldActionResponse:
    """Atomically confirm a soft-hold to ACTIVE_PARK or release it in Redis and log to DB."""
    if action == "confirm":
        transition = await redis.confirm_hold(hold_id)
        next_state: Literal["ACTIVE_PARK", "RELEASED"] = "ACTIVE_PARK"
        event_type = "CHECK_IN"
        delta = 0
    else:
        transition = await redis.release_hold(hold_id)
        next_state = "RELEASED"
        event_type = "RELEASE"
        delta = 1

    if transition.status == "ERR_NOT_FOUND" or transition.lane_id is None:
        raise HTTPException(
            status_code=404,
            detail=f"Hold '{hold_id}' not found or expired.",
        )
    if transition.status == "ERR_RELEASED":
        raise HTTPException(
            status_code=409,
            detail=f"Hold '{hold_id}' has already been released.",
        )

    lane_id = transition.lane_id
    now_utc = datetime.now(timezone.utc)

    session.add(
        LaneEvent(
            lane_id=lane_id,
            event_type=event_type,
            delta=delta,
            source_id=session_id or "driver_app",
            event_metadata={"hold_id": hold_id, "state": next_state},
        )
    )
    await session.commit()

    rows = await load_lane_rows(session, lane_id=lane_id)
    effective_free = 0
    corridor = None
    confidence = "HIGH"
    signal_source = "BASELINE"
    signal_age = 0

    if rows:
        snaps = await redis.get_lanes_snapshot([lane_id])
        snap = snaps.get(lane_id) or LaneRedisSnapshot(0, 0, None)
        lane_out, _ = to_lane_out_and_candidate(
            rows[0], snap, get_settings().DECAY_TAU_SEC
        )
        effective_free = lane_out.effective_free
        corridor = lane_out.corridor
        confidence = lane_out.confidence
        signal_source = lane_out.signal_source
        signal_age = lane_out.last_signal_age_sec

    await ws_manager.broadcast_corridor(
        {
            "type": event_type,
            "lane_id": lane_id,
            "corridor": corridor,
            "effective_free": effective_free,
            "active_soft_holds": transition.active_holds,
            "confidence": confidence,
            "signal_source": signal_source,
            "last_signal_age_sec": signal_age,
            "source": session_id or "driver_app",
            "detail": (
                f"Driver checked in ({hold_id})"
                if action == "confirm"
                else f"Driver released spot ({hold_id})"
            ),
            "timestamp": now_utc.isoformat(),
        }
    )

    return HoldActionResponse(
        hold_id=hold_id,
        state=next_state,
        lane_id=lane_id,
        effective_free=effective_free,
    )


@router.post("/{hold_id}/confirm", response_model=HoldActionResponse)
async def confirm_hold(
    hold_id: str,
    body: HoldActionRequest | None = Body(default=None),
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> HoldActionResponse:
    """Confirm arrival and convert 10-minute soft-hold into an active parking session."""
    return await execute_hold_transition(
        hold_id=hold_id,
        action="confirm",
        session_id=body.session_id if body else None,
        session=session,
        redis=redis,
    )


@router.post("/{hold_id}/release", response_model=HoldActionResponse)
async def release_hold(
    hold_id: str,
    body: HoldActionRequest | None = Body(default=None),
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> HoldActionResponse:
    """Release an active hold or parked vehicle back to corridor capacity immediately."""
    return await execute_hold_transition(
        hold_id=hold_id,
        action="release",
        session_id=body.session_id if body else None,
        session=session,
        redis=redis,
    )
