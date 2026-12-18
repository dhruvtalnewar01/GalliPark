"""Direct OpenAI Voice Fallback adapter (Whisper STT + gpt-6-luna/gpt-4.1 tool call + TTS)."""

from __future__ import annotations

import base64
import json
import re
from typing import Any, Literal

from openai import AsyncOpenAI
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.redis_client import ParkingRedisClient
from app.schemas import FallbackTurnResponse, FindParkingRequest, VehicleType
from app.services.parking_orchestrator import execute_find_parking

FIND_PARKING_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "find_parking",
        "description": (
            "Finds the nearest NMC policy-verified legal side-lane parking spot in Nagpur "
            "(Sitabuldi, Dharampeth, or Sadar) and places an atomic 10-minute soft-hold."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "landmark_query": {
                    "type": "string",
                    "description": "Nagpur landmark, shop, square, or road requested by the driver.",
                },
                "vehicle_type": {
                    "type": "string",
                    "enum": ["2W", "4W"],
                    "description": "2W for scooter/motorcycle/Activa, 4W for car/SUV.",
                },
                "duration_mins": {
                    "type": "integer",
                    "default": 45,
                    "description": "Estimated parking duration in minutes.",
                },
                "language": {
                    "type": "string",
                    "enum": ["mr", "hi", "en"],
                    "description": "Language of the driver query: mr (Marathi), hi (Hindi), or en (English).",
                },
            },
            "required": ["landmark_query", "vehicle_type", "language"],
        },
    },
}

SYSTEM_INSTRUCTION = (
    "You are GaliPark, Nagpur's hands-free parking voice router for Sitabuldi, Dharampeth, and Sadar. "
    "Always invoke the find_parking function tool with the landmark_query, vehicle_type (2W or 4W), "
    "duration_mins, and detected language (mr for Marathi/Varhadi, hi for Hindi/Hinglish, en for English). "
    "Never invent street names or parking rules."
)


def parse_intent_deterministic(
    text: str,
    *,
    default_vehicle_type: VehicleType | None = None,
    language_hint: str = "auto",
) -> dict[str, Any]:
    """Deterministic multilingual fallback parser if OpenAI model call is unavailable."""
    lower = text.lower()
    lang: Literal["mr", "hi", "en"] = "en"
    if language_hint in ("mr", "hi", "en"):
        lang = language_hint  # type: ignore[assignment]
    elif re.search(r"[\u0900-\u097f]", text):
        if any(w in text for w in ("आहे", "कुठे", "जवळ", "साठी", "पाहिजे")):
            lang = "mr"
        else:
            lang = "hi"
    elif any(w in lower for w in ("aahe", "kuthe", "jawal", "javal", "sathi", "havi", "madhe", "pasun")):
        lang = "mr"
    elif any(w in lower for w in ("kaha", "kahan", "paas", "mein", "chahiye", "hai", "gadi")):
        lang = "hi"

    veh: VehicleType = default_vehicle_type or "2W"
    if re.search(r"\b(4w|four[\s-]?wheeler|car|suv|sedan|hatchback|innova|swift)\b", lower):
        veh = "4W"
    elif re.search(r"\b(2w|two[\s-]?wheeler|bike|scooter|scooty|activa|motorcycle|jupiter)\b", lower):
        veh = "2W"

    return {
        "landmark_query": text.strip(),
        "vehicle_type": veh,
        "duration_mins": 45,
        "language": lang,
    }


async def _transcribe_audio(
    client: AsyncOpenAI,
    audio_bytes: bytes,
    filename: str,
    content_type: str,
    language_hint: str,
) -> str:
    """Transcribe driver speech audio using OpenAI transcription models."""
    prompt_hints = (
        "Sitabuldi, Buldi, Variety Square, Variety Chowk, Dharampeth, WHC Road, "
        "West High Court, Sadar, Residency Road, Mount Road, Modi Lane 2, Raja Opticals, "
        "two-wheeler, four-wheeler, parking"
    )
    kwargs: dict[str, Any] = {
        "file": (filename or "voice-turn.webm", audio_bytes, content_type or "audio/webm"),
        "prompt": prompt_hints,
    }
    if language_hint in ("mr", "hi", "en"):
        kwargs["language"] = language_hint

    last_err: Exception | None = None
    for stt_model in ("gpt-4o-mini-transcribe", "whisper-1"):
        try:
            res = await client.audio.transcriptions.create(model=stt_model, **kwargs)
            text = getattr(res, "text", "") or ""
            if text.strip():
                return text.strip()
        except Exception as exc:
            last_err = exc
    if last_err is not None:
        raise last_err
    return ""


async def _extract_structured_intent(
    client: AsyncOpenAI,
    user_text: str,
    *,
    primary_model: str,
    default_vehicle_type: VehicleType | None,
    language_hint: str,
) -> dict[str, Any]:
    """Call OpenAI tool-calling model (gpt-6-luna -> gpt-4.1 -> gpt-4o-mini) with safe fallback."""
    candidates: list[str] = []
    for m in (primary_model, "gpt-4.1", "gpt-4o-mini"):
        if m and m not in candidates:
            candidates.append(m)

    context_note = ""
    if default_vehicle_type:
        context_note += f" UI vehicle_type={default_vehicle_type}."
    if language_hint in ("mr", "hi", "en"):
        context_note += f" Language hint={language_hint}."

    messages = [
        {"role": "system", "content": SYSTEM_INSTRUCTION + context_note},
        {"role": "user", "content": user_text},
    ]

    for model in candidates:
        try:
            params: dict[str, Any] = {
                "model": model,
                "messages": messages,
                "tools": [FIND_PARKING_TOOL],
                "tool_choice": "auto",
            }
            if model.startswith(("gpt-6", "gpt-5", "o1", "o3", "o4")):
                params["max_completion_tokens"] = 140
                params["reasoning_effort"] = "none"
            else:
                params["max_tokens"] = 140
                params["temperature"] = 0.1

            resp = await client.chat.completions.create(**params)
            msg = resp.choices[0].message
            if msg.tool_calls:
                raw_args = msg.tool_calls[0].function.arguments
                parsed = json.loads(raw_args)
                return {
                    "landmark_query": str(parsed.get("landmark_query") or user_text).strip(),
                    "vehicle_type": (
                        parsed.get("vehicle_type")
                        if parsed.get("vehicle_type") in ("2W", "4W")
                        else (default_vehicle_type or "2W")
                    ),
                    "duration_mins": int(parsed.get("duration_mins") or 45),
                    "language": (
                        parsed.get("language")
                        if parsed.get("language") in ("mr", "hi", "en")
                        else parse_intent_deterministic(
                            user_text,
                            default_vehicle_type=default_vehicle_type,
                            language_hint=language_hint,
                        )["language"]
                    ),
                }
        except Exception:
            continue

    return parse_intent_deterministic(
        user_text,
        default_vehicle_type=default_vehicle_type,
        language_hint=language_hint,
    )


async def _synthesize_tts_base64(client: AsyncOpenAI, spoken_reply: str) -> str | None:
    """Synthesize concise MP3 audio base64 via OpenAI TTS, returning None cleanly on error."""
    if not spoken_reply.strip():
        return None
    for tts_model in ("gpt-4o-mini-tts", "tts-1"):
        try:
            speech = await client.audio.speech.create(
                model=tts_model,
                voice="alloy",
                input=spoken_reply,
                response_format="mp3",
            )
            audio_bytes = speech.content
            if audio_bytes:
                return base64.b64encode(audio_bytes).decode("ascii")
        except Exception:
            continue
    return None


async def run_fallback_voice_turn(
    session: AsyncSession,
    redis: ParkingRedisClient,
    *,
    session_id: str,
    transcript: str | None = None,
    audio_bytes: bytes | None = None,
    audio_filename: str = "voice-turn.webm",
    audio_content_type: str = "audio/webm",
    language_hint: str = "auto",
    vehicle_type: VehicleType | None = None,
    driver_lat: float | None = None,
    driver_lng: float | None = None,
) -> FallbackTurnResponse:
    """Execute full Direct OpenAI fallback voice turn + Policy Gate + Redis Soft-Hold + TTS."""
    settings = get_settings()
    client = (
        AsyncOpenAI(api_key=settings.OPENAI_API_KEY)
        if settings.OPENAI_API_KEY
        else None
    )

    user_text = (transcript or "").strip()
    if not user_text and audio_bytes:
        if client is None:
            raise RuntimeError("OPENAI_API_KEY is not configured for audio transcription.")
        user_text = await _transcribe_audio(
            client, audio_bytes, audio_filename, audio_content_type, language_hint
        )

    if not user_text:
        raise ValueError("Empty audio or transcript provided.")

    if client is not None:
        intent = await _extract_structured_intent(
            client,
            user_text,
            primary_model=settings.OPENAI_FALLBACK_MODEL,
            default_vehicle_type=vehicle_type,
            language_hint=language_hint,
        )
    else:
        intent = parse_intent_deterministic(
            user_text,
            default_vehicle_type=vehicle_type,
            language_hint=language_hint,
        )

    req = FindParkingRequest(
        session_id=session_id or "sess_fallback",
        landmark_query=intent["landmark_query"],
        vehicle_type=vehicle_type or intent["vehicle_type"],
        duration_mins=max(5, min(720, int(intent.get("duration_mins") or 45))),
        language=intent["language"],
        driver_lat=driver_lat,
        driver_lng=driver_lng,
    )
    assignment = await execute_find_parking(session, redis, req)

    tts_b64: str | None = None
    if client is not None and assignment.spoken_reply:
        tts_b64 = await _synthesize_tts_base64(client, assignment.spoken_reply)

    return FallbackTurnResponse(
        transcript=user_text,
        assignment=assignment,
        spoken_reply=assignment.spoken_reply,
        tts_audio_base64=tts_b64,
    )
