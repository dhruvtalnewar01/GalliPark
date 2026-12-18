"""Citizen crowdsourced parking proposals, peer verification votes, and NMC officer review."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from geoalchemy2 import WKTElement
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import CommunityProposal, LandmarkAlias, LaneEvent, ParkingLane
from app.routers.ws import ws_manager
from app.schemas import (
    EntryPoint,
    LaneGeometry,
    ProposalCreateRequest,
    ProposalOut,
    ProposalReviewRequest,
    ProposalReviewResponse,
    ProposalsListResponse,
    ProposalVoteRequest,
)
from app.services.parking_orchestrator import invalidate_catalog_cache
from app.services.policy_gate import MIN_WIDTH_4W_M

router = APIRouter(prefix="/api/v1", tags=["contributions"])


def _proposal_to_out(
    row: CommunityProposal, geom_json: str, entry_lat: float, entry_lng: float
) -> ProposalOut:
    geom_dict = json.loads(geom_json)
    return ProposalOut(
        proposal_id=str(row.proposal_id),
        corridor=row.corridor,  # type: ignore[arg-type]
        lane_name=row.lane_name,
        landmark_anchor=row.landmark_anchor,
        entry_point=EntryPoint(lat=float(entry_lat), lng=float(entry_lng)),
        geometry=LaneGeometry(
            type="LineString", coordinates=geom_dict.get("coordinates", [])
        ),
        road_width_m=float(row.road_width_m),
        allowed_2w=bool(row.allowed_2w),
        allowed_4w=bool(row.allowed_4w),
        estimated_capacity=int(row.estimated_capacity),
        signage_type=row.signage_type,  # type: ignore[arg-type]
        notes=row.notes or "",
        contributor_name=row.contributor_name or "Nagpur Citizen",
        photo_data_url=row.photo_data_url,
        upvotes=int(row.upvotes),
        risk_flags=int(row.risk_flags),
        status=row.status,  # type: ignore[arg-type]
        review_note=row.review_note,
        created_at=row.created_at.isoformat(),
        reviewed_at=row.reviewed_at.isoformat() if row.reviewed_at else None,
    )


async def _fetch_proposal_row(session: AsyncSession, proposal_id: uuid.UUID):
    stmt = select(
        CommunityProposal,
        func.ST_AsGeoJSON(CommunityProposal.geom).label("geom_json"),
        func.ST_Y(CommunityProposal.entry_point).label("entry_lat"),
        func.ST_X(CommunityProposal.entry_point).label("entry_lng"),
    ).where(CommunityProposal.proposal_id == proposal_id)
    return (await session.execute(stmt)).first()


def _parse_uuid(raw: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=f"Invalid proposal_id '{raw}'.") from exc


@router.get("/contributions", response_model=ProposalsListResponse)
async def list_contributions(
    corridor: str = Query(default="all"),
    status: str = Query(default="all"),
    session: AsyncSession = Depends(get_db),
) -> ProposalsListResponse:
    """List citizen parking proposals sorted by peer verification votes."""
    stmt = select(
        CommunityProposal,
        func.ST_AsGeoJSON(CommunityProposal.geom).label("geom_json"),
        func.ST_Y(CommunityProposal.entry_point).label("entry_lat"),
        func.ST_X(CommunityProposal.entry_point).label("entry_lng"),
    ).order_by(CommunityProposal.upvotes.desc(), CommunityProposal.created_at.desc())

    if corridor.lower() != "all":
        stmt = stmt.where(CommunityProposal.corridor == corridor.lower())
    if status.upper() != "ALL":
        stmt = stmt.where(CommunityProposal.status == status.upper())

    rows = (await session.execute(stmt)).all()
    return ProposalsListResponse(
        proposals=[
            _proposal_to_out(r[0], r.geom_json, r.entry_lat, r.entry_lng)
            for r in rows
        ]
    )


@router.post("/contributions", response_model=ProposalOut, status_code=201)
async def submit_contribution(
    body: ProposalCreateRequest,
    session: AsyncSession = Depends(get_db),
) -> ProposalOut:
    """Store a citizen side-lane proposal in COMMUNITY_PENDING state (never routed directly)."""
    ep = body.entry_point
    coords = (
        body.geometry.coordinates
        if body.geometry is not None and len(body.geometry.coordinates) >= 2
        else [[ep.lng, ep.lat], [round(ep.lng + 0.00035, 6), round(ep.lat + 0.00012, 6)]]
    )
    line_wkt = "LINESTRING(" + ", ".join(f"{pt[0]} {pt[1]}" for pt in coords) + ")"
    point_wkt = f"POINT({ep.lng} {ep.lat})"

    allowed_4w = bool(body.allowed_4w) and body.road_width_m >= MIN_WIDTH_4W_M
    allowed_2w = bool(body.allowed_2w) or (not allowed_4w)
    anchor = body.landmark_anchor.strip() or body.lane_name.strip()

    proposal = CommunityProposal(
        corridor=body.corridor,
        lane_name=body.lane_name.strip(),
        landmark_anchor=anchor,
        entry_point=WKTElement(point_wkt, srid=4326),
        geom=WKTElement(line_wkt, srid=4326),
        road_width_m=float(body.road_width_m),
        allowed_2w=allowed_2w,
        allowed_4w=allowed_4w,
        estimated_capacity=body.estimated_capacity,
        signage_type=body.signage_type,
        notes=body.notes.strip(),
        contributor_name=(body.contributor_name or "Nagpur Citizen").strip(),
        photo_data_url=body.photo_data_url,
        upvotes=1,
        risk_flags=0,
        status="COMMUNITY_PENDING",
    )
    session.add(proposal)
    await session.commit()

    fetched = await _fetch_proposal_row(session, proposal.proposal_id)
    assert fetched is not None
    return _proposal_to_out(fetched[0], fetched.geom_json, fetched.entry_lat, fetched.entry_lng)


@router.post("/contributions/{proposal_id}/vote", response_model=ProposalOut)
async def vote_contribution(
    proposal_id: str,
    body: ProposalVoteRequest,
    session: AsyncSession = Depends(get_db),
) -> ProposalOut:
    """Increment peer confirmation upvote or risk flag on a pending civic proposal."""
    pid = _parse_uuid(proposal_id)
    fetched = await _fetch_proposal_row(session, pid)
    if fetched is None:
        raise HTTPException(status_code=404, detail=f"Proposal '{proposal_id}' not found.")
    proposal = fetched[0]

    if body.vote == "UPVOTE":
        proposal.upvotes = int(proposal.upvotes) + 1
    else:
        proposal.risk_flags = int(proposal.risk_flags) + 1

    await session.commit()
    refreshed = await _fetch_proposal_row(session, pid)
    assert refreshed is not None
    return _proposal_to_out(
        refreshed[0], refreshed.geom_json, refreshed.entry_lat, refreshed.entry_lng
    )


@router.post("/nmc/proposals/{proposal_id}/review", response_model=ProposalReviewResponse)
async def review_contribution_proposal(
    proposal_id: str,
    body: ProposalReviewRequest,
    session: AsyncSession = Depends(get_db),
) -> ProposalReviewResponse:
    """NMC officer approval promotes proposal into parking_lanes (field_audited) + live routing."""
    pid = _parse_uuid(proposal_id)
    fetched = await _fetch_proposal_row(session, pid)
    if fetched is None:
        raise HTTPException(status_code=404, detail=f"Proposal '{proposal_id}' not found.")

    proposal, geom_json, entry_lat, entry_lng = (
        fetched[0],
        fetched.geom_json,
        float(fetched.entry_lat),
        float(fetched.entry_lng),
    )
    if proposal.status != "COMMUNITY_PENDING":
        raise HTTPException(
            status_code=409,
            detail=f"Proposal '{proposal_id}' has already been reviewed ({proposal.status}).",
        )

    now_utc = datetime.now(timezone.utc)
    proposal.review_note = body.review_note.strip()
    proposal.reviewed_at = now_utc

    promoted_lane_id: str | None = None
    if body.decision == "REJECT":
        proposal.status = "REJECTED"
        await session.commit()
        invalidate_catalog_cache()
    else:
        proposal.status = "APPROVED"
        promoted_lane_id = f"ngp-comm-{str(proposal.proposal_id)[:8]}"
        geom_dict = json.loads(geom_json)
        coords = geom_dict.get("coordinates", [])
        line_wkt = "LINESTRING(" + ", ".join(f"{pt[0]} {pt[1]}" for pt in coords) + ")"
        point_wkt = f"POINT({entry_lng} {entry_lat})"

        safe_4w = bool(proposal.allowed_4w) and float(proposal.road_width_m) >= MIN_WIDTH_4W_M
        lane_stmt = pg_insert(ParkingLane).values(
            lane_id=promoted_lane_id,
            name=proposal.lane_name,
            corridor=proposal.corridor,
            landmark_anchor=proposal.landmark_anchor,
            geom=WKTElement(line_wkt, srid=4326),
            entry_point=WKTElement(point_wkt, srid=4326),
            road_width_m=float(proposal.road_width_m),
            allowed_2w=bool(proposal.allowed_2w),
            allowed_4w=safe_4w,
            total_capacity=int(proposal.estimated_capacity),
            residential_cap_ratio=0.80,
            parity_mode="BOTH",
            verification_status="field_audited",
            rule_citation=f"NMC Officer Field Audit ({proposal.signage_type}): Civic Proposal Approved",
            is_blocked=False,
            prior_peak_occupancy=0.35,
            updated_at=now_utc,
        )
        lane_stmt = lane_stmt.on_conflict_do_update(
            index_elements=[ParkingLane.lane_id],
            set_={
                "name": lane_stmt.excluded.name,
                "verification_status": lane_stmt.excluded.verification_status,
                "total_capacity": lane_stmt.excluded.total_capacity,
                "is_blocked": False,
                "updated_at": now_utc,
            },
        )
        await session.execute(lane_stmt)

        # Register landmark alias so voice/text search immediately routes to this promoted lane
        alias_stmt = pg_insert(LandmarkAlias).values(
            canonical_name=f"{proposal.lane_name}, {proposal.corridor.title()}",
            alias_text=proposal.lane_name.strip().lower(),
            corridor=proposal.corridor,
            location=WKTElement(point_wkt, srid=4326),
        )
        alias_stmt = alias_stmt.on_conflict_do_update(
            index_elements=[LandmarkAlias.alias_text],
            set_={
                "canonical_name": alias_stmt.excluded.canonical_name,
                "corridor": alias_stmt.excluded.corridor,
                "location": alias_stmt.excluded.location,
            },
        )
        await session.execute(alias_stmt)

        session.add(
            LaneEvent(
                lane_id=promoted_lane_id,
                event_type="PROPOSAL_APPROVED",
                delta=int(proposal.estimated_capacity),
                source_id="nmc_officer",
                event_metadata={
                    "proposal_id": str(proposal.proposal_id),
                    "review_note": proposal.review_note,
                },
            )
        )
        await session.commit()
        invalidate_catalog_cache()

        await ws_manager.broadcast_corridor(
            {
                "type": "PROPOSAL_APPROVED",
                "lane_id": promoted_lane_id,
                "corridor": proposal.corridor,
                "effective_free": int(proposal.estimated_capacity * 0.45),
                "source": "nmc_officer",
                "detail": f"Approved civic lane {proposal.lane_name} -> live routing enabled",
                "timestamp": now_utc.isoformat(),
            }
        )

    refreshed = await _fetch_proposal_row(session, pid)
    assert refreshed is not None
    return ProposalReviewResponse(
        proposal=_proposal_to_out(
            refreshed[0], refreshed.geom_json, refreshed.entry_lat, refreshed.entry_lng
        ),
        promoted_lane_id=promoted_lane_id,
    )
