from __future__ import annotations

import json
import urllib.request
from typing import Any, Dict, List

from ..models import BaseConnector


def _fetch_json(url: str, timeout: int = 15) -> Any:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "MarkushVision-OSINT/1.0",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


class GitHubConnector(BaseConnector):
    platform = "github"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        username = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        data = _fetch_json(f"https://api.github.com/users/{username}")
        return {
            "source_type": "developer_profile",
            "source_url": data.get("html_url", source_url),
            "username": data.get("login", username),
            "display_name": data.get("name"),
            "title": f"GitHub: {data.get('login', username)}",
            "description": data.get("bio"),
            "collection_method": "official_api",
            "metadata": {
                "public_repos": data.get("public_repos"),
                "followers": data.get("followers"),
                "company": data.get("company"),
                "location": data.get("location"),
            },
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class GitLabConnector(BaseConnector):
    platform = "gitlab"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        username = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        users = _fetch_json(f"https://gitlab.com/api/v4/users?username={username}")
        user = users[0] if isinstance(users, list) and users else {}
        return {
            "source_type": "developer_profile",
            "source_url": user.get("web_url", source_url),
            "username": user.get("username", username),
            "display_name": user.get("name"),
            "title": f"GitLab: {user.get('username', username)}",
            "description": user.get("bio"),
            "collection_method": "official_api",
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class RedditConnector(BaseConnector):
    platform = "reddit"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        query = kwargs.get("username") or source_url.rstrip("/").split("/")[-1]
        try:
            data = _fetch_json(f"https://www.reddit.com/search.json?q={query}&limit=5")
            children = (data.get("data") or {}).get("children") or []
            if children:
                post = children[0].get("data") or {}
                return {
                    "source_type": "community_post",
                    "source_url": f"https://www.reddit.com{post.get('permalink', '')}" or source_url,
                    "username": post.get("author"),
                    "title": post.get("title"),
                    "description": (post.get("selftext") or "")[:1000],
                    "collection_method": "official_json_api",
                    "metadata": {"subreddit": post.get("subreddit"), "score": post.get("score", 0)},
                }
        except Exception:
            pass
        return {
            "source_type": "community_profile",
            "source_url": source_url,
            "username": kwargs.get("username"),
            "title": f"Reddit: {source_url}",
            "collection_method": "public_json",
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class YouTubeConnector(BaseConnector):
    platform = "youtube"
    requires_auth = True

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        return {
            "source_type": "video_channel",
            "source_url": source_url,
            "username": kwargs.get("username"),
            "title": f"YouTube: {source_url}",
            "collection_method": "official_api",
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class OptionalSocialConnector(BaseConnector):
    requires_auth = True

    def __init__(self, platform: str) -> None:
        self.platform = platform

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        return {
            "source_type": "social_profile",
            "source_url": source_url,
            "username": kwargs.get("username"),
            "title": f"{self.platform.capitalize()}: {source_url}",
            "collection_method": "authorized_connector",
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]

