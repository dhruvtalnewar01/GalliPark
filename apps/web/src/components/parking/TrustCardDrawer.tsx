"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  Flag,
  Footprints,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  X,
} from "lucide-react";
import { handlePointerOpticalMove } from "@/lib/pointer";
import type {
  CrowdSignalType,
  FindParkingResponse,
  LaneRecord,
  LanguageHint,
  ParityRule,
  SignalSource,
  VehicleType,
} from "@/lib/types";

export type HoldLifecycleState =
  | "IDLE"
  | "LOADING"
  | "ASSIGNED"
  | "ACTIVE_PARK"
  | "CORRIDOR_FULL"
  | "RELEASED"
  | "ERROR";

interface TrustCardDrawerProps {
  lifecycle: HoldLifecycleState;
  assignment: FindParkingResponse | null;
  inspectedLane: LaneRecord | null;
  activeLaneLive: LaneRecord | null;
  parityRule: ParityRule | null;
  vehicleType: VehicleType;
  languageHint: LanguageHint;
  checkedInAtIso?: string | null;
  errorMessage: string | null;
  actionBusy: boolean;
  crowdBusy?: boolean;
  crowdFeedback?: string | null;
  disputeBusy?: boolean;
  disputeFeedback?: string | null;
  onConfirmParked: (holdId: string) => void;
  onReleaseHold: (holdId: string) => void;
  onHoldInspectedLane: (lane: LaneRecord) => void;
  onCrowdSignal: (laneId: string, signal: CrowdSignalType) => void;
  onReturnToActiveHold: () => void;
  onSubmitDispute: (laneId: string, note: string) => Promise<boolean>;
  onRetryConnection?: () => void;
  onDismissInspector?: () => void;
  onDismissError?: () => void;
}

interface CopyPack {
  verifiedBadge: string;
  passTitle: string;
  checkedInLabel: string;
  walkLabel: string;
  freeSpotsLabel: string;
  parityLabel: string;
  freshnessLabel: string;
  navigateCta: string;
  walkBackCta: string;
  confirmParkedCta: string;
  parkedActiveCta: string;
  releaseHoldCta: string;
  leavingSpotCta: string;
  disputeCta: string;
}

const COPY_PACKS: Record<"en" | "mr" | "hi", CopyPack> = {
  en: {
    verifiedBadge: "NMC POLICY VERIFIED · TOW-SAFE",
    passTitle: "Digital Tow-Safe Parking Pass",
    checkedInLabel: "IST Check-In",
    walkLabel: "Walk Estimate",
    freeSpotsLabel: "Free Spots",
    parityLabel: "Rule Parity",
    freshnessLabel: "Signal Freshness",
    navigateCta: "Navigate via Google Maps",
    walkBackCta: "Walk Back to My Vehicle",
    confirmParkedCta: "Confirm Parked",
    parkedActiveCta: "Parked Active",
    releaseHoldCta: "Release Hold",
    leavingSpotCta: "Leaving Spot",
    disputeCta: "Report Challan / Towing Dispute",
  },
  mr: {
    verifiedBadge: "NMC नियम तपासले · टो-सेफ",
    passTitle: "डिजिटल टो-सेफ पार्किंग पास",
    checkedInLabel: "IST चेक-इन वेळ",
    walkLabel: "चालण्याचे अंतर",
    freeSpotsLabel: "मोकळ्या जागा",
    parityLabel: "P1/P2 नियम",
    freshnessLabel: "सिग्नल स्थिती",
    navigateCta: "Google Maps ने मार्ग दाखवा",
    walkBackCta: "माझ्या गाडीकडे परत चाला",
    confirmParkedCta: "पार्क केले",
    parkedActiveCta: "पार्किंग सक्रिय",
    releaseHoldCta: "होल्ड सोडा",
    leavingSpotCta: "गाडी बाहेर काढत आहे",
    disputeCta: "चलन / टोइंग तक्रार नोंदवा",
  },
  hi: {
    verifiedBadge: "NMC नीति सत्यापित · टो-सेफ",
    passTitle: "डिजिटल टो-सेफ पार्किंग पास",
    checkedInLabel: "IST चेक-इन समय",
    walkLabel: "पैदल दूरी",
    freeSpotsLabel: "खाली स्थान",
    parityLabel: "P1/P2 नियम",
    freshnessLabel: "सिग्नल ताजगी",
    navigateCta: "Google Maps से नेविगेट करें",
    walkBackCta: "मेरी गाड़ी तक वापस पैदल जाएं",
    confirmParkedCta: "पार्क कन्फर्म करें",
    parkedActiveCta: "पार्किंग सक्रिय",
    releaseHoldCta: "होल्ड छोड़ें",
    leavingSpotCta: "जगह खाली कर रहा हूं",
    disputeCta: "चालान / टोइंग विवाद दर्ज करें",
  },
};

function formatCountdown(expiresAtIso: string, nowMs: number): string {
  const target = Date.parse(expiresAtIso);
  if (Number.isNaN(target)) return "10:00";
  const remainingSec = Math.max(0, Math.floor((target - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatSignalFreshness(
  signalSource: SignalSource,
  ageSec?: number | null
): { badge: string; detail: string; isLive: boolean } {
  if (signalSource !== "LIVE_PULSE") {
    return {
      badge: "Prior Baseline",
      detail: "Baseline schedule",
      isLive: false,
    };
  }
  if (typeof ageSec !== "number" || Number.isNaN(ageSec) || ageSec < 60) {
    return {
      badge: "Live Steward Signal",
      detail: "Just now",
      isLive: true,
    };
  }
  const mins = Math.floor(ageSec / 60);
  if (mins < 60) {
    return {
      badge: "Live Steward Signal",
      detail: `${mins}m ago`,
      isLive: true,
    };
  }
  return {
    badge: "Live Steward Signal",
    detail: `${Math.floor(mins / 60)}h ago`,
    isLive: true,
  };
}

function formatIstTimestamp(iso?: string | null): string {
  const dt = iso ? new Date(iso) : new Date();
  if (Number.isNaN(dt.getTime())) return "IST Live";
  return dt.toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function KerbParityDiagram({
  parity,
  vehicleType,
}: {
  parity: ParityRule;
  vehicleType: VehicleType;
}) {
  const isOdd = parity === "P1_ODD";
  return (
    <div className="mt-3 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
      <div className="flex items-center justify-between font-mono-tabular text-[10px] font-medium text-[#64748B]">
        <span>KERB SIDE ALLOCATION</span>
        <span className="text-[#0F172A]">
          {isOdd ? "P1 ODD · LEFT KERB" : "P2 EVEN · RIGHT KERB"} · {vehicleType}
        </span>
      </div>
      <svg
        viewBox="0 0 340 62"
        className="mt-1.5 h-[54px] w-full"
        role="img"
        aria-label={`Kerb parity diagram showing ${
          isOdd ? "Left Kerb P1 Odd" : "Right Kerb P2 Even"
        } active for ${vehicleType}`}
      >
        {/* Road surface */}
        <rect
          x={6}
          y={10}
          width={328}
          height={42}
          rx={4}
          fill="#FFFFFF"
          stroke="#CBD5E1"
          strokeWidth={1}
        />
        {/* Center dashed lane divider */}
        <line
          x1={16}
          y1={31}
          x2={324}
          y2={31}
          stroke="#94A3B8"
          strokeWidth={1.25}
          strokeDasharray="6 5"
        />
        {/* Left Kerb (P1 Odd) */}
        <rect
          x={12}
          y={13}
          width={142}
          height={14}
          rx={3}
          fill={isOdd ? "#DCFCE7" : "#F1F5F9"}
          stroke={isOdd ? "#047857" : "#CBD5E1"}
          strokeWidth={isOdd ? 1.4 : 1}
        />
        <text
          x={83}
          y={23}
          textAnchor="middle"
          fontSize="9"
          fontFamily="var(--font-mono)"
          fontWeight={isOdd ? "600" : "400"}
          fill={isOdd ? "#065F46" : "#64748B"}
        >
          {isOdd ? `LEFT KERB · P1 (${vehicleType})` : "LEFT KERB · P1"}
        </text>
        {/* Right Kerb (P2 Even) */}
        <rect
          x={186}
          y={35}
          width={142}
          height={14}
          rx={3}
          fill={!isOdd ? "#DCFCE7" : "#F1F5F9"}
          stroke={!isOdd ? "#047857" : "#CBD5E1"}
          strokeWidth={!isOdd ? 1.4 : 1}
        />
        <text
          x={257}
          y={45}
          textAnchor="middle"
          fontSize="9"
          fontFamily="var(--font-mono)"
          fontWeight={!isOdd ? "600" : "400"}
          fill={!isOdd ? "#065F46" : "#64748B"}
        >
          {!isOdd ? `RIGHT KERB · P2 (${vehicleType})` : "RIGHT KERB · P2"}
        </text>
      </svg>
    </div>
  );
}

export function TrustCardDrawer({
  lifecycle,
  assignment,
  inspectedLane,
  activeLaneLive,
  parityRule,
  vehicleType,
  languageHint,
  checkedInAtIso,
  errorMessage,
  actionBusy,
  crowdBusy = false,
  crowdFeedback,
  disputeBusy = false,
  disputeFeedback,
  onConfirmParked,
  onReleaseHold,
  onHoldInspectedLane,
  onCrowdSignal,
  onReturnToActiveHold,
  onSubmitDispute,
  onRetryConnection,
  onDismissInspector,
  onDismissError,
}: TrustCardDrawerProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [disputeModalOpen, setDisputeModalOpen] = useState(false);
  const [disputeNote, setDisputeNote] = useState("");

  const langKey: "en" | "mr" | "hi" =
    languageHint === "mr" || languageHint === "hi" ? languageHint : "en";
  const copy = COPY_PACKS[langKey];

  const assignedData =
    assignment && assignment.status === "ASSIGNED" ? assignment : null;
  const hasOngoingHold =
    Boolean(assignedData) &&
    (lifecycle === "ASSIGNED" || lifecycle === "ACTIVE_PARK");

  useEffect(() => {
    if (!assignedData || lifecycle !== "ASSIGNED") return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [assignedData, lifecycle]);

  // Loading Skeleton (crisp static hairline geometry)
  if (lifecycle === "LOADING" && !inspectedLane) {
    return (
      <aside
        aria-label="Checking side-lane parking policy"
        className="liquid-glass-surface w-full rounded-[10px] p-4 sm:w-[390px]"
      >
        <div className="h-7 w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
        <div className="mt-3 h-6 w-3/4 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
        <div className="mt-2 h-4 w-5/6 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
        <div className="mt-4 grid grid-cols-2 gap-2">
          <div className="h-14 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
          <div className="h-14 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
          <div className="h-14 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
          <div className="h-14 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
        </div>
        <div className="mt-4 h-16 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
        <div className="mt-4 h-10 w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
      </aside>
    );
  }

  // Error Diagnostic Banner
  if (lifecycle === "ERROR" && errorMessage && !inspectedLane) {
    return (
      <aside
        role="alert"
        className="liquid-glass-surface w-full rounded-[10px] p-4 sm:w-[390px]"
      >
        <div className="flex items-start justify-between gap-2 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-3 py-2.5 text-[#BE123C]">
          <div className="flex items-start gap-2">
            <AlertTriangle
              size={16}
              strokeWidth={1.75}
              className="mt-0.5 shrink-0"
            />
            <div>
              <p className="text-[13px] font-medium">
                Routing Request Interrupted
              </p>
              <p className="mt-0.5 text-[12px] text-[#9F1239]">
                {errorMessage}
              </p>
            </div>
          </div>
          {onDismissError && (
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Close alert"
              className="gp-focus-ring rounded p-1 text-[#9F1239] hover:bg-[#FFE4E6]"
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          )}
        </div>
        {onRetryConnection && (
          <button
            type="button"
            onClick={onRetryConnection}
            className="liquid-glass-btn gp-focus-ring mt-3 inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-[8px] px-3 text-[13px] font-medium"
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            <span>Retry Connection</span>
          </button>
        )}
      </aside>
    );
  }

  // Inspected Lane Preview (never overwrites an ongoing activeHold!)
  if (inspectedLane) {
    const isExclusion = inspectedLane.verification_status === "exclusion";
    const isUnverified = inspectedLane.verification_status === "unverified";
    const isBlocked = inspectedLane.is_blocked;
    const vehicleMismatch = !inspectedLane.allowed_vehicles.includes(vehicleType);
    const noFreeSpots = inspectedLane.effective_free <= 0;

    let holdDisabledReason: string | null = null;
    if (isExclusion) {
      holdDisabledReason =
        "Permanent NMC no-parking exclusion zone. Holding disabled.";
    } else if (isUnverified) {
      holdDisabledReason =
        "Unverified lane excluded from routing until NMC field audit.";
    } else if (isBlocked) {
      holdDisabledReason =
        "Lane is currently marked blocked by NMC or steward.";
    } else if (vehicleMismatch) {
      holdDisabledReason = `Allowed for ${inspectedLane.allowed_vehicles.join(
        " / "
      )} only. Switch vehicle toggle to ${inspectedLane.allowed_vehicles[0]}.`;
    } else if (noFreeSpots) {
      holdDisabledReason = "No free spots remaining in this side lane.";
    }

    const freshness = formatSignalFreshness(
      inspectedLane.signal_source,
      inspectedLane.last_signal_age_sec
    );
    const canCrowdReport = !isExclusion && !isUnverified && !isBlocked;

    return (
      <aside
        aria-label="Inspected side-lane details"
        onPointerMove={handlePointerOpticalMove}
        className="liquid-glass-surface optical-hover-surface w-full rounded-[10px] p-4 sm:w-[390px]"
      >
        {hasOngoingHold && (
          <button
            type="button"
            onClick={onReturnToActiveHold}
            onPointerMove={handlePointerOpticalMove}
            className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring mb-3 flex min-h-[34px] w-full items-center justify-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium text-[#1D4ED8]"
          >
            <ArrowLeft size={14} strokeWidth={1.75} />
            <span>Return to Active Hold</span>
          </button>
        )}

        <div className="flex items-center justify-between gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono-tabular text-[11px] font-semibold ${
              isExclusion || isBlocked || isUnverified
                ? "border-[#BE123C]/25 bg-[#FFF1F2] text-[#BE123C]"
                : "border-[#047857]/25 bg-[#ECFDF5] text-[#047857]"
            }`}
          >
            <ShieldCheck size={13} strokeWidth={1.75} />
            <span>
              {isExclusion
                ? "NO-PARKING EXCLUSION"
                : isUnverified
                  ? "UNVERIFIED · EXCLUDED"
                  : isBlocked
                    ? "TEMPORARILY BLOCKED"
                    : "NMC VERIFIED LANE"}
            </span>
          </span>
          {onDismissInspector && (
            <button
              type="button"
              onClick={onDismissInspector}
              aria-label="Close lane preview"
              className="gp-focus-ring rounded p-1 text-[#64748B] hover:bg-[#F8FAFC] hover:text-[#0F172A]"
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          )}
        </div>

        <h2 className="mt-2.5 text-[18px] font-semibold leading-tight text-[#0F172A]">
          {inspectedLane.name}
        </h2>
        <p className="mt-1 text-[13px] text-[#334155]">
          {inspectedLane.landmark_anchor}
        </p>

        {/* Signal Freshness Badge */}
        <div className="mt-2.5 flex items-center justify-between rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-[11px]">
          <span
            className={`font-semibold ${
              freshness.isLive ? "text-[#047857]" : "text-[#475569]"
            }`}
          >
            {freshness.badge}
          </span>
          <span className="font-mono-tabular text-[#64748B]">
            {freshness.detail}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-3 overflow-hidden rounded-md border border-[#E2E8F0] bg-white">
          <div className="border-r border-[#E2E8F0] px-2.5 py-2">
            <p className="text-[11px] text-[#64748B]">Free</p>
            <p className="font-mono-tabular text-[13px] font-semibold text-[#0F172A]">
              {isExclusion
                ? "Excluded"
                : `${inspectedLane.effective_free}/${inspectedLane.total_capacity}`}
            </p>
          </div>
          <div className="border-r border-[#E2E8F0] px-2.5 py-2">
            <p className="text-[11px] text-[#64748B]">Width</p>
            <p className="font-mono-tabular text-[13px] font-semibold text-[#0F172A]">
              {inspectedLane.road_width_m.toFixed(1)} m
            </p>
          </div>
          <div className="px-2.5 py-2">
            <p className="text-[11px] text-[#64748B]">Parity</p>
            <p className="font-mono-tabular text-[13px] font-semibold text-[#0F172A]">
              {parityRule === "P2_EVEN" ? "P2 EVEN" : "P1 ODD"}
            </p>
          </div>
        </div>

        <div className="mt-3 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2">
          <p className="text-[12px] text-[#334155]">
            {inspectedLane.rule_citation}
          </p>
        </div>

        {/* Direct Hold Action or Explicit Policy Gate Reason */}
        {holdDisabledReason ? (
          <div className="mt-3 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-3 py-2 text-[12px] text-[#9F1239]">
            {holdDisabledReason}
          </div>
        ) : (
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => onHoldInspectedLane(inspectedLane)}
            onPointerMove={handlePointerOpticalMove}
            className="liquid-glass-btn-primary optical-hover-surface optical-hover-btn gp-focus-ring mt-3 flex min-h-[42px] w-full items-center justify-center gap-2 rounded-[8px] px-3 text-[13px] font-medium disabled:opacity-50"
          >
            <span>Hold Spot Here (10m)</span>
          </button>
        )}

        {/* 1-Tap Crowd Freshness Signals */}
        {canCrowdReport && (
          <div className="mt-3 border-t border-[#E2E8F0] pt-3">
            <p className="text-[11px] font-medium text-[#64748B]">
              At this lane right now? Share live crowd status
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={crowdBusy}
                onClick={() => onCrowdSignal(inspectedLane.lane_id, "STILL_OPEN")}
                onPointerMove={handlePointerOpticalMove}
                className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring flex min-h-[36px] items-center justify-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium text-[#047857] disabled:opacity-50"
              >
                <ThumbsUp size={13} strokeWidth={1.75} />
                <span>Still Open</span>
              </button>
              <button
                type="button"
                disabled={crowdBusy}
                onClick={() =>
                  onCrowdSignal(inspectedLane.lane_id, "JUST_FILLED")
                }
                onPointerMove={handlePointerOpticalMove}
                className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring flex min-h-[36px] items-center justify-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium text-[#BE123C] disabled:opacity-50"
              >
                <ThumbsDown size={13} strokeWidth={1.75} />
                <span>Just Filled</span>
              </button>
            </div>
            {crowdFeedback && (
              <p className="mt-2 text-[11px] font-medium text-[#047857]">
                {crowdFeedback}
              </p>
            )}
          </div>
        )}
      </aside>
    );
  }

  // CORRIDOR_FULL Overflow Card
  if (
    lifecycle === "CORRIDOR_FULL" &&
    assignment &&
    assignment.status === "CORRIDOR_FULL"
  ) {
    return (
      <aside
        aria-label="Corridor capacity full notice"
        onPointerMove={handlePointerOpticalMove}
        className="liquid-glass-surface optical-hover-surface w-full rounded-[10px] p-4 sm:w-[390px]"
      >
        <div className="flex items-center justify-between gap-2 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-3 py-2 text-[#BE123C]">
          <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] font-semibold tracking-[0.02em]">
            <AlertTriangle size={14} strokeWidth={1.75} />
            <span>CORRIDOR AT SPILLOVER CAP</span>
          </span>
          {onDismissError && (
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss overflow notice"
              className="gp-focus-ring rounded p-0.5 hover:bg-[#FFE4E6]"
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          )}
        </div>

        <h2 className="mt-3 text-[18px] font-semibold leading-snug text-[#0F172A]">
          Nearby verified side lanes are full
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-[#334155]">
          {assignment.spoken_reply}
        </p>

        <div className="mt-3 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <p className="font-mono-tabular text-[11px] font-medium text-[#64748B]">
            NEAREST VERIFIED OVERFLOW LOT
          </p>
          <p className="mt-1 text-[14px] font-semibold text-[#0F172A]">
            {assignment.nearest_overflow_lot}
          </p>
        </div>
      </aside>
    );
  }

  // ASSIGNED or ACTIVE_PARK Digital Tow-Safe Pass
  if (
    (lifecycle === "ASSIGNED" || lifecycle === "ACTIVE_PARK") &&
    assignedData
  ) {
    const lane = assignedData.assigned_lane;
    const liveFree =
      activeLaneLive?.lane_id === lane.lane_id
        ? activeLaneLive.effective_free
        : lane.effective_free_after_hold;
    const liveSignalAge =
      activeLaneLive?.lane_id === lane.lane_id
        ? activeLaneLive.last_signal_age_sec
        : lane.signal_age_sec;
    const liveSignalSource =
      activeLaneLive?.lane_id === lane.lane_id
        ? activeLaneLive.signal_source
        : lane.signal_source;

    const freshness = formatSignalFreshness(liveSignalSource, liveSignalAge);
    const walkMinutes =
      typeof lane.walk_minutes === "number" && lane.walk_minutes > 0
        ? lane.walk_minutes
        : Math.max(1, Math.round(lane.walk_distance_m / 75));

    const countdownText =
      lifecycle === "ACTIVE_PARK"
        ? "PARKED"
        : `HOLD ${formatCountdown(assignedData.hold_expires_at, nowMs)}`;

    const parityLabel =
      lane.parity_verified === "P1_ODD" ? "P1 ODD" : "P2 EVEN";

    const destLat = lane.entry_point?.lat ?? activeLaneLive?.entry_point.lat;
    const destLng = lane.entry_point?.lng ?? activeLaneLive?.entry_point.lng;
    const walkBackUrl =
      typeof destLat === "number" && typeof destLng === "number"
        ? `https://www.google.com/maps/dir/?api=1&destination=${destLat},${destLng}&travelmode=walking`
        : lane.maps_deep_link;

    const handleDisputeSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (disputeNote.trim().length < 3 || disputeBusy) return;
      const ok = await onSubmitDispute(lane.lane_id, disputeNote.trim());
      if (ok) {
        setDisputeNote("");
        setDisputeModalOpen(false);
      }
    };

    return (
      <aside
        aria-label={
          lifecycle === "ACTIVE_PARK"
            ? "Digital Tow-Safe Parking Pass"
            : "Assigned parking trust card"
        }
        onPointerMove={handlePointerOpticalMove}
        className="liquid-glass-surface optical-hover-surface w-full rounded-[10px] p-4 sm:w-[390px]"
      >
        {/* Legal Verification Header Strip */}
        <div className="flex items-center justify-between gap-2 rounded-md border border-[#047857]/25 bg-[#ECFDF5] px-2.5 py-1.5 text-[#047857]">
          <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] font-semibold">
            <ShieldCheck size={14} strokeWidth={1.75} />
            <span>{copy.verifiedBadge}</span>
          </span>
          <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] font-semibold text-[#065F46]">
            <Clock size={12} strokeWidth={1.75} />
            <span>{countdownText}</span>
          </span>
        </div>

        {/* Active Pass Banner */}
        {lifecycle === "ACTIVE_PARK" && (
          <div className="mt-2.5 flex items-center justify-between rounded-md border border-[#1D4ED8]/25 bg-[#EFF6FF] px-3 py-2 text-[12px]">
            <span className="font-semibold text-[#1E3A8A]">
              {copy.passTitle}
            </span>
            <span className="font-mono-tabular text-[11px] font-medium text-[#1D4ED8]">
              {copy.checkedInLabel} · {formatIstTimestamp(checkedInAtIso)}
            </span>
          </div>
        )}

        {/* Primary Lane Instruction */}
        <div className="mt-3">
          <h2 className="text-[19px] font-semibold leading-tight text-[#0F172A]">
            {lane.name}
          </h2>
          <p className="mt-1 flex items-center gap-1.5 text-[13px] text-[#334155]">
            <MapPin
              size={14}
              strokeWidth={1.75}
              className="shrink-0 text-[#1D4ED8]"
            />
            <span>{lane.landmark_anchor}</span>
          </p>
          <p className="mt-1 flex items-center gap-1.5 font-mono-tabular text-[11px] text-[#475569]">
            <Footprints size={13} strokeWidth={1.75} className="text-[#1D4ED8]" />
            <span>
              ~{walkMinutes} min walk · {lane.walk_distance_m}m
            </span>
          </p>
        </div>

        {/* 4-Cell Spec Grid */}
        <div className="mt-3 grid grid-cols-2 overflow-hidden rounded-md border border-[#E2E8F0] bg-white">
          <div className="border-b border-r border-[#E2E8F0] px-3 py-2">
            <p className="text-[11px] text-[#64748B]">{copy.walkLabel}</p>
            <p className="mt-0.5 font-mono-tabular text-[13px] font-semibold text-[#0F172A]">
              ~{walkMinutes} min ({lane.walk_distance_m}m)
            </p>
          </div>
          <div className="border-b border-[#E2E8F0] px-3 py-2">
            <p className="text-[11px] text-[#64748B]">{copy.freeSpotsLabel}</p>
            <p className="mt-0.5 font-mono-tabular text-[13px] font-semibold text-[#047857]">
              {liveFree} spots
            </p>
          </div>
          <div className="border-r border-[#E2E8F0] px-3 py-2">
            <p className="text-[11px] text-[#64748B]">{copy.parityLabel}</p>
            <p className="mt-0.5 font-mono-tabular text-[13px] font-semibold text-[#0F172A]">
              {parityLabel}
            </p>
          </div>
          <div className="px-3 py-2">
            <p className="text-[11px] text-[#64748B]">{copy.freshnessLabel}</p>
            <p
              className={`mt-0.5 text-[12px] font-semibold ${
                freshness.isLive ? "text-[#047857]" : "text-[#475569]"
              }`}
            >
              {freshness.badge} · {freshness.detail}
            </p>
          </div>
        </div>

        {/* Inline SVG Kerb Parity Diagram */}
        <KerbParityDiagram
          parity={lane.parity_verified}
          vehicleType={vehicleType}
        />

        {/* Official NMC Notification Citation Box */}
        <div className="mt-3 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2">
          <p className="font-mono-tabular text-[10px] font-medium tracking-[0.02em] text-[#64748B]">
            OFFICIAL NOTIFICATION CITATION
          </p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-[#334155]">
            {lane.rule_citation}
          </p>
        </div>

        {/* Action Footer */}
        <div className="mt-3 space-y-2">
          {lifecycle === "ACTIVE_PARK" ? (
            <a
              href={walkBackUrl}
              target="_blank"
              rel="noopener noreferrer"
              onPointerMove={handlePointerOpticalMove}
              className="liquid-glass-btn-primary optical-hover-surface optical-hover-btn gp-focus-ring flex min-h-[42px] w-full items-center justify-center gap-2 rounded-[8px] px-4 text-[13px] font-medium"
            >
              <Footprints size={15} strokeWidth={1.75} />
              <span>{copy.walkBackCta}</span>
              <ExternalLink
                size={13}
                strokeWidth={1.75}
                className="opacity-80"
              />
            </a>
          ) : (
            <a
              href={lane.maps_deep_link}
              target="_blank"
              rel="noopener noreferrer"
              onPointerMove={handlePointerOpticalMove}
              className="liquid-glass-btn-primary optical-hover-surface optical-hover-btn gp-focus-ring flex min-h-[42px] w-full items-center justify-center gap-2 rounded-[8px] px-4 text-[13px] font-medium"
            >
              <Navigation size={15} strokeWidth={1.75} />
              <span>{copy.navigateCta}</span>
              <ExternalLink
                size={13}
                strokeWidth={1.75}
                className="opacity-80"
              />
            </a>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={actionBusy || lifecycle === "ACTIVE_PARK"}
              onClick={() => onConfirmParked(assignedData.hold_id)}
              onPointerMove={handlePointerOpticalMove}
              className={`optical-hover-surface optical-hover-btn gp-focus-ring flex min-h-[40px] items-center justify-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium text-white disabled:opacity-65 ${
                lifecycle === "ACTIVE_PARK"
                  ? "bg-[#065F46]"
                  : "bg-[#047857] hover:bg-[#065F46]"
              }`}
            >
              <CheckCircle2 size={14} strokeWidth={1.75} />
              <span>
                {lifecycle === "ACTIVE_PARK"
                  ? copy.parkedActiveCta
                  : copy.confirmParkedCta}
              </span>
            </button>

            <button
              type="button"
              disabled={actionBusy}
              onClick={() => onReleaseHold(assignedData.hold_id)}
              onPointerMove={handlePointerOpticalMove}
              className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring flex min-h-[40px] items-center justify-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium disabled:opacity-50"
            >
              <span>
                {lifecycle === "ACTIVE_PARK"
                  ? copy.leavingSpotCta
                  : copy.releaseHoldCta}
              </span>
            </button>
          </div>

          {lifecycle === "ACTIVE_PARK" && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setDisputeModalOpen((prev) => !prev)}
                className="gp-focus-ring flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-[8px] border border-[#BE123C]/30 bg-[#FFF1F2]/80 px-3 text-[12px] font-medium text-[#9F1239] transition-colors hover:bg-[#FFE4E6]"
              >
                <Flag size={13} strokeWidth={1.75} />
                <span>{copy.disputeCta}</span>
              </button>

              {disputeModalOpen && (
                <form
                  onSubmit={handleDisputeSubmit}
                  className="mt-2 rounded-md border border-[#E2E8F0] bg-white p-3"
                >
                  <label
                    htmlFor="dispute-note-input"
                    className="block text-[11px] font-medium text-[#0F172A]"
                  >
                    Describe challan or towing dispute
                  </label>
                  <textarea
                    id="dispute-note-input"
                    rows={2}
                    required
                    minLength={3}
                    value={disputeNote}
                    onChange={(e) => setDisputeNote(e.target.value)}
                    placeholder="Traffic officer questioned parity sign despite verified NMC notification..."
                    className="gp-focus-ring mt-1.5 w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-2 text-[12px] text-[#0F172A]"
                  />
                  <div className="mt-2 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setDisputeModalOpen(false)}
                      className="rounded-md border border-[#E2E8F0] px-2.5 py-1 text-[11px] font-medium text-[#334155]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={disputeBusy || disputeNote.trim().length < 3}
                      className="rounded-md bg-[#BE123C] px-3 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                    >
                      {disputeBusy ? "Submitting..." : "Submit Dispute"}
                    </button>
                  </div>
                </form>
              )}

              {disputeFeedback && (
                <p
                  role="status"
                  className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-[#047857]"
                >
                  <ShieldAlert size={13} strokeWidth={1.75} />
                  <span>{disputeFeedback}</span>
                </p>
              )}
            </div>
          )}
        </div>
      </aside>
    );
  }

  // Empty Ready State
  return (
    <aside
      aria-label="Driver parking status"
      onPointerMove={handlePointerOpticalMove}
      className="liquid-glass-surface optical-hover-surface w-full rounded-[10px] p-4 sm:w-[390px]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] font-medium text-[#334155]">
          <ShieldCheck size={14} strokeWidth={1.75} className="text-[#047857]" />
          <span>
            {lifecycle === "RELEASED"
              ? "HOLD RELEASED · READY"
              : "POLICY GATE READY"}
          </span>
        </span>
        <span className="font-mono-tabular text-[11px] text-[#64748B]">
          {parityRule === "P2_EVEN" ? "P2 EVEN DATE" : "P1 ODD DATE"}
        </span>
      </div>

      <p className="mt-2.5 text-[14px] font-medium text-[#0F172A]">
        {lifecycle === "RELEASED"
          ? "Your soft-hold was released back to the corridor pool."
          : "No active soft-hold yet"}
      </p>
      <p className="mt-1 text-[13px] leading-relaxed text-[#334155]">
        Tap the microphone and name a Nagpur landmark such as Variety Square,
        WHC Road, or Residency Road. You can also click any side-lane line on
        the map to inspect NMC rules.
      </p>
    </aside>
  );
}
