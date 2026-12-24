use std::path::{Path, PathBuf};
use sha2::{Digest, Sha256};
use tokio::fs;
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use crate::error::AppResult;

/// Local disk storage with S3-compatible key layout (`{user_id}/raw/...`, `{user_id}/faces/...`).
/// Can be swapped for an S3/MinIO client behind the same interface.
#[derive(Clone)]
pub struct StorageService {
    root: PathBuf,
}

impl StorageService {
    pub async fn new(root: PathBuf) -> AppResult<Self> {
        fs::create_dir_all(&root).await?;
        Ok(Self { root })
    }

    pub fn resolve_path(&self, relative_key: &str) -> PathBuf {
        self.root.join(relative_key)
    }

    pub fn is_managed_key(&self, key_or_path: &str) -> bool {
        !Path::new(key_or_path).is_absolute()
    }

    pub async fn save_raw_media(
        &self,
        user_id: Uuid,
        media_id: Uuid,
        ext: &str,
        bytes: &[u8],
    ) -> AppResult<String> {
        let rel_key = format!("{}/raw/{}.{}", user_id, media_id, ext);
        let full_path = self.resolve_path(&rel_key);
        if let Some(parent) = full_path.parent() {
            fs::create_dir_all(parent).await?;
        }
        fs::write(&full_path, bytes).await?;
        Ok(rel_key)
    }

    pub async fn save_face_crop(
        &self,
        user_id: Uuid,
        person_id: Uuid,
        face_id: Uuid,
        jpeg_bytes: &[u8],
    ) -> AppResult<String> {
        let rel_key = format!("{}/faces/{}/{}.jpg", user_id, person_id, face_id);
        let full_path = self.resolve_path(&rel_key);
        if let Some(parent) = full_path.parent() {
            fs::create_dir_all(parent).await?;
        }
        fs::write(&full_path, jpeg_bytes).await?;
        Ok(rel_key)
    }

    pub async fn save_person_file(
        &self,
        user_id: Uuid,
        person_id: Uuid,
        file_id: Uuid,
        ext: &str,
        bytes: &[u8],
    ) -> AppResult<String> {
        let safe_ext = if ext.is_empty() { "bin" } else { ext };
        let rel_key = format!("{}/files/{}/{}.{}", user_id, person_id, file_id, safe_ext);
        let full_path = self.resolve_path(&rel_key);
        if let Some(parent) = full_path.parent() {
            fs::create_dir_all(parent).await?;
        }
        fs::write(&full_path, bytes).await?;
        Ok(rel_key)
    }

    pub async fn save_investigation_file(
        &self,
        user_id: Uuid,
        investigation_id: Uuid,
        file_id: Uuid,
        ext: &str,
        bytes: &[u8],
    ) -> AppResult<String> {
        let safe_ext = if ext.is_empty() { "bin" } else { ext };
        let rel_key = format!(
            "{}/investigations/{}/{}.{}",
            user_id, investigation_id, file_id, safe_ext
        );
        let full_path = self.resolve_path(&rel_key);
        if let Some(parent) = full_path.parent() {
            fs::create_dir_all(parent).await?;
        }
        fs::write(&full_path, bytes).await?;
        Ok(rel_key)
    }

    pub async fn save_video_frame(
        &self,
        user_id: Uuid,
        media_id: Uuid,
        face_id: Uuid,
        src_frame_path: &Path,
    ) -> AppResult<String> {
        let rel_key = format!("{}/frames/{}/{}.jpg", user_id, media_id, face_id);
        let full_path = self.resolve_path(&rel_key);
        if let Some(parent) = full_path.parent() {
            fs::create_dir_all(parent).await?;
        }
        fs::copy(src_frame_path, &full_path).await?;
        Ok(rel_key)
    }

    pub async fn save_video_frame_bytes(
        &self,
        user_id: Uuid,
        media_id: Uuid,
        face_id: Uuid,
        jpeg_bytes: &[u8],
    ) -> AppResult<String> {
        let rel_key = format!("{}/frames/{}/{}.jpg", user_id, media_id, face_id);
        let full_path = self.resolve_path(&rel_key);
        if let Some(parent) = full_path.parent() {
            fs::create_dir_all(parent).await?;
        }
        fs::write(&full_path, jpeg_bytes).await?;
        Ok(rel_key)
    }

    pub async fn save_staging_crop(
        &self,
        user_id: Uuid,
        staging_id: Uuid,
        idx: usize,
        jpeg_bytes: &[u8],
    ) -> AppResult<String> {
        let rel_key = format!("{}/staging/{}/{}.jpg", user_id, staging_id, idx);
        let full_path = self.resolve_path(&rel_key);
        if let Some(parent) = full_path.parent() {
            fs::create_dir_all(parent).await?;
        }
        fs::write(&full_path, jpeg_bytes).await?;
        Ok(rel_key)
    }

    pub async fn delete_staging_dir(&self, user_id: Uuid, staging_id: Uuid) -> AppResult<()> {
        let dir = self.resolve_path(&format!("{}/staging/{}", user_id, staging_id));
        if fs::try_exists(&dir).await.unwrap_or(false) {
            let _ = fs::remove_dir_all(dir).await;
        }
        Ok(())
    }

    pub async fn read_bytes(&self, relative_key: &str) -> AppResult<Vec<u8>> {
        let full_path: PathBuf = Path::new(&self.root).join(relative_key);
        let bytes = fs::read(full_path).await?;
        Ok(bytes)
    }

    /// Compute SHA-256 hex digest of an in-memory buffer.
    pub fn compute_sha256_bytes(bytes: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        hex::encode(hasher.finalize())
    }

    /// Stream a file from disk in 64KB chunks and compute its SHA-256 hex digest.
    pub async fn compute_sha256_file(&self, key_or_path: &str) -> AppResult<String> {
        let full_path = if Path::new(key_or_path).is_absolute() {
            PathBuf::from(key_or_path)
        } else {
            self.resolve_path(key_or_path)
        };
        let mut file = fs::File::open(&full_path).await?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = file.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        Ok(hex::encode(hasher.finalize()))
    }

    pub async fn delete_file(&self, relative_key: &str) -> AppResult<()> {
        if relative_key.is_empty() {
            return Ok(());
        }
        let full_path = self.resolve_path(relative_key);
        if fs::try_exists(&full_path).await.unwrap_or(false) {
            let _ = fs::remove_file(full_path).await;
        }
        Ok(())
    }

    /// Remove all stored media and face crops, recreating an empty storage root.
    pub async fn wipe_all(&self) -> AppResult<()> {
        if fs::try_exists(&self.root).await.unwrap_or(false) {
            fs::remove_dir_all(&self.root).await?;
        }
        fs::create_dir_all(&self.root).await?;
        Ok(())
    }
}

