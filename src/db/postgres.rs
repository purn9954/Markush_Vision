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
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PersonRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub name: Option<String>,
    pub bio: Option<String>,
    pub location: Option<String>,
    pub occupation: Option<String>,
    pub tags: Vec<String>,
    pub primary_face_path: String,
    pub face_count: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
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
            .min_connections(5)
            .connect(database_url)
            .await?;

        // Ensure human past-details columns and person_links table exist without requiring a DB reset
        sqlx::query(
            r#"
            ALTER TABLE persons
                ADD COLUMN IF NOT EXISTS bio TEXT,
                ADD COLUMN IF NOT EXISTS location TEXT,
                ADD COLUMN IF NOT EXISTS occupation TEXT,
                ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}',
                ADD COLUMN IF NOT EXISTS linked_to_person_id UUID REFERENCES persons(id) ON DELETE SET NULL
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
                   status, faces_detected, error_message, created_at, updated_at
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
                   status, faces_detected, error_message, created_at, updated_at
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
            RETURNING id, user_id, name, bio, location, occupation, tags,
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
            RETURNING id, user_id, name, bio, location, occupation, tags,
                      primary_face_path, face_count, created_at, updated_at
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
    ) -> AppResult<FaceRecord> {
        let mut tx = self.pool.begin().await?;

        let face = sqlx::query_as::<_, FaceRecord>(
            r#"
            INSERT INTO faces (
                user_id, person_id, media_id, qdrant_point_id, crop_path,
                bbox_x1, bbox_y1, bbox_x2, bbox_y2,
                det_confidence, match_similarity, frame_timestamp_ms, frame_path, quality_score
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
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
            SELECT p.id, p.user_id, p.name, p.bio, p.location, p.occupation, p.tags,
                   p.primary_face_path,
                   (p.face_count + COALESCE((
                       SELECT SUM(c.face_count)::INT
                       FROM persons c
                       WHERE c.linked_to_person_id = p.id AND c.user_id = $1
                   ), 0)) AS face_count,
                   p.created_at, p.updated_at
            FROM persons p
            WHERE p.user_id = $1
              AND p.linked_to_person_id IS NULL
              AND (
                $2::TEXT IS NULL
                OR p.name ILIKE $2
                OR p.bio ILIKE $2
                OR p.location ILIKE $2
                OR p.occupation ILIKE $2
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

    pub async fn get_person(&self, person_id: Uuid, user_id: Uuid) -> AppResult<Option<PersonRecord>> {
        let row = sqlx::query_as::<_, PersonRecord>(
            r#"
            SELECT id, user_id, name, bio, location, occupation, tags,
                   primary_face_path, face_count, created_at, updated_at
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
                   f.det_confidence, f.match_similarity, f.frame_timestamp_ms, f.frame_path, f.quality_score, f.created_at,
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

    pub async fn update_person_details(
        &self,
        person_id: Uuid,
        user_id: Uuid,
        name: Option<&str>,
        bio: Option<&str>,
        location: Option<&str>,
        occupation: Option<&str>,
        tags: Option<&[String]>,
    ) -> AppResult<Option<PersonRecord>> {
        let row = sqlx::query_as::<_, PersonRecord>(
            r#"
            UPDATE persons
            SET name = COALESCE($3, name),
                bio = COALESCE($4, bio),
                location = COALESCE($5, location),
                occupation = COALESCE($6, occupation),
                tags = COALESCE($7, tags),
                updated_at = NOW()
            WHERE id = $1 AND user_id = $2
            RETURNING id, user_id, name, bio, location, occupation, tags,
                      primary_face_path, face_count, created_at, updated_at
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .bind(name)
        .bind(bio)
        .bind(location)
        .bind(occupation)
        .bind(tags)
        .fetch_optional(&self.pool)
        .await?;

        Ok(row)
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
        let crop_paths = rows.into_iter().map(|(_, path)| path).collect();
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
            SELECT p.id, p.user_id, p.name, p.bio, p.location, p.occupation, p.tags,
                   p.primary_face_path, p.face_count, p.created_at, p.updated_at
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
                   status, faces_detected, error_message, created_at, updated_at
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
            RETURNING id, user_id, name, bio, location, occupation, tags,
                      primary_face_path, face_count, created_at, updated_at
            "#,
        )
        .bind(person_id)
        .bind(user_id)
        .bind(crop_path)
        .fetch_optional(&self.pool)
        .await?;

        Ok(updated)
    }

    /// Return one representative Qdrant point ID per main person for duplicate scanning.
    pub async fn list_person_sample_points(
        &self,
        user_id: Uuid,
        limit: i64,
    ) -> AppResult<Vec<(PersonRecord, Uuid)>> {
        let persons = self.list_persons(user_id, None, limit, 0).await?;
        let mut out = Vec::with_capacity(persons.len());
        for p in persons {
            let pt: Option<Uuid> = sqlx::query_scalar(
                r#"
                SELECT f.qdrant_point_id
                FROM faces f
                WHERE f.user_id = $1
                  AND (f.person_id = $2 OR f.person_id IN (
                      SELECT id FROM persons WHERE linked_to_person_id = $2 AND user_id = $1
                  ))
                ORDER BY f.created_at DESC
                LIMIT 1
                "#,
            )
            .bind(user_id)
            .bind(p.id)
            .fetch_optional(&self.pool)
            .await?;

            if let Some(point_id) = pt {
                out.push((p, point_id));
            }
        }
        Ok(out)
    }
}
