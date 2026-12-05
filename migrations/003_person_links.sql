CREATE TABLE IF NOT EXISTS person_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
    linked_person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
    relation TEXT NOT NULL DEFAULT 'related',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (person_id, linked_person_id),
    CHECK (person_id <> linked_person_id)
);

CREATE INDEX IF NOT EXISTS idx_person_links_person
    ON person_links (person_id, user_id);

