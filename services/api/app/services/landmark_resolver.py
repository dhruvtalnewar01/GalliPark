"""Deterministic Nagpur Phonetic & Alias Landmark Resolver (Marathi/Hindi/Hinglish/English)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import lru_cache
from typing import Literal

from app.config import SEED_DATA_FILE

CorridorSlug = Literal["sitabuldi", "dharampeth", "sadar", "other"]


@dataclass(frozen=True)
class AliasEntry:
    canonical_name: str
    alias_text: str
    corridor: CorridorSlug
    lat: float
    lng: float


@dataclass(frozen=True)
class ResolvedLandmark:
    matched: bool
    canonical_name: str
    alias_matched: str
    corridor: CorridorSlug | None
    lat: float | None
    lng: float | None
    confidence: float


DEVANAGARI_TOKEN_MAP: dict[str, str] = {
    "सीताबर्डी": "sitabuldi",
    "सिताबर्डी": "sitabuldi",
    "बर्डी": "buldi",
    "व्हेरायटी": "variety",
    "व्हरायटी": "variety",
    "व्हेराइटी": "variety",
    "चौक": "chowk",
    "धरमपेठ": "dharampeth",
    "धर्मपेठ": "dharampeth",
    "सदर": "sadar",
    "मोदी": "modi",
    "लेन": "lane",
    "माउंट": "mount",
    "रोड": "road",
    "रेसिडेन्सी": "residency",
    "कॅनाल": "canal",
    "गोकुळपेठ": "gokulpeth",
    "सुदामा": "sudama",
    "हल्दीराम": "haldirams",
    "राजा": "raja",
    "ऑप्टिकल्स": "opticals",
    "बाटा": "bata",
    "मंगळवारी": "mangalwari",
    "दिन्शॉ": "dinshaws",
    "अशोका": "ashoka",
    "क्रॉसवर्ड": "crossword",
    "लिबर्टी": "liberty",
    "मुंजे": "munje",
    "नेताजी": "netaji",
    "गांधी": "gandhi",
    "खादी": "khadi",
    "जवळ": "",
    "पाशी": "",
    "जवळचा": "",
    "कुठे": "",
    "आहे": "",
    "पार्किंग": "",
    "गाडी": "",
    "बाईक": "",
    "पास": "",
    "कहाँ": "",
    "है": "",
}

STOP_WORDS: set[str] = {
    "near",
    "beside",
    "around",
    "opposite",
    "opp",
    "in",
    "at",
    "on",
    "to",
    "for",
    "the",
    "a",
    "an",
    "is",
    "where",
    "find",
    "show",
    "parking",
    "spot",
    "space",
    "place",
    "available",
    "legal",
    "safe",
    "two",
    "wheeler",
    "twowheeler",
    "2w",
    "four",
    "4w",
    "bike",
    "scooter",
    "activa",
    "car",
    "gadi",
    "gaadi",
    "jawal",
    "javal",
    "javalcha",
    "pasun",
    "pashi",
    "madhe",
    "me",
    "mein",
    "ke",
    "ka",
    "ki",
    "ko",
    "paas",
    "pas",
    "kaha",
    "kahan",
    "kuthe",
    "kutha",
    "aahe",
    "ahe",
    "hai",
    "havi",
    "pahije",
    "chahiye",
    "please",
    "plz",
    "nagpur",
    "sathi",
    "chya",
    "chi",
    "cha",
    "che",
    "kade",
}

COLLOQUIAL_EXPANSIONS: dict[str, str] = {
    "whc": "whc road",
    "burdi": "buldi",
    "bardi": "buldi",
    "seetabuldi": "sitabuldi",
    "sitabardi": "sitabuldi",
    "sitabuldy": "sitabuldi",
    "verity": "variety",
    "varity": "variety",
    "varaiti": "variety",
    "weraity": "variety",
    "veraity": "variety",
    "chawk": "chowk",
    "chauk": "chowk",
    "sq": "square",
    "rd": "road",
    "dharmapeth": "dharampeth",
    "dharmpeth": "dharampeth",
    "dharampet": "dharampeth",
    "haldiram": "haldirams",
    "dinshaw": "dinshaws",
    "bazar": "bazaar",
    "opticals": "opticals",
    "optical": "opticals",
    "bookshop": "book shop",
    "ganga": "ganga care",
    "modi1": "modi lane 1",
    "modi2": "modi lane 2",
    "modi3": "modi lane 3",
}


def _replace_devanagari(text: str) -> str:
    out = text
    for dev, lat in DEVANAGARI_TOKEN_MAP.items():
        if dev in out:
            out = out.replace(dev, f" {lat} ")
    return out


def normalize_landmark_text(raw: str) -> str:
    """Normalize multilingual Hinglish/Marathi/English landmark string."""
    text = _replace_devanagari(raw).lower()
    text = re.sub(r"modi\s*(?:no\.?|number|lane)?\s*[-#]?\s*([123])\b", r"modi lane \1", text)
    text = re.sub(r"[^a-z0-9\s]", " ", text)
    tokens: list[str] = []
    for tok in text.split():
        mapped = COLLOQUIAL_EXPANSIONS.get(tok, tok)
        for sub in mapped.split():
            if sub and sub not in STOP_WORDS:
                tokens.append(sub)
    return " ".join(tokens)


def phonetic_skeleton(text: str) -> str:
    """Compute Nagpur-aware phonetic consonant skeleton for fuzzy matching."""
    s = text.lower()
    for src, dst in (
        ("ph", "f"),
        ("bh", "b"),
        ("dh", "d"),
        ("th", "t"),
        ("kh", "k"),
        ("gh", "g"),
        ("sh", "s"),
        ("ch", "c"),
        ("w", "v"),
        ("q", "k"),
        ("z", "s"),
        ("aa", "a"),
        ("ee", "i"),
        ("oo", "u"),
    ):
        s = s.replace(src, dst)
    s = re.sub(r"([a-z0-9])\1+", r"\1", s)
    return re.sub(r"\s+", " ", s).strip()


@lru_cache(maxsize=1)
def load_default_aliases() -> tuple[AliasEntry, ...]:
    """Load the 38 landmark aliases from nagpur_corridors_seed.json."""
    raw = json.loads(SEED_DATA_FILE.read_text(encoding="utf-8"))
    return tuple(
        AliasEntry(
            canonical_name=item["canonical_name"],
            alias_text=item["alias_text"],
            corridor=item["corridor"],
            lat=float(item["lat"]),
            lng=float(item["lng"]),
        )
        for item in raw.get("landmark_aliases", [])
    )


def _score_alias(norm_query: str, alias: AliasEntry) -> float:
    norm_alias = normalize_landmark_text(alias.alias_text) or alias.alias_text.lower()
    if not norm_query:
        return 0.0
    if norm_query == norm_alias:
        return 1.0

    # Exact alias phrase contained inside cleaned query (favor longer exact phrase matches)
    if re.search(rf"\b{re.escape(norm_alias)}\b", norm_query):
        length_bonus = min(0.08, len(norm_alias) * 0.004)
        return 0.91 + length_bonus

    # Check token-level overlap (e.g. "variety chowk sitabuldi" vs "variety chowk")
    q_tokens = norm_query.split()
    a_tokens = norm_alias.split()
    q_set = set(q_tokens)
    a_set = set(a_tokens)
    overlap = len(q_set & a_set)
    if overlap > 0 and overlap == len(a_set):
        return 0.89 + min(0.06, len(a_set) * 0.02)

    # Phonetic fuzzy similarity against whole query & sliding window of query tokens
    q_skel = phonetic_skeleton(norm_query)
    a_skel = phonetic_skeleton(norm_alias)
    best = max(
        SequenceMatcher(None, norm_query, norm_alias).ratio(),
        SequenceMatcher(None, q_skel, a_skel).ratio(),
    )

    win_len = len(a_tokens)
    if len(q_tokens) > win_len:
        for i in range(len(q_tokens) - win_len + 1):
            sub = " ".join(q_tokens[i : i + win_len])
            sub_skel = phonetic_skeleton(sub)
            best = max(
                best,
                SequenceMatcher(None, sub, norm_alias).ratio(),
                SequenceMatcher(None, sub_skel, a_skel).ratio(),
            )
    elif len(q_tokens) < win_len:
        # Handle single-word query like "residency" -> "residency road" or "mount" -> "mount road"
        for tok in a_tokens:
            best = max(
                best,
                SequenceMatcher(None, norm_query, tok).ratio() * 0.94,
                SequenceMatcher(None, q_skel, phonetic_skeleton(tok)).ratio() * 0.94,
            )

    if overlap > 0:
        token_jaccard = overlap / max(1, len(q_set | a_set))
        best = max(best, 0.55 + 0.35 * token_jaccard)

    return float(best)


def resolve_landmark(
    query: str,
    aliases: list[AliasEntry] | tuple[AliasEntry, ...] | None = None,
    driver_lat: float | None = None,
    driver_lng: float | None = None,
) -> ResolvedLandmark:
    """Resolve colloquial Marathi/Hindi/Hinglish/English landmark query deterministically."""
    entries = aliases if aliases is not None else load_default_aliases()
    norm_query = normalize_landmark_text(query)

    # Special corridor-disambiguated Haldiram's handling (Sitabuldi vs Dharampeth)
    if "haldiram" in norm_query and "dharampeth" not in norm_query:
        if any(tok in norm_query for tok in ("sitabuldi", "buldi", "modi", "variety")):
            norm_query = norm_query.replace("haldirams", "modi lane 1")

    if not norm_query and driver_lat is not None and driver_lng is not None:
        nearest = min(
            entries,
            key=lambda a: (a.lat - driver_lat) ** 2 + (a.lng - driver_lng) ** 2,
        )
        return ResolvedLandmark(
            matched=True,
            canonical_name=nearest.canonical_name,
            alias_matched=nearest.alias_text,
            corridor=nearest.corridor,
            lat=nearest.lat,
            lng=nearest.lng,
            confidence=0.75,
        )

    best_entry: AliasEntry | None = None
    best_score = 0.0
    for entry in entries:
        score = _score_alias(norm_query, entry)
        if score > best_score:
            best_score = score
            best_entry = entry

    if best_entry is not None and best_score >= 0.64:
        return ResolvedLandmark(
            matched=True,
            canonical_name=best_entry.canonical_name,
            alias_matched=best_entry.alias_text,
            corridor=best_entry.corridor,
            lat=best_entry.lat,
            lng=best_entry.lng,
            confidence=round(min(1.0, best_score), 3),
        )

    return ResolvedLandmark(
        matched=False,
        canonical_name="",
        alias_matched="",
        corridor=None,
        lat=driver_lat,
        lng=driver_lng,
        confidence=round(best_score, 3),
    )
