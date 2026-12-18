"""Open-data CC-BY-4.0 Nagpur verified side-lane parking GeoJSON export."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_ist_date_and_parity, get_settings
from app.db import get_db
from app.redis_client import LaneRedisSnapshot, ParkingRedisClient, get_redis_client
from app.services.parking_orchestrator import load_lane_rows, to_lane_out_and_candidate

router = APIRouter(prefix="/api/v1/export", tags=["export"])


@router.get("/geojson")
async def export_verified_geojson(
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> dict[str, Any]:
    """Export all verified legal parking lanes as an open CC-BY-4.0 GeoJSON FeatureCollection."""
    rows = await load_lane_rows(session, corridor="all")
    verified_rows = [
        r for r in rows if r.verification_status in ("nmc_notified", "field_audited")
    ]
    settings = get_settings()
    try:
        snapshots = await redis.get_lanes_snapshot([r.lane_id for r in verified_rows])
    except Exception:
        snapshots = {}

    features: list[dict[str, Any]] = []
    for row in verified_rows:
        snap = snapshots.get(row.lane_id) or LaneRedisSnapshot(0, 0, None)
        lane_out, _ = to_lane_out_and_candidate(row, snap, settings.DECAY_TAU_SEC)
        features.append(
            {
                "type": "Feature",
                "id": lane_out.lane_id,
                "geometry": lane_out.geometry.model_dump(),
                "properties": {
                    "lane_id": lane_out.lane_id,
                    "name": lane_out.name,
                    "corridor": lane_out.corridor,
                    "landmark_anchor": lane_out.landmark_anchor,
                    "verification_status": lane_out.verification_status,
                    "rule_citation": lane_out.rule_citation,
                    "allowed_vehicles": lane_out.allowed_vehicles,
                    "road_width_m": lane_out.road_width_m,
                    "total_capacity": lane_out.total_capacity,
                    "residential_cap_ratio": lane_out.residential_cap_ratio,
                    "effective_free": lane_out.effective_free,
                    "parity_mode": lane_out.parity_mode,
                    "is_blocked": lane_out.is_blocked,
                    "signal_source": lane_out.signal_source,
                    "entry_point": lane_out.entry_point.model_dump(),
                },
            }
        )

    ist_date, parity = get_ist_date_and_parity()
    return {
        "type": "FeatureCollection",
        "metadata": {
            "title": "GaliPark Nagpur Verified Side-Lane Parking Registry",
            "license": "CC-BY-4.0",
            "attribution": "OpenStreetMap contributors (ODbL) & Nagpur Traffic Police / NMC public notifications",
            "ist_date": ist_date,
            "parity_rule": parity,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "feature_count": len(features),
        },
        "features": features,
    }
