"""Concurrency & atomicity tests proving Redis Lua soft-hold prevents thundering-herd overbooking."""

from __future__ import annotations

import asyncio
import time
from uuid import uuid4

import pytest

from app.redis_client import InMemoryRedisBackend, ParkingRedisClient


async def _run_concurrent_race(redis_client: ParkingRedisClient, lane_id: str) -> None:
    # Total capacity = 10, cap_ratio = 0.8 -> capped_cap = 8; ambient = 3 -> exactly 5 slots free
    capped_cap = 8
    ambient_occupied = 3
    expected_available = capped_cap - ambient_occupied  # 5

    async def attempt(i: int):
        hold_id = f"race_{uuid4().hex[:8]}_{i}"
        return hold_id, await redis_client.reserve_hold(
            lane_id=lane_id,
            hold_id=hold_id,
            session_id=f"sess_{i}",
            capped_capacity=capped_cap,
            ambient_occupied=ambient_occupied,
            ttl_sec=600,
            duration_mins=45,
        )

    results = await asyncio.gather(*(attempt(i) for i in range(25)))
    acquired = [(hid, res) for hid, res in results if res.acquired]
    rejected = [(hid, res) for hid, res in results if not res.acquired]

    assert len(acquired) == expected_available
    assert len(rejected) == 25 - expected_available

    snaps = await redis_client.get_lanes_snapshot([lane_id])
    assert snaps[lane_id].active_holds == expected_available

    # Confirm first hold -> transitions from SOFT_HOLD to ACTIVE_PARK without freeing capacity
    first_hid = acquired[0][0]
    confirm_res = await redis_client.confirm_hold(first_hid)
    assert confirm_res.status == "OK"
    assert confirm_res.active_holds == expected_available - 1
    assert confirm_res.active_parks == 1

    # Release first hold -> frees 1 spot, allowing exactly 1 new reservation
    rel_res = await redis_client.release_hold(first_hid)
    assert rel_res.status == "OK"
    assert rel_res.active_parks == 0

    # Re-releasing already released hold returns ERR_RELEASED (409 Conflict)
    dup_rel = await redis_client.release_hold(first_hid)
    assert dup_rel.status == "ERR_RELEASED"

    extra_hid = f"race_extra_{uuid4().hex[:8]}"
    extra = await redis_client.reserve_hold(
        lane_id=lane_id,
        hold_id=extra_hid,
        session_id="sess_extra",
        capped_capacity=capped_cap,
        ambient_occupied=ambient_occupied,
    )
    assert extra.acquired is True

    # Clean up test keys
    all_keys = [
        redis_client.holds_key(lane_id),
        redis_client.active_parks_key(lane_id),
        redis_client.pulse_key(lane_id),
        redis_client.hold_meta_key(extra_hid),
        *(redis_client.hold_meta_key(hid) for hid, _ in results),
    ]
    await redis_client.client.delete(*all_keys)


@pytest.mark.asyncio
async def test_soft_hold_race_deterministic_inmemory():
    client = ParkingRedisClient(backend=InMemoryRedisBackend())
    await _run_concurrent_race(client, f"test-race-inmem-{uuid4().hex[:6]}")


@pytest.mark.asyncio
async def test_soft_hold_race_live_upstash_lua():
    client = ParkingRedisClient()
    assert await client.ping()
    await _run_concurrent_race(client, f"test-race-live-{uuid4().hex[:6]}")


@pytest.mark.asyncio
async def test_expired_soft_holds_are_pruned_atomically():
    client = ParkingRedisClient(backend=InMemoryRedisBackend())
    lane_id = "test-expiry-lane"
    t0 = int(time.time() * 1000)
    res1 = await client.reserve_hold(
        lane_id=lane_id,
        hold_id="h_exp_1",
        session_id="s1",
        capped_capacity=1,
        ambient_occupied=0,
        ttl_sec=10,
        now_ms=t0,
    )
    assert res1.acquired is True

    # Before expiry -> rejected
    res2 = await client.reserve_hold(
        lane_id=lane_id,
        hold_id="h_exp_2",
        session_id="s2",
        capped_capacity=1,
        ambient_occupied=0,
        ttl_sec=10,
        now_ms=t0 + 5_000,
    )
    assert res2.acquired is False

    # After 10s expiry -> pruned atomically and slot acquired
    res3 = await client.reserve_hold(
        lane_id=lane_id,
        hold_id="h_exp_3",
        session_id="s3",
        capped_capacity=1,
        ambient_occupied=0,
        ttl_sec=600,
        now_ms=t0 + 11_000,
    )
    assert res3.acquired is True
