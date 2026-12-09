-- 009_wiki_sync_tracking.sql
-- Persistent Wikipedia sync state per person so bulk sync resumes after backend restarts

ALTER TABLE persons ADD COLUMN IF NOT EXISTS wiki_sync_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE persons ADD COLUMN IF NOT EXISTS wiki_synced_at TIMESTAMPTZ;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS wiki_sync_error TEXT;

CREATE INDEX IF NOT EXISTS idx_persons_wiki_sync ON persons(user_id, wiki_sync_status) WHERE linked_to_person_id IS NULL;

