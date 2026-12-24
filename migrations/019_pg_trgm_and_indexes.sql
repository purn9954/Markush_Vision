-- 019: Trigram GIN indexes and composite sort indexes for fast search & pagination at scale

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_persons_name_trgm
    ON persons USING gin (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_persons_location_trgm
    ON persons USING gin (location gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_persons_occupation_trgm
    ON persons USING gin (occupation gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_persons_user_updated
    ON persons (user_id, updated_at DESC)
    WHERE linked_to_person_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_media_files_user_created
    ON media_files (user_id, created_at DESC);
