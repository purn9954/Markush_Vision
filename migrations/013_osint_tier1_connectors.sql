-- 013_osint_tier1_connectors.sql
-- Seed Tier 1 free/open/no-auth OSINT connectors.

INSERT INTO osint_connectors (platform, category, display_name, enabled, requires_auth, rate_limit_rpm, capabilities)
VALUES
    ('pypi', 'developer', 'PyPI', TRUE, FALSE, 60, '["package", "metadata"]'::jsonb),
    ('npm', 'developer', 'npm Registry', TRUE, FALSE, 60, '["package", "metadata"]'::jsonb),
    ('codeberg', 'developer', 'Codeberg', TRUE, FALSE, 60, '["profile", "repos", "metadata"]'::jsonb),
    ('bitbucket', 'developer', 'Bitbucket', TRUE, FALSE, 60, '["profile", "repos", "metadata"]'::jsonb),
    ('sourceforge', 'developer', 'SourceForge', TRUE, FALSE, 30, '["project", "rss", "metadata"]'::jsonb),
    ('hackernews', 'communities', 'Hacker News', TRUE, FALSE, 60, '["profile", "stories", "comments"]'::jsonb),
    ('stackoverflow', 'communities', 'Stack Overflow', TRUE, FALSE, 30, '["profile", "questions", "answers"]'::jsonb),
    ('lemmy', 'communities', 'Lemmy', TRUE, FALSE, 30, '["profile", "posts", "communities"]'::jsonb),
    ('discourse', 'communities', 'Discourse Forums', TRUE, FALSE, 30, '["topics", "posts", "metadata"]'::jsonb),
    ('mastodon', 'social', 'Mastodon (Fediverse)', TRUE, FALSE, 30, '["profile", "statuses", "metadata"]'::jsonb),
    ('bluesky', 'social', 'Bluesky (ATProto)', TRUE, FALSE, 60, '["profile", "posts", "metadata"]'::jsonb),
    ('internet_archive', 'discovery', 'Internet Archive (Wayback)', TRUE, FALSE, 30, '["snapshots", "cdx", "metadata"]'::jsonb),
    ('common_crawl', 'discovery', 'Common Crawl', TRUE, FALSE, 20, '["cdx", "urls"]'::jsonb),
    ('duckduckgo', 'discovery', 'DuckDuckGo', TRUE, FALSE, 20, '["search", "instant_answer"]'::jsonb),
    ('searxng', 'discovery', 'SearXNG', TRUE, FALSE, 30, '["search", "meta"]'::jsonb),
    ('wikidata', 'business_data', 'Wikidata', TRUE, FALSE, 60, '["entities", "claims", "metadata"]'::jsonb),
    ('wikimedia_commons', 'media_metadata', 'Wikimedia Commons', TRUE, FALSE, 60, '["files", "metadata"]'::jsonb),
    ('openalex', 'business_data', 'OpenAlex', TRUE, FALSE, 60, '["authors", "works", "institutions"]'::jsonb),
    ('crossref', 'business_data', 'Crossref', TRUE, FALSE, 60, '["publications", "doi", "metadata"]'::jsonb),
    ('openstreetmap', 'business_data', 'OpenStreetMap (Nominatim)', TRUE, FALSE, 30, '["places", "geocoding"]'::jsonb),
    ('gdelt', 'news', 'GDELT Project', TRUE, FALSE, 30, '["news", "events", "articles"]'::jsonb),
    ('google_news', 'news', 'Google News (RSS)', TRUE, FALSE, 30, '["news", "rss"]'::jsonb)
ON CONFLICT (platform) DO NOTHING;

