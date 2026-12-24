-- 014_osint_tier2_connectors.sql
-- Seed Tier 2 OSINT connectors (free-tier API key / public channel preview).

INSERT INTO osint_connectors (platform, category, display_name, enabled, requires_auth, rate_limit_rpm, capabilities)
VALUES
    ('telegram', 'messaging', 'Telegram Public Channels', TRUE, FALSE, 20, '["channel", "posts", "public_preview"]'::jsonb),
    ('twitch', 'video', 'Twitch', TRUE, TRUE, 30, '["channel", "streams", "metadata"]'::jsonb),
    ('vimeo', 'video', 'Vimeo', TRUE, TRUE, 30, '["channel", "videos", "metadata"]'::jsonb),
    ('dailymotion', 'video', 'Dailymotion', TRUE, FALSE, 30, '["channel", "videos", "metadata"]'::jsonb),
    ('newsapi', 'news', 'NewsAPI', TRUE, TRUE, 20, '["articles", "headlines"]'::jsonb),
    ('flickr', 'media_metadata', 'Flickr', TRUE, TRUE, 30, '["photos", "exif", "metadata"]'::jsonb),
    ('unsplash', 'media_metadata', 'Unsplash', TRUE, TRUE, 30, '["photos", "profile", "metadata"]'::jsonb),
    ('mediacloud', 'news', 'MediaCloud', TRUE, TRUE, 20, '["stories", "media"]'::jsonb)
ON CONFLICT (platform) DO NOTHING;

