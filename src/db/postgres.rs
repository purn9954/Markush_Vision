use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{postgres::PgPoolOptions, FromRow, PgPool};
use uuid::Uuid;

use crate::error::AppResult;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct UserRecord {
    pub id: Uuid,
    pub external_id: String,
    pub display_name: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct MediaRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub media_type: String,
    pub original_filename: String,
    pub mime_type: String,
    pub storage_path: String,
    pub status: String,
    pub faces_detected: i32,
    pub error_message: Option<String>,
    #[sqlx(default)]
    pub sha256_hash: Option<String>,
    #[sqlx(default)]
    pub hash_verified_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PersonRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub name: Option<String>,
    pub bio: Option<String>,
    pub about: Option<String>,
    pub location: Option<String>,
    pub occupation: Option<String>,
    pub tags: Vec<String>,
    pub social_links: String,
    pub primary_face_path: String,
    pub face_count: i32,
    #[sqlx(default)]
    pub is_watchlist: bool,
    #[sqlx(default)]
    pub watchlist_reason: Option<String>,
    #[sqlx(default)]
    pub custom_fields: serde_json::Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PersonFileRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub person_id: Uuid,
    pub original_filename: String,
    pub mime_type: String,
    pub file_size: i64,
    pub storage_path: String,
    pub description: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct FaceRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub person_id: Uuid,
    pub media_id: Uuid,
    pub qdrant_point_id: Uuid,
    pub crop_path: String,
    pub bbox_x1: f32,
    pub bbox_y1: f32,
    pub bbox_x2: f32,
    pub bbox_y2: f32,
    pub det_confidence: f32,
    pub match_similarity: Option<f32>,
    pub frame_timestamp_ms: Option<i64>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct InvestigationRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub case_number: String,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub lead_officer: Option<String>,
    pub status: String,
    pub diagram_json: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct InvestigationPersonRecord {
    pub id: Uuid,
    pub investigation_id: Uuid,
    pub person_id: Uuid,
    pub match_status: String,
    pub similarity: Option<f32>,
    pub source_filename: Option<String>,
    pub note: Option<String>,
    pub name: Option<String>,
    pub primary_face_path: String,
    pub occupation: Option<String>,
    pub location: Option<String>,
    pub face_count: i32,
    #[sqlx(default)]
    pub is_watchlist: bool,
    #[sqlx(default)]
    pub watchlist_reason: Option<String>,
    #[sqlx(default)]
    pub custom_fields: serde_json::Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct InvestigationMediaRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub investigation_id: Uuid,
    pub original_filename: String,
    pub media_type: String,
    pub mime_type: String,
    pub storage_path: String,
    pub detections_json: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct InvestigationEventRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub investigation_id: Uuid,
    pub event_type: String,
    pub summary: String,
    pub metadata_json: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PersonInvestigationBadge {
    pub investigation_id: Uuid,
    pub case_number: String,
    pub title: String,
    pub status: String,
    pub match_status: String,
    pub similarity: Option<f32>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct InvestigationDocumentRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub investigation_id: Uuid,
    pub linked_person_id: Option<Uuid>,
    pub original_filename: String,
    pub mime_type: String,
    pub file_size: i64,
    pub storage_path: String,
    pub description: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct InvestigationNoteRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub investigation_id: Uuid,
    pub linked_person_id: Option<Uuid>,
    pub title: String,
    pub content: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct MediaSummaryRecord {
    pub total: i64,
    pub pending: i64,
    pub processing: i64,
    pub completed: i64,
    pub failed: i64,
    pub total_faces_detected: i64,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct DashboardStatsRecord {
    pub total_persons: i64,
    pub total_faces: i64,
    pub documented_persons: i64,
    pub media_total: i64,
    pub media_completed: i64,
    pub media_pending: i64,
    pub media_processing: i64,
    pub media_failed: i64,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct LinkedPersonRecord {
    pub linked_person_id: Uuid,
    pub name: Option<String>,
    pub primary_face_path: String,
    pub face_count: i32,
    pub location: Option<String>,
    pub relation: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct FaceWithMediaRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub person_id: Uuid,
    pub media_id: Uuid,
    pub qdrant_point_id: Uuid,
    pub crop_path: String,
    pub bbox_x1: f32,
    pub bbox_y1: f32,
    pub bbox_x2: f32,
    pub bbox_y2: f32,
    pub det_confidence: f32,
    pub match_similarity: Option<f32>,
    pub frame_timestamp_ms: Option<i64>,
    pub frame_path: Option<String>,
    pub quality_score: f32,
    pub model_version: String,
    pub created_at: DateTime<Utc>,
    pub media_type: String,
    pub original_filename: String,
}

#[derive(Debug, Clone, FromRow)]
pub struct ProcessingJobRecord {
    pub id: Uuid,
    pub media_id: Uuid,
    pub user_id: Uuid,
    pub attempts: i32,
    pub max_attempts: i32,
}

#[derive(Clone)]
pub struct PostgresRepo {
    pool: PgPool,
}

impl PostgresRepo {
    pub async fn connect(database_url: &str, max_connections: u32) -> AppResult<Self> {
        let pool = PgPoolOptions::new()
            .max_connections(max_connections)
            .min_connections(2)
            .acquire_timeout(std::time::Duration::from_secs(10))
            .idle_timeout(std::time::Duration::from_secs(300))
            .connect(database_url)
            .await?;

        // Ensure human past-details columns and person_links table exist without requiring a DB reset
        sqlx::query(
            r#"
            ALTER TABLE persons
                ADD COLUMN IF NOT EXISTS bio TEXT,
                ADD COLUMN IF NOT EXISTS about TEXT,
                ADD COLUMN IF NOT EXISTS location TEXT,
                ADD COLUMN IF NOT EXISTS occupation TEXT,
                ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}',
                ADD COLUMN IF NOT EXISTS social_links TEXT NOT NULL DEFAULT '[]',
                ADD COLUMN IF NOT EXISTS linked_to_person_id UUID REFERENCES persons(id) ON DELETE SET NULL
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS person_files (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
                original_filename TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                file_size BIGINT NOT NULL DEFAULT 0,
                storage_path TEXT NOT NULL,
                description TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS person_links (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
                linked_person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
                relation TEXT NOT NULL DEFAULT 'related',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (person_id, linked_person_id),
                CHECK (person_id <> linked_person_id)
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query("ALTER TABLE faces ADD COLUMN IF NOT EXISTS quality_score REAL NOT NULL DEFAULT 0.0")
            .execute(&pool)
            .await?;

        sqlx::query("ALTER TABLE faces ADD COLUMN IF NOT EXISTS frame_path TEXT")
            .execute(&pool)
            .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS investigations (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                case_number TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT,
                location TEXT,
                lead_officer TEXT,
                status TEXT NOT NULL DEFAULT 'active',
                diagram_json TEXT NOT NULL DEFAULT '{"nodes":[],"edges":[]}',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS investigation_persons (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
                person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
                match_status TEXT NOT NULL DEFAULT 'matched',
                similarity REAL,
                source_filename TEXT,
                note TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (investigation_id, person_id)
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS investigation_documents (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
                linked_person_id UUID REFERENCES persons(id) ON DELETE SET NULL,
                original_filename TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                file_size BIGINT NOT NULL DEFAULT 0,
                storage_path TEXT NOT NULL,
                description TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS investigation_notes (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
                linked_person_id UUID REFERENCES persons(id) ON DELETE SET NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query("ALTER TABLE persons ADD COLUMN IF NOT EXISTS is_watchlist BOOLEAN NOT NULL DEFAULT FALSE")
            .execute(&pool)
            .await?;
        sqlx::query("ALTER TABLE persons ADD COLUMN IF NOT EXISTS watchlist_reason TEXT")
            .execute(&pool)
            .await?;
        sqlx::query("ALTER TABLE persons ADD COLUMN IF NOT EXISTS wiki_sync_status TEXT NOT NULL DEFAULT 'pending'")
            .execute(&pool)
            .await?;
        sqlx::query("ALTER TABLE persons ADD COLUMN IF NOT EXISTS wiki_synced_at TIMESTAMPTZ")
            .execute(&pool)
            .await?;
        sqlx::query("ALTER TABLE persons ADD COLUMN IF NOT EXISTS wiki_sync_error TEXT")
            .execute(&pool)
            .await?;
        sqlx::query(
            r#"
            UPDATE persons
            SET wiki_sync_status = 'synced',
                wiki_synced_at = COALESCE(wiki_synced_at, updated_at)
            WHERE wiki_sync_status = 'pending'
              AND ('wikipedia' = ANY(tags) OR bio LIKE '%=== STRUCTURED PROFILE FACTS ===%')
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS investigation_media (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
                original_filename TEXT NOT NULL,
                media_type TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                storage_path TEXT NOT NULL,
                detections_json TEXT NOT NULL DEFAULT '[]',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS investigation_events (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
                event_type TEXT NOT NULL,
                summary TEXT NOT NULL,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query("ALTER TABLE persons ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE")
            .execute(&pool)
            .await?;

        sqlx::query("ALTER TABLE persons ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ")
            .execute(&pool)
            .await?;

        sqlx::query("CREATE EXTENSION IF NOT EXISTS pgcrypto")
            .execute(&pool)
            .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS auth_config (
                id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
                admin_name TEXT NOT NULL DEFAULT 'Admin',
                auth_mode TEXT NOT NULL DEFAULT 'face_or_password',
                password_hash TEXT,
                admin_face_embedding REAL[],
                admin_face_preview TEXT,
                admin_person_id UUID,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query("ALTER TABLE auth_config ADD COLUMN IF NOT EXISTS admin_person_id UUID")
            .execute(&pool)
            .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS auth_sessions (
                token_hash TEXT PRIMARY KEY,
                expires_at TIMESTAMPTZ NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS auth_face_challenges (
                id UUID PRIMARY KEY,
                instruction TEXT NOT NULL,
                expires_at TIMESTAMPTZ NOT NULL,
                used BOOLEAN NOT NULL DEFAULT FALSE,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS auth_rate_limits (
                ip_key TEXT PRIMARY KEY,
                failed_count INT NOT NULL DEFAULT 0,
                locked_until TIMESTAMPTZ,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE INDEX IF NOT EXISTS idx_faces_person_created_covering
            ON faces (person_id, created_at DESC)
            INCLUDE (crop_path, quality_score, det_confidence)
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            ALTER TABLE media_files
                ADD COLUMN IF NOT EXISTS sha256_hash VARCHAR(64),
                ADD COLUMN IF NOT EXISTS hash_verified_at TIMESTAMPTZ
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_media_files_sha256_unique ON media_files (sha256_hash) WHERE sha256_hash IS NOT NULL",
        )
        .execute(&pool)
        .await?;

        sqlx::query("ALTER TABLE persons ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb")
            .execute(&pool)
            .await?;

        sqlx::query("ALTER TABLE auth_config ADD COLUMN IF NOT EXISTS custom_field_schema JSONB NOT NULL DEFAULT '[]'::jsonb")
            .execute(&pool)
            .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS watchlists (
                id UUID PRIMARY KEY,
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query("CREATE INDEX IF NOT EXISTS idx_watchlists_user ON watchlists (user_id)")
            .execute(&pool)
            .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS cctv_sightings (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                camera_id UUID NOT NULL,
                camera_name TEXT NOT NULL,
                person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
                similarity REAL NOT NULL,
                snapshot_url TEXT,
                seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            "CREATE INDEX IF NOT EXISTS idx_cctv_sightings_person ON cctv_sightings (user_id, person_id, seen_at DESC)",
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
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
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS unknown_cluster_members (
                cluster_id UUID NOT NULL REFERENCES unknown_clusters(id) ON DELETE CASCADE,
                person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
                similarity REAL NOT NULL DEFAULT 1.0,
                PRIMARY KEY (cluster_id, person_id)
            )
            "#,
        )
        .execute(&pool)
        .await?;

        if sqlx::query("CREATE EXTENSION IF NOT EXISTS pg_trgm").execute(&pool).await.is_ok() {
            let _ = sqlx::query("CREATE INDEX IF NOT EXISTS idx_persons_name_trgm ON persons USING gin (name gin_trgm_ops)").execute(&pool).await;
            let _ = sqlx::query("CREATE INDEX IF NOT EXISTS idx_persons_location_trgm ON persons USING gin (location gin_trgm_ops)").execute(&pool).await;
            let _ = sqlx::query("CREATE INDEX IF NOT EXISTS idx_persons_occupation_trgm ON persons USING gin (occupation gin_trgm_ops)").execute(&pool).await;
        }
        let _ = sqlx::query("CREATE INDEX IF NOT EXISTS idx_persons_user_updated ON persons (user_id, updated_at DESC) WHERE linked_to_person_id IS NULL").execute(&pool).await;
        let _ = sqlx::query("CREATE INDEX IF NOT EXISTS idx_media_files_user_created ON media_files (user_id, created_at DESC)").execute(&pool).await;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS watchlist_members (
                watchlist_id UUID NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
                person_id UUID NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
                added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (watchlist_id, person_id)
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            r#"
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
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query("CREATE INDEX IF NOT EXISTS idx_cameras_user ON cameras (user_id)")
            .execute(&pool)
            .await?;

        sqlx::query(
            r#"
            CREATE TABLE IF NOT EXISTS audit_log (
                id BIGSERIAL PRIMARY KEY,
                user_id TEXT NOT NULL,
                actor_ip TEXT,
                action TEXT NOT NULL,
                target_type TEXT,
                target_id UUID,
                metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::query(
            "CREATE INDEX IF NOT EXISTS idx_audit_user_time ON audit_log (user_id, created_at DESC)",
        )
        .execute(&pool)
        .await?;

        Ok(Self { pool })
    }

    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    pub async fn health_check(&self) -> AppResult<()> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }

    /// Upsert user by external_id so 500+ frontend users can authenticate seamlessly.
    pub async fn ensure_user(&self, external_id: &str) -> AppResult<UserRecord> {
        let user = sqlx::query_as::<_, UserRecord>(
            r#"
            INSERT INTO users (external_id)
            VALUES ($1)
            ON CONFLICT (external_id) DO UPDATE SET external_id = EXCLUDED.external_id
            RETURNING id, external_id, display_name, created_at
            "#,
        )
        .bind(external_id)
        .fetch_one(&self.pool)
        .await?;

        Ok(user)
    }

    /// Create media record and enqueue a background processing job atomically.
    pub async fn create_media_and_job(
        &self,
        user_id: Uuid,
        media_type: &str,
        original_filename: &str,
        mime_type: &str,
        storage_path: &str,
    ) -> AppResult<(MediaRecord, Uuid)> {
        let mut tx = self.pool.begin().await?;

        let media = sqlx::query_as::<_, MediaRecord>(
            r#"
            INSERT INTO media_files (user_id, media_type, original_filename, mime_type, storage_path)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id, user_id, media_type, original_filename, mime_type, storage_path,
                      status, faces_detected, error_message, created_at, updated_at
            "#,
        )
        .bind(user_id)
        .bind(media_type)
        .bind(original_filename)
        .bind(mime_type)
        .bind(storage_path)
        .fetch_one(&mut *tx)
        .await?;

        let job_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO processing_jobs (media_id, user_id)
            VALUES ($1, $2)
            RETURNING id
            "#,
        )
        .bind(media.id)
        .bind(user_id)
        .fetch_one(&mut *tx)
        .await?;

        tx.commit().await?;
        Ok((media, job_id))
    }

    pub async fn create_completed_media(
        &self,
        user_id: Uuid,
        media_type: &str,
        original_filename: &str,
        mime_type: &str,
        storage_path: &str,
        faces_detected: i32,
    ) -> AppResult<MediaRecord> {
        let media = sqlx::query_as::<_, MediaRecord>(
            r#"
            INSERT INTO media_files (
                user_id, media_type, original_filename, mime_type, storage_path,
                status, faces_detected
            )
            VALUES ($1, $2, $3, $4, $5, 'completed', $6)
            RETURNING id, user_id, media_type, original_filename, mime_type, storage_path,
                      status, faces_detected, error_message, created_at, updated_at
            "#,
        )
        .bind(user_id)
        .bind(media_type)
        .bind(original_filename)
        .bind(mime_type)
        .bind(storage_path)
        .bind(faces_detected)
        .fetch_one(&self.pool)
        .await?;

        Ok(media)
    }

    /// Bulk-insert thousands of media files and processing jobs in fast SQL batches.
    pub async fn bulk_create_media_and_jobs(
        &self,
        user_id: Uuid,
        items: &[(String, String, String, String)], // (media_type, filename, mime_type, storage_path)
    ) -> AppResult<usize> {
        if items.is_empty() {
            return Ok(0);
        }

        let mut total_inserted = 0usize;
        for chunk in items.chunks(2000) {
            let mut tx = self.pool.begin().await?;

            let media_types: Vec<&str> = chunk.iter().map(|i| i.0.as_str()).collect();
            let filenames: Vec<&str> = chunk.iter().map(|i| i.1.as_str()).collect();
            let mimes: Vec<&str> = chunk.iter().map(|i| i.2.as_str()).collect();
            let paths: Vec<&str> = chunk.iter().map(|i| i.3.as_str()).collect();

            let inserted_ids: Vec<Uuid> = sqlx::query_scalar(
                r#"
                INSERT INTO media_files (user_id, media_type, original_filename, mime_type, storage_path)
                SELECT $1, t, f, m, p
                FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[]) AS u(t, f, m, p)
                RETURNING id
                "#,
            )
            .bind(user_id)
            .bind(&media_types)
            .bind(&filenames)
            .bind(&mimes)
            .bind(&paths)
            .fetch_all(&mut *tx)
            .await?;

            sqlx::query(
                r#"
                INSERT INTO processing_jobs (media_id, user_id)
                SELECT id, $1
                FROM UNNEST($2::uuid[]) AS u(id)
                "#,
            )
            .bind(user_id)
            .bind(&inserted_ids)
            .execute(&mut *tx)
            .await?;

            tx.commit().await?;
            total_inserted += inserted_ids.len();
        }

        Ok(total_inserted)
    }

    pub async fn get_media_summary(&self, user_id: Uuid) -> AppResult<MediaSummaryRecord> {
        let summary = sqlx::query_as::<_, MediaSummaryRecord>(
            r#"
            SELECT
                COUNT(*)::BIGINT AS total,
                COUNT(*) FILTER (WHERE status = 'pending')::BIGINT AS pending,
                COUNT(*) FILTER (WHERE status = 'processing')::BIGINT AS processing,
                COUNT(*) FILTER (WHERE status = 'completed')::BIGINT AS completed,
                COUNT(*) FILTER (WHERE status = 'failed')::BIGINT AS failed,
                COALESCE(SUM(faces_detected), 0)::BIGINT AS total_faces_detected
            FROM media_files
            WHERE user_id = $1
            "#,
        )
        .bind(user_id)
        .fetch_one(&self.pool)
        .await?;

        Ok(summary)
    }

    pub async fn get_dashboard_stats(&self, user_id: Uuid) -> AppResult<DashboardStatsRecord> {
        let stats = sqlx::query_as::<_, DashboardStatsRecord>(
            r#"
            SELECT
                (SELECT COUNT(*)::BIGINT FROM persons WHERE user_id = $1 AND linked_to_person_id IS NULL) AS total_persons,
                (SELECT COUNT(*)::BIGINT FROM faces WHERE user_id = $1) AS total_faces,
                (SELECT COUNT(*)::BIGINT FROM persons
                 WHERE user_id = $1
                   AND linked_to_person_id IS NULL
                   AND ((name IS NOT NULL AND name <> '') OR (bio IS NOT NULL AND bio <> ''))
                ) AS documented_persons,
                (SELECT COUNT(*)::BIGINT FROM media_files WHERE user_id = $1) AS media_total,
                (SELECT COUNT(*)::BIGINT FROM media_files WHERE user_id = $1 AND status = 'completed') AS media_completed,
                (SELECT COUNT(*)::BIGINT FROM media_files WHERE user_id = $1 AND status = 'pending') AS media_pending,
                (SELECT COUNT(*)::BIGINT FROM media_files WHERE user_id = $1 AND status = 'processing') AS media_processing,
                (SELECT COUNT(*)::BIGINT FROM media_files WHERE user_id = $1 AND status = 'failed') AS media_failed
            "#,
        )
        .bind(user_id)
        .fetch_one(&self.pool)
        .await?;

        Ok(stats)
    }

    pub async fn get_media(&self, media_id: Uuid, user_id: Uuid) -> AppResult<Option<MediaRecord>> {
        let rec = sqlx::query_as::<_, MediaRecord>(
            r#"
            SELECT id, user_id, media_type, original_filename, mime_type, storage_path,
                   status, faces_detected, error_message, sha256_hash, hash_verified_at, created_at, updated_at
            FROM media_files
            WHERE id = $1 AND user_id = $2
            "#,
        )
        .bind(media_id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;

        Ok(rec)
    }

    pub async fn get_media_by_id(&self, media_id: Uuid) -> AppResult<Option<MediaRecord>> {
        let rec = sqlx::query_as::<_, MediaRecord>(
            r#"
            SELECT id, user_id, media_type, original_filename, mime_type, storage_path,
                   status, faces_detected, error_message, sha256_hash, hash_verified_at, created_at, updated_at
            FROM media_files
            WHERE id = $1
            "#,
        )
        .bind(media_id)
        .fetch_optional(&self.pool)
        .await?;

        Ok(rec)
    }

    /// Claim the next queued job safely across concurrent workers using SKIP LOCKED.
    pub async fn claim_next_job(&self) -> AppResult<Option<ProcessingJobRecord>> {
        let job = sqlx::query_as::<_, ProcessingJobRecord>(
            r#"
            UPDATE processing_jobs
            SET status = 'running',
                attempts = attempts + 1,
                started_at = NOW()
            WHERE id = (
                SELECT id FROM processing_jobs
                WHERE status = 'queued'
                ORDER BY created_at ASC
                FOR UPDATE SKIP LOCKED
                LIMIT 1
            )
            RETURNING id, media_id, user_id, attempts, max_attempts
            "#,
        )
        .fetch_optional(&self.pool)
        .await?;

        Ok(job)
    }

    pub async fn mark_media_processing(&self, media_id: Uuid) -> AppResult<()> {
        sqlx::query("UPDATE media_files SET status = 'processing', updated_at = NOW() WHERE id = $1")
            .bind(media_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn complete_job(&self, job_id: Uuid, media_id: Uuid, faces_detected: i32) -> AppResult<()> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "UPDATE processing_jobs SET status = 'completed', finished_at = NOW() WHERE id = $1",
        )
        .bind(job_id)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            "UPDATE media_files SET status = 'completed', faces_detected = $2, updated_at = NOW() WHERE id = $1",
        )
        .bind(media_id)
        .bind(faces_detected)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;
        Ok(())
    }

    pub async fn fail_job(&self, job: &ProcessingJobRecord, error_msg: &str) -> AppResult<()> {
        let mut tx = self.pool.begin().await?;
        let next_status = if job.attempts < job.max_attempts {
            "queued"
        } else {
            "failed"
        };

        sqlx::query(
            "UPDATE processing_jobs SET status = $2, last_error = $3, finished_at = NOW() WHERE id = $1",
        )
        .bind(job.id)
        .bind(next_status)
        .bind(error_msg)
        .execute(&mut *tx)
        .await?;

        if next_status == "failed" {
            sqlx::query(
                "UPDATE media_files SET status = 'failed', error_message = $2, updated_at = NOW() WHERE id = $1",
            )
            .bind(job.media_id)
            .bind(error_msg)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;
        Ok(())
    }

    /// Create a brand-new person profile with a pre-generated UUID when an unseen face is encountered.
    pub async fn create_person_with_id(
        &self,
        person_id: Uuid,
        user_id: Uuid,
        primary_face_path: &str,
    ) -> AppResult<PersonRecord> {
        let person = sqlx::query_as::<_, PersonRecord>(
            r#"
            INSERT INTO persons (id, user_id, primary_face_path, face_count)
            VALUES ($1, $2, $3, 0)
            RETURNING id, user_id, name, bio, about, location, occupation, tags, social_links,
                      primary_face_path, face_count, created_at, updated_at
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .bind(primary_face_path)
        .fetch_one(&self.pool)
        .await?;

        Ok(person)
    }

    /// Optional manual person creation with optional initial details.
    pub async fn create_manual_person(
        &self,
        person_id: Uuid,
        user_id: Uuid,
        name: Option<&str>,
        bio: Option<&str>,
        location: Option<&str>,
        occupation: Option<&str>,
        tags: &[String],
        primary_face_path: &str,
    ) -> AppResult<PersonRecord> {
        let person = sqlx::query_as::<_, PersonRecord>(
            r#"
            INSERT INTO persons (id, user_id, name, bio, location, occupation, tags, primary_face_path, face_count)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0)
            RETURNING id, user_id, name, bio, about, location, occupation, tags, social_links,
                      primary_face_path, face_count, is_watchlist, watchlist_reason, created_at, updated_at
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .bind(name)
        .bind(bio)
        .bind(location)
        .bind(occupation)
        .bind(tags)
        .bind(primary_face_path)
        .fetch_one(&self.pool)
        .await?;

        Ok(person)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn insert_face(
        &self,
        user_id: Uuid,
        person_id: Uuid,
        media_id: Uuid,
        qdrant_point_id: Uuid,
        crop_path: &str,
        bbox: [f32; 4],
        det_confidence: f32,
        match_similarity: Option<f32>,
        frame_timestamp_ms: Option<i64>,
        frame_path: Option<&str>,
        quality_score: f32,
        model_version: &str,
    ) -> AppResult<FaceRecord> {
        let mut tx = self.pool.begin().await?;

        let face = sqlx::query_as::<_, FaceRecord>(
            r#"
            INSERT INTO faces (
                user_id, person_id, media_id, qdrant_point_id, crop_path,
                bbox_x1, bbox_y1, bbox_x2, bbox_y2,
                det_confidence, match_similarity, frame_timestamp_ms, frame_path, quality_score, model_version
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            RETURNING id, user_id, person_id, media_id, qdrant_point_id, crop_path,
                      bbox_x1, bbox_y1, bbox_x2, bbox_y2,
                      det_confidence, match_similarity, frame_timestamp_ms, created_at
            "#,
        )
        .bind(user_id)
        .bind(person_id)
        .bind(media_id)
        .bind(qdrant_point_id)
        .bind(crop_path)
        .bind(bbox[0])
        .bind(bbox[1])
        .bind(bbox[2])
        .bind(bbox[3])
        .bind(det_confidence)
        .bind(match_similarity)
        .bind(frame_timestamp_ms)
        .bind(frame_path)
        .bind(quality_score)
        .bind(model_version)
        .fetch_one(&mut *tx)
        .await?;

        // Promote to primary avatar only if this face is sharper/higher quality than current best
        let best_existing: Option<f32> = sqlx::query_scalar(
            "SELECT MAX(quality_score) FROM faces WHERE person_id = $1 AND id <> $2",
        )
        .bind(person_id)
        .bind(face.id)
        .fetch_optional(&mut *tx)
        .await?
        .flatten();

        let promote_avatar = best_existing.map(|b| quality_score > b).unwrap_or(true);

        if promote_avatar {
            sqlx::query(
                "UPDATE persons SET face_count = face_count + 1, primary_face_path = $2, updated_at = NOW() WHERE id = $1",
            )
            .bind(person_id)
            .bind(crop_path)
            .execute(&mut *tx)
            .await?;
        } else {
            sqlx::query(
                "UPDATE persons SET face_count = face_count + 1, updated_at = NOW() WHERE id = $1",
            )
            .bind(person_id)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;
        Ok(face)
    }

    pub async fn list_persons(
        &self,
        user_id: Uuid,
        query: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> AppResult<Vec<PersonRecord>> {
        let pattern = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{s}%"));

        let rows = sqlx::query_as::<_, PersonRecord>(
            r#"
            SELECT p.id, p.user_id, p.name, p.bio, p.about, p.location, p.occupation, p.tags, p.social_links,
                   p.primary_face_path,
                   (p.face_count + COALESCE((
                       SELECT SUM(c.face_count)::INT
                       FROM persons c
                       WHERE c.linked_to_person_id = p.id AND c.user_id = $1
                   ), 0)) AS face_count,
                   p.is_watchlist, p.watchlist_reason, p.custom_fields,
                   p.created_at, p.updated_at
            FROM persons p
            WHERE p.user_id = $1
              AND p.linked_to_person_id IS NULL
              AND (
                $2::TEXT IS NULL
                OR p.name ILIKE $2
                OR p.bio ILIKE $2
                OR p.about ILIKE $2
                OR p.location ILIKE $2
                OR p.occupation ILIKE $2
                OR p.social_links ILIKE $2
              )
            ORDER BY p.updated_at DESC
            LIMIT $3 OFFSET $4
            "#,
        )
        .bind(user_id)
        .bind(pattern)
        .bind(limit)
        .bind(offset)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    pub async fn list_persons_cursor(
        &self,
        user_id: Uuid,
        query: Option<&str>,
        limit: i64,
        cursor: Option<(chrono::DateTime<chrono::Utc>, Uuid)>,
    ) -> AppResult<Vec<PersonRecord>> {
        let pattern = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{s}%"));
        let (cursor_ts, cursor_id) = match cursor {
            Some((ts, id)) => (Some(ts), Some(id)),
            None => (None, None),
        };

        let rows = sqlx::query_as::<_, PersonRecord>(
            r#"
            SELECT p.id, p.user_id, p.name, p.bio, p.about, p.location, p.occupation, p.tags, p.social_links,
                   p.primary_face_path,
                   (p.face_count + COALESCE((
                       SELECT SUM(c.face_count)::INT
                       FROM persons c
                       WHERE c.linked_to_person_id = p.id AND c.user_id = $1
                   ), 0)) AS face_count,
                   p.is_watchlist, p.watchlist_reason, p.custom_fields,
                   p.created_at, p.updated_at
            FROM persons p
            WHERE p.user_id = $1
              AND p.linked_to_person_id IS NULL
              AND (
                $2::TEXT IS NULL
                OR p.name ILIKE $2
                OR p.bio ILIKE $2
                OR p.about ILIKE $2
                OR p.location ILIKE $2
                OR p.occupation ILIKE $2
                OR p.social_links ILIKE $2
              )
              AND ($4::TIMESTAMPTZ IS NULL OR (p.updated_at, p.id) < ($4, $5))
            ORDER BY p.updated_at DESC, p.id DESC
            LIMIT $3
            "#,
        )
        .bind(user_id)
        .bind(pattern)
        .bind(limit)
        .bind(cursor_ts)
        .bind(cursor_id)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    pub async fn get_person(&self, person_id: Uuid, user_id: Uuid) -> AppResult<Option<PersonRecord>> {
        let row = sqlx::query_as::<_, PersonRecord>(
            r#"
            SELECT id, user_id, name, bio, about, location, occupation, tags, social_links,
                   primary_face_path, face_count, is_watchlist, watchlist_reason, custom_fields, created_at, updated_at
            FROM persons
            WHERE id = $1 AND user_id = $2
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;

        Ok(row)
    }

    pub async fn list_faces_for_person(
        &self,
        person_id: Uuid,
        user_id: Uuid,
        limit: i64,
        offset: i64,
    ) -> AppResult<Vec<FaceWithMediaRecord>> {
        let rows = sqlx::query_as::<_, FaceWithMediaRecord>(
            r#"
            SELECT f.id, f.user_id, f.person_id, f.media_id, f.qdrant_point_id, f.crop_path,
                   f.bbox_x1, f.bbox_y1, f.bbox_x2, f.bbox_y2,
                   f.det_confidence, f.match_similarity, f.frame_timestamp_ms, f.frame_path, f.quality_score, f.model_version, f.created_at,
                   m.media_type, m.original_filename
            FROM faces f
            JOIN media_files m ON m.id = f.media_id
            WHERE f.user_id = $2
              AND (
                f.person_id = $1
                OR f.person_id IN (
                    SELECT id FROM persons WHERE linked_to_person_id = $1 AND user_id = $2
                )
              )
            ORDER BY f.created_at DESC
            LIMIT $3 OFFSET $4
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .bind(limit)
        .bind(offset)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn update_person_details(
        &self,
        person_id: Uuid,
        user_id: Uuid,
        name: Option<&str>,
        bio: Option<&str>,
        about: Option<&str>,
        location: Option<&str>,
        occupation: Option<&str>,
        tags: Option<&[String]>,
        social_links: Option<&str>,
    ) -> AppResult<Option<PersonRecord>> {
        let row = sqlx::query_as::<_, PersonRecord>(
            r#"
            UPDATE persons
            SET name = COALESCE($3, name),
                bio = COALESCE($4, bio),
                about = COALESCE($5, about),
                location = COALESCE($6, location),
                occupation = COALESCE($7, occupation),
                tags = COALESCE($8, tags),
                social_links = COALESCE($9, social_links),
                updated_at = NOW()
            WHERE id = $1 AND user_id = $2
            RETURNING id, user_id, name, bio, about, location, occupation, tags, social_links,
                      primary_face_path, face_count, is_watchlist, watchlist_reason, custom_fields, created_at, updated_at
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .bind(name)
        .bind(bio)
        .bind(about)
        .bind(location)
        .bind(occupation)
        .bind(tags)
        .bind(social_links)
        .fetch_optional(&self.pool)
        .await?;

        Ok(row)
    }

    pub async fn update_person_custom_fields(
        &self,
        person_id: Uuid,
        user_id: Uuid,
        custom_fields: &serde_json::Value,
    ) -> AppResult<()> {
        sqlx::query(
            "UPDATE persons SET custom_fields = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2",
        )
        .bind(person_id)
        .bind(user_id)
        .bind(custom_fields)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn get_custom_field_schema(&self) -> AppResult<Vec<String>> {
        sqlx::query("INSERT INTO auth_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING")
            .execute(&self.pool)
            .await?;
        let val: serde_json::Value = sqlx::query_scalar(
            "SELECT COALESCE(custom_field_schema, '[]'::jsonb) FROM auth_config WHERE id = 1",
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(serde_json::from_value(val).unwrap_or_default())
    }

    pub async fn set_custom_field_schema(&self, fields: &[String]) -> AppResult<Vec<String>> {
        sqlx::query("INSERT INTO auth_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING")
            .execute(&self.pool)
            .await?;
        let cleaned: Vec<String> = fields
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let val = serde_json::to_value(&cleaned).unwrap_or_else(|_| serde_json::json!([]));
        sqlx::query("UPDATE auth_config SET custom_field_schema = $1, updated_at = NOW() WHERE id = 1")
            .bind(val)
            .execute(&self.pool)
            .await?;
        Ok(cleaned)
    }

    pub async fn bulk_delete_persons(
        &self,
        user_id: Uuid,
        ids: &[Uuid],
    ) -> AppResult<(u64, Vec<Uuid>, Vec<String>)> {
        if ids.is_empty() {
            return Ok((0, Vec::new(), Vec::new()));
        }
        let mut tx = self.pool.begin().await?;

        let face_rows: Vec<(Uuid, String)> = sqlx::query_as(
            "SELECT qdrant_point_id, crop_path FROM faces WHERE user_id = $1 AND person_id = ANY($2)",
        )
        .bind(user_id)
        .bind(ids)
        .fetch_all(&mut *tx)
        .await?;

        let point_ids: Vec<Uuid> = face_rows.iter().map(|(pid, _)| *pid).collect();
        let crop_paths: Vec<String> = face_rows.into_iter().map(|(_, p)| p).collect();

        sqlx::query("DELETE FROM faces WHERE user_id = $1 AND person_id = ANY($2)")
            .bind(user_id)
            .bind(ids)
            .execute(&mut *tx)
            .await?;

        let res = sqlx::query("DELETE FROM persons WHERE user_id = $1 AND id = ANY($2)")
            .bind(user_id)
            .bind(ids)
            .execute(&mut *tx)
            .await?;

        tx.commit().await?;
        Ok((res.rows_affected(), point_ids, crop_paths))
    }

    pub async fn bulk_merge_persons(
        &self,
        user_id: Uuid,
        ids: &[Uuid],
        target_id: Uuid,
    ) -> AppResult<Vec<Uuid>> {
        let source_ids: Vec<Uuid> = ids.iter().copied().filter(|id| *id != target_id).collect();
        if source_ids.is_empty() {
            return Ok(Vec::new());
        }

        let mut tx = self.pool.begin().await?;

        let exists: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM persons WHERE id = $1 AND user_id = $2",
        )
        .bind(target_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;

        if exists.is_none() {
            return Err(crate::error::AppError::NotFound(format!(
                "Target person {target_id} not found"
            )));
        }

        let point_ids: Vec<Uuid> = sqlx::query_scalar(
            "SELECT qdrant_point_id FROM faces WHERE user_id = $1 AND person_id = ANY($2)",
        )
        .bind(user_id)
        .bind(&source_ids)
        .fetch_all(&mut *tx)
        .await?;

        sqlx::query(
            "UPDATE faces SET person_id = $1 WHERE user_id = $2 AND person_id = ANY($3)",
        )
        .bind(target_id)
        .bind(user_id)
        .bind(&source_ids)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"
            INSERT INTO investigation_persons (user_id, investigation_id, person_id, match_status, similarity, source_filename, note)
            SELECT DISTINCT ON (investigation_id)
                user_id, investigation_id, $1, match_status, similarity, source_filename, note
            FROM investigation_persons
            WHERE user_id = $2 AND person_id = ANY($3)
            ON CONFLICT (investigation_id, person_id) DO NOTHING
            "#,
        )
        .bind(target_id)
        .bind(user_id)
        .bind(&source_ids)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            "DELETE FROM investigation_persons WHERE user_id = $1 AND person_id = ANY($2)",
        )
        .bind(user_id)
        .bind(&source_ids)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            "UPDATE persons SET linked_to_person_id = $1, face_count = 0, updated_at = NOW() WHERE user_id = $2 AND id = ANY($3)",
        )
        .bind(target_id)
        .bind(user_id)
        .bind(&source_ids)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"
            UPDATE persons
            SET face_count = (SELECT COUNT(*)::INT FROM faces WHERE person_id = $1),
                updated_at = NOW()
            WHERE id = $1 AND user_id = $2
            "#,
        )
        .bind(target_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;
        Ok(point_ids)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn insert_person_file(
        &self,
        id: Uuid,
        user_id: Uuid,
        person_id: Uuid,
        original_filename: &str,
        mime_type: &str,
        file_size: i64,
        storage_path: &str,
        description: Option<&str>,
    ) -> AppResult<PersonFileRecord> {
        let rec = sqlx::query_as::<_, PersonFileRecord>(
            r#"
            INSERT INTO person_files (
                id, user_id, person_id, original_filename, mime_type, file_size, storage_path, description
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING id, user_id, person_id, original_filename, mime_type, file_size, storage_path, description, created_at
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(person_id)
        .bind(original_filename)
        .bind(mime_type)
        .bind(file_size)
        .bind(storage_path)
        .bind(description)
        .fetch_one(&self.pool)
        .await?;

        Ok(rec)
    }

    pub async fn list_person_files(
        &self,
        person_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Vec<PersonFileRecord>> {
        let rows = sqlx::query_as::<_, PersonFileRecord>(
            r#"
            SELECT id, user_id, person_id, original_filename, mime_type, file_size, storage_path, description, created_at
            FROM person_files
            WHERE person_id = $1 AND user_id = $2
            ORDER BY created_at DESC
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    pub async fn delete_person_file(
        &self,
        file_id: Uuid,
        person_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Option<String>> {
        let path: Option<String> = sqlx::query_scalar(
            "DELETE FROM person_files WHERE id = $1 AND person_id = $2 AND user_id = $3 RETURNING storage_path",
        )
        .bind(file_id)
        .bind(person_id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;

        Ok(path)
    }

    /// Delete a person profile and all its faces, returning Qdrant point IDs & crop paths for cleanup.
    pub async fn delete_person(
        &self,
        person_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Option<(Vec<Uuid>, Vec<String>)>> {
        let mut tx = self.pool.begin().await?;

        let rows: Vec<(Uuid, String)> = sqlx::query_as(
            "SELECT qdrant_point_id, crop_path FROM faces WHERE person_id = $1 AND user_id = $2",
        )
        .bind(person_id)
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;

        let file_paths: Vec<String> = sqlx::query_scalar(
            "SELECT storage_path FROM person_files WHERE person_id = $1 AND user_id = $2",
        )
        .bind(person_id)
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;

        let deleted = sqlx::query("DELETE FROM persons WHERE id = $1 AND user_id = $2")
            .bind(person_id)
            .bind(user_id)
            .execute(&mut *tx)
            .await?;

        tx.commit().await?;

        if deleted.rows_affected() == 0 {
            return Ok(None);
        }

        let point_ids = rows.iter().map(|(pid, _)| *pid).collect();
        let mut crop_paths: Vec<String> = rows.into_iter().map(|(_, path)| path).collect();
        crop_paths.extend(file_paths);
        Ok(Some((point_ids, crop_paths)))
    }

    /// Delete a single face appearance, decrementing face_count and updating primary_face_path if needed.
    pub async fn delete_face(
        &self,
        face_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Option<(Uuid, String)>> {
        let mut tx = self.pool.begin().await?;

        let deleted: Option<(Uuid, Uuid, String)> = sqlx::query_as(
            r#"
            DELETE FROM faces
            WHERE id = $1 AND user_id = $2
            RETURNING person_id, qdrant_point_id, crop_path
            "#,
        )
        .bind(face_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;

        let Some((person_id, qdrant_point_id, crop_path)) = deleted else {
            tx.rollback().await?;
            return Ok(None);
        };

        let next_crop: Option<String> = sqlx::query_scalar(
            "SELECT crop_path FROM faces WHERE person_id = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(person_id)
        .fetch_optional(&mut *tx)
        .await?;

        sqlx::query(
            r#"
            UPDATE persons
            SET face_count = GREATEST(face_count - 1, 0),
                primary_face_path = CASE
                    WHEN primary_face_path = $2 THEN COALESCE($3, '')
                    ELSE primary_face_path
                END,
                updated_at = NOW()
            WHERE id = $1
            "#,
        )
        .bind(person_id)
        .bind(&crop_path)
        .bind(next_crop)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;
        Ok(Some((qdrant_point_id, crop_path)))
    }

    /// Truncate all tables to start the system completely fresh.
    pub async fn reset_all(&self) -> AppResult<()> {
        sqlx::query("TRUNCATE TABLE faces, processing_jobs, persons, media_files, users CASCADE")
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Create a bidirectional link between two person profiles owned by the same user.
    pub async fn link_persons(
        &self,
        user_id: Uuid,
        person_id: Uuid,
        target_person_id: Uuid,
        relation: &str,
    ) -> AppResult<bool> {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::BIGINT FROM persons WHERE user_id = $1 AND id IN ($2, $3)",
        )
        .bind(user_id)
        .bind(person_id)
        .bind(target_person_id)
        .fetch_one(&self.pool)
        .await?;

        if count < 2 {
            return Ok(false);
        }

        let mut tx = self.pool.begin().await?;
        for (a, b) in [(person_id, target_person_id), (target_person_id, person_id)] {
            sqlx::query(
                r#"
                INSERT INTO person_links (user_id, person_id, linked_person_id, relation)
                VALUES ($1, $2, $3, $4)
                ON CONFLICT (person_id, linked_person_id)
                DO UPDATE SET relation = EXCLUDED.relation
                "#,
            )
            .bind(user_id)
            .bind(a)
            .bind(b)
            .bind(relation)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(true)
    }

    pub async fn list_linked_persons(
        &self,
        user_id: Uuid,
        person_id: Uuid,
    ) -> AppResult<Vec<LinkedPersonRecord>> {
        let rows = sqlx::query_as::<_, LinkedPersonRecord>(
            r#"
            SELECT
                p.id AS linked_person_id,
                p.name,
                p.primary_face_path,
                p.face_count,
                p.location,
                l.relation,
                l.created_at
            FROM person_links l
            JOIN persons p ON p.id = l.linked_person_id
            WHERE l.user_id = $1 AND l.person_id = $2
            ORDER BY l.created_at DESC
            "#,
        )
        .bind(user_id)
        .bind(person_id)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    pub async fn unlink_persons(
        &self,
        user_id: Uuid,
        person_id: Uuid,
        target_person_id: Uuid,
    ) -> AppResult<Vec<Uuid>> {
        let mut tx = self.pool.begin().await?;

        sqlx::query(
            r#"
            DELETE FROM person_links
            WHERE user_id = $1
              AND ((person_id = $2 AND linked_person_id = $3)
                OR (person_id = $3 AND linked_person_id = $2))
            "#,
        )
        .bind(user_id)
        .bind(person_id)
        .bind(target_person_id)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"
            UPDATE persons
            SET linked_to_person_id = NULL, updated_at = NOW()
            WHERE user_id = $1
              AND ((id = $3 AND linked_to_person_id = $2)
                OR (id = $2 AND linked_to_person_id = $3))
            "#,
        )
        .bind(user_id)
        .bind(person_id)
        .bind(target_person_id)
        .execute(&mut *tx)
        .await?;

        let target_points: Vec<Uuid> = sqlx::query_scalar(
            "SELECT qdrant_point_id FROM faces WHERE user_id = $1 AND person_id = $2",
        )
        .bind(user_id)
        .bind(target_person_id)
        .fetch_all(&mut *tx)
        .await?;

        tx.commit().await?;
        Ok(target_points)
    }

    /// Link `child_id` into `main_id` so `child_id` is hidden from the main list
    /// and all its faces appear inside `main_id`'s profile. Returns `child_id`'s Qdrant point IDs.
    pub async fn merge_person_into(
        &self,
        user_id: Uuid,
        main_id: Uuid,
        child_id: Uuid,
    ) -> AppResult<Option<Vec<Uuid>>> {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::BIGINT FROM persons WHERE user_id = $1 AND id IN ($2, $3)",
        )
        .bind(user_id)
        .bind(main_id)
        .bind(child_id)
        .fetch_one(&self.pool)
        .await?;

        if count < 2 {
            return Ok(None);
        }

        let mut tx = self.pool.begin().await?;

        // Link child_id into main_id
        sqlx::query(
            "UPDATE persons SET linked_to_person_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2",
        )
        .bind(user_id)
        .bind(child_id)
        .bind(main_id)
        .execute(&mut *tx)
        .await?;

        // Re-point any children that were previously linked to child_id directly to main_id
        sqlx::query(
            "UPDATE persons SET linked_to_person_id = $3 WHERE user_id = $1 AND linked_to_person_id = $2",
        )
        .bind(user_id)
        .bind(child_id)
        .bind(main_id)
        .execute(&mut *tx)
        .await?;

        for (a, b) in [(main_id, child_id), (child_id, main_id)] {
            sqlx::query(
                r#"
                INSERT INTO person_links (user_id, person_id, linked_person_id, relation)
                VALUES ($1, $2, $3, 'Same Person')
                ON CONFLICT (person_id, linked_person_id)
                DO UPDATE SET relation = 'Same Person'
                "#,
            )
            .bind(user_id)
            .bind(a)
            .bind(b)
            .execute(&mut *tx)
            .await?;
        }

        let point_ids: Vec<Uuid> = sqlx::query_scalar(
            "SELECT qdrant_point_id FROM faces WHERE user_id = $1 AND person_id = $2",
        )
        .bind(user_id)
        .bind(child_id)
        .fetch_all(&mut *tx)
        .await?;

        tx.commit().await?;
        Ok(Some(point_ids))
    }

    /// Resolve a person (if linked into a main profile, return the main profile).
    pub async fn get_resolved_person(
        &self,
        person_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Option<PersonRecord>> {
        let row = sqlx::query_as::<_, PersonRecord>(
            r#"
            SELECT p.id, p.user_id, p.name, p.bio, p.about, p.location, p.occupation, p.tags, p.social_links,
                   p.primary_face_path, p.face_count, p.is_watchlist, p.watchlist_reason, p.created_at, p.updated_at
            FROM persons orig
            JOIN persons p ON p.id = COALESCE(orig.linked_to_person_id, orig.id)
            WHERE orig.id = $1 AND orig.user_id = $2 AND p.user_id = $2
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;

        Ok(row)
    }

    pub async fn list_media(
        &self,
        user_id: Uuid,
        status: Option<&str>,
        media_type: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> AppResult<Vec<MediaRecord>> {
        let status_filter = status.map(str::trim).filter(|s| !s.is_empty());
        let type_filter = media_type.map(str::trim).filter(|s| !s.is_empty());

        let rows = sqlx::query_as::<_, MediaRecord>(
            r#"
            SELECT id, user_id, media_type, original_filename, mime_type, storage_path,
                   status, faces_detected, error_message, sha256_hash, hash_verified_at, created_at, updated_at
            FROM media_files
            WHERE user_id = $1
              AND ($2::TEXT IS NULL OR status = $2)
              AND ($3::TEXT IS NULL OR media_type = $3)
            ORDER BY created_at DESC
            LIMIT $4 OFFSET $5
            "#,
        )
        .bind(user_id)
        .bind(status_filter)
        .bind(type_filter)
        .bind(limit)
        .bind(offset)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    pub async fn list_media_cursor(
        &self,
        user_id: Uuid,
        status: Option<&str>,
        media_type: Option<&str>,
        limit: i64,
        cursor: Option<(chrono::DateTime<chrono::Utc>, Uuid)>,
    ) -> AppResult<Vec<MediaRecord>> {
        let status_filter = status.map(str::trim).filter(|s| !s.is_empty());
        let type_filter = media_type.map(str::trim).filter(|s| !s.is_empty());
        let (cursor_ts, cursor_id) = match cursor {
            Some((ts, id)) => (Some(ts), Some(id)),
            None => (None, None),
        };

        let rows = sqlx::query_as::<_, MediaRecord>(
            r#"
            SELECT id, user_id, media_type, original_filename, mime_type, storage_path,
                   status, faces_detected, error_message, sha256_hash, hash_verified_at, created_at, updated_at
            FROM media_files
            WHERE user_id = $1
              AND ($2::TEXT IS NULL OR status = $2)
              AND ($3::TEXT IS NULL OR media_type = $3)
              AND ($5::TIMESTAMPTZ IS NULL OR (created_at, id) < ($5, $6))
            ORDER BY created_at DESC, id DESC
            LIMIT $4
            "#,
        )
        .bind(user_id)
        .bind(status_filter)
        .bind(type_filter)
        .bind(limit)
        .bind(cursor_ts)
        .bind(cursor_id)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    pub async fn find_media_by_sha256(&self, sha256_hash: &str) -> AppResult<Option<Uuid>> {
        let id = sqlx::query_scalar("SELECT id FROM media_files WHERE sha256_hash = $1 LIMIT 1")
            .bind(sha256_hash)
            .fetch_optional(&self.pool)
            .await?;
        Ok(id)
    }

    pub async fn set_media_sha256_hash(&self, media_id: Uuid, sha256_hash: &str) -> AppResult<()> {
        sqlx::query("UPDATE media_files SET sha256_hash = $1, updated_at = NOW() WHERE id = $2")
            .bind(sha256_hash)
            .bind(media_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn mark_media_hash_verified(&self, media_id: Uuid) -> AppResult<DateTime<Utc>> {
        let ts: DateTime<Utc> = sqlx::query_scalar(
            "UPDATE media_files SET hash_verified_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING hash_verified_at",
        )
        .bind(media_id)
        .fetch_one(&self.pool)
        .await?;
        Ok(ts)
    }

    /// Delete a media file and all faces extracted from it, returning Qdrant point IDs, crop paths, and raw storage_path.
    pub async fn delete_media(
        &self,
        media_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Option<(Vec<Uuid>, Vec<String>, String)>> {
        let mut tx = self.pool.begin().await?;

        let storage_path: Option<String> = sqlx::query_scalar(
            "SELECT storage_path FROM media_files WHERE id = $1 AND user_id = $2",
        )
        .bind(media_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;

        let Some(storage_path) = storage_path else {
            tx.rollback().await?;
            return Ok(None);
        };

        let face_rows: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
            "SELECT person_id, qdrant_point_id, crop_path FROM faces WHERE media_id = $1 AND user_id = $2",
        )
        .bind(media_id)
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;

        sqlx::query("DELETE FROM media_files WHERE id = $1 AND user_id = $2")
            .bind(media_id)
            .bind(user_id)
            .execute(&mut *tx)
            .await?;

        // Decrement face_count for affected persons
        for (pid, _, _) in &face_rows {
            sqlx::query(
                "UPDATE persons SET face_count = GREATEST(face_count - 1, 0), updated_at = NOW() WHERE id = $1",
            )
            .bind(pid)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;

        let point_ids = face_rows.iter().map(|(_, q, _)| *q).collect();
        let crop_paths = face_rows.into_iter().map(|(_, _, c)| c).collect();
        Ok(Some((point_ids, crop_paths, storage_path)))
    }

    /// Clear previous faces for a media item and re-queue it for processing.
    pub async fn reprocess_media(
        &self,
        media_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Option<(Vec<Uuid>, Vec<String>, Uuid)>> {
        let mut tx = self.pool.begin().await?;

        let exists: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM media_files WHERE id = $1 AND user_id = $2",
        )
        .bind(media_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;

        if exists.is_none() {
            tx.rollback().await?;
            return Ok(None);
        }

        let old_faces: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
            "DELETE FROM faces WHERE media_id = $1 AND user_id = $2 RETURNING person_id, qdrant_point_id, crop_path",
        )
        .bind(media_id)
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;

        for (pid, _, _) in &old_faces {
            sqlx::query(
                "UPDATE persons SET face_count = GREATEST(face_count - 1, 0), updated_at = NOW() WHERE id = $1",
            )
            .bind(pid)
            .execute(&mut *tx)
            .await?;
        }

        sqlx::query(
            "UPDATE media_files SET status = 'pending', faces_detected = 0, error_message = NULL, updated_at = NOW() WHERE id = $1",
        )
        .bind(media_id)
        .execute(&mut *tx)
        .await?;

        let job_id: Uuid = sqlx::query_scalar(
            "INSERT INTO processing_jobs (media_id, user_id) VALUES ($1, $2) RETURNING id",
        )
        .bind(media_id)
        .bind(user_id)
        .fetch_one(&mut *tx)
        .await?;

        tx.commit().await?;

        let point_ids = old_faces.iter().map(|(_, q, _)| *q).collect();
        let crop_paths = old_faces.into_iter().map(|(_, _, c)| c).collect();
        Ok(Some((point_ids, crop_paths, job_id)))
    }

    pub async fn set_primary_avatar(
        &self,
        person_id: Uuid,
        user_id: Uuid,
        face_id: Uuid,
    ) -> AppResult<Option<PersonRecord>> {
        let crop_path: Option<String> = sqlx::query_scalar(
            r#"
            SELECT f.crop_path
            FROM faces f
            WHERE f.id = $1 AND f.user_id = $2
              AND (
                f.person_id = $3
                OR f.person_id IN (
                    SELECT id FROM persons WHERE linked_to_person_id = $3 AND user_id = $2
                )
              )
            "#,
        )
        .bind(face_id)
        .bind(user_id)
        .bind(person_id)
        .fetch_optional(&self.pool)
        .await?;

        let Some(crop_path) = crop_path else {
            return Ok(None);
        };

        let updated = sqlx::query_as::<_, PersonRecord>(
            r#"
            UPDATE persons
            SET primary_face_path = $3, updated_at = NOW()
            WHERE id = $1 AND user_id = $2
            RETURNING id, user_id, name, bio, about, location, occupation, tags, social_links,
                      primary_face_path, face_count, is_watchlist, watchlist_reason, created_at, updated_at
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .bind(crop_path)
        .fetch_optional(&self.pool)
        .await?;

        Ok(updated)
    }

    /// Return one representative Qdrant point ID per main person for duplicate scanning (single SQL query).
    pub async fn list_person_sample_points(
        &self,
        user_id: Uuid,
        limit: i64,
    ) -> AppResult<Vec<(PersonRecord, Uuid)>> {
        #[derive(sqlx::FromRow)]
        struct PersonWithPoint {
            #[sqlx(flatten)]
            person: PersonRecord,
            qdrant_point_id: Uuid,
        }

        let rows = sqlx::query_as::<_, PersonWithPoint>(
            r#"
            SELECT DISTINCT ON (p.id)
                   p.id, p.user_id, p.name, p.bio, p.about, p.location, p.occupation, p.tags, p.social_links,
                   p.primary_face_path, p.face_count, p.is_watchlist, p.watchlist_reason, p.created_at, p.updated_at,
                   f.qdrant_point_id
            FROM persons p
            JOIN faces f ON f.user_id = p.user_id AND f.person_id = p.id
            WHERE p.user_id = $1 AND p.linked_to_person_id IS NULL
            ORDER BY p.id, f.created_at DESC
            LIMIT $2
            "#,
        )
        .bind(user_id)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.into_iter().map(|r| (r.person, r.qdrant_point_id)).collect())
    }

    // --- Investigations ---

    #[allow(clippy::too_many_arguments)]
    pub async fn create_investigation(
        &self,
        user_id: Uuid,
        case_number: &str,
        title: &str,
        description: Option<&str>,
        location: Option<&str>,
        lead_officer: Option<&str>,
        status: &str,
    ) -> AppResult<InvestigationRecord> {
        let rec = sqlx::query_as::<_, InvestigationRecord>(
            r#"
            INSERT INTO investigations (user_id, case_number, title, description, location, lead_officer, status)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id, user_id, case_number, title, description, location, lead_officer, status, diagram_json, created_at, updated_at
            "#,
        )
        .bind(user_id)
        .bind(case_number)
        .bind(title)
        .bind(description)
        .bind(location)
        .bind(lead_officer)
        .bind(status)
        .fetch_one(&self.pool)
        .await?;
        Ok(rec)
    }

    pub async fn list_investigations(&self, user_id: Uuid) -> AppResult<Vec<InvestigationRecord>> {
        let rows = sqlx::query_as::<_, InvestigationRecord>(
            r#"
            SELECT id, user_id, case_number, title, description, location, lead_officer, status, diagram_json, created_at, updated_at
            FROM investigations
            WHERE user_id = $1
            ORDER BY updated_at DESC
            "#,
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn get_investigation(&self, id: Uuid, user_id: Uuid) -> AppResult<Option<InvestigationRecord>> {
        let row = sqlx::query_as::<_, InvestigationRecord>(
            r#"
            SELECT id, user_id, case_number, title, description, location, lead_officer, status, diagram_json, created_at, updated_at
            FROM investigations
            WHERE id = $1 AND user_id = $2
            "#,
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn update_investigation(
        &self,
        id: Uuid,
        user_id: Uuid,
        title: Option<&str>,
        description: Option<&str>,
        location: Option<&str>,
        lead_officer: Option<&str>,
        status: Option<&str>,
        diagram_json: Option<&str>,
    ) -> AppResult<Option<InvestigationRecord>> {
        let row = sqlx::query_as::<_, InvestigationRecord>(
            r#"
            UPDATE investigations
            SET title = COALESCE($3, title),
                description = COALESCE($4, description),
                location = COALESCE($5, location),
                lead_officer = COALESCE($6, lead_officer),
                status = COALESCE($7, status),
                diagram_json = COALESCE($8, diagram_json),
                updated_at = NOW()
            WHERE id = $1 AND user_id = $2
            RETURNING id, user_id, case_number, title, description, location, lead_officer, status, diagram_json, created_at, updated_at
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(title)
        .bind(description)
        .bind(location)
        .bind(lead_officer)
        .bind(status)
        .bind(diagram_json)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    pub async fn delete_investigation(&self, id: Uuid, user_id: Uuid) -> AppResult<Option<Vec<String>>> {
        let doc_paths: Vec<String> = sqlx::query_scalar(
            "SELECT storage_path FROM investigation_documents WHERE investigation_id = $1 AND user_id = $2",
        )
        .bind(id)
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;

        let res = sqlx::query("DELETE FROM investigations WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(user_id)
            .execute(&self.pool)
            .await?;

        if res.rows_affected() == 0 {
            return Ok(None);
        }
        Ok(Some(doc_paths))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn upsert_investigation_person(
        &self,
        user_id: Uuid,
        investigation_id: Uuid,
        person_id: Uuid,
        match_status: &str,
        similarity: Option<f32>,
        source_filename: Option<&str>,
        note: Option<&str>,
    ) -> AppResult<()> {
        sqlx::query(
            r#"
            INSERT INTO investigation_persons (user_id, investigation_id, person_id, match_status, similarity, source_filename, note)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (investigation_id, person_id)
            DO UPDATE SET
                similarity = COALESCE(EXCLUDED.similarity, investigation_persons.similarity),
                source_filename = COALESCE(EXCLUDED.source_filename, investigation_persons.source_filename),
                note = COALESCE(EXCLUDED.note, investigation_persons.note)
            "#,
        )
        .bind(user_id)
        .bind(investigation_id)
        .bind(person_id)
        .bind(match_status)
        .bind(similarity)
        .bind(source_filename)
        .bind(note)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_investigation_persons(
        &self,
        investigation_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Vec<InvestigationPersonRecord>> {
        let rows = sqlx::query_as::<_, InvestigationPersonRecord>(
            r#"
            SELECT ip.id, ip.investigation_id, ip.person_id, ip.match_status, ip.similarity,
                   ip.source_filename, ip.note,
                   p.name, p.primary_face_path, p.occupation, p.location, p.face_count,
                   p.is_watchlist, p.watchlist_reason,
                   ip.created_at
            FROM investigation_persons ip
            JOIN persons p ON p.id = ip.person_id
            WHERE ip.investigation_id = $1 AND ip.user_id = $2
            ORDER BY ip.created_at DESC
            "#,
        )
        .bind(investigation_id)
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn remove_investigation_person(
        &self,
        investigation_id: Uuid,
        person_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<()> {
        sqlx::query(
            "DELETE FROM investigation_persons WHERE investigation_id = $1 AND person_id = $2 AND user_id = $3",
        )
        .bind(investigation_id)
        .bind(person_id)
        .bind(user_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_person_investigations(
        &self,
        person_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Vec<PersonInvestigationBadge>> {
        let rows = sqlx::query_as::<_, PersonInvestigationBadge>(
            r#"
            SELECT i.id AS investigation_id, i.case_number, i.title, i.status,
                   ip.match_status, ip.similarity, ip.note
            FROM investigation_persons ip
            JOIN investigations i ON i.id = ip.investigation_id
            WHERE ip.person_id = $1 AND ip.user_id = $2
            ORDER BY i.updated_at DESC
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn insert_investigation_document(
        &self,
        id: Uuid,
        user_id: Uuid,
        investigation_id: Uuid,
        linked_person_id: Option<Uuid>,
        original_filename: &str,
        mime_type: &str,
        file_size: i64,
        storage_path: &str,
        description: Option<&str>,
    ) -> AppResult<InvestigationDocumentRecord> {
        let rec = sqlx::query_as::<_, InvestigationDocumentRecord>(
            r#"
            INSERT INTO investigation_documents (
                id, user_id, investigation_id, linked_person_id, original_filename, mime_type, file_size, storage_path, description
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING id, user_id, investigation_id, linked_person_id, original_filename, mime_type, file_size, storage_path, description, created_at
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(investigation_id)
        .bind(linked_person_id)
        .bind(original_filename)
        .bind(mime_type)
        .bind(file_size)
        .bind(storage_path)
        .bind(description)
        .fetch_one(&self.pool)
        .await?;
        Ok(rec)
    }

    pub async fn list_investigation_documents(
        &self,
        investigation_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Vec<InvestigationDocumentRecord>> {
        let rows = sqlx::query_as::<_, InvestigationDocumentRecord>(
            r#"
            SELECT id, user_id, investigation_id, linked_person_id, original_filename, mime_type, file_size, storage_path, description, created_at
            FROM investigation_documents
            WHERE investigation_id = $1 AND user_id = $2
            ORDER BY created_at DESC
            "#,
        )
        .bind(investigation_id)
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn delete_investigation_document(
        &self,
        doc_id: Uuid,
        investigation_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Option<String>> {
        let path: Option<String> = sqlx::query_scalar(
            "DELETE FROM investigation_documents WHERE id = $1 AND investigation_id = $2 AND user_id = $3 RETURNING storage_path",
        )
        .bind(doc_id)
        .bind(investigation_id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(path)
    }

    pub async fn insert_investigation_note(
        &self,
        user_id: Uuid,
        investigation_id: Uuid,
        linked_person_id: Option<Uuid>,
        title: &str,
        content: &str,
    ) -> AppResult<InvestigationNoteRecord> {
        let rec = sqlx::query_as::<_, InvestigationNoteRecord>(
            r#"
            INSERT INTO investigation_notes (user_id, investigation_id, linked_person_id, title, content)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id, user_id, investigation_id, linked_person_id, title, content, created_at
            "#,
        )
        .bind(user_id)
        .bind(investigation_id)
        .bind(linked_person_id)
        .bind(title)
        .bind(content)
        .fetch_one(&self.pool)
        .await?;
        Ok(rec)
    }

    pub async fn list_investigation_notes(
        &self,
        investigation_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Vec<InvestigationNoteRecord>> {
        let rows = sqlx::query_as::<_, InvestigationNoteRecord>(
            r#"
            SELECT id, user_id, investigation_id, linked_person_id, title, content, created_at
            FROM investigation_notes
            WHERE investigation_id = $1 AND user_id = $2
            ORDER BY created_at DESC
            "#,
        )
        .bind(investigation_id)
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn delete_investigation_note(
        &self,
        note_id: Uuid,
        investigation_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<()> {
        sqlx::query(
            "DELETE FROM investigation_notes WHERE id = $1 AND investigation_id = $2 AND user_id = $3",
        )
        .bind(note_id)
        .bind(investigation_id)
        .bind(user_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn set_person_watchlist(
        &self,
        person_id: Uuid,
        user_id: Uuid,
        is_watchlist: bool,
        watchlist_reason: Option<&str>,
    ) -> AppResult<Option<PersonRecord>> {
        let row = sqlx::query_as::<_, PersonRecord>(
            r#"
            UPDATE persons
            SET is_watchlist = $3,
                watchlist_reason = CASE WHEN $3 THEN $4 ELSE NULL END,
                updated_at = NOW()
            WHERE id = $1 AND user_id = $2
            RETURNING id, user_id, name, bio, about, location, occupation, tags, social_links,
                      primary_face_path, face_count, is_watchlist, watchlist_reason, created_at, updated_at
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .bind(is_watchlist)
        .bind(watchlist_reason)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn insert_investigation_media(
        &self,
        id: Uuid,
        user_id: Uuid,
        investigation_id: Uuid,
        original_filename: &str,
        media_type: &str,
        mime_type: &str,
        storage_path: &str,
        detections_json: &str,
    ) -> AppResult<InvestigationMediaRecord> {
        let rec = sqlx::query_as::<_, InvestigationMediaRecord>(
            r#"
            INSERT INTO investigation_media
                (id, user_id, investigation_id, original_filename, media_type, mime_type, storage_path, detections_json)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING id, user_id, investigation_id, original_filename, media_type, mime_type, storage_path, detections_json, created_at
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(investigation_id)
        .bind(original_filename)
        .bind(media_type)
        .bind(mime_type)
        .bind(storage_path)
        .bind(detections_json)
        .fetch_one(&self.pool)
        .await?;
        Ok(rec)
    }

    pub async fn list_investigation_media(
        &self,
        investigation_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Vec<InvestigationMediaRecord>> {
        let rows = sqlx::query_as::<_, InvestigationMediaRecord>(
            r#"
            SELECT id, user_id, investigation_id, original_filename, media_type, mime_type, storage_path, detections_json, created_at
            FROM investigation_media
            WHERE investigation_id = $1 AND user_id = $2
            ORDER BY created_at DESC
            "#,
        )
        .bind(investigation_id)
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn insert_investigation_event(
        &self,
        user_id: Uuid,
        investigation_id: Uuid,
        event_type: &str,
        summary: &str,
        metadata_json: &str,
    ) -> AppResult<InvestigationEventRecord> {
        let rec = sqlx::query_as::<_, InvestigationEventRecord>(
            r#"
            INSERT INTO investigation_events (id, user_id, investigation_id, event_type, summary, metadata_json)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, user_id, investigation_id, event_type, summary, metadata_json, created_at
            "#,
        )
        .bind(Uuid::new_v4())
        .bind(user_id)
        .bind(investigation_id)
        .bind(event_type)
        .bind(summary)
        .bind(metadata_json)
        .fetch_one(&self.pool)
        .await?;
        Ok(rec)
    }

    pub async fn list_investigation_events(
        &self,
        investigation_id: Uuid,
        user_id: Uuid,
    ) -> AppResult<Vec<InvestigationEventRecord>> {
        let rows = sqlx::query_as::<_, InvestigationEventRecord>(
            r#"
            SELECT id, user_id, investigation_id, event_type, summary, metadata_json, created_at
            FROM investigation_events
            WHERE investigation_id = $1 AND user_id = $2
            ORDER BY created_at DESC
            LIMIT 250
            "#,
        )
        .bind(investigation_id)
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }
}
