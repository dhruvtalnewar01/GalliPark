import type {
  BenchmarkArmResult,
  BenchmarkMetricSummary,
  BenchmarkRequest,
  BenchmarkResponse,
  CorridorFilter,
  CrowdSignalRequest,
  CrowdSignalResponse,
  DirectHoldRequest,
  DisputeCreateRequest,
  DisputeOut,
  DisputesListResponse,
  EventsResponse,
  FindParkingAssignedResponse,
  FindParkingRequest,
  FindParkingResponse,
  HealthResponse,
  HoldActionResponse,
  LaneEventRecord,
  LaneRecord,
  LanesResponse,
  NmcAuthSessionResponse,
  ProposalCreateRequest,
  ProposalOut,
  ProposalReviewResponse,
  ProposalsListResponse,
  SignalSource,
  StewardDirectoryItem,
  StewardPulseRequest,
  StewardPulseResponse,
  StewardsResponse,
  VehicleType,
} from "./types";

const DEFAULT_API_BASE = "http://localhost:8000";
const DEFAULT_WS_BASE = "ws://localhost:8000";

export function getApiBaseUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_API_BASE_URL?.trim().replace(/\/+$/, "");
  if (explicit) {
    return explicit;
  }
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host !== "localhost" && host !== "127.0.0.1") {
      return "";
    }
  }
  return DEFAULT_API_BASE;
}

export function getWsBaseUrl(): string | null {
  const explicitWs = process.env.NEXT_PUBLIC_WS_BASE_URL?.trim().replace(/\/+$/, "");
  if (explicitWs) {
    return explicitWs;
  }
  const api = getApiBaseUrl();
  if (!api) {
    return null;
  }
  if (api.startsWith("https://")) {
    return api.replace(/^https:\/\//, "wss://");
  }
  if (api.startsWith("http://")) {
    return api.replace(/^http:\/\//, "ws://");
  }
  return DEFAULT_WS_BASE;
}

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

async function parseErrorDetail(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as Record<string, unknown>;
    if (typeof data.detail === "string" && data.detail.trim()) {
      return data.detail;
    }
    if (typeof data.message === "string" && data.message.trim()) {
      return data.message;
    }
    if (typeof data.error === "string" && data.error.trim()) {
      return data.error;
    }
  } catch {
    // Non-JSON response body
  }
  return res.statusText || `HTTP ${res.status}`;
}

async function requestJson<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const url = `${getApiBaseUrl()}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body instanceof FormData
          ? {}
          : { "Content-Type": "application/json" }),
        ...(init?.headers ?? {}),
      },
      cache: "no-store",
    });
  } catch {
    throw new ApiError(
      0,
      "Backend service is unreachable. Verify the FastAPI server and retry."
    );
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new ApiError(res.status, detail);
  }

  return (await res.json()) as T;
}

function normalizeLane(raw: Record<string, unknown>): LaneRecord {
  const allowedVehiclesRaw = raw.allowed_vehicles;
  let allowedVehicles: VehicleType[] = [];
  if (Array.isArray(allowedVehiclesRaw)) {
    allowedVehicles = allowedVehiclesRaw.filter(
      (v): v is VehicleType => v === "2W" || v === "4W"
    );
  } else {
    if (raw.allowed_2w === true) allowedVehicles.push("2W");
    if (raw.allowed_4w === true) allowedVehicles.push("4W");
    if (allowedVehicles.length === 0) allowedVehicles.push("2W");
  }

  const rawGeom = (raw.geometry ?? {}) as {
    type?: string;
    coordinates?: unknown[];
  };
  const coords: [number, number][] = Array.isArray(rawGeom.coordinates)
    ? rawGeom.coordinates
        .filter(
          (pair): pair is [number, number] =>
            Array.isArray(pair) &&
            pair.length >= 2 &&
            typeof pair[0] === "number" &&
            typeof pair[1] === "number"
        )
        .map((pair) => [pair[0], pair[1]])
    : [];

  const rawEntry = (raw.entry_point ?? {}) as { lat?: number; lng?: number };
  const entryLat =
    typeof rawEntry.lat === "number"
      ? rawEntry.lat
      : coords[0]?.[1] ?? 21.1458;
  const entryLng =
    typeof rawEntry.lng === "number"
      ? rawEntry.lng
      : coords[0]?.[0] ?? 79.0801;

  const signalSource: SignalSource =
    raw.signal_source === "LIVE_PULSE" ? "LIVE_PULSE" : "BASELINE";

  return {
    lane_id: String(raw.lane_id ?? ""),
    name: String(raw.name ?? ""),
    corridor: (raw.corridor as LaneRecord["corridor"]) ?? "sitabuldi",
    landmark_anchor: String(raw.landmark_anchor ?? ""),
    verification_status:
      (raw.verification_status as LaneRecord["verification_status"]) ??
      "unverified",
    rule_citation: String(raw.rule_citation ?? ""),
    allowed_vehicles: allowedVehicles,
    road_width_m: Number(raw.road_width_m ?? 0),
    total_capacity: Number(raw.total_capacity ?? 0),
    residential_cap_ratio: Number(raw.residential_cap_ratio ?? 0.85),
    effective_free: Number(raw.effective_free ?? 0),
    active_soft_holds: Number(raw.active_soft_holds ?? 0),
    confidence: (raw.confidence as LaneRecord["confidence"]) ?? "MEDIUM",
    signal_source: signalSource,
    last_signal_age_sec: Number(raw.last_signal_age_sec ?? 0),
    is_blocked: Boolean(raw.is_blocked),
    parity_mode: raw.parity_mode as LaneRecord["parity_mode"],
    steward_id: typeof raw.steward_id === "string" ? raw.steward_id : null,
    steward_name:
      typeof raw.steward_name === "string" ? raw.steward_name : null,
    steward_trust_score:
      typeof raw.steward_trust_score === "number"
        ? raw.steward_trust_score
        : null,
    geometry: {
      type: "LineString",
      coordinates: coords,
    },
    entry_point: {
      lat: entryLat,
      lng: entryLng,
    },
  };
}

export async function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/v1/health");
}

export async function fetchLanes(
  corridor: CorridorFilter = "all",
  vehicleType?: VehicleType
): Promise<LanesResponse> {
  const params = new URLSearchParams({ corridor });
  if (vehicleType) {
    params.set("vehicle_type", vehicleType);
  }
  const data = await requestJson<{
    corridor: CorridorFilter;
    ist_date: string;
    parity_rule: LanesResponse["parity_rule"];
    generated_at: string;
    lanes: Record<string, unknown>[];
  }>(`/api/v1/lanes?${params.toString()}`);

  return {
    corridor: data.corridor,
    ist_date: data.ist_date,
    parity_rule: data.parity_rule,
    generated_at: data.generated_at,
    lanes: Array.isArray(data.lanes) ? data.lanes.map(normalizeLane) : [],
  };
}

export async function findParking(
  payload: FindParkingRequest
): Promise<FindParkingResponse> {
  return requestJson<FindParkingResponse>("/api/v1/tools/find-parking", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export const findParkingDirect = findParking;

export async function createDirectHold(
  payload: DirectHoldRequest
): Promise<FindParkingAssignedResponse> {
  return requestJson<FindParkingAssignedResponse>("/api/v1/holds/direct", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function confirmHold(
  holdId: string,
  sessionId: string
): Promise<HoldActionResponse> {
  return requestJson<HoldActionResponse>(
    `/api/v1/holds/${encodeURIComponent(holdId)}/confirm`,
    {
      method: "POST",
      body: JSON.stringify({ session_id: sessionId }),
    }
  );
}

export async function releaseHold(
  holdId: string,
  sessionId: string
): Promise<HoldActionResponse> {
  return requestJson<HoldActionResponse>(
    `/api/v1/holds/${encodeURIComponent(holdId)}/release`,
    {
      method: "POST",
      body: JSON.stringify({ session_id: sessionId }),
    }
  );
}

export async function submitCrowdSignal(
  laneId: string,
  payload: CrowdSignalRequest
): Promise<CrowdSignalResponse> {
  return requestJson<CrowdSignalResponse>(
    `/api/v1/lanes/${encodeURIComponent(laneId)}/crowd-signal`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchStewards(): Promise<StewardDirectoryItem[]> {
  const data = await requestJson<StewardsResponse>("/api/v1/stewards");
  return Array.isArray(data.stewards) ? data.stewards : [];
}

export async function fetchLaneEvents(
  corridor: CorridorFilter = "all",
  limit = 30
): Promise<LaneEventRecord[]> {
  const params = new URLSearchParams({
    corridor,
    limit: String(limit),
  });
  const data = await requestJson<EventsResponse | LaneEventRecord[]>(
    `/api/v1/events?${params.toString()}`
  );
  if (Array.isArray(data)) return data;
  return Array.isArray(data.events) ? data.events : [];
}

export async function submitStewardPulse(
  payload: StewardPulseRequest,
  stewardToken?: string
): Promise<StewardPulseResponse> {
  const headers: Record<string, string> = {};
  if (stewardToken && stewardToken.trim()) {
    headers["x-steward-token"] = stewardToken.trim();
  }
  return requestJson<StewardPulseResponse>("/api/v1/stewards/pulse", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
}

export async function toggleLaneBlockage(
  laneId: string,
  isBlocked: boolean,
  reason = "NMC console policy override"
): Promise<{ lane_id: string; is_blocked: boolean }> {
  const encoded = encodeURIComponent(laneId);
  try {
    return await requestJson<{ lane_id: string; is_blocked: boolean }>(
      `/api/v1/lanes/${encoded}/block`,
      {
        method: "POST",
        body: JSON.stringify({ is_blocked: isBlocked, reason }),
      }
    );
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 405)) {
      return requestJson<{ lane_id: string; is_blocked: boolean }>(
        `/api/v1/lanes/${encoded}/toggle-block`,
        {
          method: "POST",
          body: JSON.stringify({ is_blocked: isBlocked, reason }),
        }
      );
    }
    throw err;
  }
}

export async function fetchContributions(
  corridor = "all",
  status = "all"
): Promise<ProposalOut[]> {
  const params = new URLSearchParams({ corridor, status });
  const data = await requestJson<ProposalsListResponse>(
    `/api/v1/contributions?${params.toString()}`
  );
  return Array.isArray(data.proposals) ? data.proposals : [];
}

export async function createContribution(
  payload: ProposalCreateRequest
): Promise<ProposalOut> {
  return requestJson<ProposalOut>("/api/v1/contributions", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function voteContribution(
  proposalId: string,
  vote: "UPVOTE" | "RISK_FLAG"
): Promise<ProposalOut> {
  return requestJson<ProposalOut>(
    `/api/v1/contributions/${encodeURIComponent(proposalId)}/vote`,
    {
      method: "POST",
      body: JSON.stringify({ vote }),
    }
  );
}

export async function reviewProposal(
  proposalId: string,
  decision: "APPROVE" | "REJECT",
  reviewNote = ""
): Promise<ProposalReviewResponse> {
  return requestJson<ProposalReviewResponse>(
    `/api/v1/nmc/proposals/${encodeURIComponent(proposalId)}/review`,
    {
      method: "POST",
      body: JSON.stringify({ decision, review_note: reviewNote }),
    }
  );
}

export async function fetchDisputes(limit = 50): Promise<DisputeOut[]> {
  const data = await requestJson<DisputesListResponse>(
    `/api/v1/disputes?limit=${encodeURIComponent(String(limit))}`
  );
  return Array.isArray(data.disputes) ? data.disputes : [];
}

export async function createDispute(
  payload: DisputeCreateRequest
): Promise<DisputeOut> {
  return requestJson<DisputeOut>("/api/v1/disputes", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function loginNmcAuthority(
  identifier: string,
  password: string
): Promise<NmcAuthSessionResponse> {
  return requestJson<NmcAuthSessionResponse>("/api/v1/nmc/auth/login", {
    method: "POST",
    body: JSON.stringify({ identifier, password }),
  });
}

export async function verifyNmcSession(
  token: string
): Promise<NmcAuthSessionResponse> {
  return requestJson<NmcAuthSessionResponse>("/api/v1/nmc/auth/session", {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
}

function readMetricSummary(
  arm: Record<string, unknown>,
  keys: string[]
): BenchmarkMetricSummary {
  for (const key of keys) {
    const val = arm[key];
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>;
      return {
        mean: Number(obj.mean ?? 0),
        p95: Number(obj.p95 ?? 0),
        std: Number(obj.std ?? 0),
      };
    }
    if (typeof val === "number") {
      return {
        mean: val,
        p95: Number(arm[`${key}_p95`] ?? val),
        std: Number(arm[`${key}_std`] ?? 0),
      };
    }
  }
  return { mean: 0, p95: 0, std: 0 };
}

function normalizeArmResult(raw: unknown): BenchmarkArmResult {
  const arm = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  return {
    search_time_sec: readMetricSummary(arm, [
      "search_time_sec",
      "mean_search_time_sec",
      "search_time_s",
    ]),
    main_street_overflow_pct: readMetricSummary(arm, [
      "main_street_overflow_pct",
      "main_street_overflow_rate",
      "overflow_rate_pct",
    ]),
    failed_arrival_pct: readMetricSummary(arm, [
      "failed_arrival_pct",
      "failed_arrival_rate",
      "thundering_herd_failed_pct",
    ]),
    policy_violation_pct: readMetricSummary(arm, [
      "policy_violation_pct",
      "policy_violation_rate",
    ]),
  };
}

export async function runBenchmark(
  payload: BenchmarkRequest
): Promise<BenchmarkResponse> {
  const raw = await requestJson<Record<string, unknown>>(
    "/api/v1/benchmark/run",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );

  return {
    corridor: (raw.corridor as CorridorFilter) ?? payload.corridor,
    seed_start: Number(raw.seed_start ?? payload.seed_start),
    seed_count: Number(raw.seed_count ?? payload.seed_count),
    arrivals: Number(raw.arrivals ?? payload.arrivals),
    generated_at:
      typeof raw.generated_at === "string"
        ? raw.generated_at
        : new Date().toISOString(),
    baseline_status_quo: normalizeArmResult(
      raw.baseline_status_quo ?? raw.status_quo
    ),
    baseline_static_map: normalizeArmResult(
      raw.baseline_static_map ?? raw.static_map
    ),
    galipark_orchestrated: normalizeArmResult(
      raw.galipark_orchestrated ?? raw.galipark
    ),
  };
}
