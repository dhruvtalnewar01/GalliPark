"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  FileCheck2,
  Flag,
  Lock,
  LogOut,
  Play,
  RefreshCw,
  ShieldAlert,
  Unlock,
  X,
  XCircle,
} from "lucide-react";
import { NagpurVectorMap } from "@/components/map/NagpurVectorMap";
import {
  ApiError,
  fetchContributions,
  fetchDisputes,
  fetchLaneEvents,
  fetchLanes,
  reviewProposal,
  runBenchmark,
  toggleLaneBlockage,
} from "@/lib/api";
import { handlePointerOpticalMove } from "@/lib/pointer";
import { useCorridorSocket } from "@/hooks/useCorridorSocket";
import type {
  BenchmarkResponse,
  CorridorFilter,
  CorridorSocketEvent,
  DisputeOut,
  LaneEventRecord,
  LaneRecord,
  ParityRule,
  ProposalOut,
  SignageType,
} from "@/lib/types";

type ActiveTab = "operations" | "proposals" | "disputes" | "benchmark";

interface EventLogEntry {
  id: string;
  type: string;
  laneId: string;
  summary: string;
  isAntiSpoofAlert: boolean;
  timestamp: string;
}

const SIGNAGE_LABELS: Record<SignageType, string> = {
  P1_P2_BOARD: "P1 / P2 Board",
  MARKED_PARKING: "Marked Bay",
  UNMARKED_SAFE_KERB: "Safe Kerb",
};

function formatReduction(baseline: number, galipark: number): string {
  if (baseline <= 0) return "0.0%";
  const pct = ((baseline - galipark) / baseline) * 100;
  return `${pct >= 0 ? "-" : "+"}${Math.abs(pct).toFixed(1)}%`;
}

function isAntiSpoofEvent(
  eventType: string,
  metadata?: Record<string, unknown>,
  detail?: string,
  clampedFlag?: boolean
): boolean {
  if (eventType === "STEWARD_CLAMPED" || eventType === "ANTI_SPOOF_FLAG") {
    return true;
  }
  if (clampedFlag === true || metadata?.clamped === true) {
    return true;
  }
  if (metadata?.rejected === true || metadata?.spoof_rejected === true) {
    return true;
  }
  if (detail && /anti-spoof|clamped|spoof/i.test(detail)) {
    return true;
  }
  return false;
}

function formatIstDateTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function triggerFileDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export interface NmcOfficerBadge {
  officer_name: string;
  badge_id: string;
  jurisdiction: string;
}

interface BenchmarkPanelProps {
  officer?: NmcOfficerBadge;
  onSignOut?: () => void;
}

export function BenchmarkPanel({ officer, onSignOut }: BenchmarkPanelProps = {}) {
  const [activeTab, setActiveTab] = useState<ActiveTab>("operations");
  const [corridor, setCorridor] = useState<CorridorFilter>("sitabuldi");

  const [lanes, setLanes] = useState<LaneRecord[]>([]);
  const [istDate, setIstDate] = useState<string>("");
  const [parityRule, setParityRule] = useState<ParityRule | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedLaneId, setSelectedLaneId] = useState<string | null>(null);
  const [togglingLaneId, setTogglingLaneId] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [eventLog, setEventLog] = useState<EventLogEntry[]>([]);

  // Citizen Proposals + Disputes state
  const [proposals, setProposals] = useState<ProposalOut[]>([]);
  const [disputes, setDisputes] = useState<DisputeOut[]>([]);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<{
    src: string;
    title: string;
  } | null>(null);

  // Benchmark runner state (starts empty)
  const [benchCorridor, setBenchCorridor] =
    useState<CorridorFilter>("sitabuldi");
  const [seedCount, setSeedCount] = useState<number>(10);
  const [arrivals, setArrivals] = useState<number>(1200);
  const [benchRunning, setBenchRunning] = useState<boolean>(false);
  const [benchError, setBenchError] = useState<string | null>(null);
  const [benchResult, setBenchResult] = useState<BenchmarkResponse | null>(
    null
  );

  const mapDbEventToEntry = useCallback(
    (ev: LaneEventRecord): EventLogEntry => {
      const meta = ev.metadata ?? {};
      const parts: string[] = [];
      if (typeof meta.reason === "string" && meta.reason) {
        parts.push(meta.reason);
      }
      if (typeof meta.raw_transcript === "string" && meta.raw_transcript) {
        parts.push(`"${meta.raw_transcript}"`);
      }
      if (typeof meta.signal === "string" && meta.signal) {
        parts.push(meta.signal);
      }
      if (typeof meta.note === "string" && meta.note) {
        parts.push(meta.note);
      }
      if (typeof ev.delta === "number" && ev.delta !== 0) {
        parts.push(`delta ${ev.delta > 0 ? `+${ev.delta}` : ev.delta}`);
      }
      if (ev.source_id) {
        parts.push(ev.source_id);
      }
      const isAlert = isAntiSpoofEvent(
        ev.event_type,
        meta,
        parts.join(" · "),
        Boolean(meta.clamped)
      );
      if (isAlert && !parts.some((p) => /clamp|spoof/i.test(p))) {
        parts.push("anti-spoof clamped");
      }

      return {
        id: String(ev.event_id ?? `${ev.created_at}-${ev.lane_id}`),
        type: ev.event_type,
        laneId: ev.lane_id,
        summary: parts.join(" · ") || ev.lane_id,
        isAntiSpoofAlert: isAlert,
        timestamp: ev.created_at,
      };
    },
    []
  );

  const loadOperationalState = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [lanesRes, eventsRes, propsRes, disputesRes] =
        await Promise.allSettled([
          fetchLanes(corridor),
          fetchLaneEvents(corridor, 30),
          fetchContributions("all", "all"),
          fetchDisputes(50),
        ]);

      if (lanesRes.status === "rejected") {
        throw lanesRes.reason;
      }

      const res = lanesRes.value;
      setLanes(res.lanes);
      setIstDate(res.ist_date);
      setParityRule(res.parity_rule);

      if (eventsRes.status === "fulfilled") {
        setEventLog(eventsRes.value.map(mapDbEventToEntry));
      }
      if (propsRes.status === "fulfilled") {
        setProposals(propsRes.value);
      }
      if (disputesRes.status === "fulfilled") {
        setDisputes(disputesRes.value);
      }
    } catch (err) {
      setLoadError(
        err instanceof ApiError
          ? err.detail
          : "Backend offline. Retry connection."
      );
    } finally {
      setLoading(false);
    }
  }, [corridor, mapDbEventToEntry]);

  useEffect(() => {
    void loadOperationalState();
  }, [loadOperationalState]);

  const refreshDisputes = useCallback(async () => {
    try {
      const rows = await fetchDisputes(50);
      setDisputes(rows);
    } catch {
      // Non-fatal
    }
  }, []);

  const handleSocketEvent = useCallback(
    (ev: CorridorSocketEvent) => {
      if (ev.lane_id) {
        setLanes((prev) =>
          prev.map((lane) => {
            if (lane.lane_id !== ev.lane_id) return lane;
            return {
              ...lane,
              effective_free:
                typeof ev.effective_free === "number"
                  ? ev.effective_free
                  : lane.effective_free,
              active_soft_holds:
                typeof ev.active_soft_holds === "number"
                  ? ev.active_soft_holds
                  : lane.active_soft_holds,
              is_blocked:
                typeof ev.is_blocked === "boolean"
                  ? ev.is_blocked
                  : lane.is_blocked,
              confidence: ev.confidence ?? lane.confidence,
              signal_source: ev.signal_source ?? lane.signal_source,
              last_signal_age_sec:
                typeof ev.last_signal_age_sec === "number"
                  ? ev.last_signal_age_sec
                  : 0,
            };
          })
        );
      }

      if (ev.type === "DISPUTE_FILED") {
        void refreshDisputes();
      }
      if (ev.type === "PROPOSAL_APPROVED") {
        void loadOperationalState();
      }

      if (ev.type !== "PING") {
        const isAlert = isAntiSpoofEvent(
          ev.type,
          undefined,
          ev.detail,
          ev.clamped
        );
        const summaryParts: string[] = [];
        if (ev.detail) {
          summaryParts.push(ev.detail);
        } else {
          if (typeof ev.effective_free === "number") {
            summaryParts.push(`${ev.effective_free} free`);
          }
          if (ev.steward_id) {
            summaryParts.push(`steward ${ev.steward_id}`);
          }
          if (typeof ev.trust_weight_applied === "number") {
            summaryParts.push(`weight ${ev.trust_weight_applied.toFixed(2)}`);
          }
          if (ev.clamped) {
            summaryParts.push("clamped by check-ins");
          }
        }

        setEventLog((prev) => [
          {
            id: `${ev.timestamp}-${Math.random().toString(36).slice(2, 7)}`,
            type: ev.type,
            laneId: ev.lane_id ?? "corridor",
            summary: summaryParts.join(" · ") || "State synchronized",
            isAntiSpoofAlert: isAlert,
            timestamp: ev.timestamp,
          },
          ...prev.slice(0, 29),
        ]);
      }
    },
    [loadOperationalState, refreshDisputes]
  );

  const { corridorStatus } = useCorridorSocket({
    onCorridorEvent: handleSocketEvent,
  });

  const handleToggleBlockage = async (lane: LaneRecord) => {
    if (lane.verification_status === "exclusion") return;
    const nextBlocked = !lane.is_blocked;
    setTogglingLaneId(lane.lane_id);
    setToggleError(null);
    try {
      await toggleLaneBlockage(lane.lane_id, nextBlocked);
      setLanes((prev) =>
        prev.map((item) =>
          item.lane_id === lane.lane_id
            ? {
                ...item,
                is_blocked: nextBlocked,
                effective_free: nextBlocked ? 0 : item.effective_free,
              }
            : item
        )
      );
      setEventLog((prev) => [
        {
          id: `${Date.now()}-${lane.lane_id}`,
          type: "BLOCK_TOGGLE",
          laneId: lane.lane_id,
          summary: nextBlocked
            ? `NMC override: ${lane.name} marked BLOCKED`
            : `NMC override: ${lane.name} reopened`,
          isAntiSpoofAlert: false,
          timestamp: new Date().toISOString(),
        },
        ...prev.slice(0, 29),
      ]);
    } catch (err) {
      setToggleError(
        err instanceof ApiError
          ? err.detail
          : "Failed to toggle lane blockage override."
      );
    } finally {
      setTogglingLaneId(null);
    }
  };

  const handleReviewProposal = async (
    proposalId: string,
    decision: "APPROVE" | "REJECT"
  ) => {
    setReviewingId(proposalId);
    setReviewError(null);
    try {
      const res = await reviewProposal(
        proposalId,
        decision,
        decision === "APPROVE"
          ? "NMC field check approved"
          : "NMC policy review rejected"
      );
      setProposals((prev) =>
        prev.map((p) => (p.proposal_id === proposalId ? res.proposal : p))
      );
      if (decision === "APPROVE") {
        await loadOperationalState();
      }
    } catch (err) {
      setReviewError(
        err instanceof ApiError ? err.detail : "Failed to review proposal."
      );
    } finally {
      setReviewingId(null);
    }
  };

  const handleRunBenchmark = async (e: React.FormEvent) => {
    e.preventDefault();
    setBenchRunning(true);
    setBenchError(null);
    try {
      const res = await runBenchmark({
        corridor: benchCorridor,
        seed_start: 100,
        seed_count: seedCount,
        arrivals,
      });
      setBenchResult(res);
    } catch (err) {
      setBenchError(
        err instanceof ApiError
          ? err.detail
          : "Benchmark runner request failed. Verify FastAPI service."
      );
    } finally {
      setBenchRunning(false);
    }
  };

  const handleExportBenchmarkJson = () => {
    if (!benchResult) return;
    const sq = benchResult.baseline_status_quo;
    const gp = benchResult.galipark_orchestrated;
    const searchReductionPct =
      sq.search_time_sec.mean > 0
        ? ((sq.search_time_sec.mean - gp.search_time_sec.mean) /
            sq.search_time_sec.mean) *
          100
        : 0;
    const overflowReductionPct =
      sq.main_street_overflow_pct.mean > 0
        ? ((sq.main_street_overflow_pct.mean -
            gp.main_street_overflow_pct.mean) /
            sq.main_street_overflow_pct.mean) *
          100
        : 0;

    const payload = {
      ...benchResult,
      targets: {
        search_time_reduction_pct: Number(searchReductionPct.toFixed(2)),
        search_time_target_passed: searchReductionPct >= 40,
        main_street_overflow_reduction_pct: Number(
          overflowReductionPct.toFixed(2)
        ),
        overflow_target_passed: overflowReductionPct >= 50,
        failed_arrival_pct: gp.failed_arrival_pct.mean,
        failed_arrival_target_passed: gp.failed_arrival_pct.mean < 8,
        policy_violation_pct: gp.policy_violation_pct.mean,
        policy_invariant_passed: gp.policy_violation_pct.mean === 0,
      },
    };
    triggerFileDownload(
      `galipark_benchmark_${benchResult.corridor}_${benchResult.seed_count}seeds.json`,
      JSON.stringify(payload, null, 2),
      "application/json"
    );
  };

  const handleExportBenchmarkCsv = () => {
    if (!benchResult) return;
    const sq = benchResult.baseline_status_quo;
    const sm = benchResult.baseline_static_map;
    const gp = benchResult.galipark_orchestrated;

    const searchReduction =
      sq.search_time_sec.mean > 0
        ? ((sq.search_time_sec.mean - gp.search_time_sec.mean) /
            sq.search_time_sec.mean) *
          100
        : 0;
    const overflowReduction =
      sq.main_street_overflow_pct.mean > 0
        ? ((sq.main_street_overflow_pct.mean -
            gp.main_street_overflow_pct.mean) /
            sq.main_street_overflow_pct.mean) *
          100
        : 0;

    const rows = [
      [
        "corridor",
        "seed_start",
        "seed_count",
        "arrivals",
        "metric",
        "status_quo_mean",
        "static_map_mean",
        "galipark_mean",
        "galipark_p95",
        "galipark_std",
        "target_passed",
      ].join(","),
      [
        benchResult.corridor,
        benchResult.seed_start,
        benchResult.seed_count,
        benchResult.arrivals,
        "search_time_sec",
        sq.search_time_sec.mean.toFixed(2),
        sm.search_time_sec.mean.toFixed(2),
        gp.search_time_sec.mean.toFixed(2),
        gp.search_time_sec.p95.toFixed(2),
        gp.search_time_sec.std.toFixed(2),
        String(searchReduction >= 40),
      ].join(","),
      [
        benchResult.corridor,
        benchResult.seed_start,
        benchResult.seed_count,
        benchResult.arrivals,
        "main_street_overflow_pct",
        sq.main_street_overflow_pct.mean.toFixed(2),
        sm.main_street_overflow_pct.mean.toFixed(2),
        gp.main_street_overflow_pct.mean.toFixed(2),
        gp.main_street_overflow_pct.p95.toFixed(2),
        gp.main_street_overflow_pct.std.toFixed(2),
        String(overflowReduction >= 50),
      ].join(","),
      [
        benchResult.corridor,
        benchResult.seed_start,
        benchResult.seed_count,
        benchResult.arrivals,
        "failed_arrival_pct",
        sq.failed_arrival_pct.mean.toFixed(2),
        sm.failed_arrival_pct.mean.toFixed(2),
        gp.failed_arrival_pct.mean.toFixed(2),
        gp.failed_arrival_pct.p95.toFixed(2),
        gp.failed_arrival_pct.std.toFixed(2),
        String(gp.failed_arrival_pct.mean < 8),
      ].join(","),
      [
        benchResult.corridor,
        benchResult.seed_start,
        benchResult.seed_count,
        benchResult.arrivals,
        "policy_violation_pct",
        sq.policy_violation_pct.mean.toFixed(2),
        sm.policy_violation_pct.mean.toFixed(2),
        gp.policy_violation_pct.mean.toFixed(2),
        gp.policy_violation_pct.p95.toFixed(2),
        gp.policy_violation_pct.std.toFixed(2),
        String(gp.policy_violation_pct.mean === 0),
      ].join(","),
    ];

    triggerFileDownload(
      `galipark_benchmark_${benchResult.corridor}_${benchResult.seed_count}seeds.csv`,
      rows.join("\n"),
      "text/csv;charset=utf-8;"
    );
  };

  // Live DB KPIs
  const kpiMetrics = useMemo(() => {
    const monitoredCapacity = lanes.reduce(
      (sum, l) =>
        sum + (l.verification_status === "exclusion" ? 0 : l.total_capacity),
      0
    );
    const activeSoftHolds = lanes.reduce(
      (sum, l) => sum + l.active_soft_holds,
      0
    );
    const nearSpillover = lanes.filter((l) => {
      if (l.verification_status === "exclusion") return false;
      if (l.is_blocked || l.effective_free <= 1) return true;
      const cappedCap = Math.max(1, l.total_capacity * l.residential_cap_ratio);
      const ratioUsed = (cappedCap - l.effective_free) / cappedCap;
      return ratioUsed >= 0.85;
    }).length;

    return {
      monitoredCapacity,
      activeSoftHolds,
      nearSpillover,
    };
  }, [lanes]);

  const antiSpoofAlerts = useMemo(
    () => eventLog.filter((item) => item.isAntiSpoofAlert),
    [eventLog]
  );

  const pendingProposalsCount = useMemo(
    () => proposals.filter((p) => p.status === "COMMUNITY_PENDING").length,
    [proposals]
  );

  // Chart & Thundering Herd summary derived strictly from live benchmark response
  const benchmarkInsights = useMemo(() => {
    if (!benchResult) return null;
    const sq = benchResult.baseline_status_quo;
    const sm = benchResult.baseline_static_map;
    const gp = benchResult.galipark_orchestrated;

    const searchReduction =
      sq.search_time_sec.mean > 0
        ? ((sq.search_time_sec.mean - gp.search_time_sec.mean) /
            sq.search_time_sec.mean) *
          100
        : 0;
    const overflowReduction =
      sq.main_street_overflow_pct.mean > 0
        ? ((sq.main_street_overflow_pct.mean -
            gp.main_street_overflow_pct.mean) /
            sq.main_street_overflow_pct.mean) *
          100
        : 0;

    return {
      summaryText: `${benchResult.seed_count}-seed thundering-herd simulation (${benchResult.corridor}): GaliPark cut search time by ${searchReduction.toFixed(1)}% and main-street overflow by ${overflowReduction.toFixed(1)}%, keeping failed arrivals at ${gp.failed_arrival_pct.mean.toFixed(1)}% with ${gp.policy_violation_pct.mean.toFixed(1)}% policy violations.`,
      searchChart: {
        title: "Mean Search Time (seconds, lower is better)",
        maxVal: Math.max(
          10,
          sq.search_time_sec.mean,
          sm.search_time_sec.mean,
          gp.search_time_sec.mean
        ),
        series: [
          {
            label: "Status Quo",
            value: sq.search_time_sec.mean,
            color: "#94A3B8",
          },
          {
            label: "Static Map",
            value: sm.search_time_sec.mean,
            color: "#475569",
          },
          {
            label: "GaliPark",
            value: gp.search_time_sec.mean,
            color: "#1D4ED8",
          },
        ],
      },
      rateCharts: [
        {
          id: "overflow",
          label: "Main-Street Overflow",
          sq: sq.main_street_overflow_pct.mean,
          sm: sm.main_street_overflow_pct.mean,
          gp: gp.main_street_overflow_pct.mean,
        },
        {
          id: "herd",
          label: "Failed Arrival Rate",
          sq: sq.failed_arrival_pct.mean,
          sm: sm.failed_arrival_pct.mean,
          gp: gp.failed_arrival_pct.mean,
        },
        {
          id: "policy",
          label: "Policy Violation Rate",
          sq: sq.policy_violation_pct.mean,
          sm: sm.policy_violation_pct.mean,
          gp: gp.policy_violation_pct.mean,
        },
      ],
    };
  }, [benchResult]);

  return (
    <div className="min-h-dvh bg-[#FFFFFF] text-[#0F172A]">
      {/* Swiss Editorial Top Bar */}
      <header className="border-b border-[#E2E8F0] bg-[#FFFFFF]">
        <div className="mx-auto flex min-h-16 max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="gp-focus-ring inline-flex items-center gap-2 rounded-md"
            >
              <img
                src="/assets/logo.webp"
                alt="GaliPark logo"
                width={24}
                height={24}
                className="h-6 w-6 object-contain"
              />
              <span className="font-display text-[18px] font-semibold tracking-[-0.02em] text-[#0F172A]">
                galipark
              </span>
            </Link>
            <span className="border-l border-[#E2E8F0] pl-3 text-[13px] font-medium text-[#334155]">
              NMC Municipal Operations &amp; DES Console
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 font-mono-tabular text-[11px] text-[#334155]">
              <span
                className={`h-2 w-2 rounded-[2px] ${
                  corridorStatus === "CONNECTED"
                    ? "bg-[#047857]"
                    : corridorStatus === "RECONNECTING"
                      ? "bg-[#B45309]"
                      : "bg-[#BE123C]"
                }`}
              />
              <span>
                {corridorStatus === "CONNECTED"
                  ? "LIVE_CONNECTED"
                  : corridorStatus}
              </span>
            </span>

            <nav
              aria-label="Workspace navigation"
              className="flex flex-wrap items-center gap-3 text-[13px] font-medium text-[#334155]"
            >
              <Link
                href="/app"
                className="gp-focus-ring rounded-md px-1.5 py-1 hover:text-[#0F172A]"
              >
                Driver App
              </Link>
              <Link
                href="/steward"
                className="gp-focus-ring rounded-md px-1.5 py-1 hover:text-[#0F172A]"
              >
                Steward Pulse
              </Link>
              <Link
                href="/contribute"
                className="gp-focus-ring rounded-md px-1.5 py-1 hover:text-[#0F172A]"
              >
                Contribute
              </Link>
            </nav>

            {officer && (
              <div className="flex items-center gap-2 border-l border-[#E2E8F0] pl-3">
                <span className="hidden sm:inline-flex items-center rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 font-mono-tabular text-[11px] font-medium text-[#0F172A]">
                  Officer {officer.officer_name} · {officer.badge_id}
                </span>
                {onSignOut && (
                  <button
                    type="button"
                    onClick={onSignOut}
                    onPointerMove={handlePointerOpticalMove}
                    className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex min-h-[30px] items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium text-[#334155]"
                  >
                    <LogOut size={13} strokeWidth={1.75} />
                    <span>Sign Out</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {loadError && (
          <div
            role="alert"
            className="mb-5 flex items-center justify-between gap-3 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-4 py-3 text-[13px] text-[#BE123C]"
          >
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void loadOperationalState()}
              className="liquid-glass-btn gp-focus-ring inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-[12px] font-medium"
            >
              <RefreshCw size={13} strokeWidth={1.75} />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Top Live KPI Strip */}
        <section
          aria-label="Live corridor telemetry"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div
            onPointerMove={handlePointerOpticalMove}
            className="liquid-glass-card optical-hover-surface optical-hover-card rounded-[8px] p-4"
          >
            <p className="text-[12px] font-medium text-[#64748B]">
              Monitored Kerb Capacity
            </p>
            <p className="mt-2 font-mono-tabular text-[28px] font-semibold leading-none text-[#0F172A]">
              {loading ? "--" : kpiMetrics.monitoredCapacity}
            </p>
            <p className="mt-2 text-[12px] text-[#334155]">
              {loading
                ? "Loading corridor geometry"
                : `Across ${lanes.length} mapped kerb segments`}
            </p>
          </div>

          <div
            onPointerMove={handlePointerOpticalMove}
            className="liquid-glass-card optical-hover-surface optical-hover-card rounded-[8px] p-4"
          >
            <p className="text-[12px] font-medium text-[#64748B]">
              Active Soft-Holds
            </p>
            <p className="mt-2 font-mono-tabular text-[28px] font-semibold leading-none text-[#1D4ED8]">
              {loading ? "--" : kpiMetrics.activeSoftHolds}
            </p>
            <p className="mt-2 text-[12px] text-[#334155]">
              10-minute atomic Redis locks
            </p>
          </div>

          <div
            onPointerMove={handlePointerOpticalMove}
            className="liquid-glass-card optical-hover-surface optical-hover-card rounded-[8px] p-4"
          >
            <p className="text-[12px] font-medium text-[#64748B]">
              Lanes Near Spillover Cap
            </p>
            <p
              className={`mt-2 font-mono-tabular text-[28px] font-semibold leading-none ${
                kpiMetrics.nearSpillover > 0
                  ? "text-[#B45309]"
                  : "text-[#047857]"
              }`}
            >
              {loading ? "--" : kpiMetrics.nearSpillover}
            </p>
            <p className="mt-2 text-[12px] text-[#334155]">
              At or above 85% cap ratio or blocked
            </p>
          </div>

          <div
            onPointerMove={handlePointerOpticalMove}
            className="liquid-glass-card optical-hover-surface optical-hover-card rounded-[8px] p-4"
          >
            <p className="text-[12px] font-medium text-[#64748B]">
              Active Policy Date Mode
            </p>
            <p className="mt-2 font-mono-tabular text-[28px] font-semibold leading-none text-[#0F172A]">
              {parityRule === "P2_EVEN"
                ? "P2 EVEN"
                : parityRule === "P1_ODD"
                  ? "P1 ODD"
                  : "--"}
            </p>
            <p className="mt-2 font-mono-tabular text-[12px] text-[#334155]">
              {istDate ? `IST ${istDate}` : "Synchronizing IST calendar"}
            </p>
          </div>
        </section>

        {/* Tab Bar + Corridor Filter */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3">
          <div
            role="tablist"
            aria-label="Console views"
            className="flex flex-wrap gap-2"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "operations"}
              onClick={() => setActiveTab("operations")}
              className={`gp-focus-ring inline-flex min-h-[38px] items-center gap-2 rounded-md border px-3.5 text-[13px] font-medium transition-colors ${
                activeTab === "operations"
                  ? "border-[#0F172A] bg-[#0F172A] text-white"
                  : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1] hover:text-[#0F172A]"
              }`}
            >
              <Activity size={15} strokeWidth={1.75} />
              <span>Live Operations</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "proposals"}
              onClick={() => setActiveTab("proposals")}
              className={`gp-focus-ring inline-flex min-h-[38px] items-center gap-2 rounded-md border px-3.5 text-[13px] font-medium transition-colors ${
                activeTab === "proposals"
                  ? "border-[#0F172A] bg-[#0F172A] text-white"
                  : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1] hover:text-[#0F172A]"
              }`}
            >
              <FileCheck2 size={15} strokeWidth={1.75} />
              <span>Citizen Proposals</span>
              {pendingProposalsCount > 0 && (
                <span className="rounded bg-[#1D4ED8] px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-white">
                  {pendingProposalsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "disputes"}
              onClick={() => setActiveTab("disputes")}
              className={`gp-focus-ring inline-flex min-h-[38px] items-center gap-2 rounded-md border px-3.5 text-[13px] font-medium transition-colors ${
                activeTab === "disputes"
                  ? "border-[#0F172A] bg-[#0F172A] text-white"
                  : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1] hover:text-[#0F172A]"
              }`}
            >
              <Flag size={15} strokeWidth={1.75} />
              <span>Disputes</span>
              {disputes.length > 0 && (
                <span className="rounded bg-[#BE123C] px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-white">
                  {disputes.length}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "benchmark"}
              onClick={() => setActiveTab("benchmark")}
              className={`gp-focus-ring inline-flex min-h-[38px] items-center gap-2 rounded-md border px-3.5 text-[13px] font-medium transition-colors ${
                activeTab === "benchmark"
                  ? "border-[#0F172A] bg-[#0F172A] text-white"
                  : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1] hover:text-[#0F172A]"
              }`}
            >
              <BarChart3 size={15} strokeWidth={1.75} />
              <span>DES Benchmark</span>
            </button>
          </div>

          {activeTab === "operations" && (
            <div className="inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
              {(["all", "sitabuldi", "dharampeth", "sadar"] as const).map(
                (c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCorridor(c)}
                    className={`gp-focus-ring rounded-[4px] px-2.5 py-1 text-[12px] font-medium capitalize transition-colors ${
                      corridor === c
                        ? "bg-[#1D4ED8] text-white"
                        : "text-[#334155] hover:bg-white"
                    }`}
                  >
                    {c === "all" ? "All Corridors" : c}
                  </button>
                )
              )}
            </div>
          )}
        </div>

        {/* TAB 1: Live Operations */}
        {activeTab === "operations" && (
          <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left 65% MapLibre Utilization Map */}
            <div className="lg:col-span-8">
              <div className="h-[560px] overflow-hidden rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC]">
                <NagpurVectorMap
                  lanes={lanes}
                  corridor={corridor}
                  selectedLaneId={selectedLaneId}
                  onSelectLane={(lane) => setSelectedLaneId(lane.lane_id)}
                  variant="nmc"
                />
              </div>
            </div>

            {/* Right 35% Lane Monitor + Anti-Spoof Alerts + Live Event Stream */}
            <div className="flex flex-col gap-4 lg:col-span-4">
              {toggleError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-3 py-2 text-[12px] text-[#BE123C]"
                >
                  <AlertTriangle
                    size={14}
                    strokeWidth={1.75}
                    className="mt-0.5 shrink-0"
                  />
                  <span>{toggleError}</span>
                </div>
              )}

              {/* Lane Monitor Ledger */}
              <section
                aria-label="Lane monitor ledger"
                className="liquid-glass-card overflow-hidden rounded-[8px]"
              >
                <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5">
                  <h2 className="text-[13px] font-semibold text-[#0F172A]">
                    Lane Monitor
                  </h2>
                  <span className="font-mono-tabular text-[11px] text-[#64748B]">
                    {lanes.length} segments
                  </span>
                </div>

                {loading ? (
                  <div className="space-y-2 p-3">
                    <div className="h-10 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
                    <div className="h-10 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
                    <div className="h-10 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
                  </div>
                ) : lanes.length === 0 ? (
                  <p className="px-4 py-6 text-center text-[13px] text-[#64748B]">
                    No lanes loaded for this corridor.
                  </p>
                ) : (
                  <div className="max-h-[260px] overflow-y-auto">
                    <table className="w-full border-collapse text-left text-[12px]">
                      <thead className="sticky top-0 border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]">
                        <tr>
                          <th className="px-3 py-2 font-medium">Side Lane</th>
                          <th className="px-2 py-2 text-right font-medium">
                            Capacity
                          </th>
                          <th className="px-3 py-2 text-right font-medium">
                            Override
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {lanes.map((lane) => {
                          const selected = lane.lane_id === selectedLaneId;
                          const isBusy = togglingLaneId === lane.lane_id;
                          const isExclusion =
                            lane.verification_status === "exclusion";

                          return (
                            <tr
                              key={lane.lane_id}
                              onClick={() => setSelectedLaneId(lane.lane_id)}
                              className={`cursor-pointer transition-colors ${
                                selected
                                  ? "bg-[#EFF6FF]"
                                  : "hover:bg-[#F8FAFC]"
                              }`}
                            >
                              <td className="px-3 py-2">
                                <p className="font-medium text-[#0F172A]">
                                  {lane.name}
                                </p>
                                {isExclusion ? (
                                  <span className="mt-0.5 inline-block rounded border border-[#991B1B]/30 bg-[#FFF1F2] px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-[#991B1B]">
                                    NO-PARKING EXCLUSION
                                  </span>
                                ) : (
                                  <p className="font-mono-tabular text-[11px] text-[#64748B]">
                                    {lane.corridor} · holds{" "}
                                    {lane.active_soft_holds}
                                  </p>
                                )}
                              </td>
                              <td className="px-2 py-2 text-right font-mono-tabular font-semibold">
                                {isExclusion ? (
                                  <span className="text-[#991B1B]">
                                    Excluded
                                  </span>
                                ) : (
                                  <span
                                    className={
                                      lane.is_blocked ||
                                      lane.effective_free <= 0
                                        ? "text-[#BE123C]"
                                        : lane.effective_free <= 2
                                          ? "text-[#B45309]"
                                          : "text-[#047857]"
                                    }
                                  >
                                    {lane.is_blocked
                                      ? "BLK"
                                      : `${lane.effective_free}/${lane.total_capacity}`}
                                  </span>
                                )}
                              </td>
                              <td
                                className="px-3 py-2 text-right"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {isExclusion ? (
                                  <span className="inline-block font-mono-tabular text-[10px] font-medium text-[#64748B]">
                                    Permanent Rule
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() =>
                                      void handleToggleBlockage(lane)
                                    }
                                    aria-pressed={lane.is_blocked}
                                    className={`gp-focus-ring inline-flex min-h-[28px] items-center gap-1 rounded-md border px-2 font-mono-tabular text-[11px] font-medium transition-colors disabled:opacity-50 ${
                                      lane.is_blocked
                                        ? "border-[#BE123C]/30 bg-[#FFF1F2] text-[#BE123C] hover:bg-[#FFE4E6]"
                                        : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1] hover:text-[#0F172A]"
                                    }`}
                                  >
                                    {lane.is_blocked ? (
                                      <>
                                        <Unlock size={11} strokeWidth={1.75} />
                                        <span>Unblock</span>
                                      </>
                                    ) : (
                                      <>
                                        <Lock size={11} strokeWidth={1.75} />
                                        <span>Block</span>
                                      </>
                                    )}
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Anti-Spoof Alerts (Strictly Clamped/Rejected Steward Alerts) */}
              <section
                aria-label="Anti-spoof alerts"
                className="liquid-glass-card overflow-hidden rounded-[8px]"
              >
                <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2">
                  <h2 className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F172A]">
                    <ShieldAlert
                      size={14}
                      strokeWidth={1.75}
                      className="text-[#B45309]"
                    />
                    <span>Anti-Spoof Alerts</span>
                  </h2>
                  <span className="font-mono-tabular text-[11px] font-semibold text-[#0F172A]">
                    {antiSpoofAlerts.length}
                  </span>
                </div>

                {antiSpoofAlerts.length === 0 ? (
                  <p className="px-3.5 py-3 text-[12px] text-[#64748B]">
                    0 steward anti-spoof clamps active.
                  </p>
                ) : (
                  <ul className="max-h-[115px] divide-y divide-[#E2E8F0] overflow-y-auto">
                    {antiSpoofAlerts.map((ev) => (
                      <li
                        key={ev.id}
                        className="bg-[#FFFBEB] px-3.5 py-2 text-[12px]"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px]">
                          <span className="font-semibold text-[#B45309]">
                            {ev.type}
                          </span>
                          <span className="text-[#64748B]">
                            {formatIstDateTime(ev.timestamp)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[#334155]">{ev.summary}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Live Event Stream */}
              <section
                aria-label="Live event stream"
                className="liquid-glass-card overflow-hidden rounded-[8px]"
              >
                <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2">
                  <h2 className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F172A]">
                    <Activity
                      size={14}
                      strokeWidth={1.75}
                      className="text-[#1D4ED8]"
                    />
                    <span>Live Event Stream</span>
                  </h2>
                  <span className="font-mono-tabular text-[11px] text-[#64748B]">
                    {eventLog.length} events
                  </span>
                </div>

                {eventLog.length === 0 ? (
                  <p className="px-3.5 py-4 text-[12px] text-[#64748B]">
                    Listening on /ws/corridor for holds, pulses, crowd signals,
                    and block toggles.
                  </p>
                ) : (
                  <ul className="max-h-[160px] divide-y divide-[#E2E8F0] overflow-y-auto">
                    {eventLog.map((ev) => (
                      <li key={ev.id} className="bg-white px-3.5 py-2 text-[12px]">
                        <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px]">
                          <span className="font-semibold text-[#1D4ED8]">
                            {ev.type}
                          </span>
                          <span className="text-[#64748B]">
                            {formatIstDateTime(ev.timestamp)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[#334155]">{ev.summary}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        )}

        {/* TAB 2: Citizen Proposals Review Queue */}
        {activeTab === "proposals" && (
          <div className="mt-5 space-y-4">
            {reviewError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-4 py-3 text-[13px] text-[#BE123C]"
              >
                <AlertTriangle size={15} strokeWidth={1.75} />
                <span>{reviewError}</span>
              </div>
            )}

            <section className="liquid-glass-card overflow-hidden rounded-[8px]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
                <div>
                  <h2 className="text-[14px] font-semibold text-[#0F172A]">
                    Citizen Side-Lane Proposals ({proposals.length})
                  </h2>
                  <p className="text-[12px] text-[#64748B]">
                    Approving promotes the lane into live PostGIS routing and
                    registers its landmark alias immediately.
                  </p>
                </div>
                <Link
                  href="/contribute"
                  className="liquid-glass-btn gp-focus-ring inline-flex min-h-[34px] items-center rounded-[6px] px-3 text-[12px] font-medium"
                >
                  Open Contribute Portal
                </Link>
              </div>

              {proposals.length === 0 ? (
                <p className="px-4 py-8 text-center text-[13px] text-[#64748B]">
                  No citizen proposals queued yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[13px]">
                    <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] text-[#64748B]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Photo</th>
                        <th className="px-4 py-2.5 font-medium">
                          Proposal &amp; Landmark
                        </th>
                        <th className="px-3 py-2.5 font-medium">Corridor</th>
                        <th className="px-3 py-2.5 font-medium">Signage</th>
                        <th className="px-3 py-2.5 font-medium">Specs</th>
                        <th className="px-3 py-2.5 font-medium">Votes</th>
                        <th className="px-4 py-2.5 text-right font-medium">
                          NMC Decision
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]">
                      {proposals.map((prop) => {
                        const isPending = prop.status === "COMMUNITY_PENDING";
                        const busy = reviewingId === prop.proposal_id;
                        return (
                          <tr key={prop.proposal_id} className="hover:bg-[#F8FAFC]">
                            <td className="px-4 py-3">
                              {prop.photo_data_url ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLightboxPhoto({
                                      src: prop.photo_data_url as string,
                                      title: prop.lane_name,
                                    })
                                  }
                                  aria-label={`Inspect photo for ${prop.lane_name}`}
                                  className="gp-focus-ring block h-12 w-12 overflow-hidden rounded-md border border-[#E2E8F0] transition-opacity hover:opacity-85"
                                >
                                  <img
                                    src={prop.photo_data_url}
                                    alt={`Photo of ${prop.lane_name}`}
                                    className="h-12 w-12 object-cover"
                                  />
                                </button>
                              ) : (
                                <span className="font-mono-tabular text-[11px] text-[#94A3B8]">
                                  --
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <p className="font-semibold text-[#0F172A]">
                                {prop.lane_name}
                              </p>
                              <p className="text-[12px] text-[#334155]">
                                {prop.landmark_anchor}
                              </p>
                              <p className="mt-0.5 font-mono-tabular text-[11px] text-[#64748B]">
                                {prop.entry_point.lat.toFixed(5)},{" "}
                                {prop.entry_point.lng.toFixed(5)}
                              </p>
                            </td>
                            <td className="px-3 py-3 capitalize text-[#334155]">
                              {prop.corridor}
                            </td>
                            <td className="px-3 py-3 text-[12px] text-[#334155]">
                              {SIGNAGE_LABELS[prop.signage_type]}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-[12px] text-[#334155]">
                              {prop.road_width_m.toFixed(1)}m ·{" "}
                              {prop.estimated_capacity} bays
                              <span className="block text-[11px] text-[#64748B]">
                                {prop.allowed_2w ? "2W" : ""}
                                {prop.allowed_2w && prop.allowed_4w ? "/" : ""}
                                {prop.allowed_4w ? "4W" : ""}
                              </span>
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-[12px]">
                              <span className="text-[#047857]">
                                +{prop.upvotes} safe
                              </span>
                              <span className="block text-[#BE123C]">
                                {prop.risk_flags} risk
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">
                              {isPending ? (
                                <div className="inline-flex items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      void handleReviewProposal(
                                        prop.proposal_id,
                                        "APPROVE"
                                      )
                                    }
                                    onPointerMove={handlePointerOpticalMove}
                                    className="optical-hover-surface optical-hover-btn gp-focus-ring inline-flex min-h-[32px] items-center gap-1 rounded-[6px] bg-[#047857] px-2.5 text-[12px] font-medium text-white hover:bg-[#065F46] disabled:opacity-50"
                                  >
                                    <CheckCircle2 size={13} strokeWidth={1.75} />
                                    <span>Approve &amp; Go Live</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      void handleReviewProposal(
                                        prop.proposal_id,
                                        "REJECT"
                                      )
                                    }
                                    className="gp-focus-ring inline-flex min-h-[32px] items-center gap-1 rounded-[6px] border border-[#BE123C]/30 bg-[#FFF1F2] px-2.5 text-[12px] font-medium text-[#BE123C] hover:bg-[#FFE4E6] disabled:opacity-50"
                                  >
                                    <XCircle size={13} strokeWidth={1.75} />
                                    <span>Reject</span>
                                  </button>
                                </div>
                              ) : (
                                <span
                                  className={`inline-block rounded-md border px-2 py-0.5 font-mono-tabular text-[11px] font-semibold ${
                                    prop.status === "APPROVED"
                                      ? "border-[#047857]/30 bg-[#ECFDF5] text-[#047857]"
                                      : "border-[#BE123C]/30 bg-[#FFF1F2] text-[#BE123C]"
                                  }`}
                                >
                                  {prop.status}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 3: Driver Challan / Towing Disputes Queue */}
        {activeTab === "disputes" && (
          <div className="mt-5">
            <section className="liquid-glass-card overflow-hidden rounded-[8px]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
                <div>
                  <h2 className="text-[14px] font-semibold text-[#0F172A]">
                    Driver Challan &amp; Towing Disputes ({disputes.length})
                  </h2>
                  <p className="text-[12px] text-[#64748B]">
                    Submitted directly from Digital Tow-Safe Parking Passes
                    during active check-ins.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void refreshDisputes()}
                  className="liquid-glass-btn gp-focus-ring inline-flex min-h-[32px] items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium"
                >
                  <RefreshCw size={12} strokeWidth={1.75} />
                  <span>Refresh</span>
                </button>
              </div>

              {disputes.length === 0 ? (
                <p className="px-4 py-8 text-center text-[13px] text-[#64748B]">
                  No challan or towing disputes filed.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[13px]">
                    <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] text-[#64748B]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Lane &amp; Corridor</th>
                        <th className="px-3 py-2.5 font-medium">Vehicle</th>
                        <th className="px-3 py-2.5 font-medium">Driver Note</th>
                        <th className="px-3 py-2.5 font-medium">Session ID</th>
                        <th className="px-4 py-2.5 text-right font-medium">
                          IST Timestamp
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]">
                      {disputes.map((d) => (
                        <tr key={d.dispute_id} className="hover:bg-[#F8FAFC]">
                          <td className="px-4 py-3">
                            <p className="font-semibold text-[#0F172A]">
                              {d.lane_name || d.lane_id}
                            </p>
                            <p className="font-mono-tabular text-[11px] capitalize text-[#64748B]">
                              {d.corridor || "nagpur"}
                            </p>
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-[12px] font-semibold text-[#1D4ED8]">
                            {d.vehicle_type}
                          </td>
                          <td className="max-w-md px-3 py-3 text-[13px] text-[#334155]">
                            {d.note}
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-[11px] text-[#64748B]">
                            {d.session_id}
                          </td>
                          <td className="px-4 py-3 text-right font-mono-tabular text-[12px] text-[#334155]">
                            {formatIstDateTime(d.created_at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 4: DES Benchmark Runner */}
        {activeTab === "benchmark" && (
          <div className="mt-5 space-y-5">
            <form
              onSubmit={handleRunBenchmark}
              onPointerMove={handlePointerOpticalMove}
              className="liquid-glass-card optical-hover-surface rounded-[8px] p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex flex-wrap items-end gap-4">
                  <div>
                    <label
                      htmlFor="bench-corridor"
                      className="block text-[12px] font-medium text-[#334155]"
                    >
                      Corridor
                    </label>
                    <select
                      id="bench-corridor"
                      value={benchCorridor}
                      onChange={(e) =>
                        setBenchCorridor(e.target.value as CorridorFilter)
                      }
                      className="gp-focus-ring mt-1 h-10 rounded-md border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
                    >
                      <option value="sitabuldi">Sitabuldi</option>
                      <option value="dharampeth">Dharampeth</option>
                      <option value="sadar">Sadar</option>
                      <option value="all">All Corridors</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="bench-seeds"
                      className="block text-[12px] font-medium text-[#334155]"
                    >
                      Seeds
                    </label>
                    <input
                      id="bench-seeds"
                      type="number"
                      min={1}
                      max={50}
                      value={seedCount}
                      onChange={(e) =>
                        setSeedCount(Math.max(1, Number(e.target.value) || 10))
                      }
                      className="gp-focus-ring mt-1 h-10 w-24 rounded-md border border-[#E2E8F0] bg-white px-3 font-mono-tabular text-[13px] text-[#0F172A]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="bench-arrivals"
                      className="block text-[12px] font-medium text-[#334155]"
                    >
                      Peak Arrivals (Vehicles)
                    </label>
                    <input
                      id="bench-arrivals"
                      type="number"
                      min={100}
                      max={5000}
                      step={100}
                      value={arrivals}
                      onChange={(e) =>
                        setArrivals(
                          Math.max(100, Number(e.target.value) || 1200)
                        )
                      }
                      className="gp-focus-ring mt-1 h-10 w-32 rounded-md border border-[#E2E8F0] bg-white px-3 font-mono-tabular text-[13px] text-[#0F172A]"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={benchRunning}
                    onPointerMove={handlePointerOpticalMove}
                    className="liquid-glass-btn-primary optical-hover-surface optical-hover-btn gp-focus-ring inline-flex h-10 items-center gap-2 rounded-[8px] px-5 text-[13px] font-medium disabled:opacity-60"
                  >
                    <Play size={14} strokeWidth={1.75} />
                    <span>
                      {benchRunning
                        ? "Running 10-Seed DES Simulation..."
                        : "Run 10-Seed Corridor Benchmark"}
                    </span>
                  </button>
                </div>

                {benchResult && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleExportBenchmarkCsv}
                      onPointerMove={handlePointerOpticalMove}
                      className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex h-9 items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium"
                    >
                      <Download size={13} strokeWidth={1.75} />
                      <span>Export CSV</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleExportBenchmarkJson}
                      onPointerMove={handlePointerOpticalMove}
                      className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex h-9 items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium"
                    >
                      <Download size={13} strokeWidth={1.75} />
                      <span>Export JSON</span>
                    </button>
                  </div>
                )}
              </div>
            </form>

            {benchError && (
              <div
                role="alert"
                className="flex items-center gap-2.5 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-4 py-3 text-[13px] text-[#BE123C]"
              >
                <AlertTriangle size={16} strokeWidth={1.75} />
                <span>{benchError}</span>
              </div>
            )}

            {!benchResult && !benchRunning && (
              <section className="rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] px-6 py-12 text-center">
                <p className="text-[15px] font-semibold text-[#0F172A]">
                  Deterministic Discrete-Event Simulation Ready
                </p>
                <p className="mx-auto mt-1.5 max-w-xl text-[13px] leading-relaxed text-[#334155]">
                  Click Run 10-Seed Corridor Benchmark above to execute{" "}
                  <code className="font-mono-tabular text-[#0F172A]">
                    sim_nagpur.py
                  </code>{" "}
                  against real PostGIS corridor geometry and compare Status Quo,
                  Static Map Directory, and GaliPark Soft-Hold Orchestration.
                </p>
              </section>
            )}

            {benchResult && benchmarkInsights && (
              <div className="space-y-5">
                {/* 1-Line Thundering Herd Summary */}
                <div className="rounded-[8px] border border-[#047857]/30 bg-[#ECFDF5] px-4 py-3 text-[13px] font-medium text-[#065F46]">
                  {benchmarkInsights.summaryText}
                </div>

                {/* Comparison Table */}
                <section className="liquid-glass-card overflow-hidden rounded-[8px]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
                    <h2 className="text-[14px] font-semibold text-[#0F172A]">
                      {benchResult.seed_count}-Seed Comparison (
                      {benchResult.corridor}, {benchResult.arrivals} arrivals)
                    </h2>
                    <span className="font-mono-tabular text-[11px] text-[#64748B]">
                      Generated {formatIstDateTime(benchResult.generated_at)}
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-[13px]">
                      <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] text-[#64748B]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Metric</th>
                          <th className="px-4 py-2.5 text-right font-medium">
                            Status Quo
                          </th>
                          <th className="px-4 py-2.5 text-right font-medium">
                            Static Map
                          </th>
                          <th className="px-4 py-2.5 text-right font-medium text-[#1D4ED8]">
                            GaliPark
                          </th>
                          <th className="px-4 py-2.5 text-right font-medium">
                            vs Status Quo
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0] font-mono-tabular">
                        <tr>
                          <td className="px-4 py-3 font-sans font-medium text-[#0F172A]">
                            Mean Search Time (s)
                          </td>
                          <td className="px-4 py-3 text-right text-[#334155]">
                            {benchResult.baseline_status_quo.search_time_sec.mean.toFixed(
                              1
                            )}
                            s
                          </td>
                          <td className="px-4 py-3 text-right text-[#334155]">
                            {benchResult.baseline_static_map.search_time_sec.mean.toFixed(
                              1
                            )}
                            s
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#1D4ED8]">
                            {benchResult.galipark_orchestrated.search_time_sec.mean.toFixed(
                              1
                            )}
                            s
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#047857]">
                            {formatReduction(
                              benchResult.baseline_status_quo.search_time_sec
                                .mean,
                              benchResult.galipark_orchestrated.search_time_sec
                                .mean
                            )}
                          </td>
                        </tr>

                        <tr>
                          <td className="px-4 py-3 font-sans font-medium text-[#0F172A]">
                            Main-Street Overflow (%)
                          </td>
                          <td className="px-4 py-3 text-right text-[#334155]">
                            {benchResult.baseline_status_quo.main_street_overflow_pct.mean.toFixed(
                              1
                            )}
                            %
                          </td>
                          <td className="px-4 py-3 text-right text-[#334155]">
                            {benchResult.baseline_static_map.main_street_overflow_pct.mean.toFixed(
                              1
                            )}
                            %
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#1D4ED8]">
                            {benchResult.galipark_orchestrated.main_street_overflow_pct.mean.toFixed(
                              1
                            )}
                            %
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#047857]">
                            {formatReduction(
                              benchResult.baseline_status_quo
                                .main_street_overflow_pct.mean,
                              benchResult.galipark_orchestrated
                                .main_street_overflow_pct.mean
                            )}
                          </td>
                        </tr>

                        <tr>
                          <td className="px-4 py-3 font-sans font-medium text-[#0F172A]">
                            Thundering-Herd Failed Arrival (%)
                          </td>
                          <td className="px-4 py-3 text-right text-[#334155]">
                            {benchResult.baseline_status_quo.failed_arrival_pct.mean.toFixed(
                              1
                            )}
                            %
                          </td>
                          <td className="px-4 py-3 text-right text-[#334155]">
                            {benchResult.baseline_static_map.failed_arrival_pct.mean.toFixed(
                              1
                            )}
                            %
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#1D4ED8]">
                            {benchResult.galipark_orchestrated.failed_arrival_pct.mean.toFixed(
                              1
                            )}
                            %
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#047857]">
                            {formatReduction(
                              benchResult.baseline_status_quo.failed_arrival_pct
                                .mean,
                              benchResult.galipark_orchestrated
                                .failed_arrival_pct.mean
                            )}
                          </td>
                        </tr>

                        <tr>
                          <td className="px-4 py-3 font-sans font-medium text-[#0F172A]">
                            Policy Violation Rate (%)
                          </td>
                          <td className="px-4 py-3 text-right text-[#334155]">
                            {benchResult.baseline_status_quo.policy_violation_pct.mean.toFixed(
                              1
                            )}
                            %
                          </td>
                          <td className="px-4 py-3 text-right text-[#334155]">
                            {benchResult.baseline_static_map.policy_violation_pct.mean.toFixed(
                              1
                            )}
                            %
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#047857]">
                            {benchResult.galipark_orchestrated.policy_violation_pct.mean.toFixed(
                              1
                            )}
                            %
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-[#047857]">
                            0.0% Invariant
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* Flat SVG Grouped Bar Charts */}
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                  <section className="liquid-glass-card rounded-[8px] p-4 lg:col-span-8">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-[13px] font-semibold text-[#0F172A]">
                        Corridor Failure &amp; Overflow Rates (%)
                      </h3>
                      <div className="flex items-center gap-4 text-[11px] text-[#334155]">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-[2px] bg-[#94A3B8]" />
                          Status Quo
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-[2px] bg-[#475569]" />
                          Static Map
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-medium text-[#1D4ED8]">
                          <span className="h-2.5 w-2.5 rounded-[2px] bg-[#1D4ED8]" />
                          GaliPark
                        </span>
                      </div>
                    </div>

                    <svg
                      viewBox="0 0 640 240"
                      className="mt-4 h-[240px] w-full"
                      role="img"
                      aria-label="Grouped bar chart comparing overflow, failed arrivals, and policy violations"
                    >
                      {[0, 25, 50, 75, 100].map((tick) => {
                        const y = 200 - (tick / 100) * 165;
                        return (
                          <g key={tick}>
                            <line
                              x1={42}
                              y1={y}
                              x2={624}
                              y2={y}
                              stroke="#E2E8F0"
                              strokeWidth={1}
                            />
                            <text
                              x={34}
                              y={y + 4}
                              textAnchor="end"
                              fill="#64748B"
                              fontSize="11"
                              fontFamily="var(--font-mono)"
                            >
                              {tick}%
                            </text>
                          </g>
                        );
                      })}

                      {benchmarkInsights.rateCharts.map((group, gIdx) => {
                        const groupX = 76 + gIdx * 188;
                        const bars = [
                          { val: group.sq, color: "#94A3B8" },
                          { val: group.sm, color: "#475569" },
                          { val: group.gp, color: "#1D4ED8" },
                        ];
                        return (
                          <g key={group.id}>
                            {bars.map((bar, bIdx) => {
                              const clamped = Math.max(
                                0,
                                Math.min(100, bar.val)
                              );
                              const h = (clamped / 100) * 165;
                              const x = groupX + bIdx * 36;
                              const y = 200 - h;
                              return (
                                <g key={bIdx}>
                                  <rect
                                    x={x}
                                    y={y}
                                    width={28}
                                    height={Math.max(2, h)}
                                    rx={2}
                                    fill={bar.color}
                                  />
                                  <text
                                    x={x + 14}
                                    y={Math.max(16, y - 6)}
                                    textAnchor="middle"
                                    fill="#0F172A"
                                    fontSize="10"
                                    fontFamily="var(--font-mono)"
                                  >
                                    {bar.val.toFixed(1)}
                                  </text>
                                </g>
                              );
                            })}
                            <text
                              x={groupX + 50}
                              y={224}
                              textAnchor="middle"
                              fill="#334155"
                              fontSize="12"
                            >
                              {group.label}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </section>

                  <section className="liquid-glass-card rounded-[8px] p-4 lg:col-span-4">
                    <h3 className="text-[13px] font-semibold text-[#0F172A]">
                      {benchmarkInsights.searchChart.title}
                    </h3>

                    <svg
                      viewBox="0 0 320 240"
                      className="mt-4 h-[240px] w-full"
                      role="img"
                      aria-label="Bar chart comparing mean parking search time in seconds"
                    >
                      {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
                        const y = 200 - ratio * 165;
                        const labelVal = Math.round(
                          benchmarkInsights.searchChart.maxVal * ratio
                        );
                        return (
                          <g key={idx}>
                            <line
                              x1={40}
                              y1={y}
                              x2={304}
                              y2={y}
                              stroke="#E2E8F0"
                              strokeWidth={1}
                            />
                            <text
                              x={34}
                              y={y + 4}
                              textAnchor="end"
                              fill="#64748B"
                              fontSize="11"
                              fontFamily="var(--font-mono)"
                            >
                              {labelVal}s
                            </text>
                          </g>
                        );
                      })}

                      {benchmarkInsights.searchChart.series.map((item, idx) => {
                        const h =
                          (item.value / benchmarkInsights.searchChart.maxVal) *
                          165;
                        const x = 66 + idx * 78;
                        const y = 200 - h;
                        return (
                          <g key={item.label}>
                            <rect
                              x={x}
                              y={y}
                              width={42}
                              height={Math.max(2, h)}
                              rx={2}
                              fill={item.color}
                            />
                            <text
                              x={x + 21}
                              y={Math.max(16, y - 6)}
                              textAnchor="middle"
                              fill="#0F172A"
                              fontSize="11"
                              fontFamily="var(--font-mono)"
                            >
                              {item.value.toFixed(0)}s
                            </text>
                            <text
                              x={x + 21}
                              y={224}
                              textAnchor="middle"
                              fill="#334155"
                              fontSize="11"
                            >
                              {item.label}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </section>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Citizen Proposal Photo Lightbox */}
      {lightboxPhoto && (
        <div
          role="dialog"
          aria-label={`Photo preview for ${lightboxPhoto.title}`}
          onClick={() => setLightboxPhoto(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/65 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="liquid-glass-surface max-w-2xl overflow-hidden rounded-[10px] bg-white p-3"
          >
            <div className="mb-2 flex items-center justify-between gap-4">
              <p className="text-[13px] font-semibold text-[#0F172A]">
                {lightboxPhoto.title}
              </p>
              <button
                type="button"
                onClick={() => setLightboxPhoto(null)}
                aria-label="Close photo preview"
                className="gp-focus-ring rounded p-1 text-[#334155] hover:bg-[#F8FAFC]"
              >
                <X size={16} strokeWidth={1.75} />
              </button>
            </div>
            <img
              src={lightboxPhoto.src}
              alt={lightboxPhoto.title}
              className="max-h-[75dvh] w-auto rounded-md object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
