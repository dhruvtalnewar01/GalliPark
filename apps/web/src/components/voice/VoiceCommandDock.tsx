"use client";

import React, { useState } from "react";
import {
  Activity,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Mic,
  MicOff,
  Send,
  Square,
} from "lucide-react";
import type { VoiceCallStatus, VoiceDiagnostics } from "@/hooks/useVoiceSession";
import { handlePointerOpticalMove } from "@/lib/pointer";
import type { LanguageHint, VehicleType } from "@/lib/types";

interface VoiceCommandDockProps {
  callStatus: VoiceCallStatus;
  diagnostics: VoiceDiagnostics;
  isListening: boolean;
  isConnecting: boolean;
  isProcessing: boolean;
  isSpeaking: boolean;
  isMuted: boolean;
  audioBars: number[];
  transcript: string;
  languageHint: LanguageHint;
  vehicleType: VehicleType;
  statusBanner?: string | null;
  onLanguageChange: (lang: LanguageHint) => void;
  onVehicleTypeChange: (vt: VehicleType) => void;
  onToggleVoice: () => void;
  onToggleMute: () => void;
  onQuickLandmark: (landmark: string) => void;
  onSubmitTextQuery: (query: string) => void;
}

const LANGUAGE_OPTIONS: { value: LanguageHint; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "mr", label: "मराठी" },
  { value: "hi", label: "हिन्दी" },
  { value: "en", label: "English" },
];

const QUICK_LANDMARKS = [
  "Variety Square",
  "WHC Road",
  "Residency Road",
] as const;

function resolveHeaderBadge(
  callStatus: VoiceCallStatus,
  micState: VoiceDiagnostics["mic"]
): { text: string; dotClass: string } {
  if (micState === "denied") {
    return { text: "LIVE VOICE · MIC BLOCKED", dotClass: "bg-[#BE123C]" };
  }
  if (callStatus === "LIVE") {
    return { text: "LIVE VOICE · ACTIVE", dotClass: "bg-[#047857]" };
  }
  if (callStatus === "CONNECTING") {
    return { text: "LIVE VOICE · CONNECTING", dotClass: "bg-[#B45309]" };
  }
  if (callStatus === "ERROR") {
    return { text: "LIVE VOICE · ERROR", dotClass: "bg-[#BE123C]" };
  }
  return { text: "LIVE VOICE · READY", dotClass: "bg-[#1D4ED8]" };
}

export function VoiceCommandDock({
  callStatus,
  diagnostics,
  isListening,
  isConnecting,
  isProcessing,
  isSpeaking,
  isMuted,
  audioBars,
  transcript,
  languageHint,
  vehicleType,
  statusBanner,
  onLanguageChange,
  onVehicleTypeChange,
  onToggleVoice,
  onToggleMute,
  onQuickLandmark,
  onSubmitTextQuery,
}: VoiceCommandDockProps) {
  const [textQuery, setTextQuery] = useState("");
  const [diagOpen, setDiagOpen] = useState(false);

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = textQuery.trim();
    if (!cleaned || isProcessing) return;
    onSubmitTextQuery(cleaned);
    setTextQuery("");
  };

  const buttonLabel = isConnecting
    ? "Connecting Tara..."
    : isListening
      ? isSpeaking
        ? "Tara Speaking · Tap to End"
        : "Tara Listening · Tap to End"
      : isProcessing
        ? "Checking NMC policy & kerb holds..."
        : "Speak with Tara (Live)";

  const activeVisual = isListening || isConnecting || isSpeaking || isProcessing;
  const headerBadge = resolveHeaderBadge(callStatus, diagnostics.mic);

  return (
    <section
      aria-label="Voice parking command dock"
      onPointerMove={handlePointerOpticalMove}
      className="liquid-glass-surface optical-hover-surface relative w-full max-w-[580px] rounded-[10px] p-3.5 sm:p-4"
    >
      {/* Expandable Voice Diagnostics Frosted Glass Popover */}
      {diagOpen && (
        <div
          role="dialog"
          aria-label="Voice diagnostics"
          className="liquid-glass-surface absolute bottom-full left-0 right-0 z-40 mb-2 rounded-[10px] p-3.5 text-[12px] text-[#0F172A]"
        >
          <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F172A]">
              <Activity size={14} strokeWidth={1.75} className="text-[#1D4ED8]" />
              <span>Voice Channel Diagnostics</span>
            </span>
            <span className="font-mono-tabular text-[11px] font-medium text-[#64748B]">
              Tara Neural RTC
            </span>
          </div>

          <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 font-mono-tabular text-[11px]">
            <div>
              <dt className="text-[#64748B]">MIC</dt>
              <dd
                className={`font-semibold uppercase ${
                  diagnostics.mic === "granted"
                    ? "text-[#047857]"
                    : diagnostics.mic === "denied"
                      ? "text-[#BE123C]"
                      : "text-[#0F172A]"
                }`}
              >
                {diagnostics.mic}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B]">VOICE_CORE</dt>
              <dd
                className={`font-semibold uppercase ${
                  diagnostics.voiceCore === "ready"
                    ? "text-[#047857]"
                    : "text-[#B45309]"
                }`}
              >
                {diagnostics.voiceCore}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B]">ASSISTANT_UUID</dt>
              <dd className="font-semibold text-[#0F172A]">
                {diagnostics.assistantUuid}{" "}
                <span
                  className={
                    diagnostics.assistantUuidValid
                      ? "text-[#047857]"
                      : "text-[#BE123C]"
                  }
                >
                  ({diagnostics.assistantUuidValid ? "valid" : "invalid"})
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B]">CALL_STATE</dt>
              <dd className="font-semibold text-[#1D4ED8]">
                {diagnostics.callState}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B]">CONNECT_TIME</dt>
              <dd className="font-semibold text-[#0F172A]">
                {diagnostics.connectMs !== null
                  ? `${diagnostics.connectMs} ms`
                  : "--"}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B]">PIPELINE_STAGE</dt>
              <dd className="truncate font-semibold text-[#334155]">
                {diagnostics.stage}
              </dd>
            </div>
            <div className="col-span-2">
              <dt className="text-[#64748B]">LAST_ERROR</dt>
              <dd className="truncate text-[#334155]">
                {diagnostics.lastError || "none"}
              </dd>
            </div>
          </dl>
        </div>
      )}

      {/* Mode, Diagnostics Trigger, Mute, Vehicle Toggle & Language Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-block h-2 w-2 rounded-[2px] ${headerBadge.dotClass}`}
          />
          <span className="font-mono-tabular text-[11px] font-medium tracking-[0.02em] text-[#334155]">
            {headerBadge.text}
          </span>

          <button
            type="button"
            onClick={() => setDiagOpen((prev) => !prev)}
            aria-expanded={diagOpen}
            className="gp-focus-ring inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-white/90 px-2 py-0.5 text-[11px] font-medium text-[#334155] transition-colors hover:border-[#CBD5E1] hover:text-[#0F172A]"
          >
            <span>Voice Diagnostics</span>
            {diagOpen ? (
              <ChevronDown size={12} strokeWidth={1.75} />
            ) : (
              <ChevronUp size={12} strokeWidth={1.75} />
            )}
          </button>

          {callStatus === "LIVE" && (
            <button
              type="button"
              onClick={onToggleMute}
              aria-pressed={isMuted}
              className={`gp-focus-ring inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                isMuted
                  ? "border-[#BE123C]/30 bg-[#FFF1F2] text-[#BE123C]"
                  : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1]"
              }`}
            >
              {isMuted ? (
                <>
                  <MicOff size={11} strokeWidth={1.75} />
                  <span>Muted</span>
                </>
              ) : (
                <>
                  <Mic size={11} strokeWidth={1.75} />
                  <span>Mute</span>
                </>
              )}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Compact Vehicle Toggle (2W | 4W) */}
          <div
            role="group"
            aria-label="Vehicle toggle"
            className="inline-flex items-center gap-0.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-0.5"
          >
            {(["2W", "4W"] as const).map((vt) => {
              const selected = vehicleType === vt;
              return (
                <button
                  key={vt}
                  type="button"
                  onClick={() => onVehicleTypeChange(vt)}
                  aria-pressed={selected}
                  className={`gp-focus-ring min-h-[26px] rounded-[4px] px-2 font-mono-tabular text-[11px] font-semibold transition-colors ${
                    selected
                      ? "bg-[#1D4ED8] text-white"
                      : "text-[#334155] hover:bg-white hover:text-[#0F172A]"
                  }`}
                >
                  {vt}
                </button>
              );
            })}
          </div>

          {/* Language Hint Selector */}
          <div
            role="group"
            aria-label="Spoken language hint"
            className="inline-flex items-center gap-0.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-0.5"
          >
            {LANGUAGE_OPTIONS.map((opt) => {
              const selected = languageHint === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onLanguageChange(opt.value)}
                  aria-pressed={selected}
                  className={`gp-focus-ring min-h-[26px] rounded-[4px] px-2 text-[11px] font-medium transition-colors ${
                    selected
                      ? "bg-[#0F172A] text-white"
                      : "text-[#334155] hover:bg-white hover:text-[#0F172A]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Actionable Diagnostic Error Banner (when mic denied or fatal WebRTC failure) */}
      {statusBanner && (
        <div
          role="alert"
          className="mt-2 flex items-center gap-2 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-2.5 py-1.5 text-[12px] text-[#9F1239]"
        >
          <AlertCircle size={14} strokeWidth={1.75} className="shrink-0" />
          <span className="truncate">{statusBanner}</span>
        </div>
      )}

      {/* Primary Trigger Row: Preserved /assets/voice-ai.webp + Live Voice CTA + 12-Bar Audio Meter */}
      <div className="mt-2.5 flex items-center gap-2.5">
        <button
          type="button"
          onClick={onToggleVoice}
          disabled={isProcessing}
          aria-label={
            isListening || isConnecting
              ? "Stop live voice trigger"
              : "Start live voice trigger"
          }
          className={`gp-focus-ring optical-hover-surface optical-hover-btn relative flex h-12 w-12 shrink-0 items-center justify-center rounded-[8px] border bg-white ${
            activeVisual
              ? "border-[#1D4ED8]"
              : "border-[#E2E8F0] hover:border-[#CBD5E1]"
          }`}
        >
          <img
            src="/assets/voice-ai.webp"
            alt="Live voice trigger"
            width={40}
            height={40}
            className="h-10 w-10 object-contain"
          />
        </button>

        <button
          type="button"
          onClick={onToggleVoice}
          disabled={isProcessing}
          onPointerMove={handlePointerOpticalMove}
          className={`optical-hover-surface optical-hover-btn gp-focus-ring flex min-h-[48px] min-w-0 flex-1 items-center justify-between gap-2 rounded-[8px] px-3 text-left text-[13px] font-medium text-white transition-colors disabled:opacity-60 sm:gap-3 sm:px-3.5 sm:text-[14px] ${
            isListening || isConnecting
              ? "bg-[#BE123C] hover:bg-[#9F1239]"
              : "liquid-glass-btn-primary"
          }`}
        >
          <span className="flex min-w-0 items-center gap-2">
            {isListening || isConnecting ? (
              <Square size={16} strokeWidth={1.75} className="shrink-0" />
            ) : (
              <Mic size={16} strokeWidth={1.75} className="shrink-0" />
            )}
            <span className="truncate">{buttonLabel}</span>
          </span>

          <svg
            viewBox="0 0 68 24"
            className="h-6 w-[52px] shrink-0 sm:w-[68px]"
            aria-hidden="true"
          >
            {audioBars.slice(0, 12).map((bar, idx) => {
              const safeBar =
                typeof bar === "number" && Number.isFinite(bar) ? bar : 0.08;
              const clamped = Math.max(0.1, Math.min(1, safeBar));
              const h = Math.round(clamped * 20);
              const y = Math.round((24 - h) / 2);
              return (
                <rect
                  key={idx}
                  x={idx * 5.6}
                  y={y}
                  width={3.2}
                  height={h}
                  rx={1}
                  fill="#FFFFFF"
                  opacity={activeVisual ? 0.95 : 0.45}
                />
              );
            })}
          </svg>
        </button>
      </div>

      {/* Real-Time Bidirectional Transcript */}
      <div
        aria-live="polite"
        className="mt-2 flex min-h-[32px] items-center rounded-md border border-[#E2E8F0] bg-[#F8FAFC]/90 px-3 text-[13px] text-[#334155]"
      >
        <span className="truncate">
          {transcript ||
            "Tap Speak with Tara (Live) and ask in Marathi, Hindi, or English for Variety Square, WHC Road, or Residency Road."}
        </span>
      </div>

      {/* Quick Landmark Chips + Silent Text Search */}
      <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_LANDMARKS.map((landmark) => (
            <button
              key={landmark}
              type="button"
              disabled={isProcessing}
              onClick={() => onQuickLandmark(landmark)}
              onPointerMove={handlePointerOpticalMove}
              className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring min-h-[30px] rounded-[6px] px-2.5 text-[12px] font-medium disabled:opacity-50"
            >
              {landmark}
            </button>
          ))}
        </div>

        <form onSubmit={handleFormSubmit} className="flex items-center gap-1.5">
          <label htmlFor="gp-text-landmark" className="sr-only">
            Landmark text query
          </label>
          <input
            id="gp-text-landmark"
            type="text"
            value={textQuery}
            onChange={(e) => setTextQuery(e.target.value)}
            placeholder="Type landmark"
            className="gp-focus-ring h-8 w-full min-w-[130px] rounded-md border border-[#E2E8F0] bg-white px-2.5 text-[13px] text-[#0F172A] placeholder:text-[#64748B] sm:w-[150px]"
          />
          <button
            type="submit"
            disabled={isProcessing || !textQuery.trim()}
            aria-label="Submit landmark search"
            className="gp-focus-ring inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[#E2E8F0] bg-[#0F172A] text-white transition-colors hover:bg-[#1E293B] disabled:opacity-40"
          >
            <Send size={14} strokeWidth={1.75} />
          </button>
        </form>
      </div>
    </section>
  );
}
