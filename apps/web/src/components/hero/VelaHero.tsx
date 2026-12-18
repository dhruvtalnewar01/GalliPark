"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { MapPin, Mic } from "lucide-react";
import { handlePointerOpticalMove } from "@/lib/pointer";

interface HeroSlot {
  id: string;
  word: string;
  gradient: string;
  glowColor: string;
  iconTint: string;
  iconUrl: string;
  fallbackPath: string;
}

const SLOT_DURATION_MS = 1750;
const CYCLE_DURATION_MS = SLOT_DURATION_MS * 4;
const STATIC_REDUCED_SLOT = 1; // "Verify" per frontend specification

const HERO_SLOTS: HeroSlot[] = [
  {
    id: "reserve",
    word: "Reserve",
    gradient: "linear-gradient(135deg, #F2ECDF 0%, #F4EBC6 100%)",
    glowColor: "rgb(246, 222, 104)",
    iconTint: "#E9C22E",
    iconUrl:
      "https://d2ol7oe51mr4n9.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/83de7c35-dd91-4e56-bfb8-0ffafc83d0e0.webp",
    fallbackPath:
      "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Zm7 10a7 7 0 0 1-14 0m7 7v3m-4 0h8",
  },
  {
    id: "verify",
    word: "Verify",
    gradient: "linear-gradient(135deg, #F8DCC7 0%, #F9CBA9 100%)",
    glowColor: "rgb(249, 150, 84)",
    iconTint: "#F2772F",
    iconUrl:
      "https://d2ol7oe51mr4n9.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/4d952211-0474-48cc-af48-58f68b3b7525.webp",
    fallbackPath:
      "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Zm-3-10 2 2 4-4",
  },
  {
    id: "guide",
    word: "Guide",
    gradient: "linear-gradient(135deg, #E9EBE0 0%, #DFE9D4 100%)",
    glowColor: "rgb(150, 206, 150)",
    iconTint: "#3FB874",
    iconUrl:
      "https://d2ol7oe51mr4n9.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/e2e91fca-5b3f-4e0e-a437-8a581592e407.webp",
    fallbackPath:
      "M12 6v6l4 2m6-2a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z",
  },
  {
    id: "audit",
    word: "Audit",
    gradient: "linear-gradient(135deg, #E5EEF6 0%, #D3E3F2 100%)",
    glowColor: "rgb(138, 184, 232)",
    iconTint: "#2563EB",
    iconUrl:
      "https://d2ol7oe51mr4n9.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/6b32bb47-4ad6-4938-a637-c997b373c68b.webp",
    fallbackPath:
      "M3 17h18M5 17V9l3-4h8l3 4v8M7 13h10",
  },
];

const SYSTEM_SPECS = [
  { value: "3 Zones", label: "Sitabuldi, Dharampeth, Sadar" },
  { value: "0 Sensors", label: "Software-only kerb orchestration" },
  { value: "10 min", label: "Atomic soft-hold herd protection" },
] as const;

const NAV_LINKS = [
  { href: "/app", label: "Driver App" },
  { href: "/steward", label: "Steward Pulse" },
  { href: "/contribute", label: "Contribute" },
  { href: "/nmc", label: "NMC Console" },
] as const;

export function VelaHero() {
  const [activeSlot, setActiveSlot] = useState<number>(0);
  const [leavingSlot, setLeavingSlot] = useState<number | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(false);
  const [iconErrors, setIconErrors] = useState<Record<string, boolean>>({});

  const clockDriverRef = useRef<HTMLDivElement | null>(null);
  const glowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const idleIconRef = useRef<HTMLSpanElement | null>(null);
  const wordEnterRef = useRef<HTMLSpanElement | null>(null);
  const iconEnterRef = useRef<HTMLSpanElement | null>(null);
  const wordLeaveRef = useRef<HTMLSpanElement | null>(null);
  const iconLeaveRef = useRef<HTMLSpanElement | null>(null);

  const activeSlotRef = useRef<number>(0);

  // Preload cycling icons cleanly and fall back to inline Lucide vector if CDN blocked
  useEffect(() => {
    for (const slot of HERO_SLOTS) {
      const img = new window.Image();
      img.crossOrigin = "anonymous";
      img.onerror = () => {
        setIconErrors((prev) => ({ ...prev, [slot.id]: true }));
      };
      img.src = slot.iconUrl;
    }
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotionPref = () => {
      const reduced = media.matches;
      setReducedMotion(reduced);
      if (reduced) {
        activeSlotRef.current = STATIC_REDUCED_SLOT;
        setActiveSlot(STATIC_REDUCED_SLOT);
        setLeavingSlot(null);
      }
    };
    syncMotionPref();
    media.addEventListener("change", syncMotionPref);
    return () => media.removeEventListener("change", syncMotionPref);
  }, []);

  // Single shared Web Animation clock driving slot transitions, idle float, and background drift
  useEffect(() => {
    if (reducedMotion || !clockDriverRef.current) return;

    const clockAnim = clockDriverRef.current.animate(
      [{ transform: "translate3d(0,0,0)" }, { transform: "translate3d(0,0,0)" }],
      {
        duration: CYCLE_DURATION_MS,
        iterations: Infinity,
        easing: "linear",
      }
    );

    const idleAnims: Animation[] = [];

    if (idleIconRef.current) {
      idleAnims.push(
        idleIconRef.current.animate(
          [
            { transform: "translate3d(0, -0.028em, 0) rotate(-3deg)" },
            { transform: "translate3d(0, 0.028em, 0) rotate(3deg)" },
            { transform: "translate3d(0, -0.028em, 0) rotate(-3deg)" },
          ],
          {
            duration: 3500,
            iterations: Infinity,
            easing: "ease-in-out",
          }
        )
      );
    }

    glowRefs.current.forEach((glowEl, idx) => {
      if (!glowEl) return;
      idleAnims.push(
        glowEl.animate(
          [
            { transform: "translate3d(-2.2%, -1.6%, 0)" },
            { transform: "translate3d(2.2%, 1.6%, 0)" },
            { transform: "translate3d(-2.2%, -1.6%, 0)" },
          ],
          {
            duration: 5200 + idx * 350,
            iterations: Infinity,
            easing: "ease-in-out",
          }
        )
      );
    });

    let rafId = 0;
    let leaveTimer: ReturnType<typeof setTimeout> | null = null;

    const tick = () => {
      const current = Number(clockAnim.currentTime ?? 0);
      const slotIndex =
        Math.floor((current % CYCLE_DURATION_MS) / SLOT_DURATION_MS) %
        HERO_SLOTS.length;

      if (slotIndex !== activeSlotRef.current) {
        const prev = activeSlotRef.current;
        activeSlotRef.current = slotIndex;
        setLeavingSlot(prev);
        setActiveSlot(slotIndex);

        if (leaveTimer) clearTimeout(leaveTimer);
        leaveTimer = setTimeout(() => {
          setLeavingSlot(null);
        }, 430);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    const handleVisibility = () => {
      if (document.hidden) {
        clockAnim.pause();
        idleAnims.forEach((a) => a.pause());
      } else {
        clockAnim.play();
        idleAnims.forEach((a) => a.play());
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      cancelAnimationFrame(rafId);
      if (leaveTimer) clearTimeout(leaveTimer);
      document.removeEventListener("visibilitychange", handleVisibility);
      clockAnim.cancel();
      idleAnims.forEach((a) => a.cancel());
    };
  }, [reducedMotion]);

  // Enter animation (0.5s blur/rise + 60ms icon stagger from -14deg)
  useEffect(() => {
    if (reducedMotion) return;

    const enterAnims: Animation[] = [];
    if (wordEnterRef.current) {
      enterAnims.push(
        wordEnterRef.current.animate(
          [
            {
              opacity: 0,
              filter: "blur(10px)",
              transform: "translate3d(0, 0.16em, 0)",
            },
            {
              opacity: 1,
              filter: "blur(0px)",
              transform: "translate3d(0, 0, 0)",
            },
          ],
          {
            duration: 500,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "both",
          }
        )
      );
    }

    if (iconEnterRef.current) {
      enterAnims.push(
        iconEnterRef.current.animate(
          [
            {
              opacity: 0,
              filter: "blur(8px)",
              transform: "translate3d(0, 0.14em, 0) rotate(-14deg) scale(0.9)",
            },
            {
              opacity: 1,
              filter: "blur(0px)",
              transform: "translate3d(0, 0, 0) rotate(0deg) scale(1)",
            },
          ],
          {
            duration: 500,
            delay: 60,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "both",
          }
        )
      );
    }

    return () => {
      enterAnims.forEach((a) => a.cancel());
    };
  }, [activeSlot, reducedMotion]);

  // Leave animation (0.42s blur/drift)
  useEffect(() => {
    if (reducedMotion || leavingSlot === null) return;

    const leaveAnims: Animation[] = [];
    if (wordLeaveRef.current) {
      leaveAnims.push(
        wordLeaveRef.current.animate(
          [
            {
              opacity: 1,
              filter: "blur(0px)",
              transform: "translate3d(0, 0, 0)",
            },
            {
              opacity: 0,
              filter: "blur(8px)",
              transform: "translate3d(0, -0.14em, 0)",
            },
          ],
          {
            duration: 420,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "both",
          }
        )
      );
    }

    if (iconLeaveRef.current) {
      leaveAnims.push(
        iconLeaveRef.current.animate(
          [
            {
              opacity: 1,
              filter: "blur(0px)",
              transform: "translate3d(0, 0, 0) rotate(0deg)",
            },
            {
              opacity: 0,
              filter: "blur(8px)",
              transform: "translate3d(0, -0.12em, 0) rotate(10deg)",
            },
          ],
          {
            duration: 420,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "both",
          }
        )
      );
    }

    return () => {
      leaveAnims.forEach((a) => a.cancel());
    };
  }, [leavingSlot, reducedMotion]);

  const currentSlot = HERO_SLOTS[activeSlot] ?? HERO_SLOTS[1];
  const prevSlot = leavingSlot !== null ? HERO_SLOTS[leavingSlot] : null;

  const renderTintedIcon = (slot: HeroSlot, sizeClass: string) => {
    const hasError = Boolean(iconErrors[slot.id]);
    return (
      <span
        className={`relative inline-flex shrink-0 items-center justify-center ${sizeClass}`}
        style={{ isolation: "isolate" }}
        aria-hidden="true"
      >
        {!hasError ? (
          <>
            <img
              src={slot.iconUrl}
              crossOrigin="anonymous"
              alt=""
              className="h-full w-full select-none object-contain"
              style={{
                filter: "grayscale(1) brightness(1.1) contrast(1.08)",
              }}
              onError={() =>
                setIconErrors((prev) => ({ ...prev, [slot.id]: true }))
              }
            />
            <span
              className="pointer-events-none absolute inset-0"
              style={{
                backgroundColor: slot.iconTint,
                mixBlendMode: "color",
                WebkitMaskImage: `url(${slot.iconUrl})`,
                maskImage: `url(${slot.iconUrl})`,
                WebkitMaskSize: "contain",
                maskSize: "contain",
                WebkitMaskRepeat: "no-repeat",
                maskRepeat: "no-repeat",
                WebkitMaskPosition: "center",
                maskPosition: "center",
              }}
            />
          </>
        ) : (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke={slot.iconTint}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-[78%] w-[78%]"
          >
            <path d={slot.fallbackPath} />
          </svg>
        )}
      </span>
    );
  };

  return (
    <div className="vela-stage relative w-full bg-[#FBF6EF] text-[#0D0D0C]">
      {/* Hidden Web Animation master clock anchor */}
      <div
        ref={clockDriverRef}
        className="pointer-events-none fixed h-0 w-0"
        aria-hidden="true"
      />

      {/* Full-Bleed Desktop Layout (> 760px): zero side gaps at 1280px, 1440px, 1920px+ */}
      <div className="hidden min-[761px]:flex h-dvh w-full flex-col overflow-hidden bg-[#FBF6EF]">
        {/* Full-bleed atmospheric horizon upper section */}
        <div className="relative flex w-full flex-1 flex-col justify-between overflow-hidden">
          {/* Full-bleed cycling pastel layers + drifting radial glow + noise grain */}
          <div className="pointer-events-none absolute inset-0 w-full">
            {HERO_SLOTS.map((slot, idx) => {
              const isVisible = idx === activeSlot;
              return (
                <div
                  key={slot.id}
                  className="absolute inset-0 w-full"
                  style={{
                    background: slot.gradient,
                    opacity: isVisible ? 1 : 0,
                    transition: reducedMotion
                      ? "none"
                      : "opacity 770ms cubic-bezier(0.22, 1, 0.36, 1)",
                  }}
                >
                  <div
                    ref={(el) => {
                      glowRefs.current[idx] = el;
                    }}
                    className="absolute inset-[-10%]"
                    style={{
                      background: `radial-gradient(circle at 70% 34%, ${slot.glowColor} 0%, transparent 56%)`,
                      opacity: 0.45,
                    }}
                  />
                </div>
              );
            })}

            <svg
              className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.18]"
              style={{ mixBlendMode: "multiply" }}
              aria-hidden="true"
            >
              <filter id="galipark-hero-grain">
                <feTurbulence
                  type="fractalNoise"
                  baseFrequency="0.78"
                  numOctaves={3}
                  stitchTiles="stitch"
                />
              </filter>
              <rect
                width="100%"
                height="100%"
                filter="url(#galipark-hero-grain)"
              />
            </svg>
          </div>

          {/* Full-width Header Hairline with Centered Inner Gutters */}
          <header className="relative z-20 w-full border-b border-[#0B0B0B]/12">
            <div className="mx-auto flex h-16 w-full max-w-[1440px] items-center justify-between px-6 lg:h-20 lg:px-10 xl:px-12">
              <Link
                href="/"
                className="gp-focus-ring inline-flex items-center gap-2.5 rounded-md"
              >
                <img
                  src="/assets/logo.webp"
                  alt="GaliPark mark"
                  width={30}
                  height={30}
                  className="h-7 w-7 object-contain"
                />
                <span className="text-[22px] font-semibold tracking-[-0.02em] text-[#0D0D0C]">
                  galipark
                </span>
              </Link>

              <nav
                aria-label="Primary navigation"
                className="flex items-center gap-5 lg:gap-8"
              >
                {NAV_LINKS.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="gp-focus-ring rounded-md text-[15px] font-normal text-[#0D0D0C]/80 transition-colors duration-150 hover:text-[#0D0D0C]"
                  >
                    {item.label}
                  </Link>
                ))}
                <Link
                  href="/app"
                  onPointerMove={handlePointerOpticalMove}
                  className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex h-10 items-center justify-center rounded-[8px] px-4 text-[14px] font-medium"
                >
                  Open GaliPark App
                </Link>
              </nav>
            </div>
          </header>

          {/* Fluid Centered Hero Content */}
          <main className="relative z-10 mx-auto flex w-full max-w-[1440px] flex-1 flex-col justify-center px-6 py-4 lg:px-10 xl:px-12">
            <div className="pl-2 sm:pl-6 lg:pl-12">
              <h1
                className="font-medium tracking-[-0.032em] text-[#0D0D0C]"
                style={{
                  fontSize: "clamp(3.1rem, 6vw, 6.4rem)",
                  lineHeight: 0.9,
                }}
              >
                <span className="relative block whitespace-nowrap">
                  {prevSlot && !reducedMotion && (
                    <span
                      key={`leave-${prevSlot.id}`}
                      aria-hidden="true"
                      className="pointer-events-none absolute left-0 top-0 inline-flex items-center"
                    >
                      <span
                        ref={iconLeaveRef}
                        className="mr-[0.14em] inline-flex h-[0.98em] w-[0.98em] items-center justify-center align-middle"
                      >
                        {renderTintedIcon(prevSlot, "h-full w-full")}
                      </span>
                      <span ref={wordLeaveRef}>{prevSlot.word}</span>
                    </span>
                  )}

                  <span
                    key={`enter-${currentSlot.id}`}
                    className="inline-flex items-center"
                  >
                    <span
                      ref={idleIconRef}
                      className="mr-[0.14em] inline-flex h-[0.98em] w-[0.98em] items-center justify-center align-middle"
                    >
                      <span
                        ref={iconEnterRef}
                        className="inline-flex h-full w-full items-center justify-center"
                      >
                        {renderTintedIcon(currentSlot, "h-full w-full")}
                      </span>
                    </span>
                    <span ref={wordEnterRef}>{currentSlot.word}</span>
                  </span>
                </span>

                <span className="mt-1 block whitespace-nowrap">
                  in Nagpur&apos;s lanes
                </span>
              </h1>

              {/* Action Row */}
              <div className="mt-8 flex flex-wrap items-center gap-4 lg:mt-10">
                <Link
                  href="/app"
                  onPointerMove={handlePointerOpticalMove}
                  className="liquid-glass-btn-primary optical-hover-surface optical-hover-btn gp-focus-ring inline-flex h-12 items-center gap-2.5 rounded-[8px] px-5 text-[15px] font-medium lg:h-[52px] lg:px-6 lg:text-[16px]"
                >
                  <Mic size={18} strokeWidth={1.75} />
                  <span>Find Parking by Voice</span>
                </Link>

                <Link
                  href="/nmc"
                  onPointerMove={handlePointerOpticalMove}
                  className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex h-12 items-center gap-2.5 rounded-[8px] px-5 text-[15px] font-medium lg:h-[52px] lg:px-6 lg:text-[16px]"
                >
                  <MapPin size={18} strokeWidth={1.75} />
                  <span>NMC Live Console</span>
                </Link>

                <p className="max-w-[430px] text-[15px] leading-[1.42] text-[#0D0D0C]/68 lg:ml-2 lg:text-[16px]">
                  GaliPark is a voice-first parking orchestrator for
                  Nagpur&apos;s side lanes, combining NMC policy checks with
                  zero-hardware soft-hold routing.
                </p>
              </div>
            </div>
          </main>

          {/* Edge-to-Edge S-Curve Transition into #FBF6EF Footer */}
          <div className="relative z-20 w-full">
            <div className="mx-auto flex w-full max-w-[1440px] justify-end px-6 lg:px-10 xl:px-12">
              <p className="relative top-6 z-10 text-[13px] font-medium text-[#0D0D0C]/50">
                Real-time corridor telemetry
              </p>
            </div>
            <svg
              viewBox="0 0 1440 62"
              preserveAspectRatio="none"
              className="block h-11 w-full lg:h-[56px]"
              aria-hidden="true"
            >
              <path
                d="M0 62 H1062 C1092 62 1098 54 1116 34 C1138 9 1146 1 1178 1 H1440 V62 Z"
                fill="#FBF6EF"
              />
            </svg>
          </div>
        </div>

        {/* Full-bleed Cream Telemetry Footer */}
        <section
          aria-label="Corridor system specifications"
          className="relative z-20 w-full bg-[#FBF6EF] pb-7 pt-2"
        >
          <div className="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-8 px-6 lg:px-10 xl:px-12">
            <div className="pl-2 text-[22px] font-medium leading-[1.18] tracking-[-0.02em] text-[#0D0D0C] sm:pl-6 lg:pl-12 lg:text-[26px]">
              <p>Clear main streets,</p>
              <p>lane by lane</p>
            </div>

            <div className="flex items-start gap-8 lg:gap-16">
              {SYSTEM_SPECS.map((spec) => (
                <div key={spec.value}>
                  <div
                    className="font-medium leading-none tracking-[-0.03em] text-[#0D0D0C]"
                    style={{
                      fontSize: "clamp(1.9rem, 3.1vw, 3rem)",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {spec.value}
                  </div>
                  <div className="mt-2 text-[13px] text-[#0D0D0C]/60 lg:text-[15px]">
                    {spec.label}
                  </div>
                </div>
              ))}
            </div>

            <svg
              viewBox="0 0 88 56"
              fill="none"
              stroke="#0D0D0C"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="hidden h-12 w-20 shrink-0 opacity-70 lg:block"
              aria-hidden="true"
            >
              <path d="M6 12 H82" />
              <path d="M6 44 H30 V24 H58 V44 H82" />
              <path d="M36 30 H52" />
              <path d="M36 37 H52" />
            </svg>
          </div>
        </section>
      </div>

      {/* Full-Bleed Mobile Vertical Flow (<= 760px) */}
      <div className="flex min-[761px]:hidden min-h-dvh w-full flex-col overflow-x-clip">
        <div
          className="relative w-full px-5 pb-10 pt-4"
          style={{
            background: currentSlot.gradient,
            transition: reducedMotion
              ? "none"
              : "background 770ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        >
          <header className="flex items-center justify-between border-b border-[#0D0D0C]/10 pb-3.5">
            <Link
              href="/"
              className="gp-focus-ring inline-flex items-center gap-2 rounded-md"
            >
              <img
                src="/assets/logo.webp"
                alt="GaliPark mark"
                width={24}
                height={24}
                className="h-6 w-6 object-contain"
              />
              <span className="text-[20px] font-semibold tracking-[-0.02em] text-[#0D0D0C]">
                galipark
              </span>
            </Link>

            <Link
              href="/app"
              className="liquid-glass-btn gp-focus-ring inline-flex min-h-[40px] items-center justify-center rounded-[8px] px-3.5 text-[14px] font-medium"
            >
              Open GaliPark App
            </Link>
          </header>

          <nav
            aria-label="Mobile sections"
            className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px] text-[#0D0D0C]/85"
          >
            {NAV_LINKS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="py-1 underline-offset-4 hover:underline"
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <main className="mt-9">
            <h1
              className="font-medium leading-[0.92] tracking-[-0.03em] text-[#0D0D0C]"
              style={{ fontSize: "clamp(48px, 14.5vw, 84px)" }}
            >
              <span className="flex items-center gap-3">
                {renderTintedIcon(currentSlot, "h-[0.92em] w-[0.92em]")}
                <span>{currentSlot.word}</span>
              </span>
              <span className="mt-1 block">in Nagpur&apos;s lanes</span>
            </h1>

            <p className="mt-5 max-w-md text-[15px] leading-[1.45] text-[#0D0D0C]/75">
              GaliPark is a voice-first parking orchestrator for Nagpur&apos;s
              side lanes, combining NMC policy checks with zero-hardware
              soft-hold routing.
            </p>

            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <Link
                href="/app"
                className="liquid-glass-btn-primary gp-focus-ring inline-flex min-h-[48px] items-center justify-center gap-2.5 rounded-[8px] px-5 text-[15px] font-medium"
              >
                <Mic size={18} strokeWidth={1.75} />
                <span>Find Parking by Voice</span>
              </Link>
              <Link
                href="/nmc"
                className="liquid-glass-btn gp-focus-ring inline-flex min-h-[48px] items-center justify-center gap-2.5 rounded-[8px] px-5 text-[15px] font-medium"
              >
                <MapPin size={18} strokeWidth={1.75} />
                <span>NMC Live Console</span>
              </Link>
            </div>
          </main>
        </div>

        <section
          aria-label="Corridor system specifications"
          className="w-full flex-1 bg-[#FBF6EF] px-5 py-8"
        >
          <p className="text-[13px] text-[#0D0D0C]/55">
            Real-time corridor telemetry
          </p>
          <h2 className="mt-1 text-[22px] font-medium leading-tight tracking-[-0.02em] text-[#0D0D0C]">
            Clear main streets, lane by lane
          </h2>

          <div className="mt-6 grid grid-cols-1 gap-5 border-t border-[#0D0D0C]/10 pt-5">
            {SYSTEM_SPECS.map((spec) => (
              <div
                key={spec.value}
                className="flex items-baseline justify-between gap-4"
              >
                <span className="text-[30px] font-medium tracking-[-0.03em] text-[#0D0D0C] tabular-nums">
                  {spec.value}
                </span>
                <span className="text-right text-[14px] text-[#0D0D0C]/65">
                  {spec.label}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
