-- 016_osint_clusters_and_seeds.sql
-- IdentityCluster & multi-signal verification tables for Seed -> Pivot -> Verify -> Cluster.

CREATE TABLE IF NOT EXISTS osint_clusters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES osint_investigations(id) ON DELETE CASCADE,
    confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
    seed_type TEXT NOT NULL CHECK (seed_type IN ('face_photo', 'social_link', 'username', 'name', 'legacy_unverified')),
    seed_value TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_osint_clusters_inv ON osint_clusters(investigation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS osint_cluster_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cluster_id UUID NOT NULL REFERENCES osint_clusters(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    username TEXT,
    url TEXT NOT NULL,
    signals JSONB NOT NULL DEFAULT '{}'::jsonb,
    score INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('confirmed', 'pending', 'discarded')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_osint_cluster_accounts_cluster ON osint_cluster_accounts(cluster_id);

CREATE TABLE IF NOT EXISTS osint_verification_signals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cluster_account_id UUID NOT NULL REFERENCES osint_cluster_accounts(id) ON DELETE CASCADE,
    signal_type TEXT NOT NULL,
    weight INTEGER NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

