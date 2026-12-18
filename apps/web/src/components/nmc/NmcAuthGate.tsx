"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
} from "lucide-react";
import { ApiError, loginNmcAuthority, verifyNmcSession } from "@/lib/api";
import { handlePointerOpticalMove } from "@/lib/pointer";
import { BenchmarkPanel } from "@/components/nmc/BenchmarkPanel";
import type { NmcAuthSessionResponse } from "@/lib/types";

export const NMC_AUTH_STORAGE_KEY = "galipark_nmc_auth";

interface NmcLoginCardProps {
  onAuthenticated: (session: NmcAuthSessionResponse) => void;
}

export function NmcLoginCard({ onAuthenticated }: NmcLoginCardProps) {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) return;
    setSubmitting(true);
    setError(null);
    try {
      const session = await loginNmcAuthority(identifier.trim(), password);
      window.localStorage.setItem(
        NMC_AUTH_STORAGE_KEY,
        JSON.stringify(session)
      );
      onAuthenticated(session);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.detail
          : "Authentication failed. Verify FastAPI server is running."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const fillDemoCredentials = () => {
    setIdentifier("nmc.sitabuldi@nagpur.gov.in");
    setPassword("Nagpur@2026");
    setError(null);
  };

  return (
    <div className="min-h-dvh bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      <header className="border-b border-[#E2E8F0] bg-[#FFFFFF]">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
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

          <Link
            href="/app"
            className="liquid-glass-btn gp-focus-ring inline-flex min-h-[34px] items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium"
          >
            <ArrowLeft size={13} strokeWidth={1.75} />
            <span>Driver App</span>
          </Link>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <section
          aria-label="NMC Authority Login"
          onPointerMove={handlePointerOpticalMove}
          className="liquid-glass-card optical-hover-surface w-full max-w-md rounded-[10px] p-6 sm:p-7"
        >
          <div className="flex items-center gap-3">
            <img
              src="/assets/logo.webp"
              alt="GaliPark emblem"
              width={32}
              height={32}
              className="h-8 w-8 object-contain"
            />
            <div>
              <p className="font-mono-tabular text-[11px] font-semibold text-[#1D4ED8]">
                NMC AUTHORITY PORTAL
              </p>
              <h1 className="text-[18px] font-semibold leading-tight text-[#0F172A]">
                Nagpur Municipal Corporation · Traffic &amp; Kerb Authority
              </h1>
            </div>
          </div>

          <p className="mt-3 text-[13px] leading-relaxed text-[#334155]">
            Sign in with your NMC Traffic &amp; Kerb Cell officer credentials to
            manage lane overrides, audit citizen proposals, and review challan
            disputes.
          </p>

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="nmc-identifier"
                className="block text-[12px] font-medium text-[#0F172A]"
              >
                Officer ID or Email
              </label>
              <input
                id="nmc-identifier"
                type="text"
                autoComplete="username"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="nmc.sitabuldi@nagpur.gov.in or NMC-TRF-2026"
                className="gp-focus-ring mt-1 h-10 w-full rounded-md border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
              />
            </div>

            <div>
              <label
                htmlFor="nmc-password"
                className="block text-[12px] font-medium text-[#0F172A]"
              >
                Authority Passcode
              </label>
              <div className="relative mt-1">
                <input
                  id="nmc-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter authority passcode"
                  className="gp-focus-ring h-10 w-full rounded-md border border-[#E2E8F0] bg-white pl-3 pr-10 text-[13px] text-[#0F172A]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide passcode" : "Show passcode"}
                  className="gp-focus-ring absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[#64748B] hover:text-[#0F172A]"
                >
                  {showPassword ? (
                    <EyeOff size={15} strokeWidth={1.75} />
                  ) : (
                    <Eye size={15} strokeWidth={1.75} />
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-3 py-2 text-[12px] text-[#BE123C]"
              >
                <AlertTriangle
                  size={14}
                  strokeWidth={1.75}
                  className="mt-0.5 shrink-0"
                />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              onPointerMove={handlePointerOpticalMove}
              className="liquid-glass-btn-primary optical-hover-surface optical-hover-btn gp-focus-ring flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[8px] px-4 text-[14px] font-medium disabled:opacity-60"
            >
              <Lock size={15} strokeWidth={1.75} />
              <span>
                {submitting
                  ? "Verifying Authority Session..."
                  : "Sign In to Operations Console"}
              </span>
            </button>
          </form>

          {/* Frosted Demo Credentials Helper */}
          <div className="mt-5 rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] font-semibold text-[#334155]">
                <KeyRound size={13} strokeWidth={1.75} className="text-[#1D4ED8]" />
                <span>Demo Credentials (Evaluation Only)</span>
              </span>
              <button
                type="button"
                onClick={fillDemoCredentials}
                onPointerMove={handlePointerOpticalMove}
                className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring rounded-[6px] px-2.5 py-1 text-[11px] font-medium text-[#1D4ED8]"
              >
                Fill Demo Credentials
              </button>
            </div>
            <div className="mt-2 space-y-1 font-mono-tabular text-[11px] text-[#334155]">
              <p>
                Officer ID:{" "}
                <span className="font-semibold text-[#0F172A]">
                  nmc.sitabuldi@nagpur.gov.in
                </span>{" "}
                (or{" "}
                <span className="font-semibold text-[#0F172A]">
                  NMC-TRF-2026
                </span>
                )
              </p>
              <p>
                Passcode:{" "}
                <span className="font-semibold text-[#0F172A]">
                  Nagpur@2026
                </span>
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

export function NmcAuthGate() {
  const [authState, setAuthState] = useState<
    "CHECKING" | "UNAUTHENTICATED" | "AUTHENTICATED"
  >("CHECKING");
  const [session, setSession] = useState<NmcAuthSessionResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    const validateStored = async () => {
      try {
        const raw = window.localStorage.getItem(NMC_AUTH_STORAGE_KEY);
        if (!raw) {
          if (!cancelled) setAuthState("UNAUTHENTICATED");
          return;
        }
        const parsed = JSON.parse(raw) as Partial<NmcAuthSessionResponse>;
        if (!parsed.token) {
          window.localStorage.removeItem(NMC_AUTH_STORAGE_KEY);
          if (!cancelled) setAuthState("UNAUTHENTICATED");
          return;
        }
        const verified = await verifyNmcSession(parsed.token);
        if (!cancelled) {
          window.localStorage.setItem(
            NMC_AUTH_STORAGE_KEY,
            JSON.stringify(verified)
          );
          setSession(verified);
          setAuthState("AUTHENTICATED");
        }
      } catch {
        window.localStorage.removeItem(NMC_AUTH_STORAGE_KEY);
        if (!cancelled) {
          setSession(null);
          setAuthState("UNAUTHENTICATED");
        }
      }
    };
    void validateStored();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSignOut = useCallback(() => {
    window.localStorage.removeItem(NMC_AUTH_STORAGE_KEY);
    setSession(null);
    setAuthState("UNAUTHENTICATED");
  }, []);

  if (authState === "CHECKING") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#FFFFFF] px-4">
        <div className="liquid-glass-card flex items-center gap-2.5 rounded-[8px] px-4 py-3 text-[13px] font-medium text-[#334155]">
          <ShieldCheck size={16} strokeWidth={1.75} className="text-[#1D4ED8]" />
          <span>Verifying NMC authority session...</span>
        </div>
      </div>
    );
  }

  if (authState !== "AUTHENTICATED" || !session) {
    return (
      <NmcLoginCard
        onAuthenticated={(verifiedSession) => {
          setSession(verifiedSession);
          setAuthState("AUTHENTICATED");
        }}
      />
    );
  }

  return (
    <BenchmarkPanel
      officer={{
        officer_name: session.officer_name,
        badge_id: session.badge_id,
        jurisdiction: session.jurisdiction,
      }}
      onSignOut={handleSignOut}
    />
  );
}

export function NmcLoginStandalone() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const checkExisting = async () => {
      try {
        const raw = window.localStorage.getItem(NMC_AUTH_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<NmcAuthSessionResponse>;
          if (parsed.token) {
            await verifyNmcSession(parsed.token);
            if (!cancelled) {
              router.replace("/nmc");
              return;
            }
          }
        }
      } catch {
        window.localStorage.removeItem(NMC_AUTH_STORAGE_KEY);
      } finally {
        if (!cancelled) setChecking(false);
      }
    };
    void checkExisting();
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (checking) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#FFFFFF] px-4">
        <div className="liquid-glass-card rounded-[8px] px-4 py-3 text-[13px] font-medium text-[#334155]">
          Checking NMC authority session...
        </div>
      </div>
    );
  }

  return (
    <NmcLoginCard
      onAuthenticated={() => {
        router.replace("/nmc");
      }}
    />
  );
}
