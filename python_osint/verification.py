from __future__ import annotations

import uuid
from typing import Any, Dict, List


SIGNAL_WEIGHTS = {
    "avatar_embedding_match": 5,
    "avatar_phash_match": 3,
    "bio_overlap": 3,
    "cross_links": 3,
    "mutual_connections": 2,
    "temporal_consistency": 2,
    "style_consistency": 1,
}


def verify_candidate_signals(
    seed: Dict[str, Any],
    candidate: Dict[str, Any],
    confidence_threshold: int = 3,
) -> Dict[str, Any]:
    """Evaluate weighted verification signals between a seed and a candidate account."""
    signals_matched: List[str] = []
    score = 0

    if seed.get("embedding_match") or candidate.get("embedding_match"):
        signals_matched.append("avatar_embedding_match")
        score += SIGNAL_WEIGHTS["avatar_embedding_match"]
    elif seed.get("avatar_hash") and candidate.get("avatar_hash") and seed["avatar_hash"] == candidate["avatar_hash"]:
        signals_matched.append("avatar_phash_match")
        score += SIGNAL_WEIGHTS["avatar_phash_match"]

    seed_bio = (seed.get("bio") or "").lower()
    cand_bio = (candidate.get("bio") or candidate.get("description") or "").lower()
    strip_chars = ".,;:!?()[]{}\"'`~@#%^&*-_+=|/<>\\"
    seed_tokens = {w.strip(strip_chars) for w in seed_bio.split()}
    seed_tokens = {w for w in seed_tokens if len(w) > 4}
    cand_tokens = {w.strip(strip_chars) for w in cand_bio.split()}
    overlaps = seed_tokens & cand_tokens
    if len(overlaps) >= 2:
        signals_matched.append("bio_overlap")
        score += SIGNAL_WEIGHTS["bio_overlap"]

    seed_links = set(seed.get("links") or [])
    cand_url = candidate.get("source_url") or ""
    if cand_url and cand_url in seed_links:
        signals_matched.append("cross_links")
        score += SIGNAL_WEIGHTS["cross_links"]

    if candidate.get("mutual_connections"):
        signals_matched.append("mutual_connections")
        score += SIGNAL_WEIGHTS["mutual_connections"]

    if candidate.get("account_age_consistent") or candidate.get("temporal_consistency"):
        signals_matched.append("temporal_consistency")
        score += SIGNAL_WEIGHTS["temporal_consistency"]

    if candidate.get("style_consistency"):
        signals_matched.append("style_consistency")
        score += SIGNAL_WEIGHTS["style_consistency"]

    if score >= confidence_threshold:
        status = "confirmed"
        confidence = "high"
    elif score >= 2:
        status = "pending"
        confidence = "medium"
    else:
        status = "discarded"
        confidence = "low"

    return {
        "signals_matched": signals_matched,
        "signal_count": len(signals_matched),
        "score": score,
        "status": status,
        "confidence": confidence,
    }


def cluster_candidates(
    seed_type: str,
    seed: Dict[str, Any],
    candidates: List[Dict[str, Any]],
    confidence_threshold: int = 3,
) -> Dict[str, Any]:
    accounts = []
    highest = "low"
    rank = {"low": 0, "medium": 1, "high": 2}

    for cand in candidates:
        ver = verify_candidate_signals(seed, cand, confidence_threshold=confidence_threshold)
        if rank[ver["confidence"]] > rank[highest]:
            highest = ver["confidence"]
        accounts.append(
            {
                "platform": cand.get("platform"),
                "username": cand.get("username"),
                "url": cand.get("source_url"),
                "signals_matched": ver["signals_matched"],
                "score": ver["score"],
                "status": ver["status"],
                "confidence": ver["confidence"],
            }
        )

    return {
        "cluster_id": str(uuid.uuid4()),
        "confidence": highest,
        "seed_used": seed_type,
        "accounts": accounts,
    }
