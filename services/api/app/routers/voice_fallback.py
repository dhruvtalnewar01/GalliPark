"""Direct OpenAI Voice Fallback endpoint (WebRTC concurrency / timeout fallback)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.redis_client import ParkingRedisClient, get_redis_client
from app.schemas import FallbackTurnResponse, VehicleType
from app.services.openai_fallback import run_fallback_voice_turn

router = APIRouter(prefix="/api/v1/voice", tags=["voice-fallback"])


@router.post("/fallback-turn", response_model=FallbackTurnResponse)
async def voice_fallback_turn(
    session_id: str = Form(default="sess_fallback"),
    language_hint: str = Form(default="auto"),
    vehicle_type: VehicleType | None = Form(default=None),
    driver_lat: float | None = Form(default=None),
    driver_lng: float | None = Form(default=None),
    transcript: str | None = Form(default=None),
    audio: UploadFile | None = File(default=None),
    session: AsyncSession = Depends(get_db),
    redis: ParkingRedisClient = Depends(get_redis_client),
) -> FallbackTurnResponse:
    """Process audio or transcript turn via OpenAI gpt-6-luna + Policy Gate + Redis Hold + TTS."""
    audio_bytes: bytes | None = None
    filename = "voice-turn.webm"
    content_type = "audio/webm"

    if audio is not None:
        audio_bytes = await audio.read()
        filename = audio.filename or filename
        content_type = audio.content_type or content_type

    if (not transcript or not transcript.strip()) and not audio_bytes:
        raise HTTPException(
            status_code=400,
            detail="Empty audio and transcript. Speak a Nagpur landmark or enter a query.",
        )

    try:
        return await run_fallback_voice_turn(
            session,
            redis,
            session_id=session_id,
            transcript=transcript,
            audio_bytes=audio_bytes,
            audio_filename=filename,
            audio_content_type=content_type,
            language_hint=language_hint,
            vehicle_type=vehicle_type,
            driver_lat=driver_lat,
            driver_lng=driver_lng,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Direct Voice upstream processing failed: {exc}",
        ) from exc
