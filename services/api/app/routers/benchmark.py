"""Deterministic Discrete-Event Simulation (DES) benchmark endpoint."""

from __future__ import annotations

from fastapi import APIRouter

from app.schemas import BenchmarkRequest, BenchmarkResponse
from app.simulation.sim_nagpur import run_benchmark_suite

router = APIRouter(prefix="/api/v1/benchmark", tags=["benchmark"])


@router.post("/run", response_model=BenchmarkResponse)
async def run_benchmark(body: BenchmarkRequest) -> BenchmarkResponse:
    """Execute leak-proof multi-seed DES comparing Status Quo, Static Map, and GaliPark."""
    report = run_benchmark_suite(
        corridor=body.corridor,
        seed_start=body.seed_start,
        seed_count=body.seed_count,
        arrivals=body.arrivals,
    )
    return BenchmarkResponse.model_validate(report)
