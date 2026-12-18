"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Mic,
  OctagonAlert,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
} from "lucide-react";
import {
  ApiError,
  fetchLanes,
  fetchStewards,
  submitStewardPulse,
} from "@/lib/api";
import { handlePointerOpticalMove } from "@/lib/pointer";
import { useCorridorSocket } from "@/hooks/useCorridorSocket";
import type {
  CorridorFilter,
  CorridorSocketEvent,
  LaneRecord,
  SignalSource,
  StewardDirectoryItem,
  StewardPulseResponse,
  StewardSignalType,
} from "@/lib/types";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
  isFinal: boolean;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function parseSpokenVacancy(transcript: string): {
  signalType: StewardSignalType;
  count: number;
} {
  const lower = transcript.toLowerCase();

  if (
    /\b(full|band|banda|block|blocked|zero|shunya|khatam|jagach nahi|nahi aahe)\b/.test(
      lower
    )
  ) {
    return { signalType: "BLOCKED_INCIDENT", count: 0 };
  }

  const digitMatch = lower.match(/\b(\d{1,2})\b/);
  if (digitMatch) {
    const n = Number(digitMatch[1]);
    if (n <= 0) return { signalType: "BLOCKED_INCIDENT", count: 0 };
    if (n <= 2) return { signalType: "NEAR_FULL", count: n };
    return { signalType: "SPOTS_OPEN", count: n };
  }

  const wordMap: Record<string, number> = {
    ek: 1,
    one: 1,
    don: 2,
    do: 2,
    two: 2,
    teen: 3,
    three: 3,
    char: 4,
    chaar: 4,
    four: 4,
    pach: 5,
    paach: 5,
    paanch: 5,
    five: 5,
    saha: 6,
    chhe: 6,
    six: 6,
    sat: 7,
    saat: 7,
    seven: 7,
    aath: 8,
    eight: 8,
    nau: 9,
    nine: 9,
    daha: 10,
    das: 10,
    ten: 10,
  };

  for (const [word, val] of Object.entries(wordMap)) {
    if (new RegExp(`\\b${word}\\b`, "i").test(lower)) {
      return {
        signalType: val <= 2 ? "NEAR_FULL" : "SPOTS_OPEN",
        count: val,
      };
    }
  }

  if (/\b(almost|near|thoda|kam|thodi)\b/.test(lower)) {
    return { signalType: "NEAR_FULL", count: 2 };
  }

  return { signalType: "SPOTS_OPEN", count: 4 };
}

function formatFreshnessLabel(
  signalSource: SignalSource,
  ageSec: number
): string {
  if (signalSource !== "LIVE_PULSE") {
    return "Prior baseline";
  }
  if (ageSec < 60) return "Just now";
  const mins = Math.floor(ageSec / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
}

export function StewardPulsePanel() {
  const [corridorFilter, setCorridorFilter] = useState<CorridorFilter>("all");
  const [lanes, setLanes] = useState<LaneRecord[]>([]);
  const [stewards, setStewards] = useState<StewardDirectoryItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedLaneId, setSelectedLaneId] = useState<string>("");
  const [stewardId, setStewardId] = useState<string>("");
  const [stewardToken, setStewardToken] = useState<string>("");

  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(5);
  const [rawTranscript, setRawTranscript] = useState<string>("");

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [pulseResult, setPulseResult] = useState<StewardPulseResponse | null>(
    null
  );
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [rateLimitedMsg, setRateLimitedMsg] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transcriptRef = useRef<string>("");

  const loadLanes = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [lanesRes, stewardsRes] = await Promise.allSettled([
        fetchLanes(corridorFilter),
        fetchStewards(),
      ]);

      if (lanesRes.status === "rejected") {
        throw lanesRes.reason;
      }

      const res = lanesRes.value;
      setLanes(res.lanes);

      if (stewardsRes.status === "fulfilled") {
        setStewards(stewardsRes.value);
      }

      if (res.lanes.length > 0) {
        const firstVerified =
          res.lanes.find(
            (l) =>
              l.verification_status !== "unverified" &&
              l.verification_status !== "exclusion"
          ) ?? res.lanes[0];
        setSelectedLaneId((prev) => {
          if (prev && res.lanes.some((l) => l.lane_id === prev)) return prev;
          return firstVerified.lane_id;
        });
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
  }, [corridorFilter]);

  useEffect(() => {
    void loadLanes();
  }, [loadLanes]);

  const selectedLane = useMemo(
    () => lanes.find((l) => l.lane_id === selectedLaneId) ?? null,
    [lanes, selectedLaneId]
  );

  const selectedStewardRecord = useMemo(
    () =>
      stewards.find((s) => s.steward_id === stewardId) ??
      stewards.find((s) => s.assigned_lane_id === selectedLaneId) ??
      null,
    [selectedLaneId, stewardId, stewards]
  );

  useEffect(() => {
    if (!selectedLaneId) return;
    const assigned = stewards.find(
      (s) => s.assigned_lane_id === selectedLaneId
    );
    if (assigned) {
      setStewardId(assigned.steward_id);
      setStewardToken(assigned.steward_token);
    } else if (selectedLane?.steward_id) {
      setStewardId(selectedLane.steward_id);
    }
  }, [selectedLane, selectedLaneId, stewards]);

  const handleSocketEvent = useCallback((ev: CorridorSocketEvent) => {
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
          signal_source: ev.signal_source ?? lane.signal_source,
          last_signal_age_sec:
            typeof ev.last_signal_age_sec === "number"
              ? ev.last_signal_age_sec
              : 0,
        };
      })
    );
  }, []);

  const { corridorStatus } = useCorridorSocket({
    onCorridorEvent: handleSocketEvent,
  });

  const sendPulse = useCallback(
    async (
      signalType: StewardSignalType,
      reportedCount: number,
      transcriptNote?: string
    ) => {
      if (!selectedLaneId) {
        setSubmitError("Select an assigned side lane first.");
        return;
      }
      const cleanStewardId = stewardId.trim();
      if (!cleanStewardId) {
        setSubmitError("Select or enter your Steward ID before sending a pulse.");
        return;
      }

      setSubmitting(true);
      setSubmitError(null);
      setRateLimitedMsg(null);
      setPulseResult(null);

      try {
        const activeToken =
          stewardToken.trim() || selectedStewardRecord?.steward_token || "";
        const res = await submitStewardPulse(
          {
            steward_id: cleanStewardId,
            lane_id: selectedLaneId,
            signal_type: signalType,
            reported_free_count: reportedCount,
            raw_transcript: transcriptNote,
          },
          activeToken
        );
        setPulseResult(res);
        void loadLanes();
      } catch (err) {
        if (err instanceof ApiError && err.status === 429) {
          setRateLimitedMsg(
            "Cooldown active: wait 30 seconds between vacancy pulses for the same steward ID."
          );
        } else if (err instanceof ApiError) {
          setSubmitError(err.detail);
        } else {
          setSubmitError("Failed to submit steward pulse. Retry connection.");
        }
      } finally {
        setSubmitting(false);
      }
    },
    [
      loadLanes,
      selectedLaneId,
      selectedStewardRecord,
      stewardId,
      stewardToken,
    ]
  );

  const stopVoicePulse = useCallback(() => {
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    if (autoStopRef.current) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      recognitionRef.current = null;
    }
    setIsRecording(false);
    setSecondsLeft(5);

    const spoken = transcriptRef.current.trim();
    if (spoken) {
      const parsed = parseSpokenVacancy(spoken);
      void sendPulse(parsed.signalType, parsed.count, spoken);
    }
  }, [sendPulse]);

  const startVoicePulse = useCallback(() => {
    if (isRecording) {
      stopVoicePulse();
      return;
    }

    setSubmitError(null);
    setRateLimitedMsg(null);
    setPulseResult(null);
    setRawTranscript("");
    transcriptRef.current = "";
    setSecondsLeft(5);
    setIsRecording(true);

    const SpeechCtor =
      typeof window !== "undefined"
        ? (
            window as unknown as {
              SpeechRecognition?: new () => SpeechRecognitionLike;
              webkitSpeechRecognition?: new () => SpeechRecognitionLike;
            }
          ).SpeechRecognition ||
          (
            window as unknown as {
              webkitSpeechRecognition?: new () => SpeechRecognitionLike;
            }
          ).webkitSpeechRecognition
        : undefined;

    if (SpeechCtor) {
      const rec = new SpeechCtor();
      rec.lang = "mr-IN";
      rec.interimResults = true;
      rec.continuous = true;
      rec.onresult = (ev) => {
        let joined = "";
        for (let i = 0; i < ev.results.length; i += 1) {
          joined += `${ev.results[i][0].transcript} `;
        }
        const cleaned = joined.trim();
        transcriptRef.current = cleaned;
        setRawTranscript(cleaned);
      };
      rec.onerror = () => {
        // Allow manual status tap if browser speech recognition is unavailable
      };
      try {
        rec.start();
        recognitionRef.current = rec;
      } catch {
        recognitionRef.current = null;
      }
    }

    countdownRef.current = setInterval(() => {
      setSecondsLeft((prev) => Math.max(0, prev - 1));
    }, 1000);

    autoStopRef.current = setTimeout(() => {
      stopVoicePulse();
    }, 5000);
  }, [isRecording, stopVoicePulse]);

  useEffect(() => {
    return () => {
      if (countdownRef.current) clearInterval(countdownRef.current);
      if (autoStopRef.current) clearTimeout(autoStopRef.current);
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore unmount errors
        }
      }
    };
  }, []);

  const selectableLanes = useMemo(
    () =>
      lanes.filter(
        (l) =>
          l.verification_status !== "exclusion" &&
          l.verification_status !== "unverified"
      ),
    [lanes]
  );

  const sortedFreshnessLanes = useMemo(() => {
    return [...lanes].sort((a, b) => {
      if (a.signal_source !== b.signal_source) {
        return a.signal_source === "LIVE_PULSE" ? -1 : 1;
      }
      return a.last_signal_age_sec - b.last_signal_age_sec;
    });
  }, [lanes]);

  const isSignedSession = Boolean(stewardToken.trim());

  return (
    <div className="min-h-dvh bg-[#FFFFFF] text-[#0F172A]">
      {/* Editorial Top Bar */}
      <header className="border-b border-[#E2E8F0] bg-[#FFFFFF]">
        <div className="mx-auto flex min-h-16 max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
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
              Steward Pulse
            </span>
          </div>

          <nav
            aria-label="Workspace links"
            className="flex flex-wrap items-center gap-3 text-[13px] font-medium text-[#334155] sm:gap-4"
          >
            <Link
              href="/app"
              className="gp-focus-ring rounded-md px-1.5 py-1 hover:text-[#0F172A]"
            >
              Driver App
            </Link>
            <Link
              href="/contribute"
              className="gp-focus-ring rounded-md px-1.5 py-1 hover:text-[#0F172A]"
            >
              Contribute
            </Link>
            <Link
              href="/nmc"
              className="gp-focus-ring rounded-md px-1.5 py-1 hover:text-[#0F172A]"
            >
              NMC Console
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-xl px-4 py-8 sm:px-6">
        {/* Context Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[#0F172A]">
              Side-Lane Vacancy Pulse
            </h1>
            <p className="mt-1 text-[14px] text-[#334155]">
              Report live two-wheeler or car kerb availability for your assigned
              lane in 5 seconds.
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 font-mono-tabular text-[11px] text-[#334155]">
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
              {corridorStatus === "CONNECTED" ? "WS LIVE" : corridorStatus}
            </span>
          </span>
        </div>

        {/* Backend Load Error */}
        {loadError && (
          <div
            role="alert"
            className="mt-5 flex items-center justify-between gap-3 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-4 py-3 text-[13px] text-[#BE123C]"
          >
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void loadLanes()}
              className="liquid-glass-btn gp-focus-ring inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-[12px] font-medium"
            >
              <RefreshCw size={13} strokeWidth={1.75} />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Corridor + Side-Lane Selector Card */}
        <section
          aria-label="Assigned lane selection"
          onPointerMove={handlePointerOpticalMove}
          className="liquid-glass-card optical-hover-surface optical-hover-card mt-6 rounded-[8px] p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="steward-lane-select"
              className="text-[13px] font-medium text-[#0F172A]"
            >
              Corridor &amp; Assigned Side Lane
            </label>

            <div className="inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
              {(["all", "sitabuldi", "dharampeth", "sadar"] as const).map(
                (c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCorridorFilter(c)}
                    className={`gp-focus-ring rounded-[4px] px-2 py-1 text-[11px] font-medium capitalize transition-colors ${
                      corridorFilter === c
                        ? "bg-[#0F172A] text-white"
                        : "text-[#334155] hover:bg-white"
                    }`}
                  >
                    {c === "all" ? "All" : c}
                  </button>
                )
              )}
            </div>
          </div>

          {loading ? (
            <div className="mt-3 h-11 w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
          ) : (
            <select
              id="steward-lane-select"
              value={selectedLaneId}
              onChange={(e) => setSelectedLaneId(e.target.value)}
              className="gp-focus-ring mt-2.5 h-11 w-full rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-3 text-[14px] text-[#0F172A]"
            >
              {selectableLanes.length === 0 ? (
                <option value="">No active lanes loaded from backend</option>
              ) : (
                selectableLanes.map((lane) => (
                  <option key={lane.lane_id} value={lane.lane_id}>
                    [{lane.corridor.toUpperCase()}] {lane.name} (
                    {lane.effective_free}/{lane.total_capacity} free)
                  </option>
                ))
              )}
            </select>
          )}

          {/* Verified Local Steward Selector + Session Verification Status */}
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="steward-id-input"
                  className="block text-[12px] font-medium text-[#334155]"
                >
                  Verified Steward
                </label>
                {selectedStewardRecord && (
                  <span className="font-mono-tabular text-[11px] font-medium text-[#047857]">
                    Trust {selectedStewardRecord.trust_score.toFixed(2)}
                  </span>
                )}
              </div>
              {stewards.length > 0 ? (
                <select
                  id="steward-id-input"
                  value={stewardId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setStewardId(nextId);
                    const match = stewards.find((s) => s.steward_id === nextId);
                    if (match) {
                      setStewardToken(match.steward_token);
                      if (match.assigned_lane_id) {
                        setSelectedLaneId(match.assigned_lane_id);
                      }
                    }
                  }}
                  className="gp-focus-ring mt-1 h-10 w-full rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-3 text-[13px] text-[#0F172A]"
                >
                  {stewards.map((s) => (
                    <option key={s.steward_id} value={s.steward_id}>
                      {s.display_name} ({s.steward_id})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="steward-id-input"
                  type="text"
                  value={stewardId}
                  onChange={(e) => setStewardId(e.target.value)}
                  placeholder="stw_sita_04"
                  className="gp-focus-ring mt-1 h-10 w-full rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-3 font-mono-tabular text-[13px] text-[#0F172A]"
                />
              )}
            </div>

            <div>
              <span className="block text-[12px] font-medium text-[#334155]">
                Steward Verification
              </span>
              <div
                className={`mt-1 flex h-10 items-center gap-2 rounded-md border px-3 text-[12px] font-medium ${
                  isSignedSession
                    ? "border-[#047857]/30 bg-[#ECFDF5] text-[#065F46]"
                    : "border-[#E2E8F0] bg-[#F8FAFC] text-[#334155]"
                }`}
              >
                <ShieldCheck
                  size={15}
                  strokeWidth={1.75}
                  className={
                    isSignedSession ? "text-[#047857]" : "text-[#64748B]"
                  }
                />
                <span className="truncate">
                  {isSignedSession
                    ? "Verified Local Steward · Active"
                    : "Corridor Session Ready"}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 5-Second Voice Pulse & Tactile Bilingual Status Card */}
        <section
          aria-label="5-second voice pulse"
          onPointerMove={handlePointerOpticalMove}
          className="liquid-glass-card optical-hover-surface optical-hover-card mt-4 rounded-[8px] p-4 sm:p-5"
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={startVoicePulse}
              disabled={submitting || !selectedLaneId}
              aria-label={
                isRecording
                  ? "Stop 5-second voice pulse"
                  : "Start 5-second voice pulse"
              }
              className="gp-focus-ring optical-hover-surface optical-hover-btn flex h-14 w-14 shrink-0 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#CBD5E1] disabled:opacity-50"
            >
              <img
                src="/assets/voice-ai.webp"
                alt="Live voice trigger"
                width={44}
                height={44}
                className="h-11 w-11 object-contain"
              />
            </button>

            <button
              type="button"
              onClick={startVoicePulse}
              disabled={submitting || !selectedLaneId}
              onPointerMove={handlePointerOpticalMove}
              className={`optical-hover-surface optical-hover-btn gp-focus-ring flex h-14 flex-1 items-center justify-center gap-2.5 rounded-[8px] px-4 text-[15px] font-medium text-white disabled:opacity-50 ${
                isRecording
                  ? "bg-[#BE123C] hover:bg-[#9F1239]"
                  : "liquid-glass-btn-primary"
              }`}
            >
              {isRecording ? (
                <>
                  <Square size={18} strokeWidth={1.75} />
                  <span>Recording ({secondsLeft}s) · Tap to Send</span>
                </>
              ) : (
                <>
                  <Mic size={18} strokeWidth={1.75} />
                  <span>Hold to Speak Vacancy (5s)</span>
                </>
              )}
            </button>
          </div>

          <div className="mt-3 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[13px] text-[#334155]">
            {rawTranscript
              ? `Heard: "${rawTranscript}"`
              : "Speak naturally in Marathi or Hindi, for example: Modi lane 2 madhe 4 bike chi jaga aahe."}
          </div>

          {/* 3 Large Tactile 64px Bilingual Status Buttons */}
          <div className="mt-4 grid grid-cols-1 gap-2.5">
            <button
              type="button"
              disabled={submitting || !selectedLaneId}
              onClick={() =>
                void sendPulse(
                  "SPOTS_OPEN",
                  selectedLane
                    ? Math.max(3, Math.round(selectedLane.total_capacity * 0.4))
                    : 5
                )
              }
              onPointerMove={handlePointerOpticalMove}
              className="optical-hover-surface optical-hover-btn gp-focus-ring flex h-16 items-center justify-between rounded-[8px] border border-[#047857]/30 bg-[#ECFDF5] px-4 text-left text-[#065F46] hover:border-[#047857] disabled:opacity-50"
            >
              <span className="flex items-center gap-3">
                <CheckCircle2
                  size={20}
                  strokeWidth={1.75}
                  className="shrink-0 text-[#047857]"
                />
                <span>
                  <span className="block text-[15px] font-semibold leading-tight">
                    Spots Open (3+)
                  </span>
                  <span className="mt-0.5 block text-[12px] text-[#047857]">
                    जागा खाली (३+) · जगह खाली (3+)
                  </span>
                </span>
              </span>
            </button>

            <button
              type="button"
              disabled={submitting || !selectedLaneId}
              onClick={() => void sendPulse("NEAR_FULL", 2)}
              onPointerMove={handlePointerOpticalMove}
              className="optical-hover-surface optical-hover-btn gp-focus-ring flex h-16 items-center justify-between rounded-[8px] border border-[#B45309]/30 bg-[#FFFBEB] px-4 text-left text-[#92400E] hover:border-[#B45309] disabled:opacity-50"
            >
              <span className="flex items-center gap-3">
                <AlertTriangle
                  size={20}
                  strokeWidth={1.75}
                  className="shrink-0 text-[#B45309]"
                />
                <span>
                  <span className="block text-[15px] font-semibold leading-tight">
                    Almost Full (1 to 2)
                  </span>
                  <span className="mt-0.5 block text-[12px] text-[#B45309]">
                    जवळपास भरले · लगभग भरा
                  </span>
                </span>
              </span>
            </button>

            <button
              type="button"
              disabled={submitting || !selectedLaneId}
              onClick={() => void sendPulse("BLOCKED_INCIDENT", 0)}
              onPointerMove={handlePointerOpticalMove}
              className="optical-hover-surface optical-hover-btn gp-focus-ring flex h-16 items-center justify-between rounded-[8px] border border-[#BE123C]/30 bg-[#FFF1F2] px-4 text-left text-[#9F1239] hover:border-[#BE123C] disabled:opacity-50"
            >
              <span className="flex items-center gap-3">
                <OctagonAlert
                  size={20}
                  strokeWidth={1.75}
                  className="shrink-0 text-[#BE123C]"
                />
                <span>
                  <span className="block text-[15px] font-semibold leading-tight">
                    Lane Blocked / No Entry
                  </span>
                  <span className="mt-0.5 block text-[12px] text-[#BE123C]">
                    रस्ता बंद · रास्ता बंद
                  </span>
                </span>
              </span>
            </button>
          </div>
        </section>

        {/* Submission Status Banners */}
        {rateLimitedMsg && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-md border border-[#B45309]/30 bg-[#FFFBEB] p-3.5 text-[13px] text-[#92400E]"
          >
            <Clock size={16} strokeWidth={1.75} className="mt-0.5 shrink-0" />
            <span>{rateLimitedMsg}</span>
          </div>
        )}

        {submitError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-md border border-[#BE123C]/30 bg-[#FFF1F2] p-3.5 text-[13px] text-[#BE123C]"
          >
            <ShieldAlert
              size={16}
              strokeWidth={1.75}
              className="mt-0.5 shrink-0"
            />
            <span>{submitError}</span>
          </div>
        )}

        {pulseResult && (
          <div
            role="status"
            className={`mt-4 rounded-md border p-4 ${
              pulseResult.clamped
                ? "border-[#B45309]/35 bg-[#FFFBEB] text-[#92400E]"
                : "border-[#047857]/30 bg-[#ECFDF5] text-[#065F46]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-semibold">
                {pulseResult.clamped
                  ? "Pulse Accepted (Clamped by Active Check-ins)"
                  : "Vacancy Pulse Broadcast Live"}
              </span>
              <span className="font-mono-tabular text-[12px] font-medium">
                Trust {pulseResult.trust_weight_applied.toFixed(2)}
              </span>
            </div>
            <p className="mt-1 font-mono-tabular text-[12px]">
              Updated free estimate: {pulseResult.new_effective_free} spots ·{" "}
              {new Date(pulseResult.updated_at).toLocaleTimeString()}
            </p>
          </div>
        )}

        {/* Live Lane Freshness Log */}
        <section
          aria-label="Live lane freshness log"
          className="liquid-glass-card mt-6 overflow-hidden rounded-[8px]"
        >
          <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2.5">
            <h2 className="text-[13px] font-semibold text-[#0F172A]">
              Live Lane Freshness Log
            </h2>
            <span className="font-mono-tabular text-[11px] text-[#64748B]">
              {lanes.length} lanes
            </span>
          </div>

          {loading ? (
            <div className="space-y-2 p-4">
              <div className="h-9 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
              <div className="h-9 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
              <div className="h-9 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
            </div>
          ) : sortedFreshnessLanes.length === 0 ? (
            <p className="px-4 py-6 text-center text-[13px] text-[#64748B]">
              No lanes loaded yet. Ensure the FastAPI server is running.
            </p>
          ) : (
            <ul className="divide-y divide-[#E2E8F0]">
              {sortedFreshnessLanes.slice(0, 12).map((lane) => (
                <li
                  key={lane.lane_id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[#0F172A]">
                      {lane.name}
                    </p>
                    <p className="truncate text-[12px] text-[#64748B]">
                      {lane.corridor} · {lane.landmark_anchor}
                    </p>
                  </div>
                  <div className="shrink-0 text-right font-mono-tabular">
                    <p
                      className={`text-[12px] font-semibold ${
                        lane.verification_status === "exclusion" ||
                        lane.is_blocked ||
                        lane.effective_free <= 0
                          ? "text-[#BE123C]"
                          : lane.effective_free <= 2
                            ? "text-[#B45309]"
                            : "text-[#047857]"
                      }`}
                    >
                      {lane.verification_status === "exclusion"
                        ? "EXCLUDED"
                        : lane.is_blocked
                          ? "BLOCKED"
                          : `${lane.effective_free}/${lane.total_capacity} free`}
                    </p>
                    <p
                      className={`text-[11px] ${
                        lane.signal_source === "LIVE_PULSE"
                          ? "text-[#047857]"
                          : "text-[#64748B]"
                      }`}
                    >
                      {formatFreshnessLabel(
                        lane.signal_source,
                        lane.last_signal_age_sec
                      )}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
