from __future__ import annotations

import os
from typing import Any, Dict, List
from urllib.parse import quote

from ..models import BaseConnector
from .social import _fetch_json
from .website import WebsiteConnector, RssConnector


class PyPIConnector(BaseConnector):
    platform = "pypi"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        pkg = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        data = _fetch_json(f"https://pypi.org/pypi/{quote(pkg)}/json")
        info = data.get("info", {})
        return {
            "source_type": "package_registry",
            "source_url": info.get("package_url", source_url),
            "username": info.get("author"),
            "title": f"PyPI: {info.get('name', pkg)} {info.get('version', '')}".strip(),
            "description": info.get("summary"),
            "collection_method": "official_api",
            "metadata": {"license": info.get("license"), "home_page": info.get("home_page")},
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class NpmConnector(BaseConnector):
    platform = "npm"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        pkg = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        data = _fetch_json(f"https://registry.npmjs.org/{quote(pkg)}")
        return {
            "source_type": "package_registry",
            "source_url": f"https://www.npmjs.com/package/{pkg}",
            "title": f"npm: {data.get('name', pkg)}",
            "description": data.get("description"),
            "collection_method": "official_api",
            "metadata": {"license": data.get("license")},
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class CodebergConnector(BaseConnector):
    platform = "codeberg"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        user = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        data = _fetch_json(f"https://codeberg.org/api/v1/users/{quote(user)}")
        return {
            "source_type": "developer_profile",
            "source_url": source_url,
            "username": data.get("login", user),
            "display_name": data.get("full_name"),
            "title": f"Codeberg: {data.get('login', user)}",
            "description": data.get("description"),
            "collection_method": "official_api",
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class BitbucketConnector(BaseConnector):
    platform = "bitbucket"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        user = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        data = _fetch_json(f"https://api.bitbucket.org/2.0/users/{quote(user)}")
        return {
            "source_type": "developer_profile",
            "source_url": source_url,
            "username": data.get("username", user),
            "display_name": data.get("display_name"),
            "title": f"Bitbucket: {data.get('display_name', user)}",
            "collection_method": "official_api",
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class HackerNewsConnector(BaseConnector):
    platform = "hackernews"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        query = kwargs.get("username") or source_url.split("id=")[-1].split("/")[0]
        try:
            algolia = _fetch_json(f"https://hn.algolia.com/api/v1/search?query={quote(query)}&hitsPerPage=3")
            hits = algolia.get("hits") or []
            if hits:
                h = hits[0]
                return {
                    "source_type": "community_post",
                    "source_url": h.get("url") or f"https://news.ycombinator.com/item?id={h.get('objectID', '')}",
                    "username": h.get("author"),
                    "title": h.get("title") or f"Hacker News: {query}",
                    "description": (h.get("story_text") or h.get("comment_text") or "")[:1000],
                    "collection_method": "algolia_search_api",
                    "metadata": {"points": h.get("points", 0), "num_comments": h.get("num_comments", 0)},
                }
        except Exception:
            pass
        data = _fetch_json(f"https://hacker-news.firebaseio.com/v0/user/{quote(query)}.json") or {}
        return {
            "source_type": "community_profile",
            "source_url": source_url,
            "username": data.get("id", query),
            "title": f"Hacker News: {data.get('id', query)}",
            "description": data.get("about"),
            "collection_method": "official_api",
            "metadata": {"karma": data.get("karma")},
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class BlueskyConnector(BaseConnector):
    platform = "bluesky"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        handle = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        try:
            search = _fetch_json(
                f"https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?q={quote(handle)}&limit=3"
            )
            posts = search.get("posts") or []
            if posts:
                p = posts[0]
                author = p.get("author") or {}
                record = p.get("record") or {}
                return {
                    "source_type": "social_post",
                    "source_url": source_url,
                    "username": author.get("handle", handle),
                    "display_name": author.get("displayName"),
                    "title": f"Bluesky: {author.get('displayName') or author.get('handle', handle)}",
                    "description": (record.get("text") or "")[:1000],
                    "collection_method": "official_search_api",
                    "metadata": {"likeCount": p.get("likeCount", 0), "repostCount": p.get("repostCount", 0)},
                }
        except Exception:
            pass
        data = _fetch_json(f"https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor={quote(handle)}")
        return {
            "source_type": "social_profile",
            "source_url": source_url,
            "username": data.get("handle", handle),
            "display_name": data.get("displayName"),
            "title": f"Bluesky: {data.get('displayName') or handle}",
            "description": data.get("description"),
            "collection_method": "official_api",
            "metadata": {"followersCount": data.get("followersCount")},
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class InternetArchiveConnector(BaseConnector):
    platform = "internet_archive"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        data = _fetch_json(f"https://archive.org/wayback/available?url={quote(source_url)}")
        closest = (data.get("archived_snapshots") or {}).get("closest") or {}
        return {
            "source_type": "web_archive",
            "source_url": closest.get("url", source_url),
            "title": f"Wayback Snapshot: {source_url}",
            "description": f"Available={closest.get('available', False)} Timestamp={closest.get('timestamp', 'none')}",
            "collection_method": "official_api",
            "metadata": closest,
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class WikidataConnector(BaseConnector):
    platform = "wikidata"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        query = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        data = _fetch_json(
            f"https://www.wikidata.org/w/api.php?action=wbsearchentities&search={quote(query)}&language=en&format=json&limit=3"
        )
        hits = data.get("search") or []
        first = hits[0] if hits else {}
        return {
            "source_type": "knowledge_graph",
            "source_url": first.get("concepturi", source_url),
            "title": first.get("label", query),
            "description": first.get("description"),
            "collection_method": "official_api",
            "metadata": {"id": first.get("id"), "total_hits": len(hits)},
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class OpenAlexConnector(BaseConnector):
    platform = "openalex"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        query = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        data = _fetch_json(f"https://api.openalex.org/authors?search={quote(query)}&per-page=3")
        results = data.get("results") or []
        first = results[0] if results else {}
        return {
            "source_type": "academic_profile",
            "source_url": first.get("id", source_url),
            "display_name": first.get("display_name"),
            "title": f"OpenAlex: {first.get('display_name', query)}",
            "description": f"Works: {first.get('works_count', 0)}, Cited by: {first.get('cited_by_count', 0)}",
            "collection_method": "official_api",
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class SearXNGConnector(BaseConnector):
    platform = "searxng"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        base = os.environ.get("OSINT_SEARXNG_URL", "").rstrip("/")
        query = kwargs.get("username") or source_url
        if not base:
            return {
                "source_type": "search_discovery",
                "source_url": source_url,
                "title": f"SearXNG (unconfigured): {query}",
                "description": "Set OSINT_SEARXNG_URL to enable self-hosted SearXNG queries.",
                "collection_method": "official_api",
                "metadata": {"status": "unconfigured"},
            }
        data = _fetch_json(f"{base}/search?q={quote(query)}&format=json")
        results = data.get("results") or []
        first = results[0] if results else {}
        return {
            "source_type": "search_discovery",
            "source_url": first.get("url", source_url),
            "title": first.get("title", query),
            "description": first.get("content"),
            "collection_method": "official_api",
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class MastodonConnector(BaseConnector):
    platform = "mastodon"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        query = kwargs.get("username") or source_url.rstrip("/").split("/")[-1].lstrip("@")
        data = _fetch_json(f"https://mastodon.social/api/v2/search?q={quote(query)}&type=accounts&limit=3")
        accounts = data.get("accounts") or []
        first = accounts[0] if accounts else {}
        return {
            "source_type": "social_profile",
            "source_url": first.get("url", source_url),
            "username": first.get("acct", query),
            "display_name": first.get("display_name"),
            "title": f"Mastodon: {first.get('display_name') or first.get('acct', query)}",
            "description": first.get("note"),
            "collection_method": "official_v2_search",
            "metadata": {"followers_count": first.get("followers_count", 0)},
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class SimplePublicConnector(WebsiteConnector):
    def __init__(self, platform: str) -> None:
        self.platform = platform


TIER1_CONNECTORS = {
    "pypi": PyPIConnector(),
    "npm": NpmConnector(),
    "codeberg": CodebergConnector(),
    "bitbucket": BitbucketConnector(),
    "sourceforge": SimplePublicConnector("sourceforge"),
    "hackernews": HackerNewsConnector(),
    "stackoverflow": SimplePublicConnector("stackoverflow"),
    "lemmy": SimplePublicConnector("lemmy"),
    "discourse": SimplePublicConnector("discourse"),
    "mastodon": MastodonConnector(),
    "bluesky": BlueskyConnector(),
    "internet_archive": InternetArchiveConnector(),
    "common_crawl": SimplePublicConnector("common_crawl"),
    "duckduckgo": SimplePublicConnector("duckduckgo"),
    "searxng": SearXNGConnector(),
    "wikidata": WikidataConnector(),
    "wikimedia_commons": SimplePublicConnector("wikimedia_commons"),
    "openalex": OpenAlexConnector(),
    "crossref": SimplePublicConnector("crossref"),
    "openstreetmap": SimplePublicConnector("openstreetmap"),
    "gdelt": SimplePublicConnector("gdelt"),
    "google_news": RssConnector(),
}

