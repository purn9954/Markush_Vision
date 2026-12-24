-- 015_osint_tier3_connectors.sql
-- Seed Tier 3 optional/restricted/paid OSINT connectors (disabled by default).

INSERT INTO osint_connectors (platform, category, display_name, enabled, requires_auth, rate_limit_rpm, capabilities)
VALUES
    ('pinterest', 'social', 'Pinterest (Optional)', FALSE, TRUE, 10, '["profile", "boards"]'::jsonb),
    ('threads', 'social', 'Threads (Optional)', FALSE, TRUE, 10, '["profile", "posts"]'::jsonb),
    ('tumblr', 'social', 'Tumblr (Optional)', FALSE, TRUE, 15, '["blog", "posts"]'::jsonb),
    ('vk', 'social', 'VK (Optional)', FALSE, TRUE, 15, '["profile", "posts"]'::jsonb),
    ('kick', 'video', 'Kick (Optional)', FALSE, TRUE, 15, '["channel", "streams"]'::jsonb),
    ('rumble', 'video', 'Rumble (Optional)', FALSE, TRUE, 15, '["channel", "videos"]'::jsonb),
    ('quora', 'communities', 'Quora (Optional)', FALSE, TRUE, 10, '["profile", "answers"]'::jsonb),
    ('product_hunt', 'communities', 'Product Hunt (Optional)', FALSE, TRUE, 15, '["profile", "products"]'::jsonb),
    ('indie_hackers', 'communities', 'Indie Hackers (Optional)', FALSE, TRUE, 15, '["profile", "posts"]'::jsonb),
    ('opencorporates', 'business_data', 'OpenCorporates (Paid API)', FALSE, TRUE, 10, '["companies", "officers"]'::jsonb),
    ('crunchbase', 'business_data', 'Crunchbase (Paid API)', FALSE, TRUE, 10, '["organizations", "people"]'::jsonb)
ON CONFLICT (platform) DO NOTHING;

