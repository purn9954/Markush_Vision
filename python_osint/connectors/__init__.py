from .website import WebsiteConnector, RssConnector, SitemapConnector, ForumConnector
from .social import (
    GitHubConnector,
    GitLabConnector,
    RedditConnector,
    YouTubeConnector,
    OptionalSocialConnector,
)
from .tier1 import TIER1_CONNECTORS
from .tier2 import TIER2_CONNECTORS

CONNECTOR_REGISTRY = {
    **TIER1_CONNECTORS,
    **TIER2_CONNECTORS,
    "website": WebsiteConnector(),
    "rss": RssConnector(),
    "sitemap": SitemapConnector(),
    "forum": ForumConnector(),
    "github": GitHubConnector(),
    "gitlab": GitLabConnector(),
    "reddit": RedditConnector(),
    "youtube": YouTubeConnector(),
    "instagram": OptionalSocialConnector("instagram"),
    "x": OptionalSocialConnector("x"),
    "linkedin": OptionalSocialConnector("linkedin"),
    "facebook": OptionalSocialConnector("facebook"),
    "tiktok": OptionalSocialConnector("tiktok"),
    **{
        name: OptionalSocialConnector(name)
        for name in [
            "pinterest",
            "threads",
            "tumblr",
            "vk",
            "kick",
            "rumble",
            "quora",
            "product_hunt",
            "indie_hackers",
            "opencorporates",
            "crunchbase",
        ]
    },
}

