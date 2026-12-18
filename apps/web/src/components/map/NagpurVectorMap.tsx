"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import maplibregl, {
  type GeoJSONSource,
  type MapGeoJSONFeature,
  type StyleSpecification,
} from "maplibre-gl";
import { LocateFixed, Minus, Plus } from "lucide-react";
import type { CorridorFilter, EntryPoint, LaneRecord } from "@/lib/types";

interface NagpurVectorMapProps {
  lanes: LaneRecord[];
  corridor: CorridorFilter;
  selectedLaneId?: string | null;
  assignedLaneId?: string | null;
  walkRoute?: { from: EntryPoint; to: EntryPoint } | null;
  pickedPoint?: EntryPoint | null;
  pickMode?: boolean;
  onSelectLane?: (lane: LaneRecord) => void;
  onMapClick?: (coords: EntryPoint) => void;
  variant?: "driver" | "nmc" | "contribute";
  className?: string;
}

const CORRIDOR_CENTERS: Record<
  CorridorFilter,
  { center: [number, number]; zoom: number }
> = {
  sitabuldi: { center: [79.0801, 21.1458], zoom: 15.5 },
  dharampeth: { center: [79.0628, 21.1404], zoom: 15.5 },
  sadar: { center: [79.0802, 21.1618], zoom: 15.5 },
  other: { center: [79.0755, 21.1495], zoom: 14.2 },
  all: { center: [79.0755, 21.1495], zoom: 13.7 },
};

const OFFLINE_FALLBACK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: "background",
      type: "background",
      paint: {
        "background-color": "#F8FAFC",
      },
    },
  ],
};

function resolveLaneColor(lane: LaneRecord): string {
  if (lane.verification_status === "exclusion") return "#991B1B";
  if (
    lane.is_blocked ||
    lane.verification_status === "unverified" ||
    lane.effective_free <= 0
  ) {
    return "#BE123C";
  }
  if (lane.confidence === "MEDIUM" || lane.effective_free <= 2) {
    return "#B45309";
  }
  return "#047857";
}

function resolveLaneStatusLabel(lane: LaneRecord): string {
  if (lane.verification_status === "exclusion") return "NO-PARKING EXCLUSION";
  if (lane.verification_status === "unverified") return "Unverified";
  if (lane.is_blocked) return "Blocked";
  if (lane.effective_free <= 0) return "Full";
  if (lane.confidence === "MEDIUM" || lane.effective_free <= 2) return "Tight";
  return "Open";
}

export function NagpurVectorMap({
  lanes,
  corridor,
  selectedLaneId,
  assignedLaneId,
  walkRoute,
  pickedPoint,
  pickMode = false,
  onSelectLane,
  onMapClick,
  variant = "driver",
  className = "",
}: NagpurVectorMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [usingFallbackStyle, setUsingFallbackStyle] = useState(false);
  const [hoveredLane, setHoveredLane] = useState<LaneRecord | null>(null);

  const lanesById = useMemo(() => {
    const map = new Map<string, LaneRecord>();
    lanes.forEach((l) => map.set(l.lane_id, l));
    return map;
  }, [lanes]);

  const lanesByIdRef = useRef(lanesById);
  const onSelectLaneRef = useRef(onSelectLane);
  const onMapClickRef = useRef(onMapClick);
  const pickModeRef = useRef(pickMode);

  useEffect(() => {
    lanesByIdRef.current = lanesById;
  }, [lanesById]);

  useEffect(() => {
    onSelectLaneRef.current = onSelectLane;
  }, [onSelectLane]);

  useEffect(() => {
    onMapClickRef.current = onMapClick;
  }, [onMapClick]);

  useEffect(() => {
    pickModeRef.current = pickMode;
  }, [pickMode]);

  const geojsonData = useMemo(() => {
    const lineFeatures = lanes
      .filter((l) => l.geometry.coordinates.length >= 2)
      .map((lane) => ({
        type: "Feature" as const,
        id: lane.lane_id,
        properties: {
          lane_id: lane.lane_id,
          name: lane.name,
          color: resolveLaneColor(lane),
          status_label: resolveLaneStatusLabel(lane),
          is_exclusion: lane.verification_status === "exclusion",
          effective_free: lane.effective_free,
          total_capacity: lane.total_capacity,
          is_assigned: lane.lane_id === assignedLaneId,
          is_selected: lane.lane_id === selectedLaneId,
          utilization_radius: Math.max(
            7,
            Math.min(18, Math.round(lane.total_capacity * 0.65))
          ),
        },
        geometry: {
          type: "LineString" as const,
          coordinates: lane.geometry.coordinates,
        },
      }));

    const pointFeatures = lanes.map((lane) => ({
      type: "Feature" as const,
      id: `${lane.lane_id}-entry`,
      properties: {
        lane_id: lane.lane_id,
        name: lane.name,
        color: resolveLaneColor(lane),
        status_label: resolveLaneStatusLabel(lane),
        is_exclusion: lane.verification_status === "exclusion",
        effective_free: lane.effective_free,
        is_assigned: lane.lane_id === assignedLaneId,
        is_selected: lane.lane_id === selectedLaneId,
        utilization_radius: Math.max(
          8,
          Math.min(20, Math.round(lane.total_capacity * 0.6))
        ),
      },
      geometry: {
        type: "Point" as const,
        coordinates: [lane.entry_point.lng, lane.entry_point.lat],
      },
    }));

    const walkFeatures = walkRoute
      ? [
          {
            type: "Feature" as const,
            id: "walk-route",
            properties: {},
            geometry: {
              type: "LineString" as const,
              coordinates: [
                [walkRoute.from.lng, walkRoute.from.lat],
                [walkRoute.to.lng, walkRoute.to.lat],
              ],
            },
          },
        ]
      : [];

    const pickedFeatures = pickedPoint
      ? [
          {
            type: "Feature" as const,
            id: "picked-point",
            properties: {},
            geometry: {
              type: "Point" as const,
              coordinates: [pickedPoint.lng, pickedPoint.lat],
            },
          },
        ]
      : [];

    return {
      lines: {
        type: "FeatureCollection" as const,
        features: lineFeatures,
      },
      points: {
        type: "FeatureCollection" as const,
        features: pointFeatures,
      },
      walk: {
        type: "FeatureCollection" as const,
        features: walkFeatures,
      },
      picked: {
        type: "FeatureCollection" as const,
        features: pickedFeatures,
      },
    };
  }, [assignedLaneId, lanes, pickedPoint, selectedLaneId, walkRoute]);

  const geojsonRef = useRef(geojsonData);
  useEffect(() => {
    geojsonRef.current = geojsonData;
  }, [geojsonData]);

  const ensureLayers = (map: maplibregl.Map) => {
    if (!map.getSource("galipark-lanes")) {
      map.addSource("galipark-lanes", {
        type: "geojson",
        data: geojsonRef.current.lines,
      });
    }
    if (!map.getSource("galipark-entries")) {
      map.addSource("galipark-entries", {
        type: "geojson",
        data: geojsonRef.current.points,
      });
    }
    if (!map.getSource("galipark-walk-route")) {
      map.addSource("galipark-walk-route", {
        type: "geojson",
        data: geojsonRef.current.walk,
      });
    }
    if (!map.getSource("galipark-picked-point")) {
      map.addSource("galipark-picked-point", {
        type: "geojson",
        data: geojsonRef.current.picked,
      });
    }

    if (!map.getLayer("galipark-lanes-selection-halo")) {
      map.addLayer({
        id: "galipark-lanes-selection-halo",
        type: "line",
        source: "galipark-lanes",
        filter: ["any", ["get", "is_assigned"], ["get", "is_selected"]],
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#1D4ED8",
          "line-width": 9,
          "line-opacity": 0.25,
        },
      });
    }

    if (!map.getLayer("galipark-lanes-casing")) {
      map.addLayer({
        id: "galipark-lanes-casing",
        type: "line",
        source: "galipark-lanes",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "rgba(15, 23, 42, 0.14)",
          "line-width": 7,
          "line-opacity": 0.7,
        },
      });
    }

    if (!map.getLayer("galipark-lanes-line")) {
      map.addLayer({
        id: "galipark-lanes-line",
        type: "line",
        source: "galipark-lanes",
        filter: ["!=", ["get", "is_exclusion"], true],
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": ["get", "color"],
          "line-width": 5,
          "line-opacity": 0.96,
        },
      });
    }

    if (!map.getLayer("galipark-lanes-exclusion")) {
      map.addLayer({
        id: "galipark-lanes-exclusion",
        type: "line",
        source: "galipark-lanes",
        filter: ["==", ["get", "is_exclusion"], true],
        layout: {
          "line-cap": "butt",
          "line-join": "round",
        },
        paint: {
          "line-color": "#991B1B",
          "line-width": 4.5,
          "line-dasharray": [2, 1.5],
          "line-opacity": 0.92,
        },
      });
    }

    if (!map.getLayer("lanes-hit-area")) {
      map.addLayer({
        id: "lanes-hit-area",
        type: "line",
        source: "galipark-lanes",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#1D4ED8",
          "line-width": 24,
          "line-opacity": 0.01,
        },
      });
    }

    if (!map.getLayer("galipark-walk-route-line")) {
      map.addLayer({
        id: "galipark-walk-route-line",
        type: "line",
        source: "galipark-walk-route",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#1D4ED8",
          "line-width": 3,
          "line-dasharray": [2, 2],
          "line-opacity": 0.9,
        },
      });
    }

    if (variant === "nmc" && !map.getLayer("galipark-nmc-utilization")) {
      map.addLayer({
        id: "galipark-nmc-utilization",
        type: "circle",
        source: "galipark-entries",
        paint: {
          "circle-radius": ["get", "utilization_radius"],
          "circle-color": ["get", "color"],
          "circle-opacity": 0.18,
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-width": 1.25,
        },
      });
    }

    if (!map.getLayer("lanes-endpoints")) {
      map.addLayer({
        id: "lanes-endpoints",
        type: "circle",
        source: "galipark-entries",
        paint: {
          "circle-radius": [
            "case",
            ["any", ["get", "is_assigned"], ["get", "is_selected"]],
            10,
            9,
          ],
          "circle-color": ["get", "color"],
          "circle-opacity": [
            "case",
            ["any", ["get", "is_assigned"], ["get", "is_selected"]],
            0.95,
            0.78,
          ],
          "circle-stroke-color": "#FFFFFF",
          "circle-stroke-width": 1.5,
        },
      });
    }

    if (!map.getLayer("galipark-picked-pin")) {
      map.addLayer({
        id: "galipark-picked-pin",
        type: "circle",
        source: "galipark-picked-point",
        paint: {
          "circle-radius": 9,
          "circle-color": "#1D4ED8",
          "circle-stroke-color": "#FFFFFF",
          "circle-stroke-width": 2.5,
        },
      });
    }
  };

  useEffect(() => {
    if (!containerRef.current) return;

    const styleUrl =
      process.env.NEXT_PUBLIC_MAPLIBRE_STYLE_URL ||
      "https://tiles.openfreemap.org/styles/positron";
    const initial = CORRIDOR_CENTERS[corridor] ?? CORRIDOR_CENTERS.sitabuldi;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleUrl,
      center: initial.center,
      zoom: initial.zoom,
      attributionControl: { compact: true },
    });

    mapRef.current = map;

    let styleFallbackApplied = false;
    map.on("error", () => {
      if (!styleFallbackApplied && !map.isStyleLoaded()) {
        styleFallbackApplied = true;
        setUsingFallbackStyle(true);
        map.setStyle(OFFLINE_FALLBACK_STYLE);
      }
    });

    const handleLoadOrStyle = () => {
      ensureLayers(map);
      setMapReady(true);
    };

    map.on("load", handleLoadOrStyle);
    map.on("styledata", () => {
      if (map.isStyleLoaded()) {
        ensureLayers(map);
      }
    });

    const handleLaneFeatureClick = (
      e: maplibregl.MapMouseEvent & { features?: MapGeoJSONFeature[] }
    ) => {
      if (pickModeRef.current) return;
      const feature = e.features?.[0];
      const laneId = feature?.properties?.lane_id;
      if (typeof laneId === "string") {
        const lane = lanesByIdRef.current.get(laneId);
        if (lane) onSelectLaneRef.current?.(lane);
      }
    };

    const handleMouseMove = (
      e: maplibregl.MapMouseEvent & { features?: MapGeoJSONFeature[] }
    ) => {
      if (pickModeRef.current) {
        map.getCanvas().style.cursor = "crosshair";
        return;
      }
      map.getCanvas().style.cursor = "pointer";
      const laneId = e.features?.[0]?.properties?.lane_id;
      if (typeof laneId === "string") {
        setHoveredLane(lanesByIdRef.current.get(laneId) ?? null);
      }
    };

    const handleMouseLeave = () => {
      map.getCanvas().style.cursor = pickModeRef.current ? "crosshair" : "";
      setHoveredLane(null);
    };

    const handleMapGeneralClick = (e: maplibregl.MapMouseEvent) => {
      if (onMapClickRef.current) {
        onMapClickRef.current({
          lat: Number(e.lngLat.lat.toFixed(6)),
          lng: Number(e.lngLat.lng.toFixed(6)),
        });
      }
    };

    const interactiveLayers = [
      "lanes-hit-area",
      "galipark-lanes-line",
      "galipark-lanes-exclusion",
      "lanes-endpoints",
    ] as const;

    for (const layerId of interactiveLayers) {
      map.on("click", layerId, handleLaneFeatureClick);
      map.on("mousemove", layerId, handleMouseMove);
      map.on("mouseleave", layerId, handleMouseLeave);
    }

    map.on("click", handleMapGeneralClick);

    return () => {
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variant]);

  // Sync pickMode cursor
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = pickMode ? "crosshair" : "";
  }, [pickMode]);

  // Sync live GeoJSON updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    ensureLayers(map);
    const linesSrc = map.getSource("galipark-lanes") as
      | GeoJSONSource
      | undefined;
    const entriesSrc = map.getSource("galipark-entries") as
      | GeoJSONSource
      | undefined;
    const walkSrc = map.getSource("galipark-walk-route") as
      | GeoJSONSource
      | undefined;
    const pickedSrc = map.getSource("galipark-picked-point") as
      | GeoJSONSource
      | undefined;

    linesSrc?.setData(geojsonData.lines);
    entriesSrc?.setData(geojsonData.points);
    walkSrc?.setData(geojsonData.walk);
    pickedSrc?.setData(geojsonData.picked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geojsonData, mapReady]);

  // Recenter when corridor switches
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const target = CORRIDOR_CENTERS[corridor] ?? CORRIDOR_CENTERS.sitabuldi;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    if (reduced) {
      map.jumpTo({ center: target.center, zoom: target.zoom });
    } else {
      map.easeTo({ center: target.center, zoom: target.zoom, duration: 520 });
    }
  }, [corridor, mapReady]);

  // Focus assigned or selected lane entry point
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const targetId = selectedLaneId || assignedLaneId;
    if (!targetId) return;
    const lane = lanesById.get(targetId);
    if (!lane) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    const opts = {
      center: [lane.entry_point.lng, lane.entry_point.lat] as [number, number],
      zoom: 16.5,
    };

    if (reduced) {
      map.jumpTo(opts);
    } else {
      map.easeTo({ ...opts, duration: 550 });
    }
  }, [assignedLaneId, selectedLaneId, lanesById, mapReady]);

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;
    const target = CORRIDOR_CENTERS[corridor] ?? CORRIDOR_CENTERS.sitabuldi;
    map.easeTo({ center: target.center, zoom: target.zoom, duration: 400 });
  };

  return (
    <div
      className={`relative h-full w-full overflow-hidden bg-[#F8FAFC] ${className}`}
      role="region"
      aria-label="Nagpur side-lane parking vector map"
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Accessible Map Controls */}
      <div
        className={`absolute left-4 z-10 flex flex-col gap-1.5 ${
          variant === "driver" ? "top-[132px] sm:top-20" : "top-4"
        }`}
      >
        <button
          type="button"
          onClick={() => mapRef.current?.zoomIn({ duration: 250 })}
          aria-label="Zoom in map"
          className="gp-focus-ring flex h-9 w-9 items-center justify-center rounded-md border border-[#E2E8F0] bg-white/95 text-[#0F172A] shadow-sm transition-colors hover:border-[#CBD5E1] hover:bg-[#F8FAFC]"
        >
          <Plus size={16} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={() => mapRef.current?.zoomOut({ duration: 250 })}
          aria-label="Zoom out map"
          className="gp-focus-ring flex h-9 w-9 items-center justify-center rounded-md border border-[#E2E8F0] bg-white/95 text-[#0F172A] shadow-sm transition-colors hover:border-[#CBD5E1] hover:bg-[#F8FAFC]"
        >
          <Minus size={16} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={handleRecenter}
          aria-label="Recenter corridor"
          className="gp-focus-ring flex h-9 w-9 items-center justify-center rounded-md border border-[#E2E8F0] bg-white/95 text-[#0F172A] shadow-sm transition-colors hover:border-[#CBD5E1] hover:bg-[#F8FAFC]"
        >
          <LocateFixed size={16} strokeWidth={1.75} />
        </button>
      </div>

      {/* Hover Tooltip Banner */}
      {hoveredLane && (
        <div
          className={`pointer-events-none absolute left-16 z-10 max-w-[270px] rounded-md border border-[#E2E8F0] bg-white/95 px-3 py-2 text-xs shadow-sm ${
            variant === "driver" ? "top-[132px] sm:top-20" : "top-4"
          }`}
        >
          <p className="font-medium text-[#0F172A]">{hoveredLane.name}</p>
          <p className="mt-0.5 text-[#334155]">{hoveredLane.landmark_anchor}</p>
          <div className="mt-1.5 flex items-center gap-2 font-mono-tabular text-[11px]">
            <span
              className="inline-block h-2 w-2 rounded-[2px]"
              style={{ backgroundColor: resolveLaneColor(hoveredLane) }}
            />
            <span className="font-medium text-[#0F172A]">
              {resolveLaneStatusLabel(hoveredLane)}
            </span>
            {hoveredLane.verification_status !== "exclusion" && (
              <span className="text-[#64748B]">
                {hoveredLane.effective_free}/{hoveredLane.total_capacity} free
              </span>
            )}
          </div>
        </div>
      )}

      {/* Map Status Legend (compact below zoom controls: zero Voice Dock / attribution overlap) */}
      <div
        className={`pointer-events-none absolute left-4 z-10 hidden sm:flex flex-col gap-1 rounded-md border border-[#E2E8F0] bg-white/90 px-2.5 py-2 text-[11px] text-[#334155] backdrop-blur-md ${
          variant === "driver" ? "top-[212px]" : "top-[148px]"
        }`}
      >
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-[2px] bg-[#047857]" />
          <span>Open</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-[2px] bg-[#B45309]" />
          <span>Tight</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-[2px] bg-[#BE123C]" />
          <span>Full / Blocked</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-[2px] bg-[#991B1B]" />
          <span>Exclusion</span>
        </span>
        {usingFallbackStyle && (
          <span className="mt-0.5 border-t border-[#E2E8F0] pt-1 font-mono-tabular text-[#64748B]">
            Offline Vector Grid
          </span>
        )}
      </div>
    </div>
  );
}
