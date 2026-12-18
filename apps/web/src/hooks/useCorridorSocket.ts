"use client";

import { useEffect, useRef, useState } from "react";
import { getWsBaseUrl } from "@/lib/api";
import type { CorridorSocketEvent, FindParkingResponse } from "@/lib/types";

export type SocketConnectionState =
  | "CONNECTING"
  | "CONNECTED"
  | "RECONNECTING"
  | "OFFLINE";

interface UseCorridorSocketOptions {
  sessionId?: string;
  enabled?: boolean;
  onCorridorEvent?: (event: CorridorSocketEvent) => void;
  onSessionPayload?: (payload: FindParkingResponse) => void;
}

function isFindParkingPayload(obj: unknown): obj is FindParkingResponse {
  if (!obj || typeof obj !== "object") return false;
  const record = obj as Record<string, unknown>;
  return record.status === "ASSIGNED" || record.status === "CORRIDOR_FULL";
}

export function useCorridorSocket({
  sessionId,
  enabled = true,
  onCorridorEvent,
  onSessionPayload,
}: UseCorridorSocketOptions) {
  const [corridorStatus, setCorridorStatus] =
    useState<SocketConnectionState>("CONNECTING");
  const [sessionStatus, setSessionStatus] =
    useState<SocketConnectionState>("CONNECTING");

  const corridorCallbackRef = useRef(onCorridorEvent);
  const sessionCallbackRef = useRef(onSessionPayload);

  useEffect(() => {
    corridorCallbackRef.current = onCorridorEvent;
  }, [onCorridorEvent]);

  useEffect(() => {
    sessionCallbackRef.current = onSessionPayload;
  }, [onSessionPayload]);

  // Corridor fan-out WebSocket (/ws/corridor), skipping gracefully when no WS endpoint is configured
  useEffect(() => {
    if (!enabled) {
      setCorridorStatus("OFFLINE");
      return;
    }

    const wsBase = getWsBaseUrl();
    if (!wsBase) {
      setCorridorStatus("CONNECTED");
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      setCorridorStatus(attempt === 0 ? "CONNECTING" : "RECONNECTING");

      try {
        ws = new WebSocket(`${wsBase}/ws/corridor`);
      } catch {
        setCorridorStatus("OFFLINE");
        return;
      }

      ws.onopen = () => {
        if (disposed) return;
        attempt = 0;
        setCorridorStatus("CONNECTED");
      };

      ws.onmessage = (msg) => {
        if (disposed) return;
        try {
          const parsed = JSON.parse(String(msg.data)) as Record<string, unknown>;
          const event: CorridorSocketEvent = {
            type: (parsed.type as CorridorSocketEvent["type"]) ?? "LANE_UPDATE",
            lane_id:
              typeof parsed.lane_id === "string" ? parsed.lane_id : undefined,
            corridor: parsed.corridor as CorridorSocketEvent["corridor"],
            effective_free:
              typeof parsed.effective_free === "number"
                ? parsed.effective_free
                : undefined,
            active_soft_holds:
              typeof parsed.active_soft_holds === "number"
                ? parsed.active_soft_holds
                : undefined,
            is_blocked:
              typeof parsed.is_blocked === "boolean"
                ? parsed.is_blocked
                : undefined,
            confidence: parsed.confidence as CorridorSocketEvent["confidence"],
            last_signal_age_sec:
              typeof parsed.last_signal_age_sec === "number"
                ? parsed.last_signal_age_sec
                : undefined,
            steward_id:
              typeof parsed.steward_id === "string"
                ? parsed.steward_id
                : undefined,
            clamped:
              typeof parsed.clamped === "boolean" ? parsed.clamped : undefined,
            trust_weight_applied:
              typeof parsed.trust_weight_applied === "number"
                ? parsed.trust_weight_applied
                : undefined,
            source:
              typeof parsed.source === "string" ? parsed.source : undefined,
            detail:
              typeof parsed.detail === "string" ? parsed.detail : undefined,
            timestamp:
              typeof parsed.timestamp === "string"
                ? parsed.timestamp
                : new Date().toISOString(),
            payload: parsed.payload ?? parsed,
          };
          corridorCallbackRef.current?.(event);
        } catch {
          // Ignore malformed keepalive frames
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        attempt += 1;
        const backoffMs = Math.min(15000, 1000 * Math.pow(2, attempt - 1));
        setCorridorStatus("RECONNECTING");
        reconnectTimer = setTimeout(connect, backoffMs);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [enabled]);

  // Session-specific Trust Card WebSocket (/ws/session/{session_id})
  useEffect(() => {
    if (!enabled || !sessionId) {
      setSessionStatus("OFFLINE");
      return;
    }

    const wsBase = getWsBaseUrl();
    if (!wsBase) {
      setSessionStatus("CONNECTED");
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      setSessionStatus(attempt === 0 ? "CONNECTING" : "RECONNECTING");

      try {
        ws = new WebSocket(
          `${wsBase}/ws/session/${encodeURIComponent(sessionId)}`
        );
      } catch {
        setSessionStatus("OFFLINE");
        return;
      }

      ws.onopen = () => {
        if (disposed) return;
        attempt = 0;
        setSessionStatus("CONNECTED");
      };

      ws.onmessage = (msg) => {
        if (disposed) return;
        try {
          const parsed = JSON.parse(String(msg.data)) as Record<string, unknown>;
          if (isFindParkingPayload(parsed)) {
            sessionCallbackRef.current?.(parsed);
          } else if (isFindParkingPayload(parsed.payload)) {
            sessionCallbackRef.current?.(parsed.payload);
          } else if (isFindParkingPayload(parsed.assignment)) {
            sessionCallbackRef.current?.(parsed.assignment);
          }
        } catch {
          // Ignore malformed keepalive frames
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        attempt += 1;
        const backoffMs = Math.min(15000, 1000 * Math.pow(2, attempt - 1));
        setSessionStatus("RECONNECTING");
        reconnectTimer = setTimeout(connect, backoffMs);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [enabled, sessionId]);

  return {
    corridorStatus,
    sessionStatus,
  };
}
