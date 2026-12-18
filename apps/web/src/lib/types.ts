export type CorridorSlug = "sitabuldi" | "dharampeth" | "sadar" | "other";
export type CorridorFilter = CorridorSlug | "all";
export type VehicleType = "2W" | "4W";
export type LanguageHint = "auto" | "mr" | "hi" | "en";
export type LanguageCode = "mr" | "hi" | "en";
export type ParityRule = "P1_ODD" | "P2_EVEN";
export type ParityMode = "BOTH" | "P1_ODD_ONLY" | "P2_EVEN_ONLY";
export type VerificationStatus =
  | "nmc_notified"
  | "field_audited"
  | "unverified"
  | "exclusion";
export type ConfidenceBand = "HIGH" | "MEDIUM" | "LOW";
export type SignalSource = "LIVE_PULSE" | "BASELINE";
export type StewardSignalType = "SPOTS_OPEN" | "NEAR_FULL" | "BLOCKED_INCIDENT";
export type CrowdSignalType = "STILL_OPEN" | "JUST_FILLED";
export type SignageType =
  | "P1_P2_BOARD"
  | "MARKED_PARKING"
  | "UNMARKED_SAFE_KERB";
export type ProposalStatus = "COMMUNITY_PENDING" | "APPROVED" | "REJECTED";

export interface HealthResponse {
  status: string;
  db: string;
  redis: string;
  ist_parity: ParityRule;
  active_lanes: number;
}

export interface LaneGeometry {
  type: "LineString";
  coordinates: [number, number][];
}

export interface EntryPoint {
  lat: number;
  lng: number;
}

export interface LaneRecord {
  lane_id: string;
  name: string;
  corridor: CorridorSlug;
  landmark_anchor: string;
  verification_status: VerificationStatus;
  rule_citation: string;
  allowed_vehicles: VehicleType[];
  road_width_m: number;
  total_capacity: number;
  residential_cap_ratio: number;
  effective_free: number;
  active_soft_holds: number;
  confidence: ConfidenceBand;
  signal_source: SignalSource;
  last_signal_age_sec: number;
  is_blocked: boolean;
  parity_mode?: ParityMode;
  steward_id?: string | null;
  steward_name?: string | null;
  steward_trust_score?: number | null;
  geometry: LaneGeometry;
  entry_point: EntryPoint;
}

export interface LanesResponse {
  corridor: CorridorFilter;
  ist_date: string;
  parity_rule: ParityRule;
  generated_at: string;
  lanes: LaneRecord[];
}

export interface AssignedLaneDetail {
  lane_id: string;
  name: string;
  landmark_anchor: string;
  walk_distance_m: number;
  walk_minutes?: number | null;
  rule_citation: string;
  parity_verified: ParityRule;
  effective_free_after_hold: number;
  confidence: ConfidenceBand;
  signal_source: SignalSource;
  maps_deep_link: string;
  entry_point?: EntryPoint | null;
  origin_anchor?: EntryPoint | null;
  signal_age_sec?: number | null;
}

export interface FindParkingRequest {
  session_id: string;
  landmark_query: string;
  vehicle_type: VehicleType;
  duration_mins: number;
  language: LanguageCode;
  driver_lat?: number;
  driver_lng?: number;
}

export interface DirectHoldRequest {
  lane_id: string;
  vehicle_type: VehicleType;
  session_id: string;
  duration_mins?: number;
  language?: LanguageCode;
  origin_lat?: number;
  origin_lng?: number;
}

export interface FindParkingAssignedResponse {
  status: "ASSIGNED";
  hold_id: string;
  hold_expires_at: string;
  resolved_landmark: string;
  assigned_lane: AssignedLaneDetail;
  spoken_reply: string;
}

export interface FindParkingFullResponse {
  status: "CORRIDOR_FULL";
  reason: string;
  nearest_overflow_lot: string;
  spoken_reply: string;
  resolved_landmark?: string | null;
}

export type FindParkingResponse =
  | FindParkingAssignedResponse
  | FindParkingFullResponse;

export interface HoldActionResponse {
  hold_id: string;
  state: "ACTIVE_PARK" | "RELEASED";
  lane_id: string;
  effective_free: number;
}

export interface ActiveParkStorage {
  hold_id: string;
  hold_expires_at: string;
  checked_in_at: string;
  vehicle_type: VehicleType;
  resolved_landmark: string;
  assigned_lane: AssignedLaneDetail;
}

export interface StewardPulseRequest {
  steward_id: string;
  lane_id: string;
  signal_type: StewardSignalType;
  reported_free_count: number;
  raw_transcript?: string;
}

export interface StewardPulseResponse {
  accepted: boolean;
  trust_weight_applied: number;
  clamped: boolean;
  new_effective_free: number;
  updated_at: string;
  message?: string | null;
}

export interface StewardDirectoryItem {
  steward_id: string;
  display_name: string;
  assigned_lane_id: string;
  trust_score: number;
  steward_token: string;
}

export interface StewardsResponse {
  stewards: StewardDirectoryItem[];
}

export interface CrowdSignalRequest {
  signal: CrowdSignalType;
  session_id: string;
}

export interface CrowdSignalResponse {
  accepted: boolean;
  lane_id: string;
  signal: CrowdSignalType;
  trust_weight_applied: number;
  effective_free: number;
  signal_source: SignalSource;
  last_signal_age_sec: number;
  updated_at: string;
}

export interface ProposalCreateRequest {
  corridor: CorridorSlug;
  lane_name: string;
  landmark_anchor?: string;
  entry_point: EntryPoint;
  geometry?: LaneGeometry | null;
  road_width_m?: number;
  allowed_2w: boolean;
  allowed_4w: boolean;
  estimated_capacity?: number;
  signage_type?: SignageType;
  notes?: string;
  contributor_name?: string;
  photo_data_url?: string | null;
}

export interface ProposalOut {
  proposal_id: string;
  corridor: CorridorSlug;
  lane_name: string;
  landmark_anchor: string;
  entry_point: EntryPoint;
  geometry: LaneGeometry;
  road_width_m: number;
  allowed_2w: boolean;
  allowed_4w: boolean;
  estimated_capacity: number;
  signage_type: SignageType;
  notes: string;
  contributor_name: string;
  photo_data_url?: string | null;
  upvotes: number;
  risk_flags: number;
  status: ProposalStatus;
  review_note?: string | null;
  created_at: string;
  reviewed_at?: string | null;
}

export interface ProposalsListResponse {
  proposals: ProposalOut[];
}

export interface ProposalReviewResponse {
  proposal: ProposalOut;
  promoted_lane_id?: string | null;
}

export interface DisputeCreateRequest {
  lane_id: string;
  session_id: string;
  vehicle_type: VehicleType;
  note: string;
}

export interface DisputeOut {
  dispute_id: string;
  lane_id: string;
  lane_name?: string | null;
  corridor?: string | null;
  session_id: string;
  vehicle_type: VehicleType;
  note: string;
  created_at: string;
}

export interface DisputesListResponse {
  disputes: DisputeOut[];
}

export interface NmcLoginRequest {
  identifier: string;
  password: string;
}

export interface NmcAuthSessionResponse {
  authenticated: boolean;
  token: string;
  badge_id: string;
  officer_name: string;
  jurisdiction: string;
  expires_at: string;
}

export interface LaneEventRecord {
  event_id?: number | string;
  lane_id: string;
  event_type:
    | "SOFT_HOLD"
    | "CHECK_IN"
    | "RELEASE"
    | "STEWARD_PULSE"
    | "STEWARD_CLAMPED"
    | "ANTI_SPOOF_FLAG"
    | "BLOCK_TOGGLE"
    | "CROWD_SIGNAL"
    | "PROPOSAL_APPROVED"
    | "DISPUTE_FILED"
    | string;
  delta?: number;
  source_id?: string;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface EventsResponse {
  events: LaneEventRecord[];
}

export interface CorridorSocketEvent {
  type:
    | "LANE_UPDATE"
    | "STEWARD_PULSE"
    | "STEWARD_CLAMPED"
    | "SOFT_HOLD"
    | "CHECK_IN"
    | "RELEASE"
    | "BLOCK_TOGGLE"
    | "ANTI_SPOOF_FLAG"
    | "CROWD_SIGNAL"
    | "PROPOSAL_APPROVED"
    | "DISPUTE_FILED"
    | "SESSION_ASSIGNMENT"
    | "PING";
  lane_id?: string;
  corridor?: CorridorSlug;
  effective_free?: number;
  active_soft_holds?: number;
  is_blocked?: boolean;
  confidence?: ConfidenceBand;
  signal_source?: SignalSource;
  last_signal_age_sec?: number;
  steward_id?: string;
  clamped?: boolean;
  trust_weight_applied?: number;
  source?: string;
  detail?: string;
  timestamp: string;
  payload?: unknown;
}

export interface BenchmarkRequest {
  corridor: CorridorFilter;
  seed_start: number;
  seed_count: number;
  arrivals: number;
}

export interface BenchmarkMetricSummary {
  mean: number;
  p95: number;
  std: number;
}

export interface BenchmarkArmResult {
  search_time_sec: BenchmarkMetricSummary;
  main_street_overflow_pct: BenchmarkMetricSummary;
  failed_arrival_pct: BenchmarkMetricSummary;
  policy_violation_pct: BenchmarkMetricSummary;
}

export interface BenchmarkResponse {
  corridor: CorridorFilter;
  seed_start: number;
  seed_count: number;
  arrivals: number;
  generated_at: string;
  baseline_status_quo: BenchmarkArmResult;
  baseline_static_map: BenchmarkArmResult;
  galipark_orchestrated: BenchmarkArmResult;
}
