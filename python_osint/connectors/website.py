from __future__ import annotations

import html
import re
import urllib.request
import xml.etree.ElementTree as ET
from typing import Any, Dict, List

from ..models import BaseConnector


def _fetch_text(url: str, timeout: int = 15) -> str:
    try:
        import httpx  # type: ignore

        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            resp = client.get(url, headers={"User-Agent": "MarkushVision-OSINT/1.0"})
            resp.raise_for_status()
            return resp.text
    except ImportError:
        req = urllib.request.Request(url, headers={"User-Agent": "MarkushVision-OSINT/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read().decode("utf-8", errors="replace")


def extract_html_summary(raw_html: str) -> Dict[str, str]:
    title = ""
    description = ""

    try:
        import trafilatura  # type: ignore

        extracted = trafilatura.extract(raw_html)
        if extracted:
            description = extracted[:2000]
    except ImportError:
        pass

    try:
        from bs4 import BeautifulSoup  # type: ignore

        soup = BeautifulSoup(raw_html, "html.parser")
        if soup.title and soup.title.string:
            title = soup.title.string.strip()
        if not description:
            for tag in soup(["script", "style", "noscript"]):
                tag.decompose()
            description = " ".join(soup.get_text(" ", strip=True).split())[:2000]
    except ImportError:
        m = re.search(r"<title[^>]*>(.*?)</title>", raw_html, re.IGNORECASE | re.DOTALL)
        if m:
            title = html.unescape(m.group(1).strip())
        if not description:
            text = re.sub(r"<[^>]+>", " ", raw_html)
            description = " ".join(html.unescape(text).split())[:2000]

    return {"title": title, "description": description}


class WebsiteConnector(BaseConnector):
    platform = "website"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        raw_html = _fetch_text(source_url)
        summary = extract_html_summary(raw_html)
        return {
            "source_url": source_url,
            "source_type": "website",
            "title": summary["title"] or source_url,
            "description": summary["description"],
            "collection_method": "http_scrape",
        }

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        return [self.collect_metadata(source_url, **kwargs)]


class ForumConnector(WebsiteConnector):
    platform = "forum"


class RssConnector(BaseConnector):
    platform = "rss"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        items = self.collect_content(source_url, **kwargs)
        return items[0] if items else {"source_url": source_url, "source_type": "rss_feed"}

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        raw_xml = _fetch_text(source_url)
        return parse_rss_xml(raw_xml, source_url)


def parse_rss_xml(raw_xml: str, source_url: str) -> List[Dict[str, Any]]:
    try:
        import feedparser  # type: ignore

        feed = feedparser.parse(raw_xml)
        results = []
        for entry in feed.entries[:25]:
            results.append(
                {
                    "source_type": "rss_item",
                    "source_url": entry.get("link", source_url),
                    "title": entry.get("title"),
                    "description": entry.get("summary", "")[:2000],
                    "published_at": entry.get("published"),
                    "collection_method": "rss_feed",
                }
            )
        return results
    except ImportError:
        root = ET.fromstring(raw_xml)
        results = []
        for item in root.findall(".//item")[:25]:
            title = item.findtext("title")
            link = item.findtext("link") or source_url
            desc = (item.findtext("description") or "")[:2000]
            pub = item.findtext("pubDate")
            results.append(
                {
                    "source_type": "rss_item",
                    "source_url": link,
                    "title": title,
                    "description": desc,
                    "published_at": pub,
                    "collection_method": "rss_feed",
                }
            )
        return results


class SitemapConnector(BaseConnector):
    platform = "sitemap"

    def collect_metadata(self, source_url: str, **kwargs: Any) -> Dict[str, Any]:
        return {"source_url": source_url, "source_type": "sitemap"}

    def collect_content(self, source_url: str, **kwargs: Any) -> List[Dict[str, Any]]:
        raw_xml = _fetch_text(source_url)
        root = ET.fromstring(raw_xml)
        results = []
        for loc in root.findall(".//{*}loc")[:50]:
            if loc.text:
                results.append(
                    {
                        "source_type": "sitemap_url",
                        "source_url": loc.text.strip(),
                        "title": loc.text.strip(),
                        "collection_method": "sitemap_xml",
                    }
                )
        return results

