-- Indexes to keep job listing and health worker-lag queries fast at scale
CREATE INDEX IF NOT EXISTS idx_processing_jobs_media_created
    ON processing_jobs (media_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_processing_jobs_status_created
    ON processing_jobs (status, created_at)
    WHERE status = 'queued';

