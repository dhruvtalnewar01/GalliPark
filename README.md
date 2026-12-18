<div align="center">

<img src="apps/web/public/assets/logo.webp" alt="GaliPark" width="56" />

# GaliPark

**Deterministic Voice-First Kerbside Orchestration & Policy-Verified Micro-Routing for Indian Urban Corridors**

[![Next.js 15](https://img.shields.io/badge/Next.js-15.5-0F172A?style=flat-square&logo=nextdotjs&logoColor=white)](apps/web/package.json)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115+-1D4ED8?style=flat-square&logo=fastapi&logoColor=white)](services/api/pyproject.toml)
[![PostGIS 16](https://img.shields.io/badge/PostGIS-16-047857?style=flat-square&logo=postgresql&logoColor=white)](services/api/app/models.py)
[![Redis Lua](https://img.shields.io/badge/Redis-Atomic_Lua-B45309?style=flat-square&logo=redis&logoColor=white)](services/api/app/redis_client.py)
[![MapLibre GL JS](https://img.shields.io/badge/MapLibre_GL-Vector_Tiles-0F172A?style=flat-square&logo=maplibre&logoColor=white)](apps/web/src/components/map/NagpurVectorMap.tsx)

<br />

<img src="docs/assets/galipark-3d-banner.jpg" alt="GaliPark 3D spatial corridor cutaway showing main boulevard decompression into verified inner-lane parking bays" width="100%" />

</div>

---

## Why Urban Market Corridors Lock Up

Dense Tier-2 retail districts across India effectively surrender an entire arterial traffic lane to unregulated shopfront parking and low-speed cruising loops. Along Nagpur's highest-footfall corridors (Sitabuldi Main Road, Dharampeth WHC Road, and Sadar Residency Road), three structural failures compound every peak window:

1. **Frontage fixation over parallel *gali* capacity:** Motorists cruise slowly along primary commercial avenues while legally permitted side-lane connectors 70–150 meters inside remain 30–50% vacant.
2. **Thundering-herd convergence on static pins:** Conventional navigation apps route every approaching driver toward the exact same green pin. Under peak arrival pressure, multiple vehicles race into the final remaining spot (`60.33%` failed arrivals in 10-seed simulation), sparking chaotic U-turns and illegal kerb spillover.
3. **Dynamic municipal law & ground-sensor economics:** Municipal traffic notifications enforce calendar-date kerb parity (`P1` odd dates on the left kerb, `P2` even dates opposite), minimum `4.5 m` carriageway widths for four-wheelers, and zero-tolerance permanent exclusion zones around flyovers and market turnings. Physical ground magnetic/LoRa loops demand costly asphalt trenching, degrade in monsoon waterlogging, and cannot validate legal vehicle clearances.

## System Thesis

GaliPark replaces field hardware and uncoordinated map pins with a **zero-sensor, policy-locked kerbside orchestrator** covering **44 mapped kerb segments** and **38 colloquial Nagpur landmark aliases** across Sitabuldi, Dharampeth, and Sadar. Street centerlines and widths were extracted offline directly from Geofabrik Western India OpenStreetMap PBF geometry via `pyosmium` and cross-audited against the **May 19, 2025 Nagpur Traffic Police Sitabuldi Notification** and **September 2025 NMC wide-lane re-survey**.

Instead of touching a screen in moving traffic, drivers speak naturally in **Marathi, Hindi, or Indian English**. GaliPark's in-house **Tara Neural RTC** voice engine canonicalizes local landmark speech, filters segments through a deterministic legal **Policy Gate**, atomically reserves a single **10-minute soft-hold** in Redis Lua, and renders exact side-lane entry vectors with a persistent **Digital Tow-Safe Parking Pass**.

---

## Competitive Differentiation

| Architectural Dimension | Static Navigation Map Apps | Hardware Sensor Smart Parking | GaliPark Spatial Orchestrator |
| :--- | :--- | :--- | :--- |
| **Driver Input Paradigm** | Visual scrolling and typing behind the wheel | Static variable-message boards | **In-house `Tara Neural RTC`** (multilingual Marathi / Hindi / English hands-free) |
| **Physical Field Capex** | Map licensing only | Trenching + LoRa/NB-IoT ground nodes | **Zero sensors** (Bayesian decay + verified steward pulses + driver signals) |
| **Race Condition Control** | None (causes thundering herds) | Passive bay occupancy counting | **Atomic Redis Lua `ZSET` 10-min soft-hold** isolating 1 slot per active session |
| **Municipal Law Invariant** | Non-existent (`49.85%` simulated violation) | Hardcoded bay counts only | **Deterministic Policy Gate**: IST `P1/P2` parity, `4.5 m` 4W clearance, exclusion filter |
| **Tamper & Spoof Defense** | Unverified public edits | Sensor occlusion failures | **HMAC-SHA256 steward signing**, 30s cooldown locks & Bayesian anti-spoof clamping |
| **Empirical Proof Harness** | Qualitative marketing claims | Pilot counts on single lots | **10-seed Discrete-Event Simulation** replayed across live OSM corridor topology |

---

## In-House Voice Architecture (`Tara Neural RTC`)

<div align="center">
  <img src="docs/assets/galipark-voice-pipeline-3d.jpg" alt="Macro industrial 3D pipeline from acoustic gimbal resonator through policy prism to protected side-lane bay" width="100%" />
</div>

Designed and built specifically for noisy two-wheeler and cabin acoustics, **Tara Neural RTC** runs end-to-end bilingual voice orchestration directly inside [`useVoiceSession.ts`](apps/web/src/hooks/useVoiceSession.ts) paired with a custom acoustic profile:

- **Acoustic Transport & Warm Connection Lifecycle:** Native browser WebRTC full-duplex audio with proactive media bundle pre-warming (`preloadVoiceBundle`), automatic uplink audio enforcement, non-fatal audio-worklet warning isolation, and live telemetry exposed inside the Voice Diagnostics drawer (`MIC`, `VOICE_CORE`, `CALL_STATE`, `CONNECT_TIME`, `PIPELINE_STAGE`).
- **Code-Switched Nagpur Speech Model (`192 ms` avg ASR latency):** Streaming recognition primed with a 24-term custom local lexicon (`Variety Chowk`, `Buldi`, `Modi Lane`, `Mangala Ketkar`, `WHC Road`, `Activa`, `Eternity Mall`) and generous pause windows (`maxEndpointDelayMs: 950`) so natural Marathi hesitations never split mid-utterance.
- **Speech-Safe Non-Interrupting State Queueing:** Asynchronous lookups update the map immediately while queueing TTS confirmation behind `speech-end` (`90 ms` settle / `1500 ms` failsafe) with empty intermediate completion hooks (`0` mid-word truncations across full turn tests).
- **Strict Policy Grounding Invariant:** Tara is prevented at the orchestration boundary from naming any street or legality guarantee until FastAPI returns a verified `ASSIGNED` reservation token. On total corridor saturation, she directs motorists exclusively to verified off-street municipal overflow complexes (*Sitabuldi Multi-Level Parking, Netaji Market*, *Ram Nagar Municipal Lot*, *Mangalwari Complex*).

---

## Production Architecture & Concurrency Design

<div align="center">
  <img src="docs/assets/galipark-architecture-3d.jpg" alt="Four-layer CNC aluminum and optical glass 3D hardware stack representing spatial storage, Redis Lua locks, Policy Gate prisms, and vector client plane" width="100%" />
</div>

### Multi-Plane System Topology

```mermaid
flowchart LR
    classDef client fill:#F8FAFC,stroke:#0F172A,stroke-width:1.5px,color:#0F172A
    classDef voice fill:#EFF6FF,stroke:#1D4ED8,stroke-width:1.5px,color:#0F172A
    classDef core fill:#ECFDF5,stroke:#047857,stroke-width:1.5px,color:#0F172A
    classDef state fill:#FFFBEB,stroke:#B45309,stroke-width:1.5px,color:#0F172A

    subgraph Clients ["Surface Applications (Next.js 15 App Router)"]
        direction TB
        C1["/app · Driver Vector Map\nMapLibre GL + Walking Polyline"]:::client
        C2["/steward · 5s Bilingual Console\nHMAC-Signed Watchman Pulses"]:::client
        C3["/contribute · Civic Kerb Portal\nGPS Pin + Photo Evidence Upload"]:::client
        C4["/nmc · Authority Operations\nHMAC Gate + DES Simulator"]:::client
    end

    subgraph Voice ["Tara Neural RTC Engine"]
        direction TB
        V1["Full-Duplex WebRTC\nAudio Stream + Echo Immunity"]:::voice
        V2["Streaming ASR (192 ms)\n24-Token Nagpur Vocabulary"]:::voice
        V3["Speech-Safe Tool Queue\n90ms Settle · 0 Interruptions"]:::voice
        V1 --> V2 --> V3
    end

    subgraph Orchestrator ["FastAPI Deterministic Core (118 ms Lookup Path)"]
        direction TB
        O1["Phonetic Landmark Resolver\n38 Aliases + Corridor Priors"]:::core
        O2["NMC Regulatory Policy Gate\nIST P1/P2 · 4.5m Width · Exclusions"]:::core
        O3["Bayesian Occupancy Engine\nHalf-Life Decay (tau = 1200s)"]:::core
        O4["Warm Engine Catalog Cache\nInstant Write Invalidation"]:::core
        O1 --> O2 --> O3 --- O4
    end

    subgraph Data ["Atomic State & Spatial Storage"]
        direction TB
        R[("Upstash Redis\nAtomic Lua ZSET Locks\n30s Steward Cooldowns")]:::state
        P[("PostgreSQL 16 + PostGIS\n44 SRID 4326 Kerb Geometries\nEvents · Proposals · Disputes")]:::state
        D["10-Seed DES Engine\nsim_nagpur.py (1,200 Arrivals)"]:::core
    end

    C1 <-->|"Opus RTC"| V1
    V3 -->|"REST /tools/find-parking"| O1
    C1 -->|"REST /holds & /crowd-signal"| O2
    C2 -->|"x-steward-token HMAC"| O3
    C3 & C4 -->|"REST + Bearer HMAC"| Orchestrator
    O3 <-->|"EVAL Atomic Script (51ms)"| R
    Orchestrator <-->|"Asyncpg Session Pool"| P
    Orchestrator -->|"WS Event Fan-Out"| C1 & C4
    D --- O2
```

### Zero-Collision Atomic Hold & Turn Sequence

```mermaid
sequenceDiagram
    autonumber
    actor Driver as Driver (/app · Sitabuldi)
    participant Voice as Tara Neural RTC
    participant Cache as Warm Catalog & Resolver
    participant Policy as NMC Policy Gate
    participant Redis as Redis Lua (Atomic ZSET)
    participant DB as PostGIS + Event Bus

    Driver->>Voice: "Scooter parking near Variety Square"
    Voice->>Voice: Streaming ASR + Phonetic Canonicalization
    Voice->>Cache: POST /api/v1/tools/find-parking (vehicle=2W)
    Cache-->>Policy: Resolved (21.1453, 79.0810) + 16 Corridor Lanes
    Policy->>Policy: Filter Exclusions, IST Parity (P1/P2), 2W/4W Rules & 15% Buffer
    Policy->>Redis: EVAL RESERVE_HOLD_LUA (now_ms, expiry=+10m, cap, ambient)
    Note over Redis: Single atomic server evaluation:<br/>Prune expired ZSET scores -> Verify free > 0 -> ZADD hold_id
    Redis-->>Policy: ACQUIRED (effective_free_after_hold=5)
    Policy-->>Voice: 200 ASSIGNED + Hold ID + Vector Anchor (118 ms)
    par Immediate UI & Audio Sync
        Voice-->>Driver: Renders Trust Card, Dashed Walk Vector & Kerb SVG
        Policy->>DB: Persist SOFT_HOLD Audit + Broadcast WebSocket Update
        Voice-->>Driver: Unbroken spoken assignment ("2 min walk, 10m hold")
    end
```

### Mathematical Core & Engineering Guarantees

- **Exponential Confidence Half-Life ([`occupancy_engine.py`](services/api/app/services/occupancy_engine.py)):**
  Because zero-hardware field signals age rapidly under retail turnover, live occupancy blends the most recent steward or crowd pulse $O_{\text{pulse}}$ against the historical corridor baseline $O_{\text{base}}$ using an exponential trust-weighted decay factor:

  $$\alpha(t) = w_{\text{trust}} \cdot e^{-\frac{\Delta t}{\tau}}, \quad \tau = 1200\text{ s}$$

  $$\hat{O}(t) = \alpha(t) \cdot O_{\text{pulse}} + \bigl(1 - \alpha(t)\bigr) \cdot O_{\text{base}}$$

  Effective remaining capacity enforces strict residential spillover protection via:

  $$F_{\text{eff}} = \max\Bigl(0,\; \bigl\lfloor C_{\text{total}} \cdot (1 - r_{\text{res}}) \bigr\rfloor - \hat{O}(t) - N_{\text{holds}} - N_{\text{parks}}\Bigr)$$

- **Anti-Spoof Steward Verification ([`trust_scorer.py`](services/api/app/services/trust_scorer.py)):**
  Every watchman pulse requires a constant-time HMAC-SHA256 `x-steward-token` and a 30-second per-steward Lua rate-limit (`RATE_LIMIT_LUA`). Contradictory `BLOCKED_INCIDENT` reports issued while real driver check-ins exceed recent releases are clamped cleanly with a weighted trust penalty and flagged in real time on the NMC console.

- **In-Process Engine-Scoped Caching ([`parking_orchestrator.py`](services/api/app/services/parking_orchestrator.py)):**
  Warm catalog caches (`_ALIAS_CACHE` 300s TTL, `_LANE_ROWS_CACHE` 30s TTL) reduce cold WAN database query latency on `/api/v1/tools/find-parking` from **3,017 ms down to 118–143 ms** while calling `invalidate_catalog_cache()` immediately after every block toggle, steward pulse, crowd freshness update, or citizen proposal approval.

---

## Live Application Walkthrough

### 1. Editorial Entry Hero (`/`)
Single-clock kinetic cycling hero built with strict contrast bounds and zero horizontal overflow from `390px` mobile screens to `1920px` desktop displays.

<img src="docs/assets/screens/01-hero-landing.png" alt="GaliPark landing page hero view" width="100%" />

---

### 2. Live Spoken Voice Session & Diagnostics (`/app`)
Real-time spoken WebRTC conversation (`Tara Neural RTC · VOICE_CORE READY`), live multilingual transcript, dynamic waveform visualizer, and expandable glassmorphic channel diagnostics synchronized atomically with the assigned Trust Card Drawer.

<img src="docs/assets/screens/09-driver-live-voice.png" alt="GaliPark /app during live spoken conversation showing transcript, channel diagnostics, and Trust Card Drawer" width="100%" />

---

### 3. Kerb Parity Inspection & Mobile Experience (`/app`)
Dashed MapLibre walking vector connecting the queried landmark to the legal kerbside entry, live `P1/P2` kerbside SVG diagram, persistent `Digital Tow-Safe Parking Pass` (`Walk Back to My Vehicle`), one-tap crowd freshness feedback, and responsive bottom sheet layout.

| Desktop Assignment & Kerb Map (`1280x800`) | Mobile Responsive Sheet & Dock (`390x844`) |
| :---: | :---: |
| <img src="docs/assets/screens/02-driver-app-hold.png" alt="Desktop Trust Card and MapLibre vector walk path" width="600" /> | <img src="docs/assets/screens/03-driver-mobile.png" alt="Mobile /app viewport showing stacked card and command dock" width="230" /> |

---

### 4. Ground Steward Pulse & 3-Step Civic Spot Portal (`/steward` & `/contribute`)
Bilingual field controls (`मराठी`, `हिन्दी`, English) allow verified watchmen (`stw_*`) to confirm kerb availability in 5 seconds, while citizens can pin candidate side-lanes, upload field photos (`/contribute`), and verify spots before NMC field audit.

| Verified Steward Console (`/steward`) | Civic Contribution Portal (`/contribute`) |
| :---: | :---: |
| <img src="docs/assets/screens/04-steward-pulse.png" alt="Steward Pulse page with bilingual capacity buttons" width="460" /> | <img src="docs/assets/screens/05-contribute-portal.png" alt="Contribute page with interactive MapLibre pin picker and spot form" width="460" /> |

---

### 5. NMC Authority Operations Console & Interactive Simulator (`/nmc/login` & `/nmc`)
Protected by HMAC-signed session credentials (`/nmc/login`), Nagpur Traffic & Kerb Cell officers monitor live saturation, toggle emergency lane closures, inspect citizen photos to promote new bays live, track challan disputes, and run the multi-seed DES benchmark interactively.

<img src="docs/assets/screens/06-nmc-login.png" alt="NMC Authority Officer authentication login screen" width="76%" />

<br />

| Live Corridor Telemetry & Exclusion Enforcement | Interactive 10-Seed DES Benchmark Console |
| :---: | :---: |
| <img src="docs/assets/screens/07-nmc-operations.png" alt="NMC Operations Console displaying 16 Sitabuldi segments, anti-spoof alerts, and live telemetry" width="460" /> | <img src="docs/assets/screens/08-nmc-benchmark.png" alt="DES Benchmark tab comparing Status Quo, Static Map, and GaliPark across 10 seeds" width="460" /> |

---

## Verified 10-Seed Simulation Results (`sitabuldi`, 1,200 Peak Arrivals)

Executed via [`sim_nagpur.py`](services/api/app/simulation/sim_nagpur.py) across seeds `100..109` on extracted Nagpur OSM corridor geometry (`--assert-targets`):

| Benchmark Arm | Mean Search Time | Main-Street Overflow | Failed Arrival (Thundering Herd) | Policy Violation Rate |
| :--- | :---: | :---: | :---: | :---: |
| **Status Quo (Cruising)** | `267.84 s` (p95 `271.98 s`) | `35.92%` | `15.67%` | `49.85%` |
| **Static Map Pin App** | `232.16 s` (p95 `237.76 s`) | `35.39%` | `60.33%` | `29.63%` |
| **GaliPark Orchestrated** | **`62.20 s`** (`-76.78%`) | **`1.59%`** (`-95.57%`) | **`1.43%`** | **`0.00%`** |

---

## Repository Structure

```text
├── apps/web/                     # Next.js 15 (App Router) · Tailwind v4 · MapLibre GL JS
│   ├── public/assets/            # Brand logo & acoustic orb visuals
│   ├── src/app/                  # Routes: /, /app, /steward, /contribute, /nmc, /nmc/login
│   ├── src/components/           # Hero, Map, Voice Dock, Trust Drawer, Contribute, NMC Console
│   ├── src/hooks/                # useVoiceSession (Tara Neural RTC), useCorridorSocket
│   └── tests/e2e/                # Playwright smoke & full workflow audit specs
├── services/api/                 # FastAPI ASGI Orchestrator (Python 3.12+)
│   ├── app/routers/              # Lanes, Voice Tools, Holds, Stewards, Contributions, Disputes, Auth, DES
│   ├── app/services/             # Policy Gate, Landmark Resolver, Occupancy Decay, Trust Scorer
│   ├── app/simulation/           # Multi-seed DES engine (sim_nagpur.py)
│   ├── data/                     # Offline pyosmium extractor & nagpur_corridors_seed.json (44 segments)
│   └── tests/                    # Policy Gate, Redis Lua concurrency, API & workflow pytest suites
├── docs/assets/                  # 3D architectural hardware renders & application screenshots
└── docker-compose.yml            # Local PostGIS 16 + Redis 7 development stack
```

---

## Local Development & Verification

### 1. Run Backend & Frontend Locally

```bash
# Start local PostGIS 16 + Redis 7 containers (optional if pointing to hosted instances)
docker compose up -d

# Backend API (:8000)
cd services/api
pip install -e ".[dev]"
cp .env.example .env   # Configure database, Redis, and voice keys
python -m app.db --init-seed
uvicorn app.main:app --host 127.0.0.1 --port 8000

# Frontend Web (:3000)
cd apps/web
npm install
cp .env.example .env.local
npm run dev
```

### 2. Run Automated Tests & Benchmarks

```bash
# Backend unit, Redis Lua concurrency, and integration workflows (21 specs)
cd services/api
pytest -v

# 10-seed Nagpur corridor DES assertion check
python -m app.simulation.sim_nagpur --corridor sitabuldi --seeds 10 --assert-targets

# Frontend static verification & production build
cd apps/web
npm run typecheck && npm run lint && npm run build

# End-to-end headless Chromium suites (24 specs across desktop & mobile)
npx playwright test tests/e2e/smoke.spec.ts tests/e2e/corridor_audit.spec.ts
```

---

## Open Geospatial Attribution

- Corridor street geometries, carriageway classifications, and landmark nodes incorporate OpenStreetMap contributors data (`ODbL` / `CC-BY-SA`), extracted locally from Geofabrik Western India PBF snapshots (`https://www.openstreetmap.org/copyright`).
- Vector map tiles and styling rendered via OpenFreeMap Positron (`https://openfreemap.org`).
