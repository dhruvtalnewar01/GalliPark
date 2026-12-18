"""Application configuration and IST calendar parity helpers."""

from __future__ import annotations

import os
import sys
from datetime import date, datetime
from functools import lru_cache
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic_settings import BaseSettings, SettingsConfigDict

API_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = API_ROOT / ".env"


def _resolve_seed_data_file() -> Path:
    """Locate nagpur_corridors_seed.json across editable and non-editable layouts."""
    candidates = (
        API_ROOT / "data" / "nagpur_corridors_seed.json",
        Path.cwd() / "data" / "nagpur_corridors_seed.json",
        Path.cwd() / "services" / "api" / "data" / "nagpur_corridors_seed.json",
        Path(sys.prefix) / "data" / "nagpur_corridors_seed.json",
    )
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return candidates[0]


SEED_DATA_FILE = _resolve_seed_data_file()
IST_TZ = ZoneInfo("Asia/Kolkata")

ParityRule = Literal["P1_ODD", "P2_EVEN"]


class Settings(BaseSettings):
    """Typed environment settings loaded from services/api/.env."""

    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    DATABASE_URL: str = ""
    SUPABASE_URL: str = ""
    SUPABASE_SECRET_KEY: str = ""
    UPSTASH_REDIS_REST_URL: str = ""
    UPSTASH_REDIS_REST_TOKEN: str = ""
    OPENAI_API_KEY: str = ""
    OPENAI_FALLBACK_MODEL: str = "gpt-6-luna"
    VOICE_PRIVATE_KEY: str = ""
    VOICE_ASSISTANT_ID: str = ""
    VOICE_WEBHOOK_SECRET: str = ""
    STEWARD_HMAC_SECRET: str = ""
    CORS_ORIGINS: str = "http://localhost:3000"

    NMC_AUTH_EMAIL: str = "nmc.sitabuldi@nagpur.gov.in"
    NMC_AUTH_BADGE_ID: str = "NMC-TRF-2026"
    NMC_AUTH_PASSWORD: str = "Nagpur@2026"
    NMC_AUTH_OFFICER_NAME: str = "R. Deshmukh"
    NMC_AUTH_JURISDICTION: str = "Nagpur Municipal Corporation · Traffic & Kerb Cell"

    HOLD_TTL_SEC: int = 600
    DEFAULT_PARK_DURATION_MINS: int = 45
    DECAY_TAU_SEC: float = 1200.0
    STEWARD_RATE_LIMIT_SEC: int = 30

    @property
    def cors_origins_list(self) -> list[str]:
        origins = [item.strip() for item in self.CORS_ORIGINS.split(",") if item.strip()]
        for env_key in ("VERCEL_URL", "VERCEL_PROJECT_PRODUCTION_URL"):
            host = os.getenv(env_key, "").strip().removeprefix("https://").removeprefix("http://")
            if host:
                origin = f"https://{host}"
                if origin not in origins:
                    origins.append(origin)
        return origins or ["http://localhost:3000"]

    @property
    def async_database_url(self) -> str:
        url = self.DATABASE_URL.strip()
        if url.startswith("postgresql://"):
            return url.replace("postgresql://", "postgresql+asyncpg://", 1)
        if url.startswith("postgres://"):
            return url.replace("postgres://", "postgresql+asyncpg://", 1)
        return url


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()


def get_ist_now() -> datetime:
    """Return current timezone-aware datetime in IST (Asia/Kolkata)."""
    return datetime.now(tz=IST_TZ)


def parity_for_date(target_date: date | datetime) -> ParityRule:
    """Compute Nagpur NMC P1/P2 odd-even kerb parity for a given IST date."""
    return "P1_ODD" if target_date.day % 2 == 1 else "P2_EVEN"


def get_ist_date_and_parity(now_ist: datetime | None = None) -> tuple[str, ParityRule]:
    """Return (YYYY-MM-DD, P1_ODD|P2_EVEN) in Asia/Kolkata."""
    dt = now_ist.astimezone(IST_TZ) if now_ist is not None else get_ist_now()
    return dt.strftime("%Y-%m-%d"), parity_for_date(dt)
