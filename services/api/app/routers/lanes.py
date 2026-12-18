"""Health, corridor lanes GeoJSON/occupancy state, NMC blockage overrides, crowd signals, and events."""

from __future__ import annotations

import time
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_ist_date_and_parity, get_settings
from app.db import get_db
from app.models import LaneEvent, ParkingLane
from app.redis_client import LaneRedisSnapshot, ParkingRedisClient, get_redis_client
from app.routers.ws import ws_manager
from app.schemas import (
    BlockToggleRequest,
    BlockToggleResponse,
    CrowdSignalRequest,
    CrowdSignalResponse,
    HealthResponse,
    LaneEventOut,
    LaneEventsResponse,
    LaneOut,
    LanesResponse,
)
from app.services.occupancy_engine import compute_capped_capacity
from app.services.parking_orchestrator import (
    invalidate_catalog_cache,
    load_lane_rows,
    to_lane_out_and_candidate,
)

router = APIRouter(prefix="/api/v1", tags=["lanes"])

VALID_CORRIDORS = {"sitabuldi", "dharampeth", "sadar", "other", "all"}
VALID_VEHICLES = {"2W", "4W"}
CROWD_SIGNAL_TRUST_WEIGHT = 0.65


@router.get("/health", response_model=HealthResponse)
async def health_check(
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> HealthResponse:
    """Return service, PostGIS DB, Upstash Redis, IST parity, and active verified lane count."""
    _, parity = get_ist_date_and_parity()
    db_status = "connected"
    redis_status = "connected"
    active_lanes = 0

    try:
        active_lanes = int(
            (
                await session.execute(
                    select(func.count())
                    .select_from(ParkingLane)
                    .where(
                        ParkingLane.is_blocked.is_(False),
                        ParkingLane.verification_status.notin_(("unverified", "exclusion")),
                    )
                )
            ).scalar_one()
        )
    except Exception:
        db_status = "unreachable"

    try:
        if not await redis.ping():
            redis_status = "degraded"
    except Exception:
        redis_status = "unreachable"

    overall = "ok" if db_status == "connected" and redis_status == "connected" else "degraded"
    return HealthResponse(
        status=overall,
        db=db_status,
        redis=redis_status,
        ist_parity=parity,
        active_lanes=active_lanes,
    )


@router.get("/lanes", response_model=LanesResponse)
async def get_lanes(
    corridor: str = Query(default="all"),
    vehicle_type: str | None = Query(default=None),
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> LanesResponse:
    """Return corridor lanes with live Redis soft-holds, decay occupancy, and PostGIS geometry."""
    corridor_clean = corridor.strip().lower()
    if corridor_clean not in VALID_CORRIDORS:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid corridor '{corridor}'. Expected sitabuldi, dharampeth, sadar, other, or all.",
        )

    veh_clean: str | None = None
    if vehicle_type is not None and vehicle_type.strip() != "":
        veh_clean = vehicle_type.strip().upper()
        if veh_clean not in VALID_VEHICLES:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid vehicle_type '{vehicle_type}'. Expected 2W or 4W.",
            )

    try:
        rows = await load_lane_rows(session, corridor=corridor_clean)
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail="Database unavailable while loading Nagpur side-lane geometries.",
        ) from exc

    settings = get_settings()
    try:
        snapshots = await redis.get_lanes_snapshot([r.lane_id for r in rows])
    except Exception:
        snapshots = {}

    lanes_out: list[LaneOut] = []
    for row in rows:
        snap = snapshots.get(row.lane_id) or LaneRedisSnapshot(0, 0, None)
        lane_out, _ = to_lane_out_and_candidate(row, snap, settings.DECAY_TAU_SEC)
        if lane_out.verification_status in ("unverified", "exclusion"):
            lane_out.effective_free = 0
        if veh_clean is not None and veh_clean not in lane_out.allowed_vehicles:
            continue
        lanes_out.append(lane_out)

    ist_date, parity = get_ist_date_and_parity()
    return LanesResponse(
        corridor=corridor_clean,  # type: ignore[arg-type]
        ist_date=ist_date,
        parity_rule=parity,
        generated_at=datetime.now(timezone.utc).isoformat(),
        lanes=lanes_out,
    )


async def _handle_block_toggle(
    lane_id: str,
    body: BlockToggleRequest,
    session: AsyncSession,
    redis: ParkingRedisClient,
) -> BlockToggleResponse:
    lane = await session.get(ParkingLane, lane_id)
    if lane is None:
        raise HTTPException(status_code=404, detail=f"Unknown lane_id '{lane_id}'.")

    lane.is_blocked = body.is_blocked
    now_utc = datetime.now(timezone.utc)
    lane.updated_at = now_utc

    session.add(
        LaneEvent(
            lane_id=lane_id,
            event_type="BLOCK_TOGGLE",
            delta=0,
            source_id="nmc_console",
            event_metadata={"is_blocked": body.is_blocked},
        )
    )
    await session.commit()
    invalidate_catalog_cache()

    effective_free = 0
    active_holds = 0
    signal_source = "BASELINE"
    if not body.is_blocked:
        rows = await load_lane_rows(session, lane_id=lane_id)
        if rows:
            try:
                snaps = await redis.get_lanes_snapshot([lane_id])
                snap = snaps.get(lane_id) or LaneRedisSnapshot(0, 0, None)
            except Exception:
                snap = LaneRedisSnapshot(0, 0, None)
            lane_out, _ = to_lane_out_and_candidate(
                rows[0], snap, get_settings().DECAY_TAU_SEC
            )
            effective_free = lane_out.effective_free
            active_holds = lane_out.active_soft_holds
            signal_source = lane_out.signal_source

    await ws_manager.broadcast_corridor(
        {
            "type": "BLOCK_TOGGLE",
            "lane_id": lane_id,
            "corridor": lane.corridor,
            "effective_free": effective_free,
            "active_soft_holds": active_holds,
            "is_blocked": body.is_blocked,
            "signal_source": signal_source,
            "last_signal_age_sec": 0,
            "source": "nmc_console",
            "detail": (
                f"NMC override: {lane.name} marked BLOCKED"
                if body.is_blocked
                else f"NMC override: {lane.name} reopened"
            ),
            "timestamp": now_utc.isoformat(),
        }
    )

    return BlockToggleResponse(lane_id=lane_id, is_blocked=body.is_blocked)


@router.post("/lanes/{lane_id}/block", response_model=BlockToggleResponse)
async def block_lane(
    lane_id: str,
    body: BlockToggleRequest,
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> BlockToggleResponse:
    """Toggle temporary blockage override on a side lane from the NMC console."""
    return await _handle_block_toggle(lane_id, body, session, redis)


@router.post("/lanes/{lane_id}/toggle-block", response_model=BlockToggleResponse)
async def toggle_block_lane_alias(
    lane_id: str,
    body: BlockToggleRequest,
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> BlockToggleResponse:
    """Compatibility alias for block toggle."""
    return await _handle_block_toggle(lane_id, body, session, redis)


@router.post("/lanes/{lane_id}/crowd-signal", response_model=CrowdSignalResponse)
async def submit_crowd_signal(
    lane_id: str,
    body: CrowdSignalRequest,
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> CrowdSignalResponse:
    """Ingest 1-tap driver crowd freshness signal (STILL_OPEN or JUST_FILLED)."""
    lane = await session.get(ParkingLane, lane_id)
    if lane is None:
        raise HTTPException(status_code=404, detail=f"Unknown lane_id '{lane_id}'.")
    if lane.verification_status in ("unverified", "exclusion") or lane.total_capacity <= 0:
        raise HTTPException(
            status_code=409,
            detail=f"Crowd signals cannot be applied to excluded/unverified lane '{lane_id}'.",
        )
    if lane.is_blocked:
        raise HTTPException(
            status_code=409,
            detail=f"Crowd signals cannot be applied while lane '{lane_id}' is blocked by NMC.",
        )

    snaps = await redis.get_lanes_snapshot([lane_id])
    snap = snaps.get(lane_id) or LaneRedisSnapshot(0, 0, None)
    capped_cap = compute_capped_capacity(
        int(lane.total_capacity), float(lane.residential_cap_ratio)
    )
    max_possible_free = max(0, capped_cap - snap.active_parks - snap.active_holds)

    if body.signal == "STILL_OPEN":
        desired_free = min(max_possible_free, max(3, round(capped_cap * 0.45)))
        reported_ambient_occ = max(
            0, capped_cap - desired_free - snap.active_parks - snap.active_holds
        )
    else:
        reported_ambient_occ = max(0, capped_cap - snap.active_parks - snap.active_holds)

    now_epoch = time.time()
    now_utc = datetime.now(timezone.utc)

    await redis.set_pulse(
        lane_id=lane_id,
        reported_occupied=reported_ambient_occ,
        trust_weight=CROWD_SIGNAL_TRUST_WEIGHT,
        updated_at_epoch=now_epoch,
        signal_type=body.signal,
        steward_id=body.session_id,
        clamped=False,
    )

    lane.updated_at = now_utc
    session.add(
        LaneEvent(
            lane_id=lane_id,
            event_type="CROWD_SIGNAL",
            delta=0,
            source_id=body.session_id,
            event_metadata={
                "signal": body.signal,
                "trust_weight": CROWD_SIGNAL_TRUST_WEIGHT,
            },
        )
    )
    await session.commit()
    invalidate_catalog_cache()

    refreshed_snaps = await redis.get_lanes_snapshot([lane_id])
    refreshed_snap = refreshed_snaps.get(lane_id) or snap
    rows = await load_lane_rows(session, lane_id=lane_id)
    updated_out, _ = to_lane_out_and_candidate(
        rows[0], refreshed_snap, get_settings().DECAY_TAU_SEC
    )

    await ws_manager.broadcast_corridor(
        {
            "type": "CROWD_SIGNAL",
            "lane_id": lane_id,
            "corridor": lane.corridor,
            "effective_free": updated_out.effective_free,
            "active_soft_holds": updated_out.active_soft_holds,
            "is_blocked": updated_out.is_blocked,
            "confidence": updated_out.confidence,
            "signal_source": updated_out.signal_source,
            "last_signal_age_sec": updated_out.last_signal_age_sec,
            "source": body.session_id,
            "detail": f"Driver crowd report on {lane.name}: {body.signal}",
            "timestamp": now_utc.isoformat(),
        }
    )

    return CrowdSignalResponse(
        accepted=True,
        lane_id=lane_id,
        signal=body.signal,
        trust_weight_applied=CROWD_SIGNAL_TRUST_WEIGHT,
        effective_free=updated_out.effective_free,
        signal_source=updated_out.signal_source,
        last_signal_age_sec=updated_out.last_signal_age_sec,
        updated_at=now_utc.isoformat(),
    )


@router.get("/events", response_model=LaneEventsResponse)
async def list_recent_events(
    limit: int = Query(default=30, ge=1, le=200),
    corridor: str | None = Query(default=None),
    session: AsyncSession = Depends(get_db),
) -> LaneEventsResponse:
    """Return recent PostgreSQL audit events for the NMC telemetry stream."""
    stmt = (
        select(LaneEvent)
        .join(ParkingLane, ParkingLane.lane_id == LaneEvent.lane_id)
        .order_by(LaneEvent.created_at.desc(), LaneEvent.event_id.desc())
        .limit(limit)
    )
    if corridor and corridor.lower() != "all":
        stmt = stmt.where(ParkingLane.corridor == corridor.lower())

    rows = (await session.execute(stmt)).scalars().all()
    return LaneEventsResponse(
        events=[
            LaneEventOut(
                event_id=int(ev.event_id),
                lane_id=ev.lane_id,
                event_type=ev.event_type,
                delta=int(ev.delta),
                source_id=ev.source_id,
                metadata=ev.event_metadata or {},
                created_at=ev.created_at.isoformat(),
            )
            for ev in rows
        ]
    )
