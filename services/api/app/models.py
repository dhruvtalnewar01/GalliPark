"""SQLAlchemy + GeoAlchemy2 ORM models matching docs/PRD.md & docs/PRD_V2.md."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from geoalchemy2 import Geometry
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    """Declarative base for GaliPark PostGIS tables."""


class ParkingLane(Base):
    """Side-lane kerb segment in Sitabuldi, Dharampeth, Sadar, or civic-contributed zones."""

    __tablename__ = "parking_lanes"
    __table_args__ = (
        CheckConstraint(
            "corridor IN ('sitabuldi', 'dharampeth', 'sadar', 'other')",
            name="ck_parking_lanes_corridor",
        ),
        CheckConstraint("road_width_m > 0", name="ck_parking_lanes_width"),
        CheckConstraint("total_capacity >= 0", name="ck_parking_lanes_capacity"),
        CheckConstraint(
            "residential_cap_ratio > 0 AND residential_cap_ratio <= 1.0",
            name="ck_parking_lanes_cap_ratio",
        ),
        CheckConstraint(
            "parity_mode IN ('BOTH', 'P1_ODD_ONLY', 'P2_EVEN_ONLY')",
            name="ck_parking_lanes_parity",
        ),
        CheckConstraint(
            "verification_status IN ('nmc_notified', 'field_audited', 'unverified', 'exclusion')",
            name="ck_parking_lanes_verification",
        ),
        Index("idx_lanes_geom", "geom", postgresql_using="gist"),
        Index("idx_lanes_corridor", "corridor", "verification_status"),
    )

    lane_id: Mapped[str] = mapped_column(Text, primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    corridor: Mapped[str] = mapped_column(Text, nullable=False)
    landmark_anchor: Mapped[str] = mapped_column(Text, nullable=False)
    geom: Mapped[Any] = mapped_column(
        Geometry(geometry_type="LINESTRING", srid=4326, spatial_index=False),
        nullable=False,
    )
    entry_point: Mapped[Any] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326, spatial_index=False),
        nullable=False,
    )
    road_width_m: Mapped[float] = mapped_column(Numeric(4, 2), nullable=False)
    allowed_2w: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    allowed_4w: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    total_capacity: Mapped[int] = mapped_column(Integer, nullable=False)
    residential_cap_ratio: Mapped[float] = mapped_column(
        Numeric(3, 2), nullable=False, default=0.85
    )
    parity_mode: Mapped[str] = mapped_column(Text, nullable=False)
    verification_status: Mapped[str] = mapped_column(Text, nullable=False)
    rule_citation: Mapped[str] = mapped_column(Text, nullable=False)
    is_blocked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    prior_peak_occupancy: Mapped[float] = mapped_column(
        Numeric(3, 2), nullable=False, default=0.55
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )


class LandmarkAlias(Base):
    """Nagpur colloquial landmark alias anchored to a PostGIS coordinate."""

    __tablename__ = "landmark_aliases"

    alias_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    canonical_name: Mapped[str] = mapped_column(Text, nullable=False)
    alias_text: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    corridor: Mapped[str] = mapped_column(Text, nullable=False)
    location: Mapped[Any] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326, spatial_index=False),
        nullable=False,
    )


class Steward(Base):
    """Verified shopkeeper or lane watchman contributing occupancy pulses."""

    __tablename__ = "stewards"
    __table_args__ = (
        CheckConstraint(
            "trust_score BETWEEN 0.10 AND 1.00",
            name="ck_stewards_trust_score",
        ),
    )

    steward_id: Mapped[str] = mapped_column(Text, primary_key=True)
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    assigned_lane_id: Mapped[str] = mapped_column(
        Text, ForeignKey("parking_lanes.lane_id"), nullable=False
    )
    trust_score: Mapped[float] = mapped_column(
        Numeric(3, 2), nullable=False, default=0.80
    )
    api_token_hash: Mapped[str] = mapped_column(Text, nullable=False)


class LaneEvent(Base):
    """Deterministic audit stream of soft-holds, check-ins, releases, pulses, and civic actions."""

    __tablename__ = "lane_events"
    __table_args__ = (
        CheckConstraint(
            "event_type IN ('SOFT_HOLD', 'CHECK_IN', 'RELEASE', 'STEWARD_PULSE', 'BLOCK_TOGGLE', 'CROWD_SIGNAL', 'PROPOSAL_APPROVED', 'DISPUTE_FILED')",
            name="ck_lane_events_type",
        ),
        Index("idx_events_lane_time", "lane_id", text("created_at DESC")),
    )

    event_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    lane_id: Mapped[str] = mapped_column(
        Text, ForeignKey("parking_lanes.lane_id"), nullable=False
    )
    event_type: Mapped[str] = mapped_column(Text, nullable=False)
    delta: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    event_metadata: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class CommunityProposal(Base):
    """Citizen-crowdsourced side-lane parking proposal subject to peer + NMC verification."""

    __tablename__ = "community_proposals"
    __table_args__ = (
        CheckConstraint(
            "corridor IN ('sitabuldi', 'dharampeth', 'sadar', 'other')",
            name="ck_proposals_corridor",
        ),
        CheckConstraint("road_width_m > 0", name="ck_proposals_width"),
        CheckConstraint(
            "estimated_capacity BETWEEN 2 AND 60",
            name="ck_proposals_capacity",
        ),
        CheckConstraint(
            "signage_type IN ('P1_P2_BOARD', 'MARKED_PARKING', 'UNMARKED_SAFE_KERB')",
            name="ck_proposals_signage",
        ),
        CheckConstraint(
            "status IN ('COMMUNITY_PENDING', 'APPROVED', 'REJECTED')",
            name="ck_proposals_status",
        ),
        Index("idx_proposals_status", "status", text("created_at DESC")),
    )

    proposal_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    corridor: Mapped[str] = mapped_column(Text, nullable=False)
    lane_name: Mapped[str] = mapped_column(Text, nullable=False)
    landmark_anchor: Mapped[str] = mapped_column(Text, nullable=False)
    entry_point: Mapped[Any] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326, spatial_index=False),
        nullable=False,
    )
    geom: Mapped[Any] = mapped_column(
        Geometry(geometry_type="LINESTRING", srid=4326, spatial_index=False),
        nullable=False,
    )
    road_width_m: Mapped[float] = mapped_column(Numeric(4, 2), nullable=False)
    allowed_2w: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    allowed_4w: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    estimated_capacity: Mapped[int] = mapped_column(Integer, nullable=False)
    signage_type: Mapped[str] = mapped_column(Text, nullable=False)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    contributor_name: Mapped[str] = mapped_column(
        Text, nullable=False, default="Nagpur Citizen"
    )
    photo_data_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    upvotes: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    risk_flags: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="COMMUNITY_PENDING"
    )
    review_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class ParkingDispute(Base):
    """Challan or towing dispute filed by a driver from their Tow-Safe Parking Pass."""

    __tablename__ = "parking_disputes"
    __table_args__ = (
        CheckConstraint(
            "vehicle_type IN ('2W', '4W')",
            name="ck_disputes_vehicle",
        ),
        Index("idx_disputes_created", text("created_at DESC")),
    )

    dispute_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    lane_id: Mapped[str] = mapped_column(
        Text, ForeignKey("parking_lanes.lane_id"), nullable=False
    )
    session_id: Mapped[str] = mapped_column(Text, nullable=False)
    vehicle_type: Mapped[str] = mapped_column(Text, nullable=False)
    note: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
