"""Driver challan / towing dispute reporting and NMC dispute queue endpoints."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import LaneEvent, ParkingDispute, ParkingLane
from app.routers.ws import ws_manager
from app.schemas import DisputeCreateRequest, DisputeOut, DisputesListResponse

router = APIRouter(prefix="/api/v1/disputes", tags=["disputes"])


@router.get("", response_model=DisputesListResponse)
async def list_disputes(
    limit: int = Query(default=50, ge=1, le=200),
    session: AsyncSession = Depends(get_db),
) -> DisputesListResponse:
    """Return recent driver challan/towing disputes for NMC operations review."""
    stmt = (
        select(ParkingDispute, ParkingLane.name, ParkingLane.corridor)
        .join(ParkingLane, ParkingLane.lane_id == ParkingDispute.lane_id)
        .order_by(ParkingDispute.created_at.desc())
        .limit(limit)
    )
    rows = (await session.execute(stmt)).all()
    return DisputesListResponse(
        disputes=[
            DisputeOut(
                dispute_id=str(d.dispute_id),
                lane_id=d.lane_id,
                lane_name=lane_name,
                corridor=corridor,
                session_id=d.session_id,
                vehicle_type=d.vehicle_type,  # type: ignore[arg-type]
                note=d.note,
                created_at=d.created_at.isoformat(),
            )
            for d, lane_name, corridor in rows
        ]
    )


@router.post("", response_model=DisputeOut, status_code=201)
async def create_dispute(
    body: DisputeCreateRequest,
    session: AsyncSession = Depends(get_db),
) -> DisputeOut:
    """Log a challan/towing dispute from a driver's Tow-Safe Parking Pass."""
    lane = await session.get(ParkingLane, body.lane_id)
    if lane is None:
        raise HTTPException(status_code=404, detail=f"Unknown lane_id '{body.lane_id}'.")

    now_utc = datetime.now(timezone.utc)
    dispute = ParkingDispute(
        lane_id=body.lane_id,
        session_id=body.session_id.strip(),
        vehicle_type=body.vehicle_type,
        note=body.note.strip(),
    )
    session.add(dispute)
    session.add(
        LaneEvent(
            lane_id=body.lane_id,
            event_type="DISPUTE_FILED",
            delta=0,
            source_id=body.session_id.strip(),
            event_metadata={
                "vehicle_type": body.vehicle_type,
                "note": body.note.strip(),
            },
        )
    )
    await session.commit()
    await session.refresh(dispute)

    await ws_manager.broadcast_corridor(
        {
            "type": "DISPUTE_FILED",
            "lane_id": body.lane_id,
            "corridor": lane.corridor,
            "source": body.session_id.strip(),
            "detail": f"Challan/Towing dispute filed on {lane.name} ({body.vehicle_type})",
            "timestamp": now_utc.isoformat(),
        }
    )

    return DisputeOut(
        dispute_id=str(dispute.dispute_id),
        lane_id=dispute.lane_id,
        lane_name=lane.name,
        corridor=lane.corridor,
        session_id=dispute.session_id,
        vehicle_type=dispute.vehicle_type,  # type: ignore[arg-type]
        note=dispute.note,
        created_at=dispute.created_at.isoformat(),
    )
