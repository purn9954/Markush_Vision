-- 011_enterprise_upgrades.sql
-- Evidence Chain of Custody (SHA-256), Custom Profile Fields, Watchlists & RTSP CCTV Cameras

ALTER TABLE media_files
    ADD COLUMN IF NOT EXISTS sha256_hash VARCHAR(64),
    ADD COLUMN IF NOT EXISTS hash_verified_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_media_files_sha256_unique
    ON media_files (sha256_hash)
    WHERE sha256_hash IS NOT NULL;

ALTER TABLE persons
    ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE auth_config
    ADD COLUMN IF NOT EXISTS custom_field_schema JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS watchlists (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_watchlists_user ON watchlists (user_id);

CREATE TABLE IF NOT EXISTS watchlist_members (
    watchlist_id UUID NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
    person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (watchlist_id, person_id)
);

CREATE TABLE IF NOT EXISTS cameras (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rtsp_url TEXT NOT NULL,
    name TEXT NOT NULL,
    hls_url TEXT,
    watchlist_id UUID REFERENCES watchlists(id) ON DELETE SET NULL,
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cameras_user ON cameras (user_id);
CREATE INDEX IF NOT EXISTS idx_cameras_active ON cameras (is_active) WHERE is_active = TRUE;

