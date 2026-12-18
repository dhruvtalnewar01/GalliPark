"""Shared orchestration service connecting PostGIS, Policy Gate, Redis Lua, and WebSockets."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.config import get_ist_date_and_parity, get_settings
from app.db import get_session_factory
from app.models import LandmarkAlias, LaneEvent, ParkingLane, Steward
from app.redis_client import LaneRedisSnapshot, ParkingRedisClient
from app.routers.ws import ws_manager
from app.schemas import (
    AssignedLaneDetail,
    DirectHoldRequest,
    EntryPoint,
    FindParkingAssignedResponse,
    FindParkingFullResponse,
    FindParkingRequest,
    FindParkingResponse,
    LaneGeometry,
    LaneOut,
    ParityRule,
)
from app.services.landmark_resolver import AliasEntry, load_default_aliases, resolve_landmark
from app.services.occupancy_engine import compute_occupancy_snapshot
from app.services.policy_gate import (
    PolicyLaneCandidate,
    evaluate_lane_policy,
    select_ranked_candidates,
)

_logger = logging.getLogger(__name__)

_ALIAS_CACHE_TTL_SEC = 300.0
_LANE_CACHE_TTL_SEC = 30.0
_ALIAS_CACHE: dict[int, tuple[float, list[AliasEntry]]] = {}
_LANE_ROWS_CACHE: dict[int, tuple[float, list[LoadedLaneRow]]] = {}
_BG_AUDIT_TASKS: set[asyncio.Task[Any]] = set()
_BG_AUDIT_ENABLED = False


def set_background_audit_enabled(enabled: bool) -> None:
    """Enable async audit offloading only inside an active FastAPI server lifespan."""
    global _BG_AUDIT_ENABLED
    _BG_AUDIT_ENABLED = enabled


def invalidate_catalog_cache() -> None:
    """Clear in-memory lane and alias caches immediately after DB mutations."""
    _ALIAS_CACHE.clear()
    _LANE_ROWS_CACHE.clear()


async def flush_audit_tasks() -> None:
    """Wait for any pending background LaneEvent audit writes to complete cleanly."""
    if not _BG_AUDIT_TASKS:
        return
    pending = list(_BG_AUDIT_TASKS)
    await asyncio.gather(*pending, return_exceptions=True)


def _engine_cache_key(session: AsyncSession) -> int | None:
    """Return process cache key only when backed by a real SQLAlchemy Engine."""
    try:
        bind = getattr(session, "bind", None) or session.get_bind()
    except Exception:
        return None
    if isinstance(bind, (AsyncEngine, Engine)):
        return id(bind)
    return None


async def _persist_soft_hold_event_bg(
    *,
    lane_id: str,
    session_id: str,
    event_metadata: dict[str, Any],
) -> None:
    """Persist SOFT_HOLD audit event out-of-band so voice lookups stay <150ms."""
    try:
        factory = get_session_factory()
        async with factory() as audit_sess:
            audit_sess.add(
                LaneEvent(
                    lane_id=lane_id,
                    event_type="SOFT_HOLD",
                    delta=-1,
                    source_id=session_id,
                    event_metadata=event_metadata,
                )
            )
            await audit_sess.commit()
    except Exception as exc:
        _logger.warning("Background SOFT_HOLD audit persist failed for %s: %s", lane_id, exc)


OVERFLOW_LOTS: dict[str, str] = {
    "sitabuldi": "Sitabuldi Multi-Level Parking (Netaji Market)",
    "dharampeth": "Dharampeth Ram Nagar Municipal Parking Lot",
    "sadar": "Sadar Mangalwari Municipal Parking Complex",
    "other": "Sitabuldi Multi-Level Parking (Netaji Market)",
}


@dataclass(frozen=True)
class LoadedLaneRow:
    lane_id: str
    name: str
    corridor: Literal["sitabuldi", "dharampeth", "sadar", "other"]
    landmark_anchor: str
    coordinates: list[list[float]]
    entry_lat: float
    entry_lng: float
    road_width_m: float
    allowed_2w: bool
    allowed_4w: bool
    total_capacity: int
    residential_cap_ratio: float
    parity_mode: Literal["BOTH", "P1_ODD_ONLY", "P2_EVEN_ONLY"]
    verification_status: Literal["nmc_notified", "field_audited", "unverified", "exclusion"]
    rule_citation: str
    is_blocked: bool
    prior_peak_occupancy: float
    updated_at_epoch: float
    steward_id: str | None
    steward_name: str | None
    steward_trust_score: float | None


async def load_lane_rows(
    session: AsyncSession, corridor: str = "all", lane_id: str | None = None
) -> list[LoadedLaneRow]:
    """Load parking lanes + geometry + steward metadata, served from warm catalog cache."""
    eng_key = _engine_cache_key(session)
    now_mono = time.monotonic()

    if eng_key is not None:
        cached = _LANE_ROWS_CACHE.get(eng_key)
        if cached is not None and (now_mono - cached[0]) < _LANE_CACHE_TTL_SEC:
            rows_all = cached[1]
            if lane_id is not None:
                return [r for r in rows_all if r.lane_id == lane_id]
            if corridor != "all":
                return [r for r in rows_all if r.corridor == corridor]
            return list(rows_all)

    stmt = (
        select(
            ParkingLane.lane_id,
            ParkingLane.name,
            ParkingLane.corridor,
            ParkingLane.landmark_anchor,
            func.ST_AsGeoJSON(ParkingLane.geom).label("geom_json"),
            func.ST_Y(ParkingLane.entry_point).label("entry_lat"),
            func.ST_X(ParkingLane.entry_point).label("entry_lng"),
            ParkingLane.road_width_m,
            ParkingLane.allowed_2w,
            ParkingLane.allowed_4w,
            ParkingLane.total_capacity,
            ParkingLane.residential_cap_ratio,
            ParkingLane.parity_mode,
            ParkingLane.verification_status,
            ParkingLane.rule_citation,
            ParkingLane.is_blocked,
            ParkingLane.prior_peak_occupancy,
            ParkingLane.updated_at,
            Steward.steward_id,
            Steward.display_name,
            Steward.trust_score,
        )
        .outerjoin(Steward, Steward.assigned_lane_id == ParkingLane.lane_id)
        .order_by(ParkingLane.corridor, ParkingLane.lane_id)
    )
    if eng_key is None:
        if lane_id is not None:
            stmt = stmt.where(ParkingLane.lane_id == lane_id)
        elif corridor != "all":
            stmt = stmt.where(ParkingLane.corridor == corridor)

    rows = (await session.execute(stmt)).all()
    out: list[LoadedLaneRow] = []
    for row in rows:
        geom_dict = json.loads(row.geom_json)
        out.append(
            LoadedLaneRow(
                lane_id=row.lane_id,
                name=row.name,
                corridor=row.corridor,
                landmark_anchor=row.landmark_anchor,
                coordinates=geom_dict.get("coordinates", []),
                entry_lat=float(row.entry_lat),
                entry_lng=float(row.entry_lng),
                road_width_m=float(row.road_width_m),
                allowed_2w=bool(row.allowed_2w),
                allowed_4w=bool(row.allowed_4w),
                total_capacity=int(row.total_capacity),
                residential_cap_ratio=float(row.residential_cap_ratio),
                parity_mode=row.parity_mode,
                verification_status=row.verification_status,
                rule_citation=row.rule_citation,
                is_blocked=bool(row.is_blocked),
                prior_peak_occupancy=float(row.prior_peak_occupancy),
                updated_at_epoch=row.updated_at.timestamp() if row.updated_at else time.time(),
                steward_id=row.steward_id,
                steward_name=row.display_name,
                steward_trust_score=(
                    float(row.trust_score) if row.trust_score is not None else None
                ),
            )
        )

    if eng_key is not None and out:
        _LANE_ROWS_CACHE[eng_key] = (time.monotonic(), out)
        if lane_id is not None:
            return [r for r in out if r.lane_id == lane_id]
        if corridor != "all":
            return [r for r in out if r.corridor == corridor]

    return out


async def load_aliases_from_db(session: AsyncSession) -> list[AliasEntry]:
    """Load landmark aliases from warm cache / PostGIS table, falling back to seed JSON."""
    eng_key = _engine_cache_key(session)
    now_mono = time.monotonic()
    if eng_key is not None:
        cached = _ALIAS_CACHE.get(eng_key)
        if cached is not None and (now_mono - cached[0]) < _ALIAS_CACHE_TTL_SEC:
            return list(cached[1])

    stmt = select(
        LandmarkAlias.canonical_name,
        LandmarkAlias.alias_text,
        LandmarkAlias.corridor,
        func.ST_Y(LandmarkAlias.location).label("lat"),
        func.ST_X(LandmarkAlias.location).label("lng"),
    )
    rows = (await session.execute(stmt)).all()
    if not rows:
        entries = list(load_default_aliases())
    else:
        entries = [
            AliasEntry(
                canonical_name=r.canonical_name,
                alias_text=r.alias_text,
                corridor=r.corridor,
                lat=float(r.lat),
                lng=float(r.lng),
            )
            for r in rows
        ]
    if eng_key is not None and entries:
        _ALIAS_CACHE[eng_key] = (time.monotonic(), entries)
    return list(entries)


async def warm_catalog_cache() -> None:
    """Preload DB pool, landmark aliases, and lane catalog on FastAPI startup."""
    factory = get_session_factory()
    async with factory() as session:
        await load_aliases_from_db(session)
        await load_lane_rows(session, corridor="all")


def to_lane_out_and_candidate(
    row: LoadedLaneRow, snap: LaneRedisSnapshot, tau_sec: float
) -> tuple[LaneOut, PolicyLaneCandidate]:
    """Combine DB row and Redis snapshot into API LaneOut and PolicyLaneCandidate."""
    occ = compute_occupancy_snapshot(
        total_capacity=row.total_capacity,
        residential_cap_ratio=row.residential_cap_ratio,
        prior_peak_occupancy=row.prior_peak_occupancy,
        is_blocked=row.is_blocked,
        verification_status=row.verification_status,
        active_soft_holds=snap.active_holds,
        active_parks=snap.active_parks,
        pulse=snap.pulse,
        lane_updated_epoch=row.updated_at_epoch,
        tau_sec=tau_sec,
    )
    allowed_vehicles: list[Literal["2W", "4W"]] = []
    if row.allowed_2w:
        allowed_vehicles.append("2W")
    if row.allowed_4w:
        allowed_vehicles.append("4W")

    lane_out = LaneOut(
        lane_id=row.lane_id,
        name=row.name,
        corridor=row.corridor,
        landmark_anchor=row.landmark_anchor,
        verification_status=row.verification_status,
        rule_citation=row.rule_citation,
        allowed_vehicles=allowed_vehicles,
        road_width_m=round(row.road_width_m, 2),
        total_capacity=row.total_capacity,
        residential_cap_ratio=round(row.residential_cap_ratio, 2),
        effective_free=occ.effective_free,
        active_soft_holds=occ.active_soft_holds,
        confidence=occ.confidence,
        signal_source=occ.signal_source,
        last_signal_age_sec=occ.last_signal_age_sec,
        is_blocked=row.is_blocked,
        parity_mode=row.parity_mode,
        steward_id=row.steward_id,
        steward_name=row.steward_name,
        steward_trust_score=row.steward_trust_score,
        geometry=LaneGeometry(type="LineString", coordinates=row.coordinates),
        entry_point=EntryPoint(lat=row.entry_lat, lng=row.entry_lng),
    )
    candidate = PolicyLaneCandidate(
        lane_id=row.lane_id,
        name=row.name,
        corridor=row.corridor,
        landmark_anchor=row.landmark_anchor,
        coordinates=row.coordinates,
        entry_lat=row.entry_lat,
        entry_lng=row.entry_lng,
        road_width_m=row.road_width_m,
        allowed_2w=row.allowed_2w,
        allowed_4w=row.allowed_4w,
        total_capacity=row.total_capacity,
        residential_cap_ratio=row.residential_cap_ratio,
        parity_mode=row.parity_mode,
        verification_status=row.verification_status,
        rule_citation=row.rule_citation,
        is_blocked=row.is_blocked,
        prior_peak_occupancy=row.prior_peak_occupancy,
        occupancy=occ,
    )
    return lane_out, candidate


def _anchor_without_leading_prep(anchor: str) -> str:
    return anchor.strip().rstrip(".")


def build_assigned_reply(
    *,
    language: str,
    resolved_landmark: str,
    lane_name: str,
    landmark_anchor: str,
    walk_distance_m: int,
    vehicle_type: str,
) -> str:
    """Concise (<25 words) spoken voice response without duplicate prepositions."""
    clean_anchor = _anchor_without_leading_prep(landmark_anchor)
    veh_label = "two-wheeler" if vehicle_type == "2W" else "car"

    if language == "mr":
        return (
            f"{resolved_landmark} pasun {walk_distance_m}m var, {clean_anchor}, "
            f"{lane_name} madhe {veh_label} sathi legal jaga 10 minute hold keli aahe."
        )
    if language == "hi":
        return (
            f"{resolved_landmark} se {walk_distance_m}m par, {clean_anchor}, "
            f"{lane_name} mein {veh_label} ke liye legal spot 10 minute hold kiya hai."
        )
    return (
        f"{walk_distance_m}m inside ({clean_anchor}), {lane_name} has a "
        f"tow-safe {veh_label} spot held for 10 minutes."
    )


def build_full_reply(*, language: str, overflow_lot: str, outside_corridor: bool) -> str:
    """Concise spoken guidance when corridor is full or query is outside covered zones."""
    if outside_corridor:
        if language == "mr":
            return (
                "GaliPark sadhya Sitabuldi, Dharampeth ani Sadar madhech seva dete. "
                "Krupaya ya teen pakki ek thikan sanga."
            )
        if language == "hi":
            return (
                "GaliPark abhi sirf Sitabuldi, Dharampeth aur Sadar mein uplabdh hai. "
                "Kripaya in teenon mein se ek jagah batayein."
            )
        return (
            "GaliPark currently covers Sitabuldi, Dharampeth, and Sadar in Nagpur. "
            "Please name a landmark in one of these three corridors."
        )

    if language == "mr":
        return (
            f"Javalchya legal side lanes full aahet. Krupaya {overflow_lot} yethe park kara."
        )
    if language == "hi":
        return f"Paas ki legal side lanes full hain. Kripaya {overflow_lot} mein park karein."
    return (
        f"Nearby verified side lanes are at capacity. Please head to {overflow_lot}."
    )


async def _reserve_and_build_assignment(
    *,
    session: AsyncSession,
    redis: ParkingRedisClient,
    lane: PolicyLaneCandidate,
    walk_distance_m: int,
    resolved_landmark: str,
    origin_lat: float | None,
    origin_lng: float | None,
    session_id: str,
    vehicle_type: Literal["2W", "4W"],
    duration_mins: int,
    language: str,
    ist_parity: ParityRule,
) -> FindParkingAssignedResponse | None:
    """Attempt atomic Redis Lua soft-hold on one lane and broadcast Trust Card."""
    settings = get_settings()
    hold_id = f"hold_{uuid4().hex[:8]}"
    reserve = await redis.reserve_hold(
        lane_id=lane.lane_id,
        hold_id=hold_id,
        session_id=session_id,
        capped_capacity=lane.occupancy.capped_capacity,
        ambient_occupied=lane.occupancy.decayed_ambient_occupied,
        ttl_sec=settings.HOLD_TTL_SEC,
        duration_mins=duration_mins,
    )
    if not reserve.acquired:
        return None

    now_utc = datetime.now(timezone.utc)
    expires_at = (now_utc + timedelta(seconds=settings.HOLD_TTL_SEC)).isoformat()
    audit_metadata = {
        "hold_id": hold_id,
        "vehicle_type": vehicle_type,
        "resolved_landmark": resolved_landmark,
        "walk_distance_m": walk_distance_m,
    }

    if _BG_AUDIT_ENABLED and _engine_cache_key(session) is not None:
        task = asyncio.create_task(
            _persist_soft_hold_event_bg(
                lane_id=lane.lane_id,
                session_id=session_id,
                event_metadata=audit_metadata,
            )
        )
        _BG_AUDIT_TASKS.add(task)
        task.add_done_callback(_BG_AUDIT_TASKS.discard)
    else:
        session.add(
            LaneEvent(
                lane_id=lane.lane_id,
                event_type="SOFT_HOLD",
                delta=-1,
                source_id=session_id,
                event_metadata=audit_metadata,
            )
        )
        await session.commit()

    maps_link = (
        f"https://www.google.com/maps/dir/?api=1"
        f"&destination={lane.entry_lat},{lane.entry_lng}&travelmode=driving"
    )
    walk_minutes = max(1, round(walk_distance_m / 75.0))
    spoken = build_assigned_reply(
        language=language,
        resolved_landmark=resolved_landmark,
        lane_name=lane.name,
        landmark_anchor=lane.landmark_anchor,
        walk_distance_m=walk_distance_m,
        vehicle_type=vehicle_type,
    )
    origin_anchor = (
        EntryPoint(lat=origin_lat, lng=origin_lng)
        if origin_lat is not None and origin_lng is not None
        else None
    )

    assigned_resp = FindParkingAssignedResponse(
        status="ASSIGNED",
        hold_id=hold_id,
        hold_expires_at=expires_at,
        resolved_landmark=resolved_landmark,
        assigned_lane=AssignedLaneDetail(
            lane_id=lane.lane_id,
            name=lane.name,
            landmark_anchor=lane.landmark_anchor,
            walk_distance_m=walk_distance_m,
            walk_minutes=walk_minutes,
            rule_citation=lane.rule_citation,
            parity_verified=ist_parity,
            effective_free_after_hold=reserve.effective_free_after_hold,
            confidence=lane.occupancy.confidence,
            signal_source=lane.occupancy.signal_source,
            maps_deep_link=maps_link,
            entry_point=EntryPoint(lat=lane.entry_lat, lng=lane.entry_lng),
            origin_anchor=origin_anchor,
            signal_age_sec=lane.occupancy.last_signal_age_sec,
        ),
        spoken_reply=spoken,
    )

    payload_dict = assigned_resp.model_dump()
    await ws_manager.broadcast_session(session_id, payload_dict)
    await ws_manager.broadcast_corridor(
        {
            "type": "SOFT_HOLD",
            "lane_id": lane.lane_id,
            "corridor": lane.corridor,
            "effective_free": reserve.effective_free_after_hold,
            "active_soft_holds": reserve.active_holds,
            "confidence": lane.occupancy.confidence,
            "signal_source": lane.occupancy.signal_source,
            "last_signal_age_sec": lane.occupancy.last_signal_age_sec,
            "source": session_id,
            "detail": f"Soft-hold {hold_id} ({vehicle_type}) reserved near {resolved_landmark}",
            "timestamp": now_utc.isoformat(),
        }
    )
    return assigned_resp


async def execute_find_parking(
    session: AsyncSession,
    redis: ParkingRedisClient,
    request: FindParkingRequest,
) -> FindParkingResponse:
    """Resolve landmark, enforce Policy Gate, acquire atomic Redis soft-hold, and broadcast."""
    settings = get_settings()
    aliases = await load_aliases_from_db(session)
    resolved = resolve_landmark(
        request.landmark_query,
        aliases=aliases,
        driver_lat=request.driver_lat,
        driver_lng=request.driver_lng,
    )

    if not resolved.matched or resolved.lat is None or resolved.lng is None or resolved.corridor is None:
        resp = FindParkingFullResponse(
            status="CORRIDOR_FULL",
            reason="OUTSIDE_SERVICE_CORRIDOR",
            nearest_overflow_lot=OVERFLOW_LOTS["sitabuldi"],
            spoken_reply=build_full_reply(
                language=request.language,
                overflow_lot=OVERFLOW_LOTS["sitabuldi"],
                outside_corridor=True,
            ),
            resolved_landmark=request.landmark_query,
        )
        await ws_manager.broadcast_session(request.session_id, resp.model_dump())
        return resp

    rows = await load_lane_rows(session, corridor=resolved.corridor)
    snapshots = await redis.get_lanes_snapshot([r.lane_id for r in rows])
    candidates: list[PolicyLaneCandidate] = []
    for row in rows:
        snap = snapshots.get(row.lane_id) or LaneRedisSnapshot(0, 0, None)
        _, cand = to_lane_out_and_candidate(row, snap, settings.DECAY_TAU_SEC)
        candidates.append(cand)

    _, ist_parity = get_ist_date_and_parity()
    ranked = select_ranked_candidates(
        candidates,
        corridor=resolved.corridor,
        vehicle_type=request.vehicle_type,
        ist_parity=ist_parity,
        target_lat=resolved.lat,
        target_lng=resolved.lng,
    )

    for item in ranked:
        assigned = await _reserve_and_build_assignment(
            session=session,
            redis=redis,
            lane=item.lane,
            walk_distance_m=item.walk_distance_m,
            resolved_landmark=resolved.canonical_name,
            origin_lat=resolved.lat,
            origin_lng=resolved.lng,
            session_id=request.session_id,
            vehicle_type=request.vehicle_type,
            duration_mins=request.duration_mins,
            language=request.language,
            ist_parity=ist_parity,
        )
        if assigned is not None:
            return assigned

    overflow_lot = OVERFLOW_LOTS.get(
        resolved.corridor, OVERFLOW_LOTS["sitabuldi"]
    )
    full_resp = FindParkingFullResponse(
        status="CORRIDOR_FULL",
        reason="ALL_LEGAL_LANES_AT_CAP",
        nearest_overflow_lot=overflow_lot,
        spoken_reply=build_full_reply(
            language=request.language,
            overflow_lot=overflow_lot,
            outside_corridor=False,
        ),
        resolved_landmark=resolved.canonical_name,
    )
    await ws_manager.broadcast_session(request.session_id, full_resp.model_dump())
    return full_resp


async def hold_direct_lane(
    session: AsyncSession,
    redis: ParkingRedisClient,
    request: DirectHoldRequest,
) -> FindParkingAssignedResponse:
    """Validate selected lane via NMC Policy Gate and reserve atomic 10m soft-hold."""
    rows = await load_lane_rows(session, lane_id=request.lane_id)
    if not rows:
        raise HTTPException(
            status_code=404, detail=f"Unknown parking lane '{request.lane_id}'."
        )
    row = rows[0]
    snaps = await redis.get_lanes_snapshot([row.lane_id])
    snap = snaps.get(row.lane_id) or LaneRedisSnapshot(0, 0, None)
    _, candidate = to_lane_out_and_candidate(
        row, snap, get_settings().DECAY_TAU_SEC
    )

    _, ist_parity = get_ist_date_and_parity()
    has_origin = request.origin_lat is not None and request.origin_lng is not None
    decision = evaluate_lane_policy(
        candidate,
        vehicle_type=request.vehicle_type,
        ist_parity=ist_parity,
        target_lat=request.origin_lat if has_origin else None,
        target_lng=request.origin_lng if has_origin else None,
        max_distance_m=50_000.0,
    )
    if not decision.allowed:
        raise HTTPException(
            status_code=409,
            detail=f"Policy Gate rejected direct hold on '{request.lane_id}': {decision.rejection_reason}",
        )

    walk_distance_m = decision.walk_distance_m if has_origin else 45
    assigned = await _reserve_and_build_assignment(
        session=session,
        redis=redis,
        lane=candidate,
        walk_distance_m=walk_distance_m,
        resolved_landmark=candidate.landmark_anchor,
        origin_lat=request.origin_lat if has_origin else candidate.entry_lat,
        origin_lng=request.origin_lng if has_origin else candidate.entry_lng,
        session_id=request.session_id,
        vehicle_type=request.vehicle_type,
        duration_mins=request.duration_mins,
        language=request.language,
        ist_parity=ist_parity,
    )
    if assigned is None:
        raise HTTPException(
            status_code=409,
            detail=f"Lane '{request.lane_id}' is currently at residential spillover capacity.",
        )
    return assigned
