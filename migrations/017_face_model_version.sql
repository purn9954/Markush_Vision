ALTER TABLE faces
    ADD COLUMN IF NOT EXISTS model_version TEXT NOT NULL DEFAULT 'arcface-legacy';

CREATE INDEX IF NOT EXISTS idx_faces_user_model_version
    ON faces (user_id, model_version);

