"""FastAPI application entrypoint for GaliPark Nagpur parking orchestrator."""

from __future__ import annotations

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import get_settings
from app.db import dispose_engine, seed_if_empty
from app.services.parking_orchestrator import (
    flush_audit_tasks,
    set_background_audit_enabled,
    warm_catalog_cache,
)
from app.routers import (
    benchmark,
    contributions,
    disputes,
    export,
    holds,
    lanes,
    nmc_auth,
    stewards,
    tools,
    voice_fallback,
    ws,
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Ensure PostGIS schema & seed data exist on startup, warm caches, and clean up on exit."""
    is_vercel = os.getenv("VERCEL") == "1"
    if not is_vercel:
        await seed_if_empty()
        await warm_catalog_cache()
        set_background_audit_enabled(True)
    try:
        yield
    finally:
        if not is_vercel:
            set_background_audit_enabled(False)
            await flush_audit_tasks()
        await dispose_engine()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="GaliPark Nagpur Side-Lane Parking Orchestrator API",
        version="0.2.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(lanes.router)
    app.include_router(tools.router)
    app.include_router(holds.router)
    app.include_router(stewards.router)
    app.include_router(voice_fallback.router)
    app.include_router(contributions.router)
    app.include_router(disputes.router)
    app.include_router(export.router)
    app.include_router(nmc_auth.router)
    app.include_router(benchmark.router)
    app.include_router(ws.router)
    return app


app = create_app()
