use std::collections::HashMap;

use qdrant_client::qdrant::{
    Condition, CreateCollectionBuilder, CreateFieldIndexCollectionBuilder, DeletePointsBuilder,
    Distance, FieldType, Filter, GetPointsBuilder, HnswConfigDiffBuilder, PointId, PointStruct,
    PointsIdsList, ScalarQuantizationBuilder, SearchPointsBuilder, SetPayloadPointsBuilder,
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

            self.client
                .create_field_index(
                    CreateFieldIndexCollectionBuilder::new(
                        &self.collection,
                        "user_id",
                        FieldType::Keyword,
                    ),
                )
                .await
                .map_err(|e| AppError::VectorDb(e.to_string()))?;
        }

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

    /// Search for the top-K most similar faces belonging to a specific user.
    pub async fn search_user_faces(
        &self,
        user_id: Uuid,
        embedding: Vec<f32>,
        limit: u64,
        score_threshold: f32,
    ) -> AppResult<Vec<FaceMatch>> {
        let filter = Filter::must([Condition::matches("user_id", user_id.to_string())]);

        let response = self
            .client
            .search_points(
                SearchPointsBuilder::new(&self.collection, embedding, limit)
                    .filter(filter)
                    .score_threshold(score_threshold)
                    .with_payload(true),
            )
            .await
            .map_err(|e| AppError::VectorDb(e.to_string()))?;

        let mut matches = Vec::with_capacity(response.result.len());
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

            if let (Some(point_id), Some(person_id)) = (point_id, person_id) {
                matches.push(FaceMatch {
                    point_id,
                    person_id,
                    similarity: pt.score,
                });
            }
        }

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
}

