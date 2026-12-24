from __future__ import annotations

import os
from typing import Any, Dict, List

from ..models import BaseConnector
from .website import WebsiteConnector


class TelegramPublicConnector(WebsiteConnector):
    platform = "telegram"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        # Convert t.me/<channel> to public web preview t.me/s/<channel>
        url = source_url.strip()
        if "t.me/" in url and "/s/" not in url:
            parts = url.split("t.me/", 1)
            url = f"{parts[0]}t.me/s/{parts[1].lstrip('/')}"
        meta = super().collect_metadata(url, **kwargs)
        meta["source_type"] = "public_channel"
        meta["collection_method"] = "public_web_preview"
        return meta


class ApiKeyOptionalConnector(WebsiteConnector):
    def __init__(self, platform: str, env_var: str, requires_auth: bool = True) -> None:
        self.platform = platform
        self.env_var = env_var
        self.requires_auth = requires_auth

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        if self.requires_auth and not os.environ.get(self.env_var):
            return {
                "source_type": "api_connector",
                "source_url": source_url,
                "title": f"{self.platform.capitalize()} (API key not configured)",
                "description": f"Set {self.env_var} to enable {self.platform} API collection.",
                "collection_method": "official_api",
            }
        return super().collect_metadata(source_url, **kwargs)


TIER2_CONNECTORS = {
    "telegram": TelegramPublicConnector(),
    "twitch": ApiKeyOptionalConnector("twitch", "TWITCH_CLIENT_ID", requires_auth=True),
    "vimeo": ApiKeyOptionalConnector("vimeo", "VIMEO_ACCESS_TOKEN", requires_auth=True),
    "dailymotion": ApiKeyOptionalConnector("dailymotion", "DAILYMOTION_API_KEY", requires_auth=False),
    "newsapi": ApiKeyOptionalConnector("newsapi", "NEWSAPI_KEY", requires_auth=True),
    "flickr": ApiKeyOptionalConnector("flickr", "FLICKR_API_KEY", requires_auth=True),
    "unsplash": ApiKeyOptionalConnector("unsplash", "UNSPLASH_ACCESS_KEY", requires_auth=True),
    "mediacloud": ApiKeyOptionalConnector("mediacloud", "MEDIACLOUD_API_KEY", requires_auth=True),
}

