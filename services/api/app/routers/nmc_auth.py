"""Dedicated NMC Municipal Authority HMAC session authentication router."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Header, HTTPException

from app.config import Settings, get_settings
from app.schemas import NmcAuthSessionResponse, NmcLoginRequest

router = APIRouter(prefix="/api/v1/nmc/auth", tags=["nmc-auth"])

NMC_TOKEN_TTL_SEC = 86400


def _signing_key(settings: Settings) -> bytes:
    secret = settings.STEWARD_HMAC_SECRET.strip()
    if secret:
        return secret.encode("utf-8")
    return hashlib.sha256(
        f"{settings.NMC_AUTH_EMAIL}:{settings.NMC_AUTH_BADGE_ID}:nmc-auth".encode("utf-8")
    ).digest()


def _issue_token(payload: dict[str, Any], key: bytes) -> str:
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")
    sig = hmac.new(key, b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def _verify_token(token: str, key: bytes) -> dict[str, Any]:
    if "." not in token:
        raise HTTPException(status_code=401, detail="Malformed NMC session token.")
    b64, sig = token.split(".", 1)
    expected_sig = hmac.new(key, b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        raise HTTPException(status_code=401, detail="Invalid NMC session signature.")

    padded = b64 + "=" * (-len(b64) % 4)
    try:
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=401, detail="Corrupt NMC session payload.") from exc

    exp = int(payload.get("exp", 0))
    if exp <= int(time.time()):
        raise HTTPException(status_code=401, detail="NMC session token expired.")
    return payload


@router.post("/login", response_model=NmcAuthSessionResponse)
async def nmc_login(body: NmcLoginRequest) -> NmcAuthSessionResponse:
    """Authenticate an NMC traffic officer via email or badge ID and passcode."""
    settings = get_settings()
    ident = body.identifier.strip().lower()
    valid_identifiers = {
        settings.NMC_AUTH_EMAIL.strip().lower(),
        settings.NMC_AUTH_BADGE_ID.strip().lower(),
    }
    ident_ok = ident in valid_identifiers
    pass_ok = hmac.compare_digest(body.password, settings.NMC_AUTH_PASSWORD)
    if not (ident_ok and pass_ok):
        raise HTTPException(
            status_code=401,
            detail="Invalid NMC badge/email or officer passcode.",
        )

    exp_ts = int(time.time()) + NMC_TOKEN_TTL_SEC
    payload = {
        "badge_id": settings.NMC_AUTH_BADGE_ID,
        "officer_name": settings.NMC_AUTH_OFFICER_NAME,
        "jurisdiction": settings.NMC_AUTH_JURISDICTION,
        "exp": exp_ts,
    }
    token = _issue_token(payload, _signing_key(settings))
    expires_iso = datetime.fromtimestamp(exp_ts, tz=timezone.utc).isoformat()
    return NmcAuthSessionResponse(
        authenticated=True,
        token=token,
        badge_id=settings.NMC_AUTH_BADGE_ID,
        officer_name=settings.NMC_AUTH_OFFICER_NAME,
        jurisdiction=settings.NMC_AUTH_JURISDICTION,
        expires_at=expires_iso,
    )


@router.get("/session", response_model=NmcAuthSessionResponse)
async def verify_nmc_session(
    authorization: str | None = Header(default=None),
) -> NmcAuthSessionResponse:
    """Verify an active NMC officer bearer token and return officer session metadata."""
    if not authorization or not authorization.strip().lower().startswith("bearer "):
        raise HTTPException(
            status_code=401,
            detail="Missing Authorization Bearer token.",
        )
    token = authorization.strip()[7:].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Empty NMC bearer token.")

    settings = get_settings()
    payload = _verify_token(token, _signing_key(settings))
    exp_ts = int(payload["exp"])
    return NmcAuthSessionResponse(
        authenticated=True,
        token=token,
        badge_id=str(payload["badge_id"]),
        officer_name=str(payload["officer_name"]),
        jurisdiction=str(payload["jurisdiction"]),
        expires_at=datetime.fromtimestamp(exp_ts, tz=timezone.utc).isoformat(),
    )
