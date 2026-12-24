-- 012_web_intelligence_osint.sql
-- Web Intelligence & OSINT Module tables integrated into existing PostgreSQL database.

CREATE TABLE IF NOT EXISTS osint_investigations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    mode TEXT NOT NULL CHECK (mode IN ('authorized_verification', 'public_osint')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_osint_investigations_user ON osint_investigations(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS osint_investigation_inputs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES osint_investigations(id) ON DELETE CASCADE,
    input_type TEXT NOT NULL CHECK (input_type IN ('full_name', 'username', 'url', 'profile_url', 'keyword', 'search_term', 'reference_photo')),
    input_value TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_osint_inputs_inv ON osint_investigation_inputs(investigation_id);

CREATE TABLE IF NOT EXISTS osint_consent_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES osint_investigations(id) ON DELETE CASCADE,
    subject_name TEXT NOT NULL,
    consent_granted BOOLEAN NOT NULL DEFAULT FALSE,
    authorization_reference TEXT,
    granted_by TEXT,
    granted_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_osint_consent_inv ON osint_consent_records(investigation_id);

CREATE TABLE IF NOT EXISTS osint_connectors (
    platform TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    display_name TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    requires_auth BOOLEAN NOT NULL DEFAULT FALSE,
    rate_limit_rpm INTEGER NOT NULL DEFAULT 30,
    capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO osint_connectors (platform, category, display_name, enabled, requires_auth, rate_limit_rpm, capabilities)
VALUES
    ('website', 'websites', 'Website Crawler', TRUE, FALSE, 30, '["metadata", "content", "links"]'::jsonb),
    ('rss', 'websites', 'RSS / Atom Feeds', TRUE, FALSE, 60, '["metadata", "content", "feed"]'::jsonb),
    ('sitemap', 'websites', 'Public Sitemaps', TRUE, FALSE, 30, '["urls", "metadata"]'::jsonb),
    ('github', 'developer', 'GitHub', TRUE, FALSE, 60, '["profile", "repos", "metadata"]'::jsonb),
    ('gitlab', 'developer', 'GitLab', TRUE, FALSE, 60, '["profile", "projects", "metadata"]'::jsonb),
    ('reddit', 'communities', 'Reddit', TRUE, FALSE, 30, '["profile", "posts", "comments"]'::jsonb),
    ('youtube', 'video', 'YouTube', TRUE, TRUE, 30, '["channel", "videos", "metadata"]'::jsonb),
    ('instagram', 'social', 'Instagram (Optional)', FALSE, TRUE, 10, '["profile", "posts"]'::jsonb),
    ('x', 'social', 'X / Twitter (Optional)', FALSE, TRUE, 15, '["profile", "posts"]'::jsonb),
    ('linkedin', 'social', 'LinkedIn (Optional)', FALSE, TRUE, 10, '["profile"]'::jsonb),
    ('facebook', 'social', 'Facebook (Optional)', FALSE, TRUE, 10, '["profile"]'::jsonb),
    ('tiktok', 'social', 'TikTok (Optional)', FALSE, TRUE, 10, '["profile", "videos"]'::jsonb),
    ('forum', 'communities', 'Public / Private Forums', TRUE, FALSE, 20, '["threads", "posts", "content"]'::jsonb)
ON CONFLICT (platform) DO NOTHING;

CREATE TABLE IF NOT EXISTS osint_sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES osint_investigations(id) ON DELETE CASCADE,
    platform TEXT NOT NULL REFERENCES osint_connectors(platform),
    source_url TEXT NOT NULL,
    username TEXT,
    source_type TEXT NOT NULL DEFAULT 'public_profile',
    authorization_status TEXT NOT NULL DEFAULT 'pending' CHECK (authorization_status IN ('pending', 'permitted', 'denied', 'unverified')),
    validation_status TEXT NOT NULL DEFAULT 'valid' CHECK (validation_status IN ('valid', 'invalid', 'blocked_ssrf')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (investigation_id, source_url)
);

CREATE INDEX IF NOT EXISTS idx_osint_sources_inv ON osint_sources(investigation_id);

CREATE TABLE IF NOT EXISTS osint_collection_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES osint_investigations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
    current_platform TEXT,
    current_source TEXT,
    total_sources INTEGER NOT NULL DEFAULT 0,
    processed_sources INTEGER NOT NULL DEFAULT 0,
    records_collected INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_osint_jobs_inv ON osint_collection_jobs(investigation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS osint_collected_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES osint_investigations(id) ON DELETE CASCADE,
    job_id UUID REFERENCES osint_collection_jobs(id) ON DELETE SET NULL,
    platform TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_url TEXT NOT NULL,
    username TEXT,
    display_name TEXT,
    title TEXT,
    description TEXT,
    published_at TIMESTAMPTZ,
    collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    collection_method TEXT NOT NULL,
    authorization_status TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector(
            'english',
            coalesce(platform, '') || ' ' ||
            coalesce(username, '') || ' ' ||
            coalesce(display_name, '') || ' ' ||
            coalesce(title, '') || ' ' ||
            coalesce(description, '') || ' ' ||
            coalesce(source_url, '')
        )
    ) STORED,
    UNIQUE (investigation_id, content_hash)
);

CREATE INDEX IF NOT EXISTS idx_osint_records_inv ON osint_collected_records(investigation_id, collected_at DESC);
CREATE INDEX IF NOT EXISTS idx_osint_records_fts ON osint_collected_records USING GIN (search_vector);

CREATE TABLE IF NOT EXISTS osint_evidence_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES osint_investigations(id) ON DELETE CASCADE,
    record_id UUID NOT NULL REFERENCES osint_collected_records(id) ON DELETE CASCADE,
    evidence_type TEXT NOT NULL,
    summary TEXT NOT NULL,
    source_url TEXT NOT NULL,
    provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_ai_generated BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_osint_evidence_inv ON osint_evidence_records(investigation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS osint_search_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    investigation_id UUID REFERENCES osint_investigations(id) ON DELETE CASCADE,
    query_text TEXT NOT NULL,
    filters JSONB NOT NULL DEFAULT '{}'::jsonb,
    result_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

