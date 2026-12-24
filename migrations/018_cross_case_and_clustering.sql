-- 018: Cross-camera CCTV sightings + cross-case unknown subject clustering

CREATE TABLE IF NOT EXISTS cctv_sightings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    camera_id UUID NOT NULL,
    camera_name TEXT NOT NULL,
    person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
    similarity REAL NOT NULL,
    snapshot_url TEXT,
    seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cctv_sightings_person ON cctv_sightings (user_id, person_id, seen_at DESC);

CREATE TABLE IF NOT EXISTS unknown_clusters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    representative_person_id UUID REFERENCES persons(id) ON DELETE SET NULL,
    member_count INT NOT NULL DEFAULT 0,
    case_count INT NOT NULL DEFAULT 0,
    suggested_person_id UUID REFERENCES persons(id) ON DELETE SET NULL,
    suggested_similarity REAL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS unknown_cluster_members (
    cluster_id UUID NOT NULL REFERENCES unknown_clusters(id) ON DELETE CASCADE,
    person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
    similarity REAL NOT NULL DEFAULT 1.0,
    PRIMARY KEY (cluster_id, person_id)
);

