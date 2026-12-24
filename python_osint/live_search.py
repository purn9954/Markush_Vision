from __future__ import annotations

import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from python_osint.connectors import CONNECTOR_REGISTRY
from python_osint.models import make_normalized_record
from python_osint.multi_engine import score_and_rank_results
from python_osint.permutator import generate_from_query
from python_osint.toolkit import (
    detect_target_type,
    run_amass,
    run_blackbird,
    run_holehe,
    run_maigret,
    run_phoneinfoga,
    run_sherlock,
    run_socialscan,
    run_socid_extractor,
    run_subfinder,
    run_sublist3r,
    run_theharvester,
    run_trufflehog,
    run_waybackpy,
    run_waybackurls,
)


LIVE_URL_TEMPLATES = {
    "github": "https://github.com/{q}",
    "gitlab": "https://gitlab.com/{q}",
    "codeberg": "https://codeberg.org/{q}",
    "bitbucket": "https://bitbucket.org/{q}",
    "pypi": "https://pypi.org/project/{q}/",
    "npm": "https://www.npmjs.com/package/{q}",
    "hackernews": "https://news.ycombinator.com/user?id={q}",
    "stackoverflow": "https://stackoverflow.com/users/{q}",
    "bluesky": "https://bsky.app/profile/{q}",
    "mastodon": "https://mastodon.social/@{q}",
    "lemmy": "https://lemmy.world/u/{q}",
    "wikidata": "https://www.wikidata.org/wiki/{q}",
    "wikimedia_commons": "https://commons.wikimedia.org/wiki/User:{q}",
    "openalex": "https://openalex.org/authors?search={q}",
    "reddit": "https://www.reddit.com/user/{q}",
    "youtube": "https://www.youtube.com/@{q}",
    "pinterest": "https://www.pinterest.com/{q}/",
    "twitch": "https://www.twitch.tv/{q}",
    "vimeo": "https://vimeo.com/{q}",
    "flickr": "https://www.flickr.com/people/{q}/",
    "unsplash": "https://unsplash.com/@{q}",
    "tumblr": "https://{q}.tumblr.com",
    "vk": "https://vk.com/{q}",
    "product_hunt": "https://www.producthunt.com/@{q}",
    "telegram": "https://t.me/s/{q}",
}


def _is_non_empty_item(item: Dict[str, Any], platform: str = "") -> bool:
    meta = item.get("metadata") or {}
    if meta.get("status") in ("not_found", "error", "unconfigured") or meta.get("error"):
        return False
    url = (item.get("source_url") or "").lower()
    desc = item.get("description") or ""
    title = item.get("title") or ""
    if "authors?search=" in url or "?q=" in url:
        return False
    if platform == "openalex" and "Works: 0" in desc:
        return False
    if platform == "telegram" and (
        "If you have Telegram" in desc
        or "Telegram Messenger" in title
        or "Telegram Messenger" in desc
    ):
        return False
    return bool(item.get("display_name") or desc)


def _query_one(platform: str, url_tpl: str, query: str) -> List[Dict[str, Any]]:
    conn = CONNECTOR_REGISTRY.get(platform)
    if not conn:
        return []
    url = url_tpl.format(q=query.strip().replace(" ", ""))
    if conn.check_permissions("public_osint", url) == "denied":
        return []
    try:
        items = conn.collect_content(url, username=query.strip())
        return [
            make_normalized_record(
                investigation_id="live-search",
                platform=platform,
                source_type=item.get("source_type", "live_search"),
                source_url=item.get("source_url", url),
                username=item.get("username") or query.strip(),
                display_name=item.get("display_name"),
                title=item.get("title") or f"{platform}: {query}",
                description=item.get("description"),
                collection_method=item.get("collection_method", "live_api"),
                authorization_status="permitted",
                metadata=item.get("metadata", {}),
            )
            for item in items
            if _is_non_empty_item(item, platform)
        ]
    except Exception:
        return []


def run_live_search(query: str) -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []
    q = query.strip()
    target_type = detect_target_type(q)

    pool = ThreadPoolExecutor(max_workers=16)
    try:
        futures = []

        if target_type == "email":
            futures.append(pool.submit(run_holehe, q))
            futures.append(pool.submit(run_socialscan, q))
            user_part = q.split("@", 1)[0]
            futures.append(pool.submit(run_maigret, user_part))
            futures.append(pool.submit(run_sherlock, user_part))
            futures.append(pool.submit(run_blackbird, user_part))
        elif target_type == "phone":
            futures.append(pool.submit(run_phoneinfoga, q))
        elif target_type == "domain":
            futures.append(pool.submit(run_theharvester, q))
            futures.append(pool.submit(run_subfinder, q))
            futures.append(pool.submit(run_sublist3r, q))
            futures.append(pool.submit(run_amass, q))
            futures.append(pool.submit(run_waybackurls, q))
        elif target_type == "url":
            futures.append(pool.submit(run_socid_extractor, q))
            futures.append(pool.submit(run_waybackpy, q))
            if "github.com" in q or "gitlab.com" in q:
                futures.append(pool.submit(run_trufflehog, q))
        else:
            candidates = generate_from_query(q, limit=5) or [q]
            targets = [
                (p, LIVE_URL_TEMPLATES[p], cand)
                for p, conn in CONNECTOR_REGISTRY.items()
                if p in LIVE_URL_TEMPLATES and not getattr(conn, "requires_auth", False)
                for cand in candidates
            ]
            futures.extend(pool.submit(_query_one, p, tpl, cand) for p, tpl, cand in targets)
            primary = candidates[0]
            futures.append(pool.submit(run_maigret, primary, 300))
            futures.append(pool.submit(run_sherlock, primary))
            futures.append(pool.submit(run_blackbird, primary))
            futures.append(pool.submit(run_socialscan, primary))

        try:
            for fut in as_completed(futures, timeout=45):
                try:
                    results.extend(fut.result())
                except Exception:
                    pass
        except TimeoutError:
            pass
    finally:
        pool.shutdown(wait=False, cancel_futures=True)

    return score_and_rank_results(results)


def main() -> int:
    raw = sys.stdin.read().strip()
    if not raw:
        print("[]")
        return 0
    payload = json.loads(raw)
    query = payload.get("query", "").strip()
    if not query:
        print("[]")
        return 0
    print(json.dumps(run_live_search(query)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
