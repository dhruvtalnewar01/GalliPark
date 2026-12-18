"""Atomic Redis soft-hold, check-in, release, rate-limit, and pulse client using Upstash REST Lua."""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass
from typing import Any, Protocol

from upstash_redis.asyncio import Redis

from app.config import get_settings

RESERVE_HOLD_LUA = """
local now_ms = tonumber(ARGV[1])
local expiry_ms = tonumber(ARGV[2])
local capped_cap = tonumber(ARGV[3])
local ambient_occ = tonumber(ARGV[4])
local hold_id = ARGV[5]
local lane_id = ARGV[6]
local session_id = ARGV[7]
local duration_mins = ARGV[8]
local meta_ttl = tonumber(ARGV[9])

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now_ms)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now_ms)

local active_holds = tonumber(redis.call('ZCARD', KEYS[1])) or 0
local active_parks = tonumber(redis.call('ZCARD', KEYS[2])) or 0
local effective_free = capped_cap - ambient_occ - active_parks - active_holds

if effective_free <= 0 then
  return {0, 0, active_holds, active_parks}
end

redis.call('ZADD', KEYS[1], expiry_ms, hold_id)
redis.call(
  'HSET', KEYS[3],
  'hold_id', hold_id,
  'lane_id', lane_id,
  'session_id', session_id,
  'state', 'SOFT_HOLD',
  'expires_at_ms', tostring(expiry_ms),
  'duration_mins', duration_mins
)
redis.call('EXPIRE', KEYS[3], meta_ttl)

local new_free = effective_free - 1
return {1, new_free, active_holds + 1, active_parks}
"""

CONFIRM_HOLD_LUA = """
local now_ms = tonumber(ARGV[1])
local depart_ms = tonumber(ARGV[2])
local hold_id = ARGV[3]
local depart_ttl = tonumber(ARGV[4])

local state = redis.call('HGET', KEYS[3], 'state')
if not state then
  return {'ERR_NOT_FOUND', 0, 0}
end
if state == 'RELEASED' then
  return {'ERR_RELEASED', 0, 0}
end

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now_ms)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now_ms)

if state == 'SOFT_HOLD' then
  local expires_at_ms = tonumber(redis.call('HGET', KEYS[3], 'expires_at_ms') or '0')
  if expires_at_ms <= now_ms then
    return {'ERR_NOT_FOUND', 0, 0}
  end
  redis.call('ZREM', KEYS[1], hold_id)
  redis.call('ZADD', KEYS[2], depart_ms, hold_id)
  redis.call('HSET', KEYS[3], 'state', 'ACTIVE_PARK', 'expires_at_ms', tostring(depart_ms))
  redis.call('EXPIRE', KEYS[3], depart_ttl)
end

local active_holds = tonumber(redis.call('ZCARD', KEYS[1])) or 0
local active_parks = tonumber(redis.call('ZCARD', KEYS[2])) or 0
return {'OK', active_holds, active_parks}
"""

RELEASE_HOLD_LUA = """
local now_ms = tonumber(ARGV[1])
local hold_id = ARGV[2]

local state = redis.call('HGET', KEYS[3], 'state')
if not state then
  return {'ERR_NOT_FOUND', 0, 0}
end
if state == 'RELEASED' then
  return {'ERR_RELEASED', 0, 0}
end

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now_ms)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now_ms)

if state == 'SOFT_HOLD' then
  local expires_at_ms = tonumber(redis.call('HGET', KEYS[3], 'expires_at_ms') or '0')
  if expires_at_ms <= now_ms then
    return {'ERR_NOT_FOUND', 0, 0}
  end
end

redis.call('ZREM', KEYS[1], hold_id)
redis.call('ZREM', KEYS[2], hold_id)
redis.call('HSET', KEYS[3], 'state', 'RELEASED')
redis.call('EXPIRE', KEYS[3], 3600)

local active_holds = tonumber(redis.call('ZCARD', KEYS[1])) or 0
local active_parks = tonumber(redis.call('ZCARD', KEYS[2])) or 0
return {'OK', active_holds, active_parks}
"""

BATCH_LANE_STATE_LUA = """
local now_ms = tonumber(ARGV[1])
local n = tonumber(ARGV[2])
local out = {}
for i = 1, n do
  local holds_key = KEYS[i]
  local parks_key = KEYS[n + i]
  local pulse_key = KEYS[2 * n + i]
  redis.call('ZREMRANGEBYSCORE', holds_key, '-inf', now_ms)
  redis.call('ZREMRANGEBYSCORE', parks_key, '-inf', now_ms)
  local h = tonumber(redis.call('ZCARD', holds_key)) or 0
  local p = tonumber(redis.call('ZCARD', parks_key)) or 0
  local pulse = redis.call('GET', pulse_key)
  if not pulse then
    pulse = ''
  end
  table.insert(out, h)
  table.insert(out, p)
  table.insert(out, pulse)
end
return out
"""

RATE_LIMIT_LUA = """
local ok = redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', tonumber(ARGV[2]))
if ok then
  return {1, 0}
end
local ttl = tonumber(redis.call('TTL', KEYS[1])) or tonumber(ARGV[2])
return {0, ttl}
"""


@dataclass(frozen=True)
class PulseSignal:
    reported_occupied: float
    trust_weight: float
    updated_at_epoch: float
    signal_type: str = "SPOTS_OPEN"
    steward_id: str = ""
    clamped: bool = False


@dataclass(frozen=True)
class LaneRedisSnapshot:
    active_holds: int
    active_parks: int
    pulse: PulseSignal | None


@dataclass(frozen=True)
class HoldReserveResult:
    acquired: bool
    effective_free_after_hold: int
    active_holds: int
    active_parks: int


@dataclass(frozen=True)
class HoldTransitionResult:
    status: str  # OK | ERR_NOT_FOUND | ERR_RELEASED
    lane_id: str | None
    active_holds: int
    active_parks: int


class AsyncRedisLike(Protocol):
    """Minimal async protocol implemented by Upstash Redis and unit-test fake."""

    async def eval(
        self, script: str, keys: list[str] | None = None, args: list[Any] | None = None
    ) -> Any: ...

    async def hget(self, key: str, field: str) -> str | None: ...

    async def hgetall(self, key: str) -> dict[str, str]: ...

    async def set(self, key: str, value: str, ex: int | None = None) -> Any: ...

    async def get(self, key: str) -> str | None: ...

    async def ping(self) -> Any: ...

    async def delete(self, *keys: str) -> Any: ...


class InMemoryRedisBackend:
    """Thread/task-safe in-memory backend for isolated unit tests ONLY."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._zsets: dict[str, dict[str, float]] = {}
        self._hashes: dict[str, dict[str, str]] = {}
        self._strings: dict[str, tuple[str, float | None]] = {}

    def _prune_str(self, key: str, now_s: float) -> None:
        entry = self._strings.get(key)
        if entry is not None and entry[1] is not None and entry[1] <= now_s:
            del self._strings[key]

    def _prune_hash(self, key: str, now_s: float) -> None:
        # Hash TTL tracked via internal _exp key if set
        exp_key = f"__exp__:{key}"
        self._prune_str(exp_key, now_s)
        if exp_key not in self._strings and key in self._hashes and "__has_ttl__" in self._hashes[key]:
            del self._hashes[key]

    async def ping(self) -> str:
        return "PONG"

    async def get(self, key: str) -> str | None:
        async with self._lock:
            now_s = time.time()
            self._prune_str(key, now_s)
            item = self._strings.get(key)
            return item[0] if item else None

    async def set(self, key: str, value: str, ex: int | None = None) -> bool:
        async with self._lock:
            exp = time.time() + ex if ex is not None else None
            self._strings[key] = (value, exp)
            return True

    async def hget(self, key: str, field: str) -> str | None:
        async with self._lock:
            self._prune_hash(key, time.time())
            return self._hashes.get(key, {}).get(field)

    async def hgetall(self, key: str) -> dict[str, str]:
        async with self._lock:
            self._prune_hash(key, time.time())
            raw = self._hashes.get(key, {})
            return {k: v for k, v in raw.items() if k != "__has_ttl__"}

    async def delete(self, *keys: str) -> int:
        async with self._lock:
            removed = 0
            for k in keys:
                if k in self._zsets:
                    del self._zsets[k]
                    removed += 1
                if k in self._hashes:
                    del self._hashes[k]
                    removed += 1
                if k in self._strings:
                    del self._strings[k]
                    removed += 1
            return removed

    async def eval(
        self, script: str, keys: list[str] | None = None, args: list[Any] | None = None
    ) -> Any:
        keys = keys or []
        args = [str(a) for a in (args or [])]
        async with self._lock:
            now_s = time.time()
            if "effective_free <= 0" in script:
                now_ms = float(args[0])
                expiry_ms = float(args[1])
                capped_cap = int(float(args[2]))
                ambient_occ = int(float(args[3]))
                hold_id, lane_id, session_id, duration_mins = args[4], args[5], args[6], args[7]
                meta_ttl = int(float(args[8]))

                holds = self._zsets.setdefault(keys[0], {})
                parks = self._zsets.setdefault(keys[1], {})
                for k_id in [k for k, sc in holds.items() if sc <= now_ms]:
                    del holds[k_id]
                for k_id in [k for k, sc in parks.items() if sc <= now_ms]:
                    del parks[k_id]

                eff_free = capped_cap - ambient_occ - len(parks) - len(holds)
                if eff_free <= 0:
                    return [0, 0, len(holds), len(parks)]

                holds[hold_id] = expiry_ms
                self._hashes[keys[2]] = {
                    "hold_id": hold_id,
                    "lane_id": lane_id,
                    "session_id": session_id,
                    "state": "SOFT_HOLD",
                    "expires_at_ms": str(int(expiry_ms)),
                    "duration_mins": duration_mins,
                    "__has_ttl__": "1",
                }
                self._strings[f"__exp__:{keys[2]}"] = ("1", now_s + meta_ttl)
                return [1, eff_free - 1, len(holds), len(parks)]

            if "'ACTIVE_PARK'" in script:
                now_ms = float(args[0])
                depart_ms = float(args[1])
                hold_id = args[2]
                depart_ttl = int(float(args[3]))
                self._prune_hash(keys[2], now_s)
                meta = self._hashes.get(keys[2])
                if not meta or "state" not in meta:
                    return ["ERR_NOT_FOUND", 0, 0]
                if meta["state"] == "RELEASED":
                    return ["ERR_RELEASED", 0, 0]

                holds = self._zsets.setdefault(keys[0], {})
                parks = self._zsets.setdefault(keys[1], {})
                for k_id in [k for k, sc in holds.items() if sc <= now_ms]:
                    del holds[k_id]
                for k_id in [k for k, sc in parks.items() if sc <= now_ms]:
                    del parks[k_id]

                if meta["state"] == "SOFT_HOLD":
                    if float(meta.get("expires_at_ms", "0")) <= now_ms:
                        return ["ERR_NOT_FOUND", 0, 0]
                    holds.pop(hold_id, None)
                    parks[hold_id] = depart_ms
                    meta["state"] = "ACTIVE_PARK"
                    meta["expires_at_ms"] = str(int(depart_ms))
                    self._strings[f"__exp__:{keys[2]}"] = ("1", now_s + depart_ttl)

                return ["OK", len(holds), len(parks)]

            if "'RELEASED'" in script and "ZREM" in script:
                now_ms = float(args[0])
                hold_id = args[1]
                self._prune_hash(keys[2], now_s)
                meta = self._hashes.get(keys[2])
                if not meta or "state" not in meta:
                    return ["ERR_NOT_FOUND", 0, 0]
                if meta["state"] == "RELEASED":
                    return ["ERR_RELEASED", 0, 0]

                holds = self._zsets.setdefault(keys[0], {})
                parks = self._zsets.setdefault(keys[1], {})
                for k_id in [k for k, sc in holds.items() if sc <= now_ms]:
                    del holds[k_id]
                for k_id in [k for k, sc in parks.items() if sc <= now_ms]:
                    del parks[k_id]

                if meta["state"] == "SOFT_HOLD" and float(meta.get("expires_at_ms", "0")) <= now_ms:
                    return ["ERR_NOT_FOUND", 0, 0]

                holds.pop(hold_id, None)
                parks.pop(hold_id, None)
                meta["state"] = "RELEASED"
                self._strings[f"__exp__:{keys[2]}"] = ("1", now_s + 3600)
                return ["OK", len(holds), len(parks)]

            if "table.insert(out, pulse)" in script:
                now_ms = float(args[0])
                n = int(args[1])
                out: list[Any] = []
                for i in range(n):
                    holds = self._zsets.setdefault(keys[i], {})
                    parks = self._zsets.setdefault(keys[n + i], {})
                    for k_id in [k for k, sc in holds.items() if sc <= now_ms]:
                        del holds[k_id]
                    for k_id in [k for k, sc in parks.items() if sc <= now_ms]:
                        del parks[k_id]
                    self._prune_str(keys[2 * n + i], now_s)
                    p_entry = self._strings.get(keys[2 * n + i])
                    out.extend([len(holds), len(parks), p_entry[0] if p_entry else ""])
                return out

            if "NX" in script and "TTL" in script:
                rl_key = keys[0]
                cooldown = int(args[1])
                self._prune_str(rl_key, now_s)
                if rl_key not in self._strings:
                    self._strings[rl_key] = (args[0], now_s + cooldown)
                    return [1, 0]
                exp_ts = self._strings[rl_key][1] or (now_s + cooldown)
                rem = max(1, int(exp_ts - now_s))
                return [0, rem]

            raise NotImplementedError("Unsupported Lua script in InMemoryRedisBackend")


class ParkingRedisClient:
    """High-level atomic parking coordination state over Upstash Redis Lua."""

    def __init__(self, backend: AsyncRedisLike | None = None) -> None:
        if backend is not None:
            self.client: AsyncRedisLike = backend
        else:
            settings = get_settings()
            if not settings.UPSTASH_REDIS_REST_URL or not settings.UPSTASH_REDIS_REST_TOKEN:
                raise RuntimeError("Upstash Redis REST credentials are missing in .env")
            self.client = Redis(
                url=settings.UPSTASH_REDIS_REST_URL,
                token=settings.UPSTASH_REDIS_REST_TOKEN,
            )

    @staticmethod
    def holds_key(lane_id: str) -> str:
        return f"galipark:holds:{lane_id}"

    @staticmethod
    def active_parks_key(lane_id: str) -> str:
        return f"galipark:active_parks:{lane_id}"

    @staticmethod
    def pulse_key(lane_id: str) -> str:
        return f"galipark:pulse:{lane_id}"

    @staticmethod
    def hold_meta_key(hold_id: str) -> str:
        return f"galipark:hold_meta:{hold_id}"

    @staticmethod
    def steward_rl_key(steward_id: str) -> str:
        return f"galipark:steward_rl:{steward_id}"

    async def ping(self) -> bool:
        res = await self.client.ping()
        return str(res).upper() == "PONG"

    async def reserve_hold(
        self,
        lane_id: str,
        hold_id: str,
        session_id: str,
        capped_capacity: int,
        ambient_occupied: int,
        ttl_sec: int = 600,
        duration_mins: int = 45,
        now_ms: int | None = None,
    ) -> HoldReserveResult:
        ts_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        expiry_ms = ts_ms + ttl_sec * 1000
        meta_ttl = max(3600, duration_mins * 60 + ttl_sec + 3600)
        raw = await self.client.eval(
            RESERVE_HOLD_LUA,
            keys=[
                self.holds_key(lane_id),
                self.active_parks_key(lane_id),
                self.hold_meta_key(hold_id),
            ],
            args=[
                str(ts_ms),
                str(expiry_ms),
                str(capped_capacity),
                str(ambient_occupied),
                hold_id,
                lane_id,
                session_id,
                str(duration_mins),
                str(meta_ttl),
            ],
        )
        return HoldReserveResult(
            acquired=int(raw[0]) == 1,
            effective_free_after_hold=max(0, int(raw[1])),
            active_holds=int(raw[2]),
            active_parks=int(raw[3]),
        )

    async def confirm_hold(
        self, hold_id: str, duration_mins: int | None = None, now_ms: int | None = None
    ) -> HoldTransitionResult:
        meta = await self.client.hgetall(self.hold_meta_key(hold_id))
        if not meta or "lane_id" not in meta:
            return HoldTransitionResult(
                status="ERR_NOT_FOUND", lane_id=None, active_holds=0, active_parks=0
            )
        lane_id = meta["lane_id"]
        dur = duration_mins or int(meta.get("duration_mins", "45"))
        ts_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        depart_ms = ts_ms + dur * 60 * 1000
        depart_ttl = max(3600, dur * 60 + 3600)

        raw = await self.client.eval(
            CONFIRM_HOLD_LUA,
            keys=[
                self.holds_key(lane_id),
                self.active_parks_key(lane_id),
                self.hold_meta_key(hold_id),
            ],
            args=[str(ts_ms), str(depart_ms), hold_id, str(depart_ttl)],
        )
        return HoldTransitionResult(
            status=str(raw[0]),
            lane_id=lane_id,
            active_holds=int(raw[1]),
            active_parks=int(raw[2]),
        )

    async def release_hold(self, hold_id: str, now_ms: int | None = None) -> HoldTransitionResult:
        meta = await self.client.hgetall(self.hold_meta_key(hold_id))
        if not meta or "lane_id" not in meta:
            return HoldTransitionResult(
                status="ERR_NOT_FOUND", lane_id=None, active_holds=0, active_parks=0
            )
        lane_id = meta["lane_id"]
        ts_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        raw = await self.client.eval(
            RELEASE_HOLD_LUA,
            keys=[
                self.holds_key(lane_id),
                self.active_parks_key(lane_id),
                self.hold_meta_key(hold_id),
            ],
            args=[str(ts_ms), hold_id],
        )
        return HoldTransitionResult(
            status=str(raw[0]),
            lane_id=lane_id,
            active_holds=int(raw[1]),
            active_parks=int(raw[2]),
        )

    @staticmethod
    def _parse_pulse(raw: str | None) -> PulseSignal | None:
        if not raw:
            return None
        try:
            obj = json.loads(raw)
            return PulseSignal(
                reported_occupied=float(obj["reported_occupied"]),
                trust_weight=float(obj["trust_weight"]),
                updated_at_epoch=float(obj["updated_at_epoch"]),
                signal_type=str(obj.get("signal_type", "SPOTS_OPEN")),
                steward_id=str(obj.get("steward_id", "")),
                clamped=bool(obj.get("clamped", False)),
            )
        except Exception:
            return None

    async def get_lanes_snapshot(
        self, lane_ids: list[str], now_ms: int | None = None
    ) -> dict[str, LaneRedisSnapshot]:
        if not lane_ids:
            return {}
        ts_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        keys = (
            [self.holds_key(lid) for lid in lane_ids]
            + [self.active_parks_key(lid) for lid in lane_ids]
            + [self.pulse_key(lid) for lid in lane_ids]
        )
        raw = await self.client.eval(
            BATCH_LANE_STATE_LUA,
            keys=keys,
            args=[str(ts_ms), str(len(lane_ids))],
        )
        result: dict[str, LaneRedisSnapshot] = {}
        for idx, lid in enumerate(lane_ids):
            base = idx * 3
            active_holds = int(raw[base])
            active_parks = int(raw[base + 1])
            pulse_raw = raw[base + 2]
            result[lid] = LaneRedisSnapshot(
                active_holds=active_holds,
                active_parks=active_parks,
                pulse=self._parse_pulse(pulse_raw if pulse_raw else None),
            )
        return result

    async def set_pulse(
        self,
        lane_id: str,
        reported_occupied: float,
        trust_weight: float,
        updated_at_epoch: float,
        signal_type: str = "SPOTS_OPEN",
        steward_id: str = "",
        clamped: bool = False,
    ) -> None:
        payload = json.dumps(
            {
                "reported_occupied": round(float(reported_occupied), 3),
                "trust_weight": round(float(trust_weight), 3),
                "updated_at_epoch": float(updated_at_epoch),
                "signal_type": signal_type,
                "steward_id": steward_id,
                "clamped": clamped,
            }
        )
        await self.client.set(self.pulse_key(lane_id), payload, ex=86400)

    async def check_and_set_steward_rate_limit(
        self, steward_id: str, cooldown_sec: int = 30, now_ms: int | None = None
    ) -> tuple[bool, int]:
        ts_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        raw = await self.client.eval(
            RATE_LIMIT_LUA,
            keys=[self.steward_rl_key(steward_id)],
            args=[str(ts_ms), str(cooldown_sec)],
        )
        allowed = int(raw[0]) == 1
        retry_after = int(raw[1])
        return allowed, retry_after


_redis_singleton: ParkingRedisClient | None = None


def get_redis_client() -> ParkingRedisClient:
    """Return singleton Upstash Redis parking coordinator."""
    global _redis_singleton
    if _redis_singleton is None:
        _redis_singleton = ParkingRedisClient()
    return _redis_singleton
