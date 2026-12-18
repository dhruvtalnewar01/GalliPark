"""Steward HMAC authentication, reputation trust weighting, and anti-spoof clamping."""

from __future__ import annotations

import hashlib
import hmac
from dataclasses import dataclass

from app.services.occupancy_engine import compute_capped_capacity


def sign_steward_token(steward_id: str, secret: str) -> str:
    """Create deterministic HMAC-SHA256 token bound to steward_id."""
    digest = hmac.new(
        secret.encode("utf-8"),
        steward_id.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return f"{steward_id}.{digest}"


def verify_steward_token(steward_id: str, provided_token: str | None, secret: str) -> bool:
    """Verify steward HMAC token (constant-time compare) without leaking oracle timing."""
    if not provided_token or not secret:
        return False
    token = provided_token.strip()
    expected_full = sign_steward_token(steward_id, secret)
    expected_digest = expected_full.split(".", 1)[1]
    return hmac.compare_digest(token, expected_full) or hmac.compare_digest(
        token, expected_digest
    )


@dataclass(frozen=True)
class PulseEvaluation:
    accepted: bool
    clamped: bool
    trust_weight_applied: float
    adjusted_free_count: int
    effective_is_blocked: bool
    reported_ambient_occupied: int
    reason: str


def evaluate_steward_pulse(
    *,
    signal_type: str,
    reported_free_count: int,
    base_trust_score: float,
    total_capacity: int,
    residential_cap_ratio: float,
    active_parks: int,
    active_soft_holds: int,
    recent_checkins: int,
    recent_releases: int,
    current_effective_free: int,
) -> PulseEvaluation:
    """Apply trust score weighting and clamp spoofed 'Full/Blocked' steward reports."""
    capped_cap = compute_capped_capacity(total_capacity, residential_cap_ratio)
    trust_weight = max(0.2, min(1.0, float(base_trust_score)))

    # Maximum physically plausible free capacity given active confirmed parks and holds
    max_possible_free = max(0, capped_cap - active_parks - active_soft_holds)
    clamped = False
    adjusted_free = reported_free_count
    effective_blocked = signal_type == "BLOCKED_INCIDENT"
    reason = "Vacancy pulse accepted."

    # Anti-spoof Rule 1: Steward falsely claims BLOCKED_INCIDENT or 0 spots while active drivers
    # recently checked in or released spots contradicting total blockage/hoarding.
    contradicts_full_or_block = (
        active_parks >= 1 or recent_checkins >= 1 or recent_releases >= 1
    )
    if (signal_type == "BLOCKED_INCIDENT" or reported_free_count == 0) and contradicts_full_or_block:
        clamped = True
        effective_blocked = False
        trust_weight = round(max(0.2, trust_weight * 0.45), 2)
        floor_free = min(
            max_possible_free,
            max(2, current_effective_free, recent_releases + 1),
        )
        adjusted_free = max(1, floor_free)
        reason = (
            "Anti-spoof clamp applied: active driver check-ins/releases contradict "
            "full or blocked claim."
        )
    elif reported_free_count > max_possible_free:
        # Anti-spoof Rule 2: Cannot claim more free slots than capped capacity minus active locks
        clamped = True
        adjusted_free = max_possible_free
        trust_weight = round(max(0.2, trust_weight * 0.8), 2)
        reason = "Reported free spots clamped to NMC residential spillover cap."
    elif signal_type == "NEAR_FULL":
        adjusted_free = min(adjusted_free, max_possible_free, 2)
        effective_blocked = False
    elif signal_type == "BLOCKED_INCIDENT":
        adjusted_free = 0
        effective_blocked = True

    reported_ambient_occ = max(
        0, capped_cap - adjusted_free - active_parks - active_soft_holds
    )

    return PulseEvaluation(
        accepted=True,
        clamped=clamped,
        trust_weight_applied=round(trust_weight, 2),
        adjusted_free_count=adjusted_free,
        effective_is_blocked=effective_blocked,
        reported_ambient_occupied=reported_ambient_occ,
        reason=reason,
    )
