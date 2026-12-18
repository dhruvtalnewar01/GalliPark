"""Pydantic v2 request and response schemas aligned with docs/PRD.md & docs/PRD_V2.md."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

CorridorSlug = Literal["sitabuldi", "dharampeth", "sadar", "other"]
CorridorFilter = Literal["sitabuldi", "dharampeth", "sadar", "other", "all"]
VehicleType = Literal["2W", "4W"]
ParityRule = Literal["P1_ODD", "P2_EVEN"]
ParityMode = Literal["BOTH", "P1_ODD_ONLY", "P2_EVEN_ONLY"]
VerificationStatus = Literal["nmc_notified", "field_audited", "unverified", "exclusion"]
ConfidenceBand = Literal["HIGH", "MEDIUM", "LOW"]
SignalSource = Literal["LIVE_PULSE", "BASELINE"]
StewardSignalType = Literal["SPOTS_OPEN", "NEAR_FULL", "BLOCKED_INCIDENT"]
CrowdSignalType = Literal["STILL_OPEN", "JUST_FILLED"]
SignageType = Literal["P1_P2_BOARD", "MARKED_PARKING", "UNMARKED_SAFE_KERB"]
ProposalStatus = Literal["COMMUNITY_PENDING", "APPROVED", "REJECTED"]
LanguageCode = Literal["mr", "hi", "en"]


class HealthResponse(BaseModel):
    status: str
    db: str
    redis: str
    ist_parity: ParityRule
    active_lanes: int


class LaneGeometry(BaseModel):
    type: Literal["LineString"] = "LineString"
    coordinates: list[list[float]]


class EntryPoint(BaseModel):
    lat: float
    lng: float


class LaneOut(BaseModel):
    lane_id: str
    name: str
    corridor: CorridorSlug
    landmark_anchor: str
    verification_status: VerificationStatus
    rule_citation: str
    allowed_vehicles: list[VehicleType]
    road_width_m: float
    total_capacity: int
    residential_cap_ratio: float
    effective_free: int
    active_soft_holds: int
    confidence: ConfidenceBand
    signal_source: SignalSource = "BASELINE"
    last_signal_age_sec: int
    is_blocked: bool
    parity_mode: ParityMode
    steward_id: str | None = None
    steward_name: str | None = None
    steward_trust_score: float | None = None
    geometry: LaneGeometry
    entry_point: EntryPoint


class LanesResponse(BaseModel):
    corridor: CorridorFilter
    ist_date: str
    parity_rule: ParityRule
    generated_at: str
    lanes: list[LaneOut]


class BlockToggleRequest(BaseModel):
    is_blocked: bool


class BlockToggleResponse(BaseModel):
    lane_id: str
    is_blocked: bool


class CrowdSignalRequest(BaseModel):
    signal: CrowdSignalType
    session_id: str = Field(default="driver_crowd", min_length=1)


class CrowdSignalResponse(BaseModel):
    accepted: bool = True
    lane_id: str
    signal: CrowdSignalType
    trust_weight_applied: float
    effective_free: int
    signal_source: SignalSource
    last_signal_age_sec: int
    updated_at: str


class LaneEventOut(BaseModel):
    event_id: int
    lane_id: str
    event_type: str
    delta: int
    source_id: str
    metadata: dict[str, Any]
    created_at: str


class LaneEventsResponse(BaseModel):
    events: list[LaneEventOut]


class FindParkingRequest(BaseModel):
    session_id: str = Field(default="sess_default", min_length=1)
    landmark_query: str = Field(..., min_length=1)
    vehicle_type: VehicleType
    duration_mins: int = Field(default=45, ge=5, le=720)
    language: LanguageCode = "en"
    driver_lat: float | None = None
    driver_lng: float | None = None


class DirectHoldRequest(BaseModel):
    lane_id: str = Field(..., min_length=1)
    vehicle_type: VehicleType
    session_id: str = Field(default="sess_direct", min_length=1)
    duration_mins: int = Field(default=45, ge=5, le=720)
    language: LanguageCode = "en"
    origin_lat: float | None = None
    origin_lng: float | None = None


class AssignedLaneDetail(BaseModel):
    lane_id: str
    name: str
    landmark_anchor: str
    walk_distance_m: int
    walk_minutes: int | None = None
    rule_citation: str
    parity_verified: ParityRule
    effective_free_after_hold: int
    confidence: ConfidenceBand
    signal_source: SignalSource = "BASELINE"
    maps_deep_link: str
    entry_point: EntryPoint | None = None
    origin_anchor: EntryPoint | None = None
    signal_age_sec: int | None = None


class FindParkingAssignedResponse(BaseModel):
    status: Literal["ASSIGNED"] = "ASSIGNED"
    hold_id: str
    hold_expires_at: str
    resolved_landmark: str
    assigned_lane: AssignedLaneDetail
    spoken_reply: str


class FindParkingFullResponse(BaseModel):
    status: Literal["CORRIDOR_FULL"] = "CORRIDOR_FULL"
    reason: str
    nearest_overflow_lot: str
    spoken_reply: str
    resolved_landmark: str | None = None


FindParkingResponse = FindParkingAssignedResponse | FindParkingFullResponse


class HoldActionRequest(BaseModel):
    session_id: str | None = None


class HoldActionResponse(BaseModel):
    hold_id: str
    state: Literal["ACTIVE_PARK", "RELEASED"]
    lane_id: str
    effective_free: int


class VoiceHoldActionRequest(BaseModel):
    action: Literal["CONFIRM_PARKED", "RELEASE_HOLD"]
    hold_id: str = Field(..., min_length=1)
    session_id: str | None = None


class StewardOut(BaseModel):
    steward_id: str
    display_name: str
    assigned_lane_id: str
    trust_score: float
    steward_token: str


class StewardsListResponse(BaseModel):
    stewards: list[StewardOut]


class StewardPulseRequest(BaseModel):
    steward_id: str = Field(..., min_length=1)
    lane_id: str = Field(..., min_length=1)
    signal_type: StewardSignalType
    reported_free_count: int = Field(..., ge=0, le=200)
    raw_transcript: str | None = None


class StewardPulseResponse(BaseModel):
    accepted: bool
    trust_weight_applied: float
    clamped: bool
    new_effective_free: int
    updated_at: str
    message: str | None = None


class FallbackTurnResponse(BaseModel):
    transcript: str
    assignment: FindParkingResponse | None = None
    spoken_reply: str | None = None
    tts_audio_base64: str | None = None


class ProposalCreateRequest(BaseModel):
    corridor: CorridorSlug
    lane_name: str = Field(..., min_length=2, max_length=120)
    landmark_anchor: str = Field(default="", max_length=160)
    entry_point: EntryPoint
    geometry: LaneGeometry | None = None
    road_width_m: float = Field(default=4.8, gt=0, le=30)
    allowed_2w: bool = True
    allowed_4w: bool = False
    estimated_capacity: int = Field(default=12, ge=2, le=60)
    signage_type: SignageType = "UNMARKED_SAFE_KERB"
    notes: str = Field(default="", max_length=500)
    contributor_name: str = Field(default="Nagpur Citizen", max_length=80)
    photo_data_url: str | None = Field(default=None, max_length=900000)

    @field_validator("photo_data_url")
    @classmethod
    def validate_photo_data_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        lower = cleaned.lower()
        allowed_prefixes = (
            "data:image/jpeg;base64,",
            "data:image/jpg;base64,",
            "data:image/png;base64,",
            "data:image/webp;base64,",
            "https://",
        )
        if not lower.startswith(allowed_prefixes):
            raise ValueError(
                "photo_data_url must be a base64 jpeg/jpg/png/webp data URI or an https:// URL."
            )
        return cleaned


class ProposalOut(BaseModel):
    proposal_id: str
    corridor: CorridorSlug
    lane_name: str
    landmark_anchor: str
    entry_point: EntryPoint
    geometry: LaneGeometry
    road_width_m: float
    allowed_2w: bool
    allowed_4w: bool
    estimated_capacity: int
    signage_type: SignageType
    notes: str
    contributor_name: str
    photo_data_url: str | None = None
    upvotes: int
    risk_flags: int
    status: ProposalStatus
    review_note: str | None = None
    created_at: str
    reviewed_at: str | None = None


class ProposalsListResponse(BaseModel):
    proposals: list[ProposalOut]


class ProposalVoteRequest(BaseModel):
    vote: Literal["UPVOTE", "RISK_FLAG"]


class ProposalReviewRequest(BaseModel):
    decision: Literal["APPROVE", "REJECT"]
    review_note: str = Field(default="", max_length=500)


class ProposalReviewResponse(BaseModel):
    proposal: ProposalOut
    promoted_lane_id: str | None = None


class DisputeCreateRequest(BaseModel):
    lane_id: str = Field(..., min_length=1)
    session_id: str = Field(default="sess_dispute", min_length=1)
    vehicle_type: VehicleType
    note: str = Field(..., min_length=3, max_length=500)


class DisputeOut(BaseModel):
    dispute_id: str
    lane_id: str
    lane_name: str | None = None
    corridor: str | None = None
    session_id: str
    vehicle_type: VehicleType
    note: str
    created_at: str


class DisputesListResponse(BaseModel):
    disputes: list[DisputeOut]


class NmcLoginRequest(BaseModel):
    identifier: str = Field(..., min_length=1, max_length=160)
    password: str = Field(..., min_length=1, max_length=160)


class NmcAuthSessionResponse(BaseModel):
    authenticated: bool = True
    token: str
    badge_id: str
    officer_name: str
    jurisdiction: str
    expires_at: str


class BenchmarkRequest(BaseModel):
    corridor: CorridorFilter = "sitabuldi"
    seed_start: int = Field(default=100, ge=0, le=100000)
    seed_count: int = Field(default=10, ge=1, le=50)
    arrivals: int = Field(default=1200, ge=50, le=10000)


class BenchmarkMetricSummary(BaseModel):
    mean: float
    p95: float
    std: float


class BenchmarkArmResult(BaseModel):
    search_time_sec: BenchmarkMetricSummary
    main_street_overflow_pct: BenchmarkMetricSummary
    failed_arrival_pct: BenchmarkMetricSummary
    policy_violation_pct: BenchmarkMetricSummary


class BenchmarkResponse(BaseModel):
    corridor: CorridorFilter
    seed_start: int
    seed_count: int
    arrivals: int
    generated_at: str
    baseline_status_quo: BenchmarkArmResult
    baseline_static_map: BenchmarkArmResult
    galipark_orchestrated: BenchmarkArmResult
