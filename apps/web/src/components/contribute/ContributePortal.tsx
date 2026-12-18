"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Flag,
  ImagePlus,
  MapPin,
  Plus,
  RefreshCw,
  ThumbsUp,
  X,
} from "lucide-react";
import { NagpurVectorMap } from "@/components/map/NagpurVectorMap";
import {
  ApiError,
  createContribution,
  fetchContributions,
  fetchLanes,
  voteContribution,
} from "@/lib/api";
import { handlePointerOpticalMove } from "@/lib/pointer";
import type {
  CorridorFilter,
  CorridorSlug,
  EntryPoint,
  LaneRecord,
  ProposalOut,
  SignageType,
} from "@/lib/types";

type VehicleOption = "2W_ONLY" | "4W_ONLY" | "BOTH";

const CORRIDOR_PILLS: { value: CorridorSlug; label: string }[] = [
  { value: "sitabuldi", label: "Sitabuldi" },
  { value: "dharampeth", label: "Dharampeth" },
  { value: "sadar", label: "Sadar" },
  { value: "other", label: "Other Nagpur" },
];

const SIGNAGE_LABELS: Record<SignageType, string> = {
  P1_P2_BOARD: "P1 / P2 Board",
  MARKED_PARKING: "Marked Parking Bay",
  UNMARKED_SAFE_KERB: "Safe Unmarked Kerb",
};

const SPACE_PRESETS: { label: string; capacity: number }[] = [
  { label: "Small (~6 bays)", capacity: 6 },
  { label: "Medium (~14 bays)", capacity: 14 },
  { label: "Large (~24 bays)", capacity: 24 },
];

const CORRIDOR_DEFAULT_POINTS: Record<CorridorSlug, EntryPoint> = {
  sitabuldi: { lat: 21.1458, lng: 79.0801 },
  dharampeth: { lat: 21.1404, lng: 79.0628 },
  sadar: { lat: 21.1618, lng: 79.0802 },
  other: { lat: 21.1485, lng: 79.0765 },
};

async function compressImageToJpegDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read selected image."));
      el.src = objectUrl;
    });

    const maxDim = 900;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas image compression is unavailable.");
    }
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
    if (dataUrl.length > 850_000) {
      return canvas.toDataURL("image/jpeg", 0.6);
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function formatAllowedLabel(allowed2w: boolean, allowed4w: boolean): string {
  if (allowed2w && allowed4w) return "2W & 4W";
  if (allowed4w) return "Cars (4W)";
  return "Two-Wheelers";
}

export function ContributePortal() {
  const [lanes, setLanes] = useState<LaneRecord[]>([]);
  const [proposals, setProposals] = useState<ProposalOut[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // 3-step contributor form state
  const [corridor, setCorridor] = useState<CorridorSlug>("sitabuldi");
  const [entryPoint, setEntryPoint] = useState<EntryPoint>(
    CORRIDOR_DEFAULT_POINTS.sitabuldi
  );
  const [showCoords, setShowCoords] = useState<boolean>(false);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);

  const [laneName, setLaneName] = useState<string>("");
  const [landmarkAnchor, setLandmarkAnchor] = useState<string>("");
  const [vehicleOption, setVehicleOption] =
    useState<VehicleOption>("2W_ONLY");
  const [estimatedCapacity, setEstimatedCapacity] = useState<number>(14);
  const [signageType, setSignageType] =
    useState<SignageType>("UNMARKED_SAFE_KERB");
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [contributorName, setContributorName] = useState<string>("");
  const [notes, setNotes] = useState<string>("");

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);

  // Registry filters + Lightbox
  const [filterCorridor, setFilterCorridor] = useState<CorridorFilter>("all");
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [votingId, setVotingId] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<{
    src: string;
    title: string;
  } | null>(null);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [lanesRes, propsRes] = await Promise.all([
        fetchLanes("all"),
        fetchContributions(filterCorridor, filterStatus),
      ]);
      setLanes(lanesRes.lanes);
      setProposals(propsRes);
    } catch (err) {
      setLoadError(
        err instanceof ApiError
          ? err.detail
          : "Backend offline. Retry connection."
      );
    } finally {
      setLoading(false);
    }
  }, [filterCorridor, filterStatus]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleUseMyLocation = () => {
    setGpsStatus(null);
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("Location access is unavailable in this browser.");
      return;
    }
    setGpsStatus("Acquiring GPS coordinates...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextPt = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
        };
        setEntryPoint(nextPt);
        setGpsStatus(
          `Pin updated to ${nextPt.lat.toFixed(5)}, ${nextPt.lng.toFixed(5)}`
        );
      },
      () => {
        setGpsStatus("Location permission denied. Tap the map to drop a pin.");
      },
      { timeout: 5000, maximumAge: 30000 }
    );
  };

  const handlePhotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setPhotoError(null);
    try {
      const compressed = await compressImageToJpegDataUrl(file);
      if (compressed.length > 880_000) {
        setPhotoError(
          "Image remains too large after compression. Choose a smaller photo."
        );
        return;
      }
      setPhotoDataUrl(compressed);
    } catch (err) {
      setPhotoError(
        err instanceof Error ? err.message : "Failed to process selected image."
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    setSubmitSuccess(null);

    const allowed2w =
      vehicleOption === "2W_ONLY" || vehicleOption === "BOTH";
    const allowed4w =
      vehicleOption === "4W_ONLY" || vehicleOption === "BOTH";
    const mappedWidth = vehicleOption === "2W_ONLY" ? 3.5 : 5.2;

    try {
      const created = await createContribution({
        corridor,
        lane_name: laneName.trim(),
        landmark_anchor: landmarkAnchor.trim() || undefined,
        entry_point: entryPoint,
        road_width_m: mappedWidth,
        allowed_2w: allowed2w,
        allowed_4w: allowed4w,
        estimated_capacity: estimatedCapacity,
        signage_type: signageType,
        notes: notes.trim(),
        contributor_name: contributorName.trim() || "Nagpur Citizen",
        photo_data_url: photoDataUrl,
      });
      setSubmitSuccess(
        `Shared "${created.lane_name}" for peer review and NMC audit.`
      );
      setLaneName("");
      setLandmarkAnchor("");
      setNotes("");
      setPhotoDataUrl(null);
      void loadData();
    } catch (err) {
      setSubmitError(
        err instanceof ApiError
          ? err.detail
          : "Failed to share parking spot."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleVote = async (
    proposalId: string,
    vote: "UPVOTE" | "RISK_FLAG"
  ) => {
    setVotingId(proposalId);
    try {
      const updated = await voteContribution(proposalId, vote);
      setProposals((prev) =>
        prev.map((p) => (p.proposal_id === proposalId ? updated : p))
      );
    } catch {
      // Non-fatal
    } finally {
      setVotingId(null);
    }
  };

  return (
    <div className="min-h-dvh bg-[#FFFFFF] text-[#0F172A]">
      {/* Shared Top Navigation */}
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
              Community Kerb Contributions
            </span>
          </div>

          <nav
            aria-label="Workspace navigation"
            className="flex flex-wrap items-center gap-3 text-[13px] font-medium text-[#334155] sm:gap-4"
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
              aria-current="page"
              className="gp-focus-ring rounded-md bg-[#EFF6FF] px-2 py-1 font-semibold text-[#1D4ED8]"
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

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <div>
          <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[#0F172A]">
            Share a Safe Side-Lane Spot
          </h1>
          <p className="mt-1 max-w-2xl text-[14px] text-[#334155]">
            Pin an unmarked or signed parking kerb in Sitabuldi, Dharampeth, or
            Sadar. Submissions require community verification and NMC field
            approval before entering driver routing.
          </p>
        </div>

        {loadError && (
          <div
            role="alert"
            className="mt-4 flex items-center justify-between gap-3 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-4 py-3 text-[13px] text-[#BE123C]"
          >
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void loadData()}
              className="liquid-glass-btn gp-focus-ring inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-[12px] font-medium"
            >
              <RefreshCw size={13} strokeWidth={1.75} />
              <span>Retry</span>
            </button>
          </div>
        )}

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Column: 3-Step Contributor Flow */}
          <div className="space-y-5 lg:col-span-6">
            {/* Step 1: Pick Place Location */}
            <section
              aria-label="Step 1 pick place location"
              className="liquid-glass-card overflow-hidden rounded-[8px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
                <div>
                  <p className="font-mono-tabular text-[11px] font-semibold text-[#1D4ED8]">
                    STEP 1 · LOCATION
                  </p>
                  <h2 className="text-[14px] font-semibold text-[#0F172A]">
                    Pick Place on Map or Use GPS
                  </h2>
                </div>

                <button
                  type="button"
                  onClick={handleUseMyLocation}
                  onPointerMove={handlePointerOpticalMove}
                  className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex min-h-[34px] items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium"
                >
                  <Crosshair size={13} strokeWidth={1.75} className="text-[#1D4ED8]" />
                  <span>Use My Location</span>
                </button>
              </div>

              {/* Corridor Quick Pills */}
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[#E2E8F0] bg-white px-4 py-2.5">
                {CORRIDOR_PILLS.map((pill) => {
                  const active = corridor === pill.value;
                  return (
                    <button
                      key={pill.value}
                      type="button"
                      onClick={() => {
                        setCorridor(pill.value);
                        setEntryPoint(CORRIDOR_DEFAULT_POINTS[pill.value]);
                      }}
                      className={`gp-focus-ring min-h-[30px] rounded-[6px] border px-2.5 text-[12px] font-medium transition-colors ${
                        active
                          ? "border-[#0F172A] bg-[#0F172A] text-white"
                          : "border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:border-[#CBD5E1]"
                      }`}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>

              <div className="h-[290px] w-full">
                <NagpurVectorMap
                  lanes={lanes}
                  corridor={corridor}
                  pickedPoint={entryPoint}
                  pickMode={true}
                  onMapClick={(coords) => {
                    setEntryPoint(coords);
                    setGpsStatus(
                      `Pin dropped at ${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`
                    );
                  }}
                  variant="contribute"
                />
              </div>

              <div className="border-t border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <span className="inline-flex items-center gap-1.5 text-[#334155]">
                    <MapPin size={13} strokeWidth={1.75} className="text-[#1D4ED8]" />
                    <span>
                      {gpsStatus ||
                        `Pinned: ${entryPoint.lat.toFixed(5)}, ${entryPoint.lng.toFixed(5)}`}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCoords((prev) => !prev)}
                    className="gp-focus-ring inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline"
                  >
                    <span>Adjust coordinates</span>
                    {showCoords ? (
                      <ChevronUp size={12} strokeWidth={1.75} />
                    ) : (
                      <ChevronDown size={12} strokeWidth={1.75} />
                    )}
                  </button>
                </div>

                {showCoords && (
                  <div className="mt-2.5 grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="prop-lat"
                        className="block text-[11px] font-medium text-[#334155]"
                      >
                        Latitude
                      </label>
                      <input
                        id="prop-lat"
                        type="number"
                        step="0.000001"
                        value={entryPoint.lat}
                        onChange={(e) =>
                          setEntryPoint((prev) => ({
                            ...prev,
                            lat: Number(e.target.value) || prev.lat,
                          }))
                        }
                        className="gp-focus-ring mt-1 h-9 w-full rounded-md border border-[#E2E8F0] bg-white px-2.5 font-mono-tabular text-[12px] text-[#0F172A]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="prop-lng"
                        className="block text-[11px] font-medium text-[#334155]"
                      >
                        Longitude
                      </label>
                      <input
                        id="prop-lng"
                        type="number"
                        step="0.000001"
                        value={entryPoint.lng}
                        onChange={(e) =>
                          setEntryPoint((prev) => ({
                            ...prev,
                            lng: Number(e.target.value) || prev.lng,
                          }))
                        }
                        className="gp-focus-ring mt-1 h-9 w-full rounded-md border border-[#E2E8F0] bg-white px-2.5 font-mono-tabular text-[12px] text-[#0F172A]"
                      />
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* Step 2 & Step 3 Form */}
            <form
              onSubmit={handleSubmit}
              onPointerMove={handlePointerOpticalMove}
              className="liquid-glass-card optical-hover-surface rounded-[8px] p-4 sm:p-5"
            >
              <p className="font-mono-tabular text-[11px] font-semibold text-[#1D4ED8]">
                STEP 2 · SPOT DETAILS
              </p>
              <h2 className="mt-0.5 text-[16px] font-semibold text-[#0F172A]">
                Describe the Parking Lane
              </h2>

              <div className="mt-4 space-y-3.5">
                <div>
                  <label
                    htmlFor="prop-lane-name"
                    className="block text-[12px] font-medium text-[#334155]"
                  >
                    Parking Place Name
                  </label>
                  <input
                    id="prop-lane-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    value={laneName}
                    onChange={(e) => setLaneName(e.target.value)}
                    placeholder="e.g. Lane behind Haldiram's, Sitabuldi"
                    className="gp-focus-ring mt-1 h-10 w-full rounded-md border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="prop-landmark"
                    className="block text-[12px] font-medium text-[#334155]"
                  >
                    Nearby Shop / Landmark (Optional)
                  </label>
                  <input
                    id="prop-landmark"
                    type="text"
                    maxLength={160}
                    value={landmarkAnchor}
                    onChange={(e) => setLandmarkAnchor(e.target.value)}
                    placeholder="e.g. Near Metro Gate 2"
                    className="gp-focus-ring mt-1 h-10 w-full rounded-md border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
                  />
                </div>

                <div>
                  <span className="block text-[12px] font-medium text-[#334155]">
                    Vehicle Type Allowed
                  </span>
                  <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {(
                      [
                        { id: "2W_ONLY", label: "Two-Wheelers (Bikes)" },
                        { id: "4W_ONLY", label: "Cars (4W)" },
                        { id: "BOTH", label: "Both 2W & 4W" },
                      ] as const
                    ).map((item) => {
                      const active = vehicleOption === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setVehicleOption(item.id)}
                          aria-pressed={active}
                          className={`gp-focus-ring min-h-[38px] rounded-[6px] border px-2.5 text-[12px] font-medium transition-colors ${
                            active
                              ? "border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]"
                              : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1]"
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <span className="block text-[12px] font-medium text-[#334155]">
                      Approx Parking Space
                    </span>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {SPACE_PRESETS.map((preset) => {
                        const active = estimatedCapacity === preset.capacity;
                        return (
                          <button
                            key={preset.capacity}
                            type="button"
                            onClick={() =>
                              setEstimatedCapacity(preset.capacity)
                            }
                            aria-pressed={active}
                            className={`gp-focus-ring min-h-[32px] rounded-[6px] border px-2.5 text-[11px] font-medium transition-colors ${
                              active
                                ? "border-[#0F172A] bg-[#0F172A] text-white"
                                : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1]"
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="prop-signage"
                      className="block text-[12px] font-medium text-[#334155]"
                    >
                      Signboard Observed
                    </label>
                    <select
                      id="prop-signage"
                      value={signageType}
                      onChange={(e) =>
                        setSignageType(e.target.value as SignageType)
                      }
                      className="gp-focus-ring mt-1.5 h-9 w-full rounded-md border border-[#E2E8F0] bg-white px-2.5 text-[12px] text-[#0F172A]"
                    >
                      <option value="UNMARKED_SAFE_KERB">
                        Safe Unmarked Kerb
                      </option>
                      <option value="MARKED_PARKING">Marked Parking Bay</option>
                      <option value="P1_P2_BOARD">P1 / P2 Board</option>
                    </select>
                  </div>
                </div>

                {/* Step 3: Camera / Photo Upload */}
                <div className="border-t border-[#E2E8F0] pt-4">
                  <p className="font-mono-tabular text-[11px] font-semibold text-[#1D4ED8]">
                    STEP 3 · AREA OR PATH PHOTO (OPTIONAL)
                  </p>
                  <p className="mt-0.5 text-[12px] text-[#64748B]">
                    Attach a street view or signboard photo so NMC officers can
                    verify kerb clearance quickly.
                  </p>

                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={(e) => void handlePhotoFile(e)}
                    className="sr-only"
                  />
                  <input
                    ref={uploadInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => void handlePhotoFile(e)}
                    className="sr-only"
                  />

                  {!photoDataUrl ? (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-[8px] border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-3">
                      <button
                        type="button"
                        onClick={() => cameraInputRef.current?.click()}
                        onPointerMove={handlePointerOpticalMove}
                        className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium"
                      >
                        <Camera size={14} strokeWidth={1.75} className="text-[#1D4ED8]" />
                        <span>Take Photo</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => uploadInputRef.current?.click()}
                        onPointerMove={handlePointerOpticalMove}
                        className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-medium"
                      >
                        <ImagePlus size={14} strokeWidth={1.75} className="text-[#334155]" />
                        <span>Upload Image</span>
                      </button>
                      <span className="text-[11px] text-[#64748B]">
                        JPEG, PNG, or WebP (auto-compressed)
                      </span>
                    </div>
                  ) : (
                    <div className="mt-2.5 flex items-center justify-between gap-3 rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                      <div className="flex items-center gap-3">
                        <img
                          src={photoDataUrl}
                          alt="Uploaded parking area preview"
                          className="h-14 w-14 rounded-md border border-[#E2E8F0] object-cover"
                        />
                        <div>
                          <p className="text-[12px] font-medium text-[#0F172A]">
                            Photo attached
                          </p>
                          <p className="font-mono-tabular text-[11px] text-[#64748B]">
                            Compressed JPEG ready
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPhotoDataUrl(null)}
                        aria-label="Remove attached photo"
                        className="gp-focus-ring inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#E2E8F0] bg-white text-[#334155] hover:bg-[#FFF1F2] hover:text-[#BE123C]"
                      >
                        <X size={14} strokeWidth={1.75} />
                      </button>
                    </div>
                  )}

                  {photoError && (
                    <p className="mt-1.5 text-[12px] text-[#BE123C]">
                      {photoError}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="prop-notes"
                      className="block text-[12px] font-medium text-[#334155]"
                    >
                      Quick Note (Optional)
                    </label>
                    <input
                      id="prop-notes"
                      type="text"
                      maxLength={500}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Clear of school or shop gate"
                      className="gp-focus-ring mt-1 h-10 w-full rounded-md border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="prop-contrib"
                      className="block text-[12px] font-medium text-[#334155]"
                    >
                      Your Name (Optional)
                    </label>
                    <input
                      id="prop-contrib"
                      type="text"
                      maxLength={80}
                      value={contributorName}
                      onChange={(e) => setContributorName(e.target.value)}
                      placeholder="Nagpur Citizen"
                      className="gp-focus-ring mt-1 h-10 w-full rounded-md border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
                    />
                  </div>
                </div>
              </div>

              {submitError && (
                <div
                  role="alert"
                  className="mt-4 flex items-center gap-2 rounded-md border border-[#BE123C]/25 bg-[#FFF1F2] px-3 py-2 text-[12px] text-[#BE123C]"
                >
                  <AlertTriangle size={14} strokeWidth={1.75} />
                  <span>{submitError}</span>
                </div>
              )}

              {submitSuccess && (
                <div
                  role="status"
                  className="mt-4 flex items-center gap-2 rounded-md border border-[#047857]/25 bg-[#ECFDF5] px-3 py-2 text-[12px] text-[#065F46]"
                >
                  <CheckCircle2 size={14} strokeWidth={1.75} />
                  <span>{submitSuccess}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                onPointerMove={handlePointerOpticalMove}
                className="liquid-glass-btn-primary optical-hover-surface optical-hover-btn gp-focus-ring mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[8px] px-4 text-[14px] font-medium disabled:opacity-60"
              >
                <Plus size={16} strokeWidth={1.75} />
                <span>
                  {submitting ? "Sharing Spot..." : "Share Parking Spot"}
                </span>
              </button>
            </form>
          </div>

          {/* Right Column: Community Registry */}
          <div className="lg:col-span-6">
            <section
              aria-label="Community proposals registry"
              className="liquid-glass-card overflow-hidden rounded-[8px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
                <h2 className="text-[14px] font-semibold text-[#0F172A]">
                  Community Registry ({proposals.length})
                </h2>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filter proposals by corridor"
                    value={filterCorridor}
                    onChange={(e) =>
                      setFilterCorridor(e.target.value as CorridorFilter)
                    }
                    className="gp-focus-ring h-8 rounded-md border border-[#E2E8F0] bg-white px-2 text-[12px] text-[#0F172A]"
                  >
                    <option value="all">All Corridors</option>
                    <option value="sitabuldi">Sitabuldi</option>
                    <option value="dharampeth">Dharampeth</option>
                    <option value="sadar">Sadar</option>
                    <option value="other">Other</option>
                  </select>

                  <select
                    aria-label="Filter proposals by status"
                    value={filterStatus}
                    onChange={(e) => setFilterStatus(e.target.value)}
                    className="gp-focus-ring h-8 rounded-md border border-[#E2E8F0] bg-white px-2 text-[12px] text-[#0F172A]"
                  >
                    <option value="all">All Statuses</option>
                    <option value="COMMUNITY_PENDING">Pending</option>
                    <option value="APPROVED">Approved</option>
                    <option value="REJECTED">Rejected</option>
                  </select>
                </div>
              </div>

              {loading ? (
                <div className="space-y-2 p-4">
                  <div className="h-24 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
                  <div className="h-24 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]" />
                </div>
              ) : proposals.length === 0 ? (
                <p className="px-4 py-8 text-center text-[13px] text-[#64748B]">
                  No community proposals match this filter yet. Share one on the
                  left.
                </p>
              ) : (
                <ul className="divide-y divide-[#E2E8F0]">
                  {proposals.map((prop) => {
                    const isPending = prop.status === "COMMUNITY_PENDING";
                    const isApproved = prop.status === "APPROVED";
                    const statusLabel = isPending
                      ? "PENDING"
                      : isApproved
                        ? "APPROVED"
                        : "REJECTED";
                    return (
                      <li key={prop.proposal_id} className="p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded-md border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                                  isApproved
                                    ? "border-[#047857]/30 bg-[#ECFDF5] text-[#047857]"
                                    : isPending
                                      ? "border-[#B45309]/30 bg-[#FFFBEB] text-[#B45309]"
                                      : "border-[#BE123C]/30 bg-[#FFF1F2] text-[#BE123C]"
                                }`}
                              >
                                {statusLabel}
                              </span>
                              <span className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[11px] font-medium text-[#334155]">
                                {SIGNAGE_LABELS[prop.signage_type]}
                              </span>
                              <span className="font-mono-tabular text-[11px] capitalize text-[#64748B]">
                                {prop.corridor}
                              </span>
                            </div>

                            <h3 className="mt-1.5 text-[15px] font-semibold text-[#0F172A]">
                              {prop.lane_name}
                            </h3>
                            <p className="text-[12px] text-[#334155]">
                              {prop.landmark_anchor}
                            </p>
                            <p className="mt-1 font-mono-tabular text-[11px] text-[#475569]">
                              {formatAllowedLabel(
                                prop.allowed_2w,
                                prop.allowed_4w
                              )}{" "}
                              · ~{prop.estimated_capacity} bays
                            </p>
                          </div>

                          {prop.photo_data_url && (
                            <button
                              type="button"
                              onClick={() =>
                                setLightboxPhoto({
                                  src: prop.photo_data_url as string,
                                  title: prop.lane_name,
                                })
                              }
                              aria-label={`View photo for ${prop.lane_name}`}
                              className="gp-focus-ring shrink-0 overflow-hidden rounded-md border border-[#E2E8F0] transition-opacity hover:opacity-90"
                            >
                              <img
                                src={prop.photo_data_url}
                                alt={`Submitted view of ${prop.lane_name}`}
                                className="h-16 w-16 object-cover"
                              />
                            </button>
                          )}
                        </div>

                        {prop.notes && (
                          <p className="mt-2 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-[12px] text-[#334155]">
                            {prop.notes}
                          </p>
                        )}

                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-[#64748B]">
                            By {prop.contributor_name} ·{" "}
                            {new Date(prop.created_at).toLocaleDateString()}
                          </span>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={votingId === prop.proposal_id}
                              onClick={() =>
                                void handleVote(prop.proposal_id, "UPVOTE")
                              }
                              onPointerMove={handlePointerOpticalMove}
                              className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex min-h-[32px] items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium text-[#047857] disabled:opacity-50"
                            >
                              <ThumbsUp size={13} strokeWidth={1.75} />
                              <span>Confirm Safe (+1)</span>
                              <span className="font-mono-tabular font-semibold">
                                {prop.upvotes}
                              </span>
                            </button>

                            <button
                              type="button"
                              disabled={votingId === prop.proposal_id}
                              onClick={() =>
                                void handleVote(prop.proposal_id, "RISK_FLAG")
                              }
                              onPointerMove={handlePointerOpticalMove}
                              className="liquid-glass-btn optical-hover-surface optical-hover-btn gp-focus-ring inline-flex min-h-[32px] items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium text-[#BE123C] disabled:opacity-50"
                            >
                              <Flag size={13} strokeWidth={1.75} />
                              <span>Flag Risk</span>
                              <span className="font-mono-tabular font-semibold">
                                {prop.risk_flags}
                              </span>
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </div>
      </main>

      {/* Lightweight Photo Lightbox */}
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
