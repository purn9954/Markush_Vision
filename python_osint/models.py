from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse
import uuid


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def compute_match_score(
    query: str,
    title: Optional[str] = None,
    body: Optional[str] = None,
    engagement: int = 0,
    recency_score: float = 0.5,
) -> float:
    import math

    q_terms = [t for t in (query or "").lower().split() if t]
    text = f"{title or ''} {body or ''}".lower()[:5000]
    if q_terms:
        hits = sum(1 for t in q_terms if t in text)
        text_match = hits / len(q_terms)
    else:
        text_match = 0.5
    try:
        eng = int(engagement or 0)
    except (TypeError, ValueError):
        eng = 0
    eng_score = min(1.0, math.log10(max(0, eng) + 1) / 4.0)
    return round(0.5 * text_match + 0.3 * recency_score + 0.2 * eng_score, 4)


def make_normalized_record(
    *,
    investigation_id: str,
    platform: str,
    source_type: str,
    source_url: str,
    username: Optional[str] = None,
    display_name: Optional[str] = None,
    title: Optional[str] = None,
    description: Optional[str] = None,
    published_at: Optional[str] = None,
    collection_method: str = "http_scrape",
    authorization_status: str = "permitted",
    metadata: Optional[Dict[str, Any]] = None,
    evidence: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    return {
        "record_id": str(uuid.uuid4()),
        "investigation_id": investigation_id,
        "platform": platform,
        "source_type": source_type,
        "source_url": source_url,
        "username": username,
        "display_name": display_name,
        "title": title,
        "description": description,
        "published_at": published_at,
        "collected_at": utc_now_iso(),
        "collection_method": collection_method,
        "authorization_status": authorization_status,
        "metadata": metadata or {},
        "evidence": evidence or [],
    }


class BaseConnector(ABC):
    platform: str = "website"
    requires_auth: bool = False
    rate_limit_rpm: int = 30

    def validate_source(self, source_url: str) -> bool:
        parsed = urlparse(source_url.strip())
        return parsed.scheme in ("http", "https") and bool(parsed.netloc)

    def check_permissions(self, mode: str, source_url: str) -> str:
        if not self.validate_source(source_url):
            return "denied"
        if self.requires_auth and mode != "authorized_verification":
            return "unverified"
        return "permitted"

    @abstractmethod
    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        ...

    @abstractmethod
    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        ...

    def normalize_data(
        self,
        investigation_id: str,
        source_url: str,
        raw_items: List[Dict[str, Any]],
        authorization_status: str,
    ) -> List[Dict[str, Any]]:
        records: List[Dict[str, Any]] = []
        for item in raw_items:
            meta = dict(item.get("metadata") or {})
            if "match_score" not in meta:
                meta["match_score"] = compute_match_score(
                    query=item.get("username") or "",
                    title=item.get("title"),
                    body=item.get("description"),
                    engagement=int(meta.get("score") or meta.get("points") or meta.get("followers_count") or 0),
                )
            records.append(
                make_normalized_record(
                    investigation_id=investigation_id,
                    platform=self.platform,
                    source_type=item.get("source_type", "public_page"),
                    source_url=item.get("source_url", source_url),
                    username=item.get("username"),
                    display_name=item.get("display_name"),
                    title=item.get("title"),
                    description=item.get("description"),
                    published_at=item.get("published_at"),
                    collection_method=item.get("collection_method", "http_scrape"),
                    authorization_status=authorization_status,
                    metadata=meta,
                    evidence=self.return_source_evidence(source_url, item),
                )
            )
        return records

    def return_source_evidence(
        self, source_url: str, item: Dict[str, Any]
    ) -> List[Dict[str, Any]]:
        return [
            {
                "source_url": item.get("source_url", source_url),
                "platform": self.platform,
                "collected_at": utc_now_iso(),
            }
        ]

