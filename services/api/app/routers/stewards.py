"""Side-lane steward registry and HMAC-verified occupancy pulse ingestion."""

from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Header, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import get_db
from app.models import LaneEvent, ParkingLane, Steward
from app.redis_client import LaneRedisSnapshot, ParkingRedisClient, get_redis_client
from app.routers.ws import ws_manager
from app.schemas import (
    StewardOut,
    StewardPulseRequest,
    StewardPulseResponse,
    StewardsListResponse,
)
from app.services.parking_orchestrator import (
    invalidate_catalog_cache,
    load_lane_rows,
    to_lane_out_and_candidate,
)
from app.services.trust_scorer import (
    evaluate_steward_pulse,
    sign_steward_token,
    verify_steward_token,
)

router = APIRouter(prefix="/api/v1/stewards", tags=["stewards"])


@router.get("", response_model=StewardsListResponse)
async def list_stewards(
    session: AsyncSession = Depends(get_db),
) -> StewardsListResponse:
    """Return registered side-lane stewards with server-signed HMAC tokens."""
    settings = get_settings()
    rows = (
        await session.execute(select(Steward).order_by(Steward.steward_id))
    ).scalars().all()
    return StewardsListResponse(
        stewards=[
            StewardOut(
                steward_id=s.steward_id,
                display_name=s.display_name,
                assigned_lane_id=s.assigned_lane_id,
                trust_score=float(s.trust_score),
                steward_token=sign_steward_token(
                    s.steward_id, settings.STEWARD_HMAC_SECRET
                ),
            )
            for s in rows
        ]
    )


@router.post("/pulse", response_model=StewardPulseResponse)
async def submit_steward_pulse(
    body: StewardPulseRequest,
    x_steward_token: str | None = Header(default=None),
    x_steward_key: str | None = Header(default=None),
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> StewardPulseResponse:
    """Verify HMAC token, enforce 30s rate limit, apply anti-spoof clamp, and broadcast."""
    settings = get_settings()
    provided_token = x_steward_token or x_steward_key

    if not verify_steward_token(body.steward_id, provided_token, settings.STEWARD_HMAC_SECRET):
        raise HTTPException(
            status_code=401,
            detail="Missing or invalid steward HMAC token (x-steward-token).",
        )

    steward = await session.get(Steward, body.steward_id)
    if steward is None:
        raise HTTPException(
            status_code=401,
            detail=f"Unknown steward_id '{body.steward_id}'.",
        )

    lane = await session.get(ParkingLane, body.lane_id)
    if lane is None:
        raise HTTPException(
            status_code=404,
            detail=f"Unknown lane_id '{body.lane_id}'.",
        )
    if lane.verification_status in ("unverified", "exclusion") or lane.total_capacity <= 0:
        raise HTTPException(
            status_code=409,
            detail=f"Lane '{body.lane_id}' is excluded from parking pulses.",
        )

    allowed, retry_after = await redis.check_and_set_steward_rate_limit(
        body.steward_id, cooldown_sec=settings.STEWARD_RATE_LIMIT_SEC
    )
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Steward rate limit active. Retry after {retry_after} seconds.",
            headers={"Retry-After": str(retry_after)},
        )

    # Load current live Redis snapshot + recent driver check-in/release counts
    snaps = await redis.get_lanes_snapshot([body.lane_id])
    snap = snaps.get(body.lane_id) or LaneRedisSnapshot(0, 0, None)

    rows = await load_lane_rows(session, corridor=lane.corridor)
    lane_row = next(r for r in rows if r.lane_id == body.lane_id)
    current_out, _ = to_lane_out_and_candidate(
        lane_row, snap, settings.DECAY_TAU_SEC
    )

    cutoff = datetime.now(timezone.utc) - timedelta(minutes=15)
    recent_checkins = int(
        (
            await session.execute(
                select(func.count())
                .select_from(LaneEvent)
                .where(
                    LaneEvent.lane_id == body.lane_id,
                    LaneEvent.event_type == "CHECK_IN",
                    LaneEvent.created_at >= cutoff,
                )
            )
        ).scalar_one()
    )
    recent_releases = int(
        (
            await session.execute(
                select(func.count())
                .select_from(LaneEvent)
                .where(
                    LaneEvent.lane_id == body.lane_id,
                    LaneEvent.event_type == "RELEASE",
                    LaneEvent.created_at >= cutoff,
                )
            )
        ).scalar_one()
    )

    evaluation = evaluate_steward_pulse(
        signal_type=body.signal_type,
        reported_free_count=body.reported_free_count,
        base_trust_score=float(steward.trust_score),
        total_capacity=int(lane.total_capacity),
        residential_cap_ratio=float(lane.residential_cap_ratio),
        active_parks=snap.active_parks,
        active_soft_holds=snap.active_holds,
        recent_checkins=recent_checkins,
        recent_releases=recent_releases,
        current_effective_free=current_out.effective_free,
    )

    now_epoch = time.time()
    now_utc = datetime.now(timezone.utc)

    await redis.set_pulse(
        lane_id=body.lane_id,
        reported_occupied=evaluation.reported_ambient_occupied,
        trust_weight=evaluation.trust_weight_applied,
        updated_at_epoch=now_epoch,
        signal_type=body.signal_type,
        steward_id=body.steward_id,
        clamped=evaluation.clamped,
    )

    # Update lane blockage only when steward reports un-clamped BLOCKED_INCIDENT,
    # or clears a previous steward blockage via SPOTS_OPEN.
    if evaluation.effective_is_blocked:
        lane.is_blocked = True
    elif body.signal_type == "SPOTS_OPEN" and lane.is_blocked:
        last_block = (
            await session.execute(
                select(LaneEvent)
                .where(
                    LaneEvent.lane_id == body.lane_id,
                    LaneEvent.event_type.in_(("BLOCK_TOGGLE", "STEWARD_PULSE")),
                )
                .order_by(LaneEvent.created_at.desc(), LaneEvent.event_id.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if last_block is None or last_block.source_id != "nmc_console":
            lane.is_blocked = False

    lane.updated_at = now_utc

    session.add(
        LaneEvent(
            lane_id=body.lane_id,
            event_type="STEWARD_PULSE",
            delta=0,
            source_id=body.steward_id,
            event_metadata={
                "signal_type": body.signal_type,
                "reported_free_count": body.reported_free_count,
                "adjusted_free_count": evaluation.adjusted_free_count,
                "trust_weight_applied": evaluation.trust_weight_applied,
                "clamped": evaluation.clamped,
                "raw_transcript": body.raw_transcript,
            },
        )
    )
    await session.commit()
    invalidate_catalog_cache()

    # Recompute exact live effective_free using updated Redis pulse
    refreshed_snaps = await redis.get_lanes_snapshot([body.lane_id])
    refreshed_snap = refreshed_snaps.get(body.lane_id) or snap
    refreshed_rows = await load_lane_rows(session, corridor=lane.corridor)
    refreshed_row = next(r for r in refreshed_rows if r.lane_id == body.lane_id)
    updated_out, _ = to_lane_out_and_candidate(
        refreshed_row, refreshed_snap, settings.DECAY_TAU_SEC
    )

    event_kind = "ANTI_SPOOF_FLAG" if evaluation.clamped else "STEWARD_PULSE"
    await ws_manager.broadcast_corridor(
        {
            "type": event_kind,
            "lane_id": body.lane_id,
            "corridor": lane.corridor,
            "effective_free": updated_out.effective_free,
            "active_soft_holds": updated_out.active_soft_holds,
            "is_blocked": updated_out.is_blocked,
            "confidence": updated_out.confidence,
            "signal_source": updated_out.signal_source,
            "last_signal_age_sec": updated_out.last_signal_age_sec,
            "steward_id": body.steward_id,
            "clamped": evaluation.clamped,
            "trust_weight_applied": evaluation.trust_weight_applied,
            "source": body.steward_id,
            "detail": (
                f"Anti-spoof clamp on {body.steward_id}: {evaluation.reason}"
                if evaluation.clamped
                else f"Steward {body.steward_id} reported {body.signal_type} ({updated_out.effective_free} free)"
            ),
            "timestamp": now_utc.isoformat(),
        }
    )

    return StewardPulseResponse(
        accepted=True,
        trust_weight_applied=evaluation.trust_weight_applied,
        clamped=evaluation.clamped,
        new_effective_free=updated_out.effective_free,
        updated_at=now_utc.isoformat(),
        message=evaluation.reason,
    )
