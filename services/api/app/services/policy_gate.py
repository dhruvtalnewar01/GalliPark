"""Deterministic NMC Policy Gate enforcing legality, parity, width, blockage, distance, and spillover caps."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

from app.services.occupancy_engine import OccupancySnapshot

ParityRule = Literal["P1_ODD", "P2_EVEN"]
VehicleType = Literal["2W", "4W"]

MIN_WIDTH_2W_M = 2.5
MIN_WIDTH_4W_M = 4.5
PRIMARY_WALK_RADIUS_M = 350.0
CORRIDOR_FALLBACK_RADIUS_M = 900.0
EARTH_RADIUS_M = 6_371_000.0


@dataclass(frozen=True)
class PolicyLaneCandidate:
    lane_id: str
    name: str
    corridor: Literal["sitabuldi", "dharampeth", "sadar", "other"]
    landmark_anchor: str
    coordinates: list[list[float]]  # [[lng, lat], ...]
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
    occupancy: OccupancySnapshot


@dataclass(frozen=True)
class PolicyDecision:
    allowed: bool
    rejection_reason: str | None
    walk_distance_m: int


@dataclass(frozen=True)
class RankedLaneCandidate:
    lane: PolicyLaneCandidate
    walk_distance_m: int
    rank_score: float


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in meters between two WGS84 points."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlmb = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlmb / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_M * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def point_to_linestring_distance_m(
    lat: float, lng: float, coordinates: list[list[float]], entry_lat: float, entry_lng: float
) -> float:
    """Minimum geodesic distance (m) from target point to a LineString geometry."""
    if not coordinates:
        return haversine_m(lat, lng, entry_lat, entry_lng)

    # Local equirectangular projection around Nagpur (~21.15N) for exact point-to-segment projection
    lat_scale = 110_720.0
    lng_scale = 111_320.0 * math.cos(math.radians(lat))

    best_m = haversine_m(lat, lng, entry_lat, entry_lng)
    for i in range(len(coordinates)):
        lng_a, lat_a = coordinates[i][0], coordinates[i][1]
        best_m = min(best_m, haversine_m(lat, lng, lat_a, lng_a))
        if i + 1 < len(coordinates):
            lng_b, lat_b = coordinates[i + 1][0], coordinates[i + 1][1]
            ax = (lng_a - lng) * lng_scale
            ay = (lat_a - lat) * lat_scale
            bx = (lng_b - lng) * lng_scale
            by = (lat_b - lat) * lat_scale
            dx, dy = bx - ax, by - ay
            seg_len_sq = dx * dx + dy * dy
            if seg_len_sq > 1e-6:
                t = max(0.0, min(1.0, -(ax * dx + ay * dy) / seg_len_sq))
                proj_x = ax + t * dx
                proj_y = ay + t * dy
                best_m = min(best_m, math.hypot(proj_x, proj_y))
    return best_m


def evaluate_lane_policy(
    lane: PolicyLaneCandidate,
    *,
    vehicle_type: VehicleType,
    ist_parity: ParityRule,
    target_lat: float | None = None,
    target_lng: float | None = None,
    max_distance_m: float = PRIMARY_WALK_RADIUS_M,
) -> PolicyDecision:
    """Evaluate all deterministic NMC safety, legality, clearance, and cap invariants."""
    if lane.verification_status in ("unverified", "exclusion"):
        return PolicyDecision(False, "UNVERIFIED_EXCLUSION_ZONE", 0)

    if lane.total_capacity <= 0:
        return PolicyDecision(False, "ZERO_CAPACITY_EXCLUSION", 0)

    if lane.is_blocked:
        return PolicyDecision(False, "LANE_BLOCKED", 0)

    if ist_parity == "P1_ODD" and lane.parity_mode == "P2_EVEN_ONLY":
        return PolicyDecision(False, "PARITY_MISMATCH_P2_EVEN_ONLY", 0)
    if ist_parity == "P2_EVEN" and lane.parity_mode == "P1_ODD_ONLY":
        return PolicyDecision(False, "PARITY_MISMATCH_P1_ODD_ONLY", 0)

    if vehicle_type == "4W":
        if not lane.allowed_4w or lane.road_width_m < MIN_WIDTH_4W_M:
            return PolicyDecision(False, "WIDTH_OR_MODE_DISALLOWED_4W", 0)
    else:
        if not lane.allowed_2w or lane.road_width_m < MIN_WIDTH_2W_M:
            return PolicyDecision(False, "WIDTH_OR_MODE_DISALLOWED_2W", 0)

    if lane.occupancy.effective_free <= 0:
        return PolicyDecision(False, "AT_RESIDENTIAL_SPILLOVER_CAP", 0)

    walk_dist_m = 0
    if target_lat is not None and target_lng is not None:
        dist = point_to_linestring_distance_m(
            target_lat, target_lng, lane.coordinates, lane.entry_lat, lane.entry_lng
        )
        walk_dist_m = int(round(max(15.0, dist)))
        if dist > max_distance_m:
            return PolicyDecision(False, "EXCEEDS_MAX_WALK_RADIUS", walk_dist_m)

    return PolicyDecision(True, None, walk_dist_m)


def select_ranked_candidates(
    lanes: list[PolicyLaneCandidate],
    *,
    corridor: Literal["sitabuldi", "dharampeth", "sadar", "other"] | None,
    vehicle_type: VehicleType,
    ist_parity: ParityRule,
    target_lat: float,
    target_lng: float,
) -> list[RankedLaneCandidate]:
    """Filter via NMC Policy Gate within 350m (with 900m same-corridor fallback) and rank."""
    scoped = [ln for ln in lanes if corridor is None or ln.corridor == corridor]

    for radius in (PRIMARY_WALK_RADIUS_M, CORRIDOR_FALLBACK_RADIUS_M):
        passed: list[RankedLaneCandidate] = []
        for lane in scoped:
            decision = evaluate_lane_policy(
                lane,
                vehicle_type=vehicle_type,
                ist_parity=ist_parity,
                target_lat=target_lat,
                target_lng=target_lng,
                max_distance_m=radius,
            )
            if not decision.allowed:
                continue

            # Rank balances walk proximity, available capacity, and NMC notification priority
            free_bonus = min(lane.occupancy.effective_free, 12) * 8.0
            notify_bonus = 12.0 if lane.verification_status == "nmc_notified" else 0.0
            rank_score = float(decision.walk_distance_m) - free_bonus - notify_bonus
            passed.append(
                RankedLaneCandidate(
                    lane=lane,
                    walk_distance_m=decision.walk_distance_m,
                    rank_score=rank_score,
                )
            )
        if passed:
            passed.sort(
                key=lambda item: (
                    item.rank_score,
                    item.walk_distance_m,
                    -item.lane.occupancy.effective_free,
                    item.lane.lane_id,
                )
            )
            return passed

    return []
