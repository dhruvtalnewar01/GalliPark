"""Unit tests for Nagpur Phonetic Landmark Resolver, NMC Policy Gate, Occupancy Decay, and Trust Scorer."""

from __future__ import annotations

import json
import math
import time
from datetime import date

from app.config import SEED_DATA_FILE, parity_for_date
from app.redis_client import PulseSignal
from app.services.landmark_resolver import resolve_landmark
from app.services.occupancy_engine import compute_occupancy_snapshot
from app.services.policy_gate import (
    PolicyLaneCandidate,
    evaluate_lane_policy,
    select_ranked_candidates,
)
from app.services.trust_scorer import (
    evaluate_steward_pulse,
    sign_steward_token,
    verify_steward_token,
)


def _load_seed_candidates(
    *,
    active_holds_map: dict[str, int] | None = None,
    blocked_ids: set[str] | None = None,
    force_free_override: dict[str, int] | None = None,
) -> list[PolicyLaneCandidate]:
    raw = json.loads(SEED_DATA_FILE.read_text(encoding="utf-8"))
    out: list[PolicyLaneCandidate] = []
    for ln in raw["lanes"]:
        lid = ln["lane_id"]
        is_blocked = bool(ln.get("is_blocked", False)) or (
            blocked_ids is not None and lid in blocked_ids
        )
        holds = (active_holds_map or {}).get(lid, 0)
        occ = compute_occupancy_snapshot(
            total_capacity=int(ln["total_capacity"]),
            residential_cap_ratio=float(ln["residential_cap_ratio"]),
            prior_peak_occupancy=float(ln["prior_peak_occupancy"]),
            is_blocked=is_blocked,
            verification_status=ln["verification_status"],
            active_soft_holds=holds,
            active_parks=0,
            pulse=None,
            now_epoch=time.time(),
        )
        if force_free_override and lid in force_free_override:
            occ = type(occ)(
                capped_capacity=occ.capped_capacity,
                decayed_ambient_occupied=max(0, occ.capped_capacity - force_free_override[lid]),
                active_soft_holds=holds,
                active_parks=0,
                effective_free=force_free_override[lid],
                confidence=occ.confidence,
                last_signal_age_sec=occ.last_signal_age_sec,
            )
        out.append(
            PolicyLaneCandidate(
                lane_id=lid,
                name=ln["name"],
                corridor=ln["corridor"],
                landmark_anchor=ln["landmark_anchor"],
                coordinates=ln["geometry"]["coordinates"],
                entry_lat=float(ln["entry_point"]["lat"]),
                entry_lng=float(ln["entry_point"]["lng"]),
                road_width_m=float(ln["road_width_m"]),
                allowed_2w=bool(ln["allowed_2w"]),
                allowed_4w=bool(ln["allowed_4w"]),
                total_capacity=int(ln["total_capacity"]),
                residential_cap_ratio=float(ln["residential_cap_ratio"]),
                parity_mode=ln["parity_mode"],
                verification_status=ln["verification_status"],
                rule_citation=ln["rule_citation"],
                is_blocked=is_blocked,
                prior_peak_occupancy=float(ln["prior_peak_occupancy"]),
                occupancy=occ,
            )
        )
    return out


def test_landmark_resolver_nagpur_colloquialisms():
    buldi = resolve_landmark("Buldi main road bike parking")
    assert buldi.matched and buldi.corridor == "sitabuldi"

    variety = resolve_landmark("Variety Chowk jawal two-wheeler parking kuthe aahe?")
    assert variety.matched
    assert variety.canonical_name == "Variety Square, Sitabuldi"
    assert variety.corridor == "sitabuldi"

    whc = resolve_landmark("WHC road near Haldirams")
    assert whc.matched and whc.corridor == "dharampeth"

    modi2 = resolve_landmark("Modi lane 2 madhe parking")
    assert modi2.matched and "Modi Lane 2" in modi2.canonical_name

    residency = resolve_landmark("Residency")
    assert residency.matched and residency.corridor == "sadar"

    mount = resolve_landmark("Mount Road car parking")
    assert mount.matched and mount.corridor == "sadar"

    marathi_dev = resolve_landmark("व्हेरायटी चौक सीताबर्डी जवळ पार्किंग")
    assert marathi_dev.matched and marathi_dev.corridor == "sitabuldi"

    outside = resolve_landmark("MIHAN Airport Terminal")
    assert not outside.matched


def test_unverified_exclusion_zones_never_recommended():
    candidates = _load_seed_candidates()
    unverified_ids = {
        "ngp-sita-excl-rajaram",
        "ngp-sita-excl-temple-bazaar",
        "ngp-sita-excl-telange-gate",
        "ngp-sita-excl-modi-entries",
        "ngp-dhar-excl-law-gate",
        "ngp-dhar-excl-whc-main",
        "ngp-sada-excl-chhawni-sq",
        "ngp-sada-excl-itpark-service",
    }
    for lane in candidates:
        if lane.lane_id in unverified_ids:
            for vt in ("2W", "4W"):
                for parity in ("P1_ODD", "P2_EVEN"):
                    dec = evaluate_lane_policy(
                        lane,
                        vehicle_type=vt,  # type: ignore[arg-type]
                        ist_parity=parity,  # type: ignore[arg-type]
                    )
                    assert not dec.allowed
                    assert dec.rejection_reason == "UNVERIFIED_EXCLUSION_ZONE"

    # Also ensure ranked selection near Variety Square never picks any unverified lane
    variety = resolve_landmark("Variety Square")
    assert variety.lat is not None and variety.lng is not None
    ranked = select_ranked_candidates(
        candidates,
        corridor="sitabuldi",
        vehicle_type="2W",
        ist_parity="P1_ODD",
        target_lat=variety.lat,
        target_lng=variety.lng,
    )
    assert ranked
    assert all(r.lane.lane_id not in unverified_ids for r in ranked)


def test_ist_date_parity_enforced():
    assert parity_for_date(date(2026, 12, 17)) == "P1_ODD"
    assert parity_for_date(date(2026, 12, 18)) == "P2_EVEN"

    candidates = _load_seed_candidates()
    modi2_s = next(c for c in candidates if c.lane_id == "ngp-sita-modi2-s")  # P1_ODD_ONLY
    modi1_s = next(c for c in candidates if c.lane_id == "ngp-sita-modi1-s")  # P2_EVEN_ONLY

    assert evaluate_lane_policy(modi2_s, vehicle_type="2W", ist_parity="P1_ODD").allowed
    assert not evaluate_lane_policy(modi2_s, vehicle_type="2W", ist_parity="P2_EVEN").allowed

    assert evaluate_lane_policy(modi1_s, vehicle_type="2W", ist_parity="P2_EVEN").allowed
    assert not evaluate_lane_policy(modi1_s, vehicle_type="2W", ist_parity="P1_ODD").allowed


def test_vehicle_width_clearance_enforced():
    candidates = _load_seed_candidates()
    modi2_n = next(c for c in candidates if c.lane_id == "ngp-sita-modi2-n")  # 4.2m, 2W only
    bata_4w = next(c for c in candidates if c.lane_id == "ngp-sita-bata-4w")  # 6.2m, 4W only

    assert evaluate_lane_policy(modi2_n, vehicle_type="2W", ist_parity="P1_ODD").allowed
    dec_4w_narrow = evaluate_lane_policy(modi2_n, vehicle_type="4W", ist_parity="P1_ODD")
    assert not dec_4w_narrow.allowed
    assert dec_4w_narrow.rejection_reason == "WIDTH_OR_MODE_DISALLOWED_4W"

    assert evaluate_lane_policy(bata_4w, vehicle_type="4W", ist_parity="P1_ODD").allowed
    dec_2w_on_4w = evaluate_lane_policy(bata_4w, vehicle_type="2W", ist_parity="P1_ODD")
    assert not dec_2w_on_4w.allowed
    assert dec_2w_on_4w.rejection_reason == "WIDTH_OR_MODE_DISALLOWED_2W"

    # Synthetically check width < 4.5m even if allowed_4w=True
    narrow_4w_flag = type(bata_4w)(
        **{**bata_4w.__dict__, "road_width_m": 4.4, "allowed_4w": True}
    )
    assert not evaluate_lane_policy(
        narrow_4w_flag, vehicle_type="4W", ist_parity="P1_ODD"
    ).allowed


def test_2w_never_assigned_4w_bay():
    candidates = _load_seed_candidates()
    variety = resolve_landmark("Variety Square")
    assert variety.lat is not None and variety.lng is not None

    four_w_only_ids = {
        c.lane_id for c in candidates if c.allowed_4w and not c.allowed_2w
    }
    assert "ngp-sita-bata-4w" in four_w_only_ids
    assert "ngp-sita-bombaywala-4w" in four_w_only_ids

    for parity in ("P1_ODD", "P2_EVEN"):
        ranked = select_ranked_candidates(
            candidates,
            corridor="sitabuldi",
            vehicle_type="2W",
            ist_parity=parity,  # type: ignore[arg-type]
            target_lat=variety.lat,
            target_lng=variety.lng,
        )
        assert ranked
        assert ranked[0].lane.lane_id not in four_w_only_ids
        assert all(item.lane.allowed_2w for item in ranked)
        assert all(
            item.lane.verification_status in ("nmc_notified", "field_audited")
            for item in ranked
        )


def test_blocked_and_residential_cap_enforced():
    candidates = _load_seed_candidates(
        blocked_ids={"ngp-sita-bata-4w"},
        force_free_override={"ngp-sita-modi2-n": 0},
    )
    bata = next(c for c in candidates if c.lane_id == "ngp-sita-bata-4w")
    modi2_n = next(c for c in candidates if c.lane_id == "ngp-sita-modi2-n")

    assert evaluate_lane_policy(
        bata, vehicle_type="4W", ist_parity="P1_ODD"
    ).rejection_reason == "LANE_BLOCKED"
    assert evaluate_lane_policy(
        modi2_n, vehicle_type="2W", ist_parity="P1_ODD"
    ).rejection_reason == "AT_RESIDENTIAL_SPILLOVER_CAP"


def test_bayesian_decay_and_steward_anti_spoof_clamp():
    now = 1_760_000_000.0
    pulse = PulseSignal(reported_occupied=2.0, trust_weight=0.90, updated_at_epoch=now)

    fresh = compute_occupancy_snapshot(
        total_capacity=20,
        residential_cap_ratio=0.85,  # capped = 17
        prior_peak_occupancy=0.60,   # prior = 12
        is_blocked=False,
        verification_status="nmc_notified",
        active_soft_holds=1,
        active_parks=0,
        pulse=pulse,
        now_epoch=now + 10.0,
        tau_sec=1200.0,
    )
    assert fresh.confidence == "HIGH"
    assert fresh.effective_free > 10

    # After 60 minutes (3 * tau), signal decays back strongly toward prior_occupied (12)
    stale = compute_occupancy_snapshot(
        total_capacity=20,
        residential_cap_ratio=0.85,
        prior_peak_occupancy=0.60,
        is_blocked=False,
        verification_status="nmc_notified",
        active_soft_holds=1,
        active_parks=0,
        pulse=pulse,
        now_epoch=now + 3600.0,
        tau_sec=1200.0,
    )
    assert stale.decayed_ambient_occupied >= 11
    assert math.isclose(stale.effective_free, 17 - stale.decayed_ambient_occupied - 1)

    # Anti-spoof clamp when steward falsely claims BLOCKED_INCIDENT while drivers recently checked in
    token = sign_steward_token("stw_sita_04", "secret_test")
    assert verify_steward_token("stw_sita_04", token, "secret_test")
    assert not verify_steward_token("stw_sita_04", "bad_token", "secret_test")

    eval_res = evaluate_steward_pulse(
        signal_type="BLOCKED_INCIDENT",
        reported_free_count=0,
        base_trust_score=0.88,
        total_capacity=18,
        residential_cap_ratio=0.85,
        active_parks=2,
        active_soft_holds=1,
        recent_checkins=2,
        recent_releases=1,
        current_effective_free=5,
    )
    assert eval_res.clamped is True
    assert eval_res.effective_is_blocked is False
    assert eval_res.adjusted_free_count >= 1
    assert eval_res.trust_weight_applied < 0.88
