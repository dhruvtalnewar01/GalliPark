"""Async SQLAlchemy + PostGIS database engine, schema initialization, and idempotent seeding."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
from pathlib import Path
from typing import AsyncGenerator
from weakref import WeakKeyDictionary

from geoalchemy2 import WKTElement
from sqlalchemy import func, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import SEED_DATA_FILE, get_settings
from app.models import Base, LandmarkAlias, ParkingLane, Steward

_engines: WeakKeyDictionary[asyncio.AbstractEventLoop, AsyncEngine] = WeakKeyDictionary()
_session_factories: WeakKeyDictionary[
    asyncio.AbstractEventLoop, async_sessionmaker[AsyncSession]
] = WeakKeyDictionary()


def get_engine() -> AsyncEngine:
    """Create or return the async SQLAlchemy engine bound to the active event loop."""
    loop = asyncio.get_running_loop()
    engine = _engines.get(loop)
    if engine is None:
        settings = get_settings()
        if not settings.async_database_url:
            raise RuntimeError("DATABASE_URL is not configured in services/api/.env")

        is_vercel = os.getenv("VERCEL") == "1"
        engine = create_async_engine(
            settings.async_database_url,
            connect_args={"statement_cache_size": 0},
            pool_pre_ping=True,
            pool_size=2 if is_vercel else 5,
            max_overflow=3 if is_vercel else 10,
        )
        _engines[loop] = engine
    return engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    """Return async session factory bound to the active event loop."""
    loop = asyncio.get_running_loop()
    factory = _session_factories.get(loop)
    if factory is None:
        factory = async_sessionmaker(
            bind=get_engine(),
            class_=AsyncSession,
            expire_on_commit=False,
        )
        _session_factories[loop] = factory
    return factory


async def dispose_engine() -> None:
    """Dispose active SQLAlchemy engine for the current event loop cleanly on shutdown."""
    loop = asyncio.get_running_loop()
    _session_factories.pop(loop, None)
    engine = _engines.pop(loop, None)
    if engine is not None:
        await engine.dispose()


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency yielding an async database session."""
    factory = get_session_factory()
    async with factory() as session:
        yield session


async def init_db() -> None:
    """Enable PostGIS extension, migrate existing constraints idempotently, and create tables."""
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS postgis;"))
        await conn.execute(
            text(
                """
                DO $$
                BEGIN
                  IF to_regclass('public.parking_lanes') IS NOT NULL THEN
                    ALTER TABLE parking_lanes DROP CONSTRAINT IF EXISTS ck_parking_lanes_corridor;
                    ALTER TABLE parking_lanes DROP CONSTRAINT IF EXISTS ck_parking_lanes_capacity;
                    ALTER TABLE parking_lanes DROP CONSTRAINT IF EXISTS ck_parking_lanes_verification;
                    ALTER TABLE parking_lanes ADD CONSTRAINT ck_parking_lanes_corridor
                      CHECK (corridor IN ('sitabuldi', 'dharampeth', 'sadar', 'other'));
                    ALTER TABLE parking_lanes ADD CONSTRAINT ck_parking_lanes_capacity
                      CHECK (total_capacity >= 0);
                    ALTER TABLE parking_lanes ADD CONSTRAINT ck_parking_lanes_verification
                      CHECK (verification_status IN ('nmc_notified', 'field_audited', 'unverified', 'exclusion'));
                  END IF;
                  IF to_regclass('public.lane_events') IS NOT NULL THEN
                    ALTER TABLE lane_events DROP CONSTRAINT IF EXISTS ck_lane_events_type;
                    ALTER TABLE lane_events ADD CONSTRAINT ck_lane_events_type
                      CHECK (event_type IN ('SOFT_HOLD', 'CHECK_IN', 'RELEASE', 'STEWARD_PULSE', 'BLOCK_TOGGLE', 'CROWD_SIGNAL', 'PROPOSAL_APPROVED', 'DISPUTE_FILED'));
                  END IF;
                  IF to_regclass('public.community_proposals') IS NOT NULL THEN
                    ALTER TABLE community_proposals ADD COLUMN IF NOT EXISTS photo_data_url TEXT NULL;
                  END IF;
                END $$;
                """
            )
        )
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(
            text(
                "CREATE INDEX IF NOT EXISTS idx_alias_lower ON landmark_aliases (LOWER(alias_text));"
            )
        )


def _compute_steward_token_hash(steward_id: str, secret: str) -> str:
    return hashlib.sha256(f"{steward_id}:{secret}".encode("utf-8")).hexdigest()


async def seed_from_json(json_path: Path | None = None) -> dict[str, int]:
    """Idempotently seed all lanes, landmark aliases, and stewards from JSON."""
    path = json_path or SEED_DATA_FILE
    payload = json.loads(path.read_text(encoding="utf-8"))
    settings = get_settings()

    lanes_data = payload.get("lanes", [])
    aliases_data = payload.get("landmark_aliases", [])
    stewards_data = payload.get("stewards", [])

    factory = get_session_factory()
    async with factory() as session:
        for lane in lanes_data:
            coords = lane["geometry"]["coordinates"]
            line_wkt = "LINESTRING(" + ", ".join(f"{pt[0]} {pt[1]}" for pt in coords) + ")"
            ep = lane["entry_point"]
            point_wkt = f"POINT({ep['lng']} {ep['lat']})"

            stmt = pg_insert(ParkingLane).values(
                lane_id=lane["lane_id"],
                name=lane["name"],
                corridor=lane["corridor"],
                landmark_anchor=lane["landmark_anchor"],
                geom=WKTElement(line_wkt, srid=4326),
                entry_point=WKTElement(point_wkt, srid=4326),
                road_width_m=float(lane["road_width_m"]),
                allowed_2w=bool(lane["allowed_2w"]),
                allowed_4w=bool(lane["allowed_4w"]),
                total_capacity=int(lane["total_capacity"]),
                residential_cap_ratio=float(lane["residential_cap_ratio"]),
                parity_mode=lane["parity_mode"],
                verification_status=lane["verification_status"],
                rule_citation=lane["rule_citation"],
                is_blocked=bool(lane.get("is_blocked", False)),
                prior_peak_occupancy=float(lane.get("prior_peak_occupancy", 0.55)),
            )
            stmt = stmt.on_conflict_do_update(
                index_elements=[ParkingLane.lane_id],
                set_={
                    "name": stmt.excluded.name,
                    "corridor": stmt.excluded.corridor,
                    "landmark_anchor": stmt.excluded.landmark_anchor,
                    "geom": stmt.excluded.geom,
                    "entry_point": stmt.excluded.entry_point,
                    "road_width_m": stmt.excluded.road_width_m,
                    "allowed_2w": stmt.excluded.allowed_2w,
                    "allowed_4w": stmt.excluded.allowed_4w,
                    "total_capacity": stmt.excluded.total_capacity,
                    "residential_cap_ratio": stmt.excluded.residential_cap_ratio,
                    "parity_mode": stmt.excluded.parity_mode,
                    "verification_status": stmt.excluded.verification_status,
                    "rule_citation": stmt.excluded.rule_citation,
                    "prior_peak_occupancy": stmt.excluded.prior_peak_occupancy,
                },
            )
            await session.execute(stmt)

        for alias in aliases_data:
            loc_wkt = f"POINT({alias['lng']} {alias['lat']})"
            stmt = pg_insert(LandmarkAlias).values(
                canonical_name=alias["canonical_name"],
                alias_text=alias["alias_text"],
                corridor=alias["corridor"],
                location=WKTElement(loc_wkt, srid=4326),
            )
            stmt = stmt.on_conflict_do_update(
                index_elements=[LandmarkAlias.alias_text],
                set_={
                    "canonical_name": stmt.excluded.canonical_name,
                    "corridor": stmt.excluded.corridor,
                    "location": stmt.excluded.location,
                },
            )
            await session.execute(stmt)

        for steward in stewards_data:
            token_hash = _compute_steward_token_hash(
                steward["steward_id"], settings.STEWARD_HMAC_SECRET
            )
            stmt = pg_insert(Steward).values(
                steward_id=steward["steward_id"],
                display_name=steward["display_name"],
                assigned_lane_id=steward["assigned_lane_id"],
                trust_score=float(steward["trust_score"]),
                api_token_hash=token_hash,
            )
            stmt = stmt.on_conflict_do_update(
                index_elements=[Steward.steward_id],
                set_={
                    "display_name": stmt.excluded.display_name,
                    "assigned_lane_id": stmt.excluded.assigned_lane_id,
                    "trust_score": stmt.excluded.trust_score,
                    "api_token_hash": stmt.excluded.api_token_hash,
                },
            )
            await session.execute(stmt)

        await session.commit()

        from app.services.parking_orchestrator import invalidate_catalog_cache

        invalidate_catalog_cache()

        lane_count = (await session.execute(select(func.count()).select_from(ParkingLane))).scalar_one()
        alias_count = (
            await session.execute(select(func.count()).select_from(LandmarkAlias))
        ).scalar_one()
        steward_count = (
            await session.execute(select(func.count()).select_from(Steward))
        ).scalar_one()

    return {
        "lanes": int(lane_count),
        "landmark_aliases": int(alias_count),
        "stewards": int(steward_count),
    }


async def seed_if_empty() -> dict[str, int]:
    """Initialize schema and seed from JSON if parking_lanes is currently empty."""
    await init_db()
    factory = get_session_factory()
    async with factory() as session:
        count = (await session.execute(select(func.count()).select_from(ParkingLane))).scalar_one()
    if int(count) == 0:
        return await seed_from_json()
    return {"lanes": int(count), "landmark_aliases": -1, "stewards": -1}


async def _cli_main(init_seed: bool) -> None:
    if init_seed:
        await init_db()
        counts = await seed_from_json()
        print(
            f"Initialized PostGIS schema and seeded: "
            f"lanes={counts['lanes']}, "
            f"landmark_aliases={counts['landmark_aliases']}, "
            f"stewards={counts['stewards']}"
        )
    await dispose_engine()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="GaliPark PostgreSQL/PostGIS schema & seed CLI")
    parser.add_argument(
        "--init-seed",
        action="store_true",
        help="Create PostGIS extension, tables, and seed data from nagpur_corridors_seed.json",
    )
    args = parser.parse_args()
    asyncio.run(_cli_main(init_seed=args.init_seed))
