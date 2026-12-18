"""Bayesian occupancy decay math and residential spillover cap calculation."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Literal

from app.redis_client import PulseSignal

ConfidenceBand = Literal["HIGH", "MEDIUM", "LOW"]
SignalSource = Literal["LIVE_PULSE", "BASELINE"]


@dataclass(frozen=True)
class OccupancySnapshot:
    capped_capacity: int
    decayed_ambient_occupied: int
    active_soft_holds: int
    active_parks: int
    effective_free: int
    confidence: ConfidenceBand
    last_signal_age_sec: int
    signal_source: SignalSource = "BASELINE"


def compute_capped_capacity(total_capacity: int, residential_cap_ratio: float) -> int:
    """Enforce NMC residential spillover cap floor(capacity * cap_ratio)."""
    return max(0, math.floor(total_capacity * residential_cap_ratio))


def compute_occupancy_snapshot(
    *,
    total_capacity: int,
    residential_cap_ratio: float,
    prior_peak_occupancy: float,
    is_blocked: bool,
    verification_status: str,
    active_soft_holds: int,
    active_parks: int,
    pulse: PulseSignal | None = None,
    lane_updated_epoch: float | None = None,
    now_epoch: float | None = None,
    tau_sec: float = 1200.0,
) -> OccupancySnapshot:
    """Compute decayed ambient occupancy, effective free slots, and confidence band."""
    now = now_epoch if now_epoch is not None else time.time()
    signal_source: SignalSource = "LIVE_PULSE" if pulse is not None else "BASELINE"

    if total_capacity <= 0 or verification_status in ("unverified", "exclusion"):
        signal_age = (
            max(0, int(round(now - pulse.updated_at_epoch)))
            if pulse is not None
            else (
                max(0, min(3600, int(round(now - lane_updated_epoch))))
                if lane_updated_epoch is not None
                else 900
            )
        )
        return OccupancySnapshot(
            capped_capacity=0,
            decayed_ambient_occupied=0,
            active_soft_holds=0,
            active_parks=0,
            effective_free=0,
            confidence="LOW",
            last_signal_age_sec=signal_age,
            signal_source=signal_source,
        )

    capped_cap = compute_capped_capacity(total_capacity, residential_cap_ratio)
    prior_occupied = max(0.0, float(prior_peak_occupancy) * float(total_capacity))

    if pulse is not None:
        age_sec = max(0.0, now - pulse.updated_at_epoch)
        decay_factor = math.exp(-age_sec / max(1.0, tau_sec))
        weight = max(0.1, min(1.0, pulse.trust_weight)) * decay_factor
        decayed_float = weight * pulse.reported_occupied + (1.0 - weight) * prior_occupied
        decayed_ambient = max(0, round(decayed_float))
        signal_age_sec = int(round(age_sec))

        if age_sec <= 600 and pulse.trust_weight >= 0.70:
            confidence: ConfidenceBand = "HIGH"
        elif age_sec <= 2400:
            confidence = "MEDIUM"
        else:
            confidence = "LOW"
    else:
        decayed_ambient = max(0, round(prior_occupied))
        if lane_updated_epoch is not None:
            signal_age_sec = max(0, min(3600, int(round(now - lane_updated_epoch))))
        else:
            signal_age_sec = 900

        if verification_status == "unverified":
            confidence = "LOW"
        elif verification_status == "nmc_notified" and (
            active_parks > 0 or signal_age_sec <= 600
        ):
            confidence = "HIGH"
        else:
            confidence = "MEDIUM"

    if is_blocked:
        effective_free = 0
    else:
        effective_free = max(0, capped_cap - decayed_ambient - active_parks - active_soft_holds)

    return OccupancySnapshot(
        capped_capacity=capped_cap,
        decayed_ambient_occupied=decayed_ambient,
        active_soft_holds=active_soft_holds,
        active_parks=active_parks,
        effective_free=effective_free,
        confidence=confidence,
        last_signal_age_sec=signal_age_sec,
        signal_source=signal_source,
    )
