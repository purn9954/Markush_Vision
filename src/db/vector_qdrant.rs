use std::collections::HashMap;

use qdrant_client::qdrant::{
    Condition, CreateCollectionBuilder, CreateFieldIndexCollectionBuilder, DeletePointsBuilder,
    Distance, FieldType, Filter, GetPointsBuilder, HnswConfigDiffBuilder, PointId, PointStruct,
    PointsIdsList, QuantizationSearchParamsBuilder, ScalarQuantizationBuilder,
    ScrollPointsBuilder, SearchParamsBuilder, SearchPointsBuilder, SetPayloadPointsBuilder,
    UpsertPointsBuilder, VectorParamsBuilder,
};
use qdrant_client::{Payload, Qdrant};
use serde_json::json;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone)]
pub struct FaceMatch {
    pub point_id: Uuid,
    pub person_id: Uuid,
    pub similarity: f32,
}

#[derive(Clone)]
pub struct VectorRepo {
    client: Qdrant,
    collection: String,
}

impl VectorRepo {
    pub async fn connect(qdrant_url: &str, collection: &str) -> AppResult<Self> {
        let mut qdrant_cfg = Qdrant::from_url(qdrant_url);
        qdrant_cfg.check_compatibility = false;
        let client = qdrant_cfg
            .build()
            .map_err(|e| AppError::VectorDb(e.to_string()))?;

        let repo = Self {
            client,
            collection: collection.to_string(),
        };
        repo.ensure_collection().await?;
        Ok(repo)
    }

    /// Creates the Qdrant collection optimized for 1M+ 512-D face embeddings:
    /// - Cosine similarity
    /// - HNSW index (m=16, ef_construct=128)
    /// - Int8 Scalar Quantization (4x RAM reduction with ~99% recall)
    /// - Keyword payload index on `user_id` for fast multi-tenant filtering
    async fn ensure_collection(&self) -> AppResult<()> {
        let exists = self
            .client
            .collection_exists(&self.collection)
            .await
            .map_err(|e| AppError::VectorDb(e.to_string()))?;

        if !exists {
            self.client
                .create_collection(
                    CreateCollectionBuilder::new(&self.collection)
                        .vectors_config(VectorParamsBuilder::new(512, Distance::Cosine))
                        .hnsw_config(
                            HnswConfigDiffBuilder::default()
                                .m(16)
                                .ef_construct(128)
                                .payload_m(16),
                        )
                        .quantization_config(
                            ScalarQuantizationBuilder::default()
                                .r#type(qdrant_client::qdrant::QuantizationType::Int8 as i32)
                                .always_ram(true),
                        ),
                )
                .await
                .map_err(|e| AppError::VectorDb(e.to_string()))?;
        }

        // Ensure keyword payload indexes on both `user_id` and `person_id` (safe on existing collections)
        let _ = self
            .client
            .create_field_index(CreateFieldIndexCollectionBuilder::new(
                &self.collection,
                "user_id",
                FieldType::Keyword,
            ))
            .await;

        let _ = self
            .client
            .create_field_index(CreateFieldIndexCollectionBuilder::new(
                &self.collection,
                "person_id",
                FieldType::Keyword,
            ))
            .await;

        Ok(())
    }

    /// Store a 512-D L2-normalized face embedding linked to user_id, person_id, and media_id.
    pub async fn upsert_face(
        &self,
        point_id: Uuid,
        user_id: Uuid,
        person_id: Uuid,
        media_id: Uuid,
        embedding: Vec<f32>,
    ) -> AppResult<()> {
        let payload: Payload = json!({
            "user_id": user_id.to_string(),
            "person_id": person_id.to_string(),
            "media_id": media_id.to_string(),
        })
        .try_into()
        .map_err(|e: qdrant_client::QdrantError| AppError::VectorDb(e.to_string()))?;

        let point = PointStruct::new(point_id.to_string(), embedding, payload);

        self.client
            .upsert_points(UpsertPointsBuilder::new(&self.collection, vec![point]).wait(true))
            .await
            .map_err(|e| AppError::VectorDb(e.to_string()))?;

        Ok(())
    }

    /// Deterministic Qdrant point ID for a person's quality-weighted mean centroid vector.
    pub fn centroid_point_id(person_id: Uuid) -> Uuid {
        let mut bytes = *person_id.as_bytes();
        // Flip top bytes deterministically and keep valid UUIDv4/RFC4122 bits
        bytes[0] ^= 0xA5;
        bytes[1] ^= 0x5A;
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        Uuid::from_bytes(bytes)
    }

    /// Compute and upsert an L2-normalized, quality-weighted mean centroid vector for a person
    /// using their existing 512-D embeddings in Qdrant (no media re-scan required).
    pub async fn upsert_person_centroid(
        &self,
        user_id: Uuid,
        person_id: Uuid,
        point_ids_with_weights: &[(Uuid, f32)],
    ) -> AppResult<bool> {
        if point_ids_with_weights.is_empty() {
            self.delete_person_centroid(person_id).await?;
            return Ok(false);
        }

        let ids: Vec<Uuid> = point_ids_with_weights.iter().map(|(id, _)| *id).collect();
        let vectors = self.get_vectors_by_ids(&ids).await?;
        if vectors.is_empty() {
            return Ok(false);
        }

        let mut acc = vec![0.0f32; 512];
        let mut used = 0usize;
        for (pid, weight) in point_ids_with_weights {
            if let Some(vec) = vectors.get(pid) {
                if vec.len() == 512 {
                    let w = weight.clamp(0.1, 2.0);
                    for (i, val) in vec.iter().enumerate() {
                        acc[i] += val * w;
                    }
                    used += 1;
                }
            }
        }

        if used == 0 {
            return Ok(false);
        }

        let norm: f32 = acc.iter().map(|x| x * x).sum::<f32>().sqrt();
        if norm <= 1e-8 {
            return Ok(false);
        }
        for x in &mut acc {
            *x /= norm;
        }

        let centroid_id = Self::centroid_point_id(person_id);
        let payload: Payload = json!({
            "user_id": user_id.to_string(),
            "person_id": person_id.to_string(),
            "is_centroid": true,
            "face_count": used,
        })
        .try_into()
        .map_err(|e: qdrant_client::QdrantError| AppError::VectorDb(e.to_string()))?;

        let point = PointStruct::new(centroid_id.to_string(), acc, payload);
        self.client
            .upsert_points(UpsertPointsBuilder::new(&self.collection, vec![point]).wait(true))
            .await
            .map_err(|e| AppError::VectorDb(e.to_string()))?;

        Ok(true)
    }

    pub async fn delete_person_centroid(&self, person_id: Uuid) -> AppResult<()> {
        let centroid_id = Self::centroid_point_id(person_id);
        self.delete_points_by_ids(&[centroid_id]).await
    }

    /// Search for the top-K most similar faces belonging to a specific user.
    /// Uses Int8 quantization with 2x oversampling + full-float32 exact rescore,
    /// and blends per-person centroid similarity with best individual face similarity.
    pub async fn search_user_faces(
        &self,
        user_id: Uuid,
        embedding: Vec<f32>,
        limit: u64,
        score_threshold: f32,
    ) -> AppResult<Vec<FaceMatch>> {
        let filter = Filter::must([Condition::matches("user_id", user_id.to_string())]);
        let fetch_limit = (limit.saturating_mul(2)).max(10);

        let search_params = SearchParamsBuilder::default()
            .hnsw_ef(128)
            .exact(false)
            .quantization(
                QuantizationSearchParamsBuilder::default()
                    .rescore(true)
                    .oversampling(2.0),
            );

        let response = self
            .client
            .search_points(
                SearchPointsBuilder::new(&self.collection, embedding, fetch_limit)
                    .filter(filter)
                    .score_threshold(score_threshold)
                    .params(search_params)
                    .with_payload(true),
            )
            .await
            .map_err(|e| AppError::VectorDb(e.to_string()))?;

        struct PersonAggregate {
            best_face_point_id: Uuid,
            best_face_sim: Option<f32>,
            centroid_sim: Option<f32>,
            fallback_point_id: Uuid,
        }

        let mut by_person: HashMap<Uuid, PersonAggregate> = HashMap::new();
        for pt in response.result {
            let point_id = pt
                .id
                .and_then(|id| id.point_id_options)
                .and_then(|opts| match opts {
                    qdrant_client::qdrant::point_id::PointIdOptions::Uuid(s) => Uuid::parse_str(&s).ok(),
                    _ => None,
                });

            let person_id = pt
                .payload
                .get("person_id")
                .and_then(|v| v.as_str())
                .and_then(|s| Uuid::parse_str(s).ok());

            let is_centroid = pt
                .payload
                .get("is_centroid")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            if let (Some(point_id), Some(person_id)) = (point_id, person_id) {
                let entry = by_person.entry(person_id).or_insert(PersonAggregate {
                    best_face_point_id: point_id,
                    best_face_sim: None,
                    centroid_sim: None,
                    fallback_point_id: point_id,
                });

                if is_centroid {
                    if entry.centroid_sim.map_or(true, |c| pt.score > c) {
                        entry.centroid_sim = Some(pt.score);
                    }
                } else if entry.best_face_sim.map_or(true, |f| pt.score > f) {
                    entry.best_face_sim = Some(pt.score);
                    entry.best_face_point_id = point_id;
                }
            }
        }

        let mut matches: Vec<FaceMatch> = by_person
            .into_iter()
            .filter_map(|(person_id, agg)| {
                let similarity = match (agg.best_face_sim, agg.centroid_sim) {
                    (Some(face), Some(cent)) => (0.65 * face + 0.35 * cent).max(face * 0.98),
                    (Some(face), None) => face,
                    (None, Some(cent)) => cent,
                    (None, None) => return None,
                };
                if similarity < score_threshold {
                    return None;
                }
                let point_id = if agg.best_face_sim.is_some() {
                    agg.best_face_point_id
                } else {
                    agg.fallback_point_id
                };
                Some(FaceMatch {
                    point_id,
                    person_id,
                    similarity: similarity.clamp(0.0, 1.0),
                })
            })
            .collect();

        matches.sort_by(|a, b| {
            b.similarity
                .partial_cmp(&a.similarity)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        matches.truncate(limit as usize);

        Ok(matches)
    }

    /// Delete specific face embedding points from Qdrant.
    pub async fn delete_points_by_ids(&self, point_ids: &[Uuid]) -> AppResult<()> {
        if point_ids.is_empty() {
            return Ok(());
        }
        let ids: Vec<PointId> = point_ids
            .iter()
            .map(|id| PointId::from(id.to_string()))
            .collect();

        self.client
            .delete_points(
                DeletePointsBuilder::new(&self.collection)
                    .points(PointsIdsList { ids })
                    .wait(true),
            )
            .await
            .map_err(|e| AppError::VectorDb(e.to_string()))?;

        Ok(())
    }

    /// Reassign Qdrant `person_id` payload on merged face points so future searches
    /// and uploads directly match the main person profile.
    pub async fn reassign_points_person(
        &self,
        point_ids: &[Uuid],
        main_person_id: Uuid,
    ) -> AppResult<()> {
        if point_ids.is_empty() {
            return Ok(());
        }
        let ids: Vec<PointId> = point_ids
            .iter()
            .map(|id| PointId::from(id.to_string()))
            .collect();

        let payload: Payload = json!({
            "person_id": main_person_id.to_string(),
        })
        .try_into()
        .map_err(|e: qdrant_client::QdrantError| AppError::VectorDb(e.to_string()))?;

        self.client
            .set_payload(
                SetPayloadPointsBuilder::new(&self.collection, payload)
                    .points_selector(PointsIdsList { ids })
                    .wait(true),
            )
            .await
            .map_err(|e| AppError::VectorDb(e.to_string()))?;

        Ok(())
    }

    /// Drop and recreate the Qdrant collection to wipe all 1M+ vectors cleanly.
    pub async fn reset_collection(&self) -> AppResult<()> {
        if self
            .client
            .collection_exists(&self.collection)
            .await
            .map_err(|e| AppError::VectorDb(e.to_string()))?
        {
            self.client
                .delete_collection(&self.collection)
                .await
                .map_err(|e| AppError::VectorDb(e.to_string()))?;
        }
        self.ensure_collection().await
    }

    /// Fetch stored 512-D vectors for a batch of Qdrant point IDs.
    pub async fn get_vectors_by_ids(&self, point_ids: &[Uuid]) -> AppResult<HashMap<Uuid, Vec<f32>>> {
        let mut out = HashMap::new();
        if point_ids.is_empty() {
            return Ok(out);
        }

        for chunk in point_ids.chunks(200) {
            let ids: Vec<PointId> = chunk.iter().map(|id| PointId::from(id.to_string())).collect();
            let resp = self
                .client
                .get_points(
                    GetPointsBuilder::new(&self.collection, ids)
                        .with_vectors(true)
                        .with_payload(false),
                )
                .await
                .map_err(|e| AppError::VectorDb(e.to_string()))?;

            for pt in resp.result {
                let uid = pt
                    .id
                    .and_then(|id| id.point_id_options)
                    .and_then(|opts| match opts {
                        qdrant_client::qdrant::point_id::PointIdOptions::Uuid(s) => {
                            Uuid::parse_str(&s).ok()
                        }
                        _ => None,
                    });

                let vec = pt
                    .vectors
                    .and_then(|v| v.vectors_options)
                    .and_then(|opts| match opts {
                        qdrant_client::qdrant::vectors_output::VectorsOptions::Vector(vec_out) => {
                            match vec_out.into_vector() {
                                qdrant_client::qdrant::vector_output::Vector::Dense(d) => Some(d.data),
                                _ => None,
                            }
                        }
                        _ => None,
                    });

                if let (Some(u), Some(v)) = (uid, vec) {
                    out.insert(u, v);
                }
            }
        }

        Ok(out)
    }

    /// Scroll all Qdrant point IDs belonging to a user for integrity verification.
    pub async fn list_user_point_ids(&self, user_id: Uuid) -> AppResult<Vec<Uuid>> {
        let mut out = Vec::new();
        let mut offset: Option<PointId> = None;

        loop {
            let mut builder = ScrollPointsBuilder::new(&self.collection)
                .filter(Filter::must([Condition::matches(
                    "user_id",
                    user_id.to_string(),
                )]))
                .limit(500)
                .with_vectors(false)
                .with_payload(true);

            if let Some(off) = offset.take() {
                builder = builder.offset(off);
            }

            let resp = self
                .client
                .scroll(builder)
                .await
                .map_err(|e| AppError::VectorDb(e.to_string()))?;

            for pt in resp.result {
                let is_centroid = pt
                    .payload
                    .get("is_centroid")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if is_centroid {
                    continue;
                }
                if let Some(qdrant_client::qdrant::point_id::PointIdOptions::Uuid(s)) =
                    pt.id.and_then(|id| id.point_id_options)
                {
                    if let Ok(uid) = Uuid::parse_str(&s) {
                        out.push(uid);
                    }
                }
            }

            match resp.next_page_offset {
                Some(next) => offset = Some(next),
                None => break,
            }
        }

        Ok(out)
    }
}

