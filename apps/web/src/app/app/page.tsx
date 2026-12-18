"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { NagpurVectorMap } from "@/components/map/NagpurVectorMap";
import { VoiceCommandDock } from "@/components/voice/VoiceCommandDock";
import {
  TrustCardDrawer,
  type HoldLifecycleState,
} from "@/components/parking/TrustCardDrawer";
import { useCorridorSocket } from "@/hooks/useCorridorSocket";
import {
  preloadVoiceBundle,
  useVoiceSession,
} from "@/hooks/useVoiceSession";
import {
  ApiError,
  confirmHold,
  createDirectHold,
  createDispute,
  fetchLanes,
  findParking,
  releaseHold,
  submitCrowdSignal,
} from "@/lib/api";
import { handlePointerOpticalMove } from "@/lib/pointer";
import type {
  ActiveParkStorage,
  CorridorSlug,
  CorridorSocketEvent,
  CrowdSignalType,
  FindParkingResponse,
  HoldActionResponse,
  LaneRecord,
  LanguageCode,
  LanguageHint,
  ParityRule,
  VehicleType,
} from "@/lib/types";

const CORRIDORS: { value: CorridorSlug; label: string }[] = [
  { value: "sitabuldi", label: "Sitabuldi" },
  { value: "dharampeth", label: "Dharampeth" },
  { value: "sadar", label: "Sadar" },
];

const VEHICLES: VehicleType[] = ["2W", "4W"];
const ACTIVE_PARK_STORAGE_KEY = "galipark_active_park";

function createSessionId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `sess_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `sess_${Math.random().toString(36).slice(2, 14)}`;
}

export default function DriverAppPage() {
  const [sessionId] = useState<string>(() => createSessionId());
  const [corridor, setCorridor] = useState<CorridorSlug>("sitabuldi");
  const [vehicleType, setVehicleType] = useState<VehicleType>("2W");
  const [languageHint, setLanguageHint] = useState<LanguageHint>("auto");

  const [lanes, setLanes] = useState<LaneRecord[]>([]);
  const [parityRule, setParityRule] = useState<ParityRule | null>(null);
  const [lanesError, setLanesError] = useState<string | null>(null);
  const [lanesLoading, setLanesLoading] = useState<boolean>(true);

  const [inspectedLaneId, setInspectedLaneId] = useState<string | null>(null);
  const [assignment, setAssignment] = useState<FindParkingResponse | null>(null);
  const [lifecycle, setLifecycle] = useState<HoldLifecycleState>("IDLE");
  const [checkedInAtIso, setCheckedInAtIso] = useState<string | null>(null);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [crowdBusy, setCrowdBusy] = useState<boolean>(false);
  const [crowdFeedback, setCrowdFeedback] = useState<string | null>(null);
  const [disputeBusy, setDisputeBusy] = useState<boolean>(false);
  const [disputeFeedback, setDisputeFeedback] = useState<string | null>(null);

  const [mobileSheetExpanded, setMobileSheetExpanded] = useState<boolean>(true);
  const [driverLocation, setDriverLocation] = useState<{
    lat: number;
    lng: number;
  } | null>(null);

  // Preload acoustic voice runtime bundle + preconnect media origins on /app mount
  useEffect(() => {
    preloadVoiceBundle();
  }, []);

  // Hydrate persisted Tow-Safe Parking Pass from localStorage on mount
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(ACTIVE_PARK_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as ActiveParkStorage;
      if (parsed?.hold_id && parsed?.assigned_lane?.lane_id) {
        setAssignment({
          status: "ASSIGNED",
          hold_id: parsed.hold_id,
          hold_expires_at: parsed.hold_expires_at,
          resolved_landmark: parsed.resolved_landmark,
          assigned_lane: parsed.assigned_lane,
          spoken_reply: "",
        });
        setVehicleType(parsed.vehicle_type ?? "2W");
        setCheckedInAtIso(parsed.checked_in_at ?? null);
        setLifecycle("ACTIVE_PARK");
      }
    } catch {
      window.localStorage.removeItem(ACTIVE_PARK_STORAGE_KEY);
    }
  }, []);

  // Optional non-blocking browser geolocation
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setDriverLocation({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        });
      },
      () => {
        // Default corridor centroid used on backend if permission declined
      },
      { timeout: 3000, maximumAge: 60000 }
    );
  }, []);

  const loadCorridorLanes = useCallback(async () => {
    setLanesLoading(true);
    setLanesError(null);
    try {
      const res = await fetchLanes(corridor, vehicleType);
      setLanes(res.lanes);
      setParityRule(res.parity_rule);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.detail
          : "Backend offline. Retry connection.";
      setLanesError(msg);
    } finally {
      setLanesLoading(false);
    }
  }, [corridor, vehicleType]);

  useEffect(() => {
    void loadCorridorLanes();
  }, [loadCorridorLanes]);

  const handleAssignmentReceived = useCallback(
    (payload: FindParkingResponse) => {
      setAssignment(payload);
      setActionError(null);
      setCrowdFeedback(null);
      setDisputeFeedback(null);
      setInspectedLaneId(null);
      setMobileSheetExpanded(true);

      if (payload.status === "ASSIGNED") {
        setLifecycle("ASSIGNED");
        setCheckedInAtIso(null);
        void loadCorridorLanes();
      } else {
        setLifecycle("CORRIDOR_FULL");
      }
    },
    [loadCorridorLanes]
  );

  const handleHoldActionCompleted = useCallback(
    (res: HoldActionResponse) => {
      if (res.state === "ACTIVE_PARK") {
        const nowIso = new Date().toISOString();
        setCheckedInAtIso(nowIso);
        setLifecycle("ACTIVE_PARK");
        if (assignment && assignment.status === "ASSIGNED") {
          const toStore: ActiveParkStorage = {
            hold_id: assignment.hold_id,
            hold_expires_at: assignment.hold_expires_at,
            checked_in_at: nowIso,
            vehicle_type: vehicleType,
            resolved_landmark: assignment.resolved_landmark,
            assigned_lane: assignment.assigned_lane,
          };
          window.localStorage.setItem(
            ACTIVE_PARK_STORAGE_KEY,
            JSON.stringify(toStore)
          );
        }
      } else {
        window.localStorage.removeItem(ACTIVE_PARK_STORAGE_KEY);
        setAssignment(null);
        setCheckedInAtIso(null);
        setDisputeFeedback(null);
        setLifecycle("RELEASED");
      }
      void loadCorridorLanes();
    },
    [assignment, loadCorridorLanes, vehicleType]
  );

  const handleCorridorSocketEvent = useCallback((ev: CorridorSocketEvent) => {
    if (!ev.lane_id) return;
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
  }, []);

  const activeHoldId =
    assignment && assignment.status === "ASSIGNED" ? assignment.hold_id : null;

  const voiceSession = useVoiceSession({
    sessionId,
    corridor,
    languageHint,
    vehicleType,
    activeHoldId,
    driverLocation,
    onToolAssignment: handleAssignmentReceived,
    onHoldActionCompleted: handleHoldActionCompleted,
  });

  const { corridorStatus } = useCorridorSocket({
    sessionId,
    onCorridorEvent: handleCorridorSocketEvent,
    onSessionPayload: handleAssignmentReceived,
  });

  const runDirectLandmarkSearch = useCallback(
    async (landmarkQuery: string) => {
      setLifecycle("LOADING");
      setActionError(null);
      setInspectedLaneId(null);
      try {
        const lang: LanguageCode =
          languageHint === "auto" ? "en" : languageHint;
        const result = await findParking({
          session_id: sessionId,
          landmark_query: landmarkQuery,
          vehicle_type: vehicleType,
          duration_mins: 45,
          language: lang,
          driver_lat: driverLocation?.lat,
          driver_lng: driverLocation?.lng,
        });
        handleAssignmentReceived(result);
        voiceSession.setTranscript(result.spoken_reply);
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? err.detail
            : "Backend offline. Retry connection.";
        setActionError(msg);
        setLifecycle("ERROR");
      }
    },
    [
      driverLocation,
      handleAssignmentReceived,
      languageHint,
      sessionId,
      voiceSession,
      vehicleType,
    ]
  );

  const handleHoldInspectedLane = useCallback(
    async (lane: LaneRecord) => {
      setActionBusy(true);
      setActionError(null);
      try {
        const lang: LanguageCode =
          languageHint === "auto" ? "en" : languageHint;
        const res = await createDirectHold({
          lane_id: lane.lane_id,
          vehicle_type: vehicleType,
          session_id: sessionId,
          duration_mins: 45,
          language: lang,
          origin_lat: driverLocation?.lat,
          origin_lng: driverLocation?.lng,
        });
        handleAssignmentReceived(res);
        voiceSession.setTranscript(res.spoken_reply);
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? err.detail
            : "Failed to hold selected lane.";
        setActionError(msg);
        setInspectedLaneId(null);
        setLifecycle("ERROR");
      } finally {
        setActionBusy(false);
      }
    },
    [
      driverLocation,
      handleAssignmentReceived,
      languageHint,
      sessionId,
      voiceSession,
      vehicleType,
    ]
  );

  const handleCrowdSignal = useCallback(
    async (laneId: string, signal: CrowdSignalType) => {
      setCrowdBusy(true);
      setCrowdFeedback(null);
      try {
        const res = await submitCrowdSignal(laneId, {
          signal,
          session_id: sessionId,
        });
        setCrowdFeedback(
          signal === "STILL_OPEN"
            ? `Updated: ${res.effective_free} spots reported open`
            : `Updated: marked tight (${res.effective_free} free)`
        );
        void loadCorridorLanes();
      } catch (err) {
        setCrowdFeedback(
          err instanceof ApiError
            ? err.detail
            : "Could not submit crowd update."
        );
      } finally {
        setCrowdBusy(false);
      }
    },
    [loadCorridorLanes, sessionId]
  );

  const handleToggleVoice = useCallback(() => {
    if (voiceSession.status === "LIVE" || voiceSession.status === "CONNECTING") {
      void voiceSession.stopCall();
    } else {
      void voiceSession.startCall();
    }
  }, [voiceSession]);

  const handleConfirmParked = useCallback(
    async (holdId: string) => {
      setActionBusy(true);
      setActionError(null);
      try {
        const res = await confirmHold(holdId, sessionId);
        handleHoldActionCompleted(res);
      } catch (err) {
        const msg =
          err instanceof ApiError ? err.detail : "Failed to confirm check-in.";
        setActionError(msg);
        setLifecycle("ERROR");
      } finally {
        setActionBusy(false);
      }
    },
    [handleHoldActionCompleted, sessionId]
  );

  const handleReleaseHold = useCallback(
    async (holdId: string) => {
      setActionBusy(true);
      setActionError(null);
      try {
        const res = await releaseHold(holdId, sessionId);
        handleHoldActionCompleted(res);
      } catch (err) {
        const msg =
          err instanceof ApiError ? err.detail : "Failed to release soft-hold.";
        setActionError(msg);
        setLifecycle("ERROR");
      } finally {
        setActionBusy(false);
      }
    },
    [handleHoldActionCompleted, sessionId]
  );

  const handleSubmitDispute = useCallback(
    async (laneId: string, note: string): Promise<boolean> => {
      setDisputeBusy(true);
      setDisputeFeedback(null);
      try {
        const res = await createDispute({
          lane_id: laneId,
          session_id: sessionId,
          vehicle_type: vehicleType,
          note,
        });
        setDisputeFeedback(
          `Dispute logged (${res.dispute_id.slice(0, 8)}) for NMC review`
        );
        return true;
      } catch (err) {
        setDisputeFeedback(
          err instanceof ApiError
            ? err.detail
            : "Failed to submit challan dispute."
        );
        return false;
      } finally {
        setDisputeBusy(false);
      }
    },
    [sessionId, vehicleType]
  );

  const inspectedLane = useMemo(
    () => lanes.find((l) => l.lane_id === inspectedLaneId) ?? null,
    [inspectedLaneId, lanes]
  );

  const assignedLaneId =
    assignment && assignment.status === "ASSIGNED"
      ? assignment.assigned_lane.lane_id
      : null;

  const activeLaneLive = useMemo(
    () =>
      assignedLaneId
        ? lanes.find((l) => l.lane_id === assignedLaneId) ?? null
        : null,
    [assignedLaneId, lanes]
  );

  const walkRoute = useMemo(() => {
    if (!assignment || assignment.status !== "ASSIGNED") return null;
    const from = assignment.assigned_lane.origin_anchor;
    const to =
      assignment.assigned_lane.entry_point ?? activeLaneLive?.entry_point;
    if (!from || !to) return null;
    return { from, to };
  }, [activeLaneLive, assignment]);

  const drawerProps = {
    lifecycle: lanesLoading && lifecycle === "IDLE" ? "LOADING" : lifecycle,
    assignment,
    inspectedLane,
    activeLaneLive,
    parityRule,
    vehicleType,
    languageHint,
    checkedInAtIso,
    errorMessage: actionError,
    actionBusy,
    crowdBusy,
    crowdFeedback,
    disputeBusy,
    disputeFeedback,
    onConfirmParked: (id: string) => void handleConfirmParked(id),
    onReleaseHold: (id: string) => void handleReleaseHold(id),
    onHoldInspectedLane: (lane: LaneRecord) =>
      void handleHoldInspectedLane(lane),
    onCrowdSignal: (id: string, sig: CrowdSignalType) =>
      void handleCrowdSignal(id, sig),
    onReturnToActiveHold: () => {
      setInspectedLaneId(null);
      setCrowdFeedback(null);
    },
    onSubmitDispute: handleSubmitDispute,
    onRetryConnection: () => void loadCorridorLanes(),
    onDismissInspector: () => {
      setInspectedLaneId(null);
      setCrowdFeedback(null);
    },
    onDismissError: () => {
      setActionError(null);
      setLifecycle("IDLE");
    },
  } as const;

  return (
    <div className="relative h-dvh w-screen overflow-hidden bg-[#F8FAFC]">
      {/* Full-Viewport Vector Map Base Layer */}
      <NagpurVectorMap
        lanes={lanes}
        corridor={corridor}
        selectedLaneId={inspectedLaneId}
        assignedLaneId={assignedLaneId}
        walkRoute={walkRoute}
        onSelectLane={(lane) => {
          setInspectedLaneId(lane.lane_id);
          setCrowdFeedback(null);
          setMobileSheetExpanded(true);
        }}
        variant="driver"
      />

      {/* Floating Top Bar */}
      <header className="pointer-events-none absolute inset-x-0 top-3 z-30 flex justify-center px-3 sm:top-4 sm:px-4">
        <div
          onPointerMove={handlePointerOpticalMove}
          className="liquid-glass-surface optical-hover-surface pointer-events-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 rounded-[10px] px-3 py-2 sm:px-4"
        >
          {/* Left: Brand Wordmark + Corridor Switcher */}
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <Link
              href="/"
              className="gp-focus-ring inline-flex items-center gap-2 rounded-md pr-1"
            >
              <img
                src="/assets/logo.webp"
                alt="GaliPark logo"
                width={24}
                height={24}
                className="h-6 w-6 object-contain"
              />
              <span className="font-display text-[17px] font-semibold tracking-[-0.02em] text-[#0F172A]">
                galipark
              </span>
            </Link>

            <div
              role="group"
              aria-label="Corridor selector"
              className="inline-flex items-center gap-0.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-0.5"
            >
              {CORRIDORS.map((c) => {
                const active = corridor === c.value;
                return (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => {
                      setCorridor(c.value);
                      setInspectedLaneId(null);
                    }}
                    aria-pressed={active}
                    className={`gp-focus-ring min-h-[28px] rounded-[4px] px-2.5 text-[12px] font-medium transition-colors ${
                      active
                        ? "bg-[#0F172A] text-white"
                        : "text-[#334155] hover:bg-white hover:text-[#0F172A]"
                    }`}
                  >
                    {c.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Center: Vehicle Toggle + Live IST Parity */}
          <div className="flex items-center gap-2">
            <div
              role="group"
              aria-label="Vehicle type"
              className="inline-flex items-center gap-0.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-0.5"
            >
              {VEHICLES.map((vt) => {
                const active = vehicleType === vt;
                return (
                  <button
                    key={vt}
                    type="button"
                    onClick={() => setVehicleType(vt)}
                    aria-pressed={active}
                    className={`gp-focus-ring min-h-[28px] rounded-[4px] px-2.5 font-mono-tabular text-[12px] font-semibold transition-colors ${
                      active
                        ? "bg-[#1D4ED8] text-white"
                        : "text-[#334155] hover:bg-white hover:text-[#0F172A]"
                    }`}
                  >
                    {vt}
                  </button>
                );
              })}
            </div>

            <span className="hidden sm:inline-flex items-center rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 font-mono-tabular text-[11px] font-medium text-[#0F172A]">
              {parityRule === "P2_EVEN"
                ? "P2 EVEN DATE"
                : parityRule === "P1_ODD"
                  ? "P1 ODD DATE"
                  : "SYNCING IST"}
            </span>
          </div>

          {/* Right: Workspace Links + WS Health */}
          <nav
            aria-label="Workspace routes"
            className="flex items-center gap-2.5 text-[13px] font-medium text-[#334155] sm:gap-3"
          >
            <Link
              href="/steward"
              className="gp-focus-ring rounded-md px-1.5 py-1 transition-colors hover:text-[#0F172A]"
            >
              Steward
            </Link>
            <Link
              href="/contribute"
              className="gp-focus-ring rounded-md px-1.5 py-1 transition-colors hover:text-[#0F172A]"
            >
              Contribute
            </Link>
            <Link
              href="/nmc"
              className="gp-focus-ring rounded-md px-1.5 py-1 transition-colors hover:text-[#0F172A]"
            >
              NMC Console
            </Link>
            <span
              title={`Corridor WebSocket: ${corridorStatus}`}
              className="hidden md:inline-flex items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-white px-2 py-1 font-mono-tabular text-[10px] text-[#64748B]"
            >
              <span
                className={`h-1.5 w-1.5 rounded-[1px] ${
                  corridorStatus === "CONNECTED"
                    ? "bg-[#047857]"
                    : corridorStatus === "RECONNECTING"
                      ? "bg-[#B45309]"
                      : "bg-[#BE123C]"
                }`}
              />
              <span>
                {corridorStatus === "CONNECTED" ? "WS LIVE" : corridorStatus}
              </span>
            </span>
          </nav>
        </div>
      </header>

      {/* Inline Backend Offline Banner */}
      {lanesError && (
        <div className="pointer-events-none absolute inset-x-0 top-24 z-30 flex justify-center px-4 sm:top-20">
          <div
            role="alert"
            className="pointer-events-auto flex items-center gap-3 rounded-md border border-[#BE123C]/30 bg-white px-3.5 py-2 text-[13px] text-[#BE123C] shadow-sm"
          >
            <span>{lanesError}</span>
            <button
              type="button"
              onClick={() => void loadCorridorLanes()}
              className="gp-focus-ring inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] px-2.5 py-1 text-[12px] font-medium text-[#0F172A] hover:bg-[#F8FAFC]"
            >
              <RefreshCw size={12} strokeWidth={1.75} />
              <span>Retry</span>
            </button>
          </div>
        </div>
      )}

      {/* Unified Responsive HUD Overlay: vertical stack on mobile, split layout on desktop (0px collision) */}
      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex flex-col items-center gap-2 px-3 lg:inset-0 lg:block">
        {/* Right-Side Floating Drawer on desktop / Collapsible upper sheet on mobile */}
        <div className="pointer-events-auto w-full max-w-[580px] lg:absolute lg:right-4 lg:top-20 lg:w-auto lg:max-w-none lg:max-h-[calc(100dvh-96px)] lg:overflow-y-auto">
          <div className="mb-1 flex justify-end lg:hidden">
            <button
              type="button"
              onClick={() => setMobileSheetExpanded((prev) => !prev)}
              className="liquid-glass-surface gp-focus-ring inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-[11px] font-medium text-[#0F172A]"
            >
              <span>
                {mobileSheetExpanded ? "Collapse Lane Card" : "Show Lane Card"}
              </span>
              {mobileSheetExpanded ? (
                <ChevronDown size={13} strokeWidth={1.75} />
              ) : (
                <ChevronUp size={13} strokeWidth={1.75} />
              )}
            </button>
          </div>

          <div
            className={
              mobileSheetExpanded
                ? "max-h-[38dvh] overflow-y-auto rounded-[10px] lg:max-h-none lg:overflow-visible"
                : "hidden lg:block"
            }
          >
            <TrustCardDrawer {...drawerProps} />
          </div>
        </div>

        {/* Bottom Voice Command Dock (strictly anchored in left play area away from 390px right drawer) */}
        <div className="pointer-events-auto w-full max-w-[580px] lg:absolute lg:bottom-5 lg:left-4 lg:right-[418px] lg:mx-auto">
          <VoiceCommandDock
            callStatus={voiceSession.status}
            diagnostics={voiceSession.diagnostics}
            isListening={voiceSession.status === "LIVE"}
            isConnecting={voiceSession.status === "CONNECTING"}
            isProcessing={lifecycle === "LOADING"}
            isSpeaking={voiceSession.isSpeaking}
            isMuted={voiceSession.isMuted}
            audioBars={voiceSession.audioBars}
            transcript={voiceSession.transcript}
            languageHint={languageHint}
            vehicleType={vehicleType}
            statusBanner={voiceSession.error}
            onLanguageChange={setLanguageHint}
            onVehicleTypeChange={setVehicleType}
            onToggleVoice={handleToggleVoice}
            onToggleMute={voiceSession.toggleMute}
            onQuickLandmark={(lm) => void runDirectLandmarkSearch(lm)}
            onSubmitTextQuery={(q) => void runDirectLandmarkSearch(q)}
          />
        </div>
      </div>
    </div>
  );
}
