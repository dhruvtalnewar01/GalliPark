"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import VoiceTransport from "@vapi-ai/web";
import type { AssistantOverrides } from "@vapi-ai/web/dist/api";
import { confirmHold, findParkingDirect, releaseHold } from "@/lib/api";
import type {
  CorridorSlug,
  FindParkingResponse,
  HoldActionResponse,
  LanguageCode,
  LanguageHint,
  VehicleType,
} from "@/lib/types";

export type VoiceCallStatus = "IDLE" | "CONNECTING" | "LIVE" | "ERROR";

export interface VoiceDiagnostics {
  mic: "unknown" | "granted" | "denied";
  voiceCore: "ready" | "error" | "missing";
  assistantUuid: string;
  assistantUuidValid: boolean;
  callState: VoiceCallStatus;
  stage: string;
  connectMs: number | null;
  lastError: string | null;
}

interface UseVoiceSessionOptions {
  sessionId: string;
  corridor: CorridorSlug;
  languageHint: LanguageHint;
  vehicleType: VehicleType;
  activeHoldId?: string | null;
  driverLocation?: { lat: number; lng: number } | null;
  onToolAssignment?: (payload: FindParkingResponse) => void;
  onHoldActionCompleted?: (payload: HoldActionResponse) => void;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IDLE_BARS = new Array<number>(12).fill(0.08);
const BAR_WEIGHTS = [
  0.48, 0.72, 0.94, 0.85, 1.0, 0.78, 0.92, 0.66, 0.88, 0.74, 0.56, 0.42,
];

let preloadedVoiceOrigins = false;

/**
 * Warms DNS/TLS and real-time audio bundle HTTP cache on /app mount
 * so Tara live voice channel join executes without cold connection delays.
 */
export function preloadVoiceBundle(): void {
  if (typeof window === "undefined" || preloadedVoiceOrigins) return;
  preloadedVoiceOrigins = true;

  const origins = [
    { href: "https://c.daily.co", crossOrigin: true },
    { href: "https://gs.daily.co", crossOrigin: true },
  ];

  for (const origin of origins) {
    const existing = document.head.querySelector(
      `link[rel="preconnect"][href="${origin.href}"]`
    );
    if (!existing) {
      const link = document.createElement("link");
      link.rel = "preconnect";
      link.href = origin.href;
      if (origin.crossOrigin) {
        link.crossOrigin = "anonymous";
      }
      document.head.appendChild(link);
    }
  }

  window.setTimeout(() => {
    void fetch(
      "https://c.daily.co/call-machine/versioned/0.94.0/static/call-machine-object-bundle.js",
      { mode: "no-cors" }
    ).catch(() => undefined);
  }, 350);
}

function sanitizeEnvUuid(raw?: string): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^["']|["']$/g, "");
  return UUID_REGEX.test(cleaned) ? cleaned : null;
}

function maskUuid(raw?: string): string {
  if (!raw) return "missing";
  const cleaned = raw.trim().replace(/^["']|["']$/g, "");
  if (cleaned.length < 13) return "invalid";
  return `${cleaned.slice(0, 8)}...${cleaned.slice(-4)}`;
}

function computeBarsFromLevel(level: number, phaseOffset: number): number[] {
  const safeLevel =
    typeof level === "number" && Number.isFinite(level) ? level : 0;
  const clamped = Math.max(0, Math.min(1, safeLevel));
  if (clamped < 0.02) {
    return IDLE_BARS;
  }
  return BAR_WEIGHTS.map((weight, idx) => {
    const wave = 0.75 + 0.25 * Math.sin(phaseOffset * 0.6 + idx * 0.85);
    return Math.max(0.1, Math.min(1, clamped * weight * wave * 1.35));
  });
}

function getFirstMessageForLanguage(languageHint: LanguageHint): string {
  if (languageHint === "en") {
    return "Namaskar, I am Tara. Where in Nagpur do you need parking, two-wheeler or car?";
  }
  if (languageHint === "hi") {
    return "नमस्कार! मैं Tara हूँ। नागपुर में कहाँ पार्किंग चाहिए, टू-व्हीलर या कार?";
  }
  return "नमस्कार! मी Tara. तुम्हाला कुठे पार्किंग हवी आहे, दोन-चाकी का कार?";
}

function tryParseAssignment(raw: unknown): FindParkingResponse | null {
  let candidate: unknown = raw;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== "object") return null;
  const rec = candidate as Record<string, unknown>;
  if (rec.status === "ASSIGNED" || rec.status === "CORRIDOR_FULL") {
    return rec as unknown as FindParkingResponse;
  }
  if (rec.result) {
    return tryParseAssignment(rec.result);
  }
  return null;
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (raw && typeof raw === "object") {
    return raw as Record<string, unknown>;
  }
  return {};
}

interface ParsedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

function extractToolCalls(msg: Record<string, unknown>): ParsedToolCall[] {
  const msgType = String(msg.type ?? "");
  const out: ParsedToolCall[] = [];

  if (msgType === "tool-calls") {
    const list = Array.isArray(msg.toolCallList)
      ? msg.toolCallList
      : Array.isArray(msg.toolCalls)
        ? msg.toolCalls
        : [];
    for (let i = 0; i < list.length; i += 1) {
      const tc = list[i];
      if (!tc || typeof tc !== "object") continue;
      const rec = tc as Record<string, unknown>;
      const fn = rec.function as Record<string, unknown> | undefined;
      const name = String(fn?.name ?? rec.name ?? "");
      if (!name) continue;
      const id = String(rec.id ?? `${name}-${i}`);
      const args = parseToolArgs(
        fn?.arguments ?? rec.parameters ?? rec.arguments
      );
      out.push({ id, name, args });
    }
  } else if (msgType === "function-call") {
    const fn = (msg.functionCall ?? msg.function) as
      | Record<string, unknown>
      | undefined;
    const name = String(fn?.name ?? msg.name ?? "");
    if (name) {
      const id = String(msg.id ?? name);
      const args = parseToolArgs(
        fn?.parameters ?? fn?.arguments ?? msg.parameters
      );
      out.push({ id, name, args });
    }
  }

  return out;
}

function isNonFatalAudioWarning(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("audio-processing") ||
    lower.includes("krisp") ||
    lower.includes("worklet") ||
    lower.includes("observer") ||
    lower.includes("camera") ||
    lower.includes("track-stopped") ||
    lower.includes("participant-left")
  );
}

function isMicPermissionError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("notallowed") ||
    lower.includes("permission") ||
    lower.includes("denied") ||
    lower.includes("microphone") ||
    lower.includes("notfounderror") ||
    lower.includes("devicenotfound")
  );
}

export function useVoiceSession({
  sessionId,
  corridor,
  languageHint,
  vehicleType,
  activeHoldId,
  driverLocation,
  onToolAssignment,
  onHoldActionCompleted,
}: UseVoiceSessionOptions) {
  const rawPublicKey = process.env.NEXT_PUBLIC_VOICE_PUBLIC_KEY;
  const rawAssistantId = process.env.NEXT_PUBLIC_VOICE_ASSISTANT_ID;

  const validPublicKey = useMemo(
    () => sanitizeEnvUuid(rawPublicKey),
    [rawPublicKey]
  );
  const validAssistantId = useMemo(
    () => sanitizeEnvUuid(rawAssistantId),
    [rawAssistantId]
  );

  const [status, setStatus] = useState<VoiceCallStatus>("IDLE");
  const [stage, setStage] = useState<string>("idle");
  const [micState, setMicState] = useState<"unknown" | "granted" | "denied">(
    "unknown"
  );
  const [voiceCoreState, setVoiceCoreState] = useState<
    "ready" | "error" | "missing"
  >(validPublicKey && validAssistantId ? "ready" : "missing");
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [connectMs, setConnectMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [audioBars, setAudioBars] = useState<number[]>(IDLE_BARS);

  const transportRef = useRef<VoiceTransport | null>(null);
  const connectStartMsRef = useRef<number | null>(null);
  const connectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const injectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const injectionFailsafeRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const pendingSystemInjectionRef = useRef<string | null>(null);
  const isSpeakingRef = useRef<boolean>(false);
  const handledToolCallIdsRef = useRef<Set<string>>(new Set());
  const phaseRef = useRef<number>(0);
  const statusRef = useRef<VoiceCallStatus>("IDLE");

  // Live option refs prevent mid-call UI switches from triggering reconnects or stale closures
  const sessionIdRef = useRef(sessionId);
  const corridorRef = useRef(corridor);
  const languageHintRef = useRef(languageHint);
  const vehicleTypeRef = useRef(vehicleType);
  const activeHoldIdRef = useRef(activeHoldId ?? null);
  const driverLocationRef = useRef(driverLocation ?? null);
  const onToolAssignmentRef = useRef(onToolAssignment);
  const onHoldActionRef = useRef(onHoldActionCompleted);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    corridorRef.current = corridor;
  }, [corridor]);

  useEffect(() => {
    languageHintRef.current = languageHint;
  }, [languageHint]);

  useEffect(() => {
    vehicleTypeRef.current = vehicleType;
  }, [vehicleType]);

  useEffect(() => {
    activeHoldIdRef.current = activeHoldId ?? null;
  }, [activeHoldId]);

  useEffect(() => {
    driverLocationRef.current = driverLocation ?? null;
  }, [driverLocation]);

  useEffect(() => {
    onToolAssignmentRef.current = onToolAssignment;
  }, [onToolAssignment]);

  useEffect(() => {
    onHoldActionRef.current = onHoldActionCompleted;
  }, [onHoldActionCompleted]);

  // Keep live call context synced cleanly if user switches vehicle or corridor while talking
  useEffect(() => {
    if (statusRef.current !== "LIVE" || !transportRef.current) return;
    try {
      transportRef.current.send({
        type: "add-message",
        message: {
          role: "system",
          content: `Context update: Driver switched UI filter to vehicle_type=${vehicleType}, corridor=${corridor}, language=${languageHint}. Use these defaults unless spoken otherwise.`,
        },
        triggerResponseEnabled: false,
      });
    } catch {
      // Ignore transient control message errors
    }
  }, [corridor, languageHint, vehicleType]);

  const updateStatus = useCallback((next: VoiceCallStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const clearAllTimers = useCallback(() => {
    if (connectTimerRef.current) {
      clearTimeout(connectTimerRef.current);
      connectTimerRef.current = null;
    }
    if (injectionTimerRef.current) {
      clearTimeout(injectionTimerRef.current);
      injectionTimerRef.current = null;
    }
    if (injectionFailsafeRef.current) {
      clearTimeout(injectionFailsafeRef.current);
      injectionFailsafeRef.current = null;
    }
  }, []);

  const flushPendingInjection = useCallback(() => {
    const content = pendingSystemInjectionRef.current;
    if (!content) return;
    pendingSystemInjectionRef.current = null;
    if (injectionTimerRef.current) {
      clearTimeout(injectionTimerRef.current);
      injectionTimerRef.current = null;
    }
    if (injectionFailsafeRef.current) {
      clearTimeout(injectionFailsafeRef.current);
      injectionFailsafeRef.current = null;
    }
    if (!transportRef.current || statusRef.current === "IDLE") return;
    try {
      transportRef.current.send({
        type: "add-message",
        message: { role: "system", content },
        triggerResponseEnabled: true,
      });
    } catch {
      // Ignore send if socket already closed
    }
  }, []);

  /**
   * Queues system tool results until Tara finishes any brief utterance
   * (`speech-end`) so triggerResponseEnabled never interrupts or chops active TTS audio.
   */
  const enqueueSafeSystemReply = useCallback(
    (content: string) => {
      if (!transportRef.current || statusRef.current === "IDLE") return;
      pendingSystemInjectionRef.current = content;

      if (!isSpeakingRef.current) {
        flushPendingInjection();
        return;
      }

      if (injectionFailsafeRef.current) {
        clearTimeout(injectionFailsafeRef.current);
      }
      injectionFailsafeRef.current = setTimeout(() => {
        flushPendingInjection();
      }, 1500);
    },
    [flushPendingInjection]
  );

  const teardownVoiceSession = useCallback(async () => {
    clearAllTimers();
    pendingSystemInjectionRef.current = null;
    isSpeakingRef.current = false;
    const inst = transportRef.current;
    transportRef.current = null;
    if (inst) {
      inst.removeAllListeners();
      try {
        await inst.stop();
      } catch {
        // Ignore teardown exceptions
      }
    }
  }, [clearAllTimers]);

  useEffect(() => {
    return () => {
      void teardownVoiceSession();
    };
  }, [teardownVoiceSession]);

  const handleFindParkingTool = useCallback(
    async (args: Record<string, unknown>) => {
      const landmarkQuery = String(
        args.landmark_query ?? args.landmark ?? corridorRef.current
      ).trim();
      const reqVehicle: VehicleType =
        args.vehicle_type === "4W" || args.vehicle_type === "2W"
          ? args.vehicle_type
          : vehicleTypeRef.current;
      const reqLang: LanguageCode =
        args.language === "mr" ||
        args.language === "hi" ||
        args.language === "en"
          ? args.language
          : languageHintRef.current === "auto"
            ? "mr"
            : languageHintRef.current;

      try {
        const res = await findParkingDirect({
          session_id: sessionIdRef.current,
          landmark_query: landmarkQuery || corridorRef.current,
          vehicle_type: reqVehicle,
          duration_mins: Number(args.duration_mins ?? 45) || 45,
          language: reqLang,
          driver_lat: driverLocationRef.current?.lat,
          driver_lng: driverLocationRef.current?.lng,
        });

        onToolAssignmentRef.current?.(res);

        if (res.status === "ASSIGNED") {
          const lane = res.assigned_lane;
          const walkMins =
            typeof lane.walk_minutes === "number" && lane.walk_minutes > 0
              ? lane.walk_minutes
              : Math.max(1, Math.round(lane.walk_distance_m / 75));
          enqueueSafeSystemReply(
            `SYSTEM TOOL RESULT: find_parking=ASSIGNED. Hold ID: ${res.hold_id}. Assigned lane: ${lane.name}. Landmark anchor: ${lane.landmark_anchor}. Walk distance: ${lane.walk_distance_m}m (~${walkMins} min). Parity rule: ${lane.parity_verified}. Citation: ${lane.rule_citation}. Inform the driver concisely in their spoken language (under 22 words) and confirm the 10-minute soft-hold on screen.`
          );
        } else {
          enqueueSafeSystemReply(
            `SYSTEM TOOL RESULT: find_parking=CORRIDOR_FULL. Reason: ${res.reason}. Direct the driver ONLY to overflow lot: ${res.nearest_overflow_lot} concisely.`
          );
        }
      } catch (err) {
        const detail =
          err instanceof Error ? err.message : "Backend lookup unavailable.";
        enqueueSafeSystemReply(
          `SYSTEM TOOL ERROR: find_parking failed (${detail}). Apologize briefly and ask the driver to retry.`
        );
      }
    },
    [enqueueSafeSystemReply]
  );

  const handleHoldActionTool = useCallback(
    async (args: Record<string, unknown>) => {
      const targetHoldId = String(
        args.hold_id || activeHoldIdRef.current || ""
      ).trim();
      const actionRaw = String(args.action || "CONFIRM_PARKED").toUpperCase();
      const isRelease = actionRaw.includes("RELEASE");

      if (!targetHoldId) {
        enqueueSafeSystemReply(
          "SYSTEM TOOL RESULT: No active soft-hold ID exists yet. Ask which Nagpur landmark they want to park near."
        );
        return;
      }

      try {
        const actionRes = isRelease
          ? await releaseHold(targetHoldId, sessionIdRef.current)
          : await confirmHold(targetHoldId, sessionIdRef.current);

        onHoldActionRef.current?.(actionRes);

        const summary = isRelease
          ? `SYSTEM TOOL RESULT: Hold ${targetHoldId} RELEASED on lane ${actionRes.lane_id}. Confirm release concisely.`
          : `SYSTEM TOOL RESULT: Hold ${targetHoldId} CONFIRMED ACTIVE_PARK on lane ${actionRes.lane_id}. Confirm check-in and Digital Tow-Safe Pass concisely.`;

        enqueueSafeSystemReply(summary);
      } catch (err) {
        const detail =
          err instanceof Error ? err.message : "Hold update failed.";
        enqueueSafeSystemReply(
          `SYSTEM TOOL ERROR: confirm_or_release_hold failed (${detail}). Inform the driver briefly.`
        );
      }
    },
    [enqueueSafeSystemReply]
  );

  const startCall = useCallback(async () => {
    if (!validPublicKey || !validAssistantId) {
      setVoiceCoreState("missing");
      setStage("config-error");
      setError("Live voice configuration missing or invalid engine identifier.");
      updateStatus("ERROR");
      return;
    }

    await teardownVoiceSession();
    handledToolCallIdsRef.current.clear();
    setError(null);
    setConnectMs(null);
    setIsMuted(false);
    isSpeakingRef.current = false;
    setIsSpeaking(false);
    connectStartMsRef.current = performance.now();
    setStage("initializing");
    updateStatus("CONNECTING");
    setTranscript("Connecting Tara live voice channel...");

    const client = new VoiceTransport(validPublicKey, undefined, {
      avoidEval: true,
    });
    transportRef.current = client;
    setVoiceCoreState("ready");

    client.on("call-start-progress", (ev) => {
      if (ev?.stage) {
        setStage(`${ev.stage}:${ev.status}`);
      }
    });

    client.on("call-start-success", (ev) => {
      const elapsed =
        typeof ev?.totalDuration === "number" && ev.totalDuration > 0
          ? Math.round(ev.totalDuration)
          : connectStartMsRef.current
            ? Math.round(performance.now() - connectStartMsRef.current)
            : null;
      if (elapsed !== null) {
        setConnectMs(elapsed);
      }
      setMicState("granted");
      setStage("audio-linked");

      // Guarantee uplink microphone audio is active immediately when room connects
      try {
        client.setMuted(false);
        const daily = client.getDailyCallObject();
        daily?.setLocalAudio(true);
      } catch {
        // Ignore if media controller manages track autonomously
      }

      if (statusRef.current === "CONNECTING") {
        setTranscript("Audio channel linked, Tara joining...");
      }
    });

    client.on("call-start", () => {
      if (connectTimerRef.current) {
        clearTimeout(connectTimerRef.current);
        connectTimerRef.current = null;
      }
      if (connectStartMsRef.current) {
        const elapsed = Math.round(
          performance.now() - connectStartMsRef.current
        );
        setConnectMs((prev) => prev ?? elapsed);
      }
      setMicState("granted");
      setStage("live");
      updateStatus("LIVE");
      setError(null);
    });

    client.on("call-end", () => {
      clearAllTimers();
      pendingSystemInjectionRef.current = null;
      isSpeakingRef.current = false;
      setIsSpeaking(false);
      setIsMuted(false);
      setAudioBars(IDLE_BARS);
      if (statusRef.current !== "ERROR") {
        setStage("ended");
        updateStatus("IDLE");
      }
    });

    client.on("speech-start", () => {
      isSpeakingRef.current = true;
      setIsSpeaking(true);
      if (injectionTimerRef.current) {
        clearTimeout(injectionTimerRef.current);
        injectionTimerRef.current = null;
      }
    });

    client.on("speech-end", () => {
      isSpeakingRef.current = false;
      setIsSpeaking(false);
      if (pendingSystemInjectionRef.current) {
        if (injectionTimerRef.current) {
          clearTimeout(injectionTimerRef.current);
        }
        injectionTimerRef.current = setTimeout(() => {
          flushPendingInjection();
        }, 90);
      }
    });

    client.on("volume-level", (volume: number) => {
      phaseRef.current += 1;
      setAudioBars(computeBarsFromLevel(volume, phaseRef.current));
    });

    client.on("local-volume-level", (volume: number) => {
      phaseRef.current += 1;
      setAudioBars(computeBarsFromLevel(volume, phaseRef.current));
    });

    client.on("local-audio-level-observer-error", () => undefined);
    client.on("camera-error", () => undefined);

    client.on("message", (msg: Record<string, unknown>) => {
      if (msg.type === "transcript" && typeof msg.transcript === "string") {
        const roleLabel = msg.role === "assistant" ? "Tara" : "You";
        setTranscript(`${roleLabel}: ${msg.transcript}`);
      }

      const calls = extractToolCalls(msg);
      for (const tc of calls) {
        if (handledToolCallIdsRef.current.has(tc.id)) continue;
        handledToolCallIdsRef.current.add(tc.id);

        if (tc.name === "find_parking" || tc.name === "find-parking") {
          void handleFindParkingTool(tc.args);
        } else if (tc.name === "confirm_or_release_hold") {
          void handleHoldActionTool(tc.args);
        }
      }

      if (
        msg.type === "tool-calls-result" ||
        msg.type === "tool-call-result" ||
        msg.type === "function-call-result"
      ) {
        const parsed = tryParseAssignment(msg.result ?? msg);
        if (parsed) {
          onToolAssignmentRef.current?.(parsed);
        }
      }
    });

    client.on("call-start-failed", (ev) => {
      clearAllTimers();
      const rawMsg = String(ev?.error || "Unable to initialize WebRTC room.");
      if (isMicPermissionError(rawMsg)) {
        setMicState("denied");
      } else {
        setVoiceCoreState("error");
      }
      setStage(`failed:${ev?.stage || "init"}`);
      setError(rawMsg);
      updateStatus("ERROR");
      void teardownVoiceSession();
    });

    client.on("error", (err: unknown) => {
      const msg =
        err && typeof err === "object" && "message" in err
          ? String((err as { message?: unknown }).message ?? "")
          : String(err ?? "");

      // Protect active conversation from non-fatal WebRTC/observer warnings
      if (isNonFatalAudioWarning(msg)) {
        return;
      }

      if (isMicPermissionError(msg)) {
        clearAllTimers();
        setMicState("denied");
        setStage("mic-denied");
        setError(
          "Microphone access denied. Enable mic permission in browser settings and retry."
        );
        updateStatus("ERROR");
        void teardownVoiceSession();
        return;
      }

      if (statusRef.current === "CONNECTING") {
        clearAllTimers();
        setVoiceCoreState("error");
        setStage("connect-error");
        setError(msg || "Voice room connection failed. Retry live voice.");
        updateStatus("ERROR");
        void teardownVoiceSession();
      }
    });

    connectTimerRef.current = setTimeout(() => {
      if (statusRef.current === "CONNECTING") {
        setVoiceCoreState("error");
        setStage("timeout");
        setError(
          "Connection timed out waiting for voice gateway join. Check network and tap Speak again."
        );
        updateStatus("ERROR");
        void teardownVoiceSession();
      }
    }, 25000);

    // Compact runtime overrides synced with GaliPark neural voice backend profile
    const sessionOverrides: AssistantOverrides = {
      firstMessage: getFirstMessageForLanguage(languageHintRef.current),
      clientMessages: [
        "transcript",
        "tool-calls",
        "function-call",
        "tool-calls-result",
        "function-call-result",
        "speech-update",
        "status-update",
        "conversation-update",
      ] as unknown as AssistantOverrides["clientMessages"],
      variableValues: {
        session_id: sessionIdRef.current,
        vehicle_type: vehicleTypeRef.current,
        corridor: corridorRef.current,
        language: languageHintRef.current,
        driver_lat: driverLocationRef.current?.lat ?? 21.1458,
        driver_lng: driverLocationRef.current?.lng ?? 79.0801,
      },
    };

    try {
      await client.start(
        validAssistantId,
        sessionOverrides,
        undefined,
        undefined,
        undefined,
        {
          clientSideNoiseCancellationEnabled: false,
          microphonePreflightEnabled: false,
        }
      );
    } catch (err) {
      clearAllTimers();
      const msg =
        err instanceof Error ? err.message : "Failed to connect live voice.";
      if (isMicPermissionError(msg)) {
        setMicState("denied");
      } else {
        setVoiceCoreState("error");
      }
      setStage("start-rejected");
      setError(msg);
      updateStatus("ERROR");
      await teardownVoiceSession();
    }
  }, [
    clearAllTimers,
    flushPendingInjection,
    handleFindParkingTool,
    handleHoldActionTool,
    teardownVoiceSession,
    updateStatus,
    validAssistantId,
    validPublicKey,
  ]);

  const stopCall = useCallback(async () => {
    setIsSpeaking(false);
    setIsMuted(false);
    setAudioBars(IDLE_BARS);
    setStage("idle");
    await teardownVoiceSession();
    updateStatus("IDLE");
  }, [teardownVoiceSession, updateStatus]);

  const toggleMute = useCallback(() => {
    const inst = transportRef.current;
    if (!inst || statusRef.current !== "LIVE") return;
    const nextMuted = !inst.isMuted();
    inst.setMuted(nextMuted);
    setIsMuted(nextMuted);
  }, []);

  const diagnostics: VoiceDiagnostics = {
    mic: micState,
    voiceCore: voiceCoreState,
    assistantUuid: maskUuid(rawAssistantId),
    assistantUuidValid: Boolean(validAssistantId),
    callState: status,
    stage,
    connectMs,
    lastError: error,
  };

  return {
    status,
    diagnostics,
    isSpeaking,
    isMuted,
    transcript,
    error,
    audioBars,
    startCall,
    stopCall,
    toggleMute,
    setTranscript,
  };
}
