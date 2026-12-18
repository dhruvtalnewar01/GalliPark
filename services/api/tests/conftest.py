"""Session-scoped cleanup fixture for asyncpg connection pool."""

from __future__ import annotations

import pytest_asyncio

from app.db import dispose_engine


@pytest_asyncio.fixture(scope="session", autouse=True)
async def _cleanup_db_pool():
    yield
    await dispose_engine()
