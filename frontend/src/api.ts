export const API_BASE =
  import.meta.env.VITE_API_URL?.replace(/\/$/, "") || "";

export interface MediaRecord {
  id: string;
  user_id: string;
  media_type: "image" | "video";
  original_filename: string;
  mime_type: string;
  storage_path: string;
  status: "pending" | "processing" | "completed" | "failed";
  faces_detected: number;
  error_message: string | null;
  created_at: string;
}

export interface PersonRecord {
  id: string;
  user_id: string;
  name: string | null;
  bio: string | null;
  location: string | null;
  occupation: string | null;
  tags: string[];
  primary_face_path: string;
  face_count: number;
  created_at: string;
  updated_at: string;
}

export interface FaceRecord {
  id: string;
  person_id: string;
  media_id: string;
  crop_path: string;
  bbox_x1: number;
  bbox_y1: number;
  bbox_x2: number;
  bbox_y2: number;
  det_confidence: number;
  match_similarity: number | null;
  frame_timestamp_ms: number | null;
  frame_path?: string | null;
  quality_score?: number;
  created_at: string;
  media_type?: "image" | "video";
  original_filename?: string;
}

export interface SearchFaceResult {
  bbox: [number, number, number, number];
  det_confidence: number;
  quality_score?: number;
  frame_timestamp_ms?: number | null;
  crop_data_url?: string | null;
  matches: Array<{
    similarity: number;
    person: PersonRecord;
  }>;
}

export interface RuntimeSettings {
  face_det_threshold: number;
  face_nms_threshold: number;
  face_match_threshold: number;
  min_face_size_px: number;
  video_sample_fps: number;
  video_intra_dedup_threshold: number;
  worker_concurrency: number;
  max_upload_size_mb: number;
}

export interface MediaSummary {
  total: number;
  pending: number;
  processing: number;
  completed: number;
  failed: number;
  total_faces_detected: number;
}

export interface DashboardStats {
  total_persons: number;
  total_faces: number;
  documented_persons: number;
  media_total: number;
  media_completed: number;
  media_pending: number;
  media_processing: number;
  media_failed: number;
}

export interface LinkedPersonRecord {
  linked_person_id: string;
  name: string | null;
  primary_face_path: string;
  face_count: number;
  location: string | null;
  relation: string;
  created_at: string;
}

export interface DuplicateSuggestion {
  similarity: number;
  person_a: PersonRecord;
  person_b: PersonRecord;
}

export interface StagedFacePreview {
  index: number;
  preview_path: string;
  bbox: [number, number, number, number];
  det_confidence: number;
  quality_score: number;
  matched_person: {
    id: string;
    name: string | null;
    similarity: number;
  } | null;
}

export interface StagedUploadResponse {
  staging_id: string;
  filename: string;
  faces: StagedFacePreview[];
}

export function storageUrl(relativePath: string): string {
  if (!relativePath) return "";
  return `${API_BASE}/storage/${relativePath}`;
}

export function mediaFileUrl(mediaId: string, userId: string): string {
  return `${API_BASE}/api/v1/media/${mediaId}/file?user_id=${encodeURIComponent(userId)}`;
}

async function apiFetch<T>(path: string, userId: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("X-User-Id", userId);

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

export async function uploadMedia(
  userId: string,
  file: File
): Promise<{ media_id: string; job_id: string; media_type: string; status: string }> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch("/api/v1/media/upload", userId, { method: "POST", body: form });
}

export async function getMediaStatus(userId: string, mediaId: string): Promise<MediaRecord> {
  const res = await apiFetch<{ media: MediaRecord }>(`/api/v1/media/${mediaId}`, userId);
  return res.media;
}

export async function importFolder(
  userId: string,
  folderPath: string
): Promise<{ imported_count: number; images: number; videos: number; folder_path: string }> {
  return apiFetch("/api/v1/media/import-folder", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folder_path: folderPath }),
  });
}

export async function getMediaSummary(userId: string): Promise<MediaSummary> {
  const res = await apiFetch<{ summary: MediaSummary }>("/api/v1/media/summary", userId);
  return res.summary;
}

export async function getDashboardStats(userId: string): Promise<DashboardStats> {
  const res = await apiFetch<{ stats: DashboardStats }>("/api/v1/stats", userId);
  return res.stats;
}

export async function listPersons(
  userId: string,
  query?: string,
  limit = 100,
  offset = 0
): Promise<PersonRecord[]> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  if (query && query.trim()) {
    params.set("q", query.trim());
  }
  const res = await apiFetch<{ persons: PersonRecord[] }>(
    `/api/v1/persons?${params.toString()}`,
    userId
  );
  return res.persons;
}

export async function createManualPerson(
  userId: string,
  data: {
    name?: string;
    bio?: string;
    location?: string;
    occupation?: string;
    tags?: string;
    file?: File | null;
  }
): Promise<PersonRecord> {
  const form = new FormData();
  if (data.name) form.append("name", data.name);
  if (data.bio) form.append("bio", data.bio);
  if (data.location) form.append("location", data.location);
  if (data.occupation) form.append("occupation", data.occupation);
  if (data.tags) form.append("tags", data.tags);
  if (data.file) form.append("file", data.file);

  const res = await apiFetch<{ person: PersonRecord }>("/api/v1/persons", userId, {
    method: "POST",
    body: form,
  });
  return res.person;
}

export async function getPersonDetail(
  userId: string,
  personId: string
): Promise<{ person: PersonRecord; faces: FaceRecord[]; links: LinkedPersonRecord[] }> {
  return apiFetch(`/api/v1/persons/${personId}`, userId);
}

export async function linkPersonById(
  userId: string,
  personId: string,
  targetPersonId: string,
  relation: string
): Promise<LinkedPersonRecord[]> {
  const res = await apiFetch<{ links: LinkedPersonRecord[] }>(
    `/api/v1/persons/${personId}/links`,
    userId,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_person_id: targetPersonId, relation }),
    }
  );
  return res.links;
}

export async function unlinkPerson(
  userId: string,
  personId: string,
  targetPersonId: string
): Promise<void> {
  await apiFetch(`/api/v1/persons/${personId}/links/${targetPersonId}`, userId, {
    method: "DELETE",
  });
}

export async function mergePersons(
  userId: string,
  mainPersonId: string,
  childPersonId: string
): Promise<void> {
  await apiFetch(`/api/v1/persons/${mainPersonId}/merge/${childPersonId}`, userId, {
    method: "POST",
  });
}

export async function listMedia(
  userId: string,
  opts?: { status?: string; media_type?: string; limit?: number; offset?: number }
): Promise<MediaRecord[]> {
  const params = new URLSearchParams({
    limit: String(opts?.limit ?? 60),
    offset: String(opts?.offset ?? 0),
  });
  if (opts?.status) params.set("status", opts.status);
  if (opts?.media_type) params.set("media_type", opts.media_type);
  const res = await apiFetch<{ media: MediaRecord[] }>(`/api/v1/media?${params.toString()}`, userId);
  return res.media;
}

export async function deleteMedia(userId: string, mediaId: string): Promise<void> {
  await apiFetch(`/api/v1/media/${mediaId}`, userId, { method: "DELETE" });
}

export async function reprocessMedia(userId: string, mediaId: string): Promise<void> {
  await apiFetch(`/api/v1/media/${mediaId}/reprocess`, userId, { method: "POST" });
}

export async function suggestDuplicates(
  userId: string,
  minSimilarity = 0.35,
  maxSimilarity = 0.48
): Promise<DuplicateSuggestion[]> {
  const res = await apiFetch<{ suggestions: DuplicateSuggestion[] }>(
    "/api/v1/persons/suggest-duplicates",
    userId,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        min_similarity: minSimilarity,
        max_similarity: maxSimilarity,
      }),
    }
  );
  return res.suggestions;
}

export async function previewMedia(userId: string, file: File): Promise<StagedUploadResponse> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch("/api/v1/media/preview", userId, { method: "POST", body: form });
}

export async function commitStagedMedia(
  userId: string,
  stagingId: string,
  selectedIndices: number[]
): Promise<{
  media_id?: string;
  saved_faces: number;
  saved_persons?: Array<{ index: number; person_id: string }>;
  discarded: boolean;
}> {
  return apiFetch("/api/v1/media/commit-staged", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      staging_id: stagingId,
      selected_indices: selectedIndices,
    }),
  });
}

export async function discardStagedMedia(userId: string, stagingId: string): Promise<void> {
  await apiFetch(`/api/v1/media/staged/${stagingId}`, userId, { method: "DELETE" });
}

export async function updatePersonDetails(
  userId: string,
  personId: string,
  details: {
    name?: string;
    bio?: string;
    location?: string;
    occupation?: string;
    tags?: string[];
  }
): Promise<PersonRecord> {
  const res = await apiFetch<{ person: PersonRecord }>(`/api/v1/persons/${personId}`, userId, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(details),
  });
  return res.person;
}

export async function setPrimaryAvatar(
  userId: string,
  personId: string,
  faceId: string
): Promise<PersonRecord> {
  const res = await apiFetch<{ person: PersonRecord }>(
    `/api/v1/persons/${personId}/avatar/${faceId}`,
    userId,
    { method: "PATCH" }
  );
  return res.person;
}

export async function searchByFace(
  userId: string,
  file: File
): Promise<{
  media_type?: "image" | "video";
  frames_analyzed?: number;
  faces: SearchFaceResult[];
}> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch("/api/v1/search/face", userId, { method: "POST", body: form });
}

export async function deletePerson(userId: string, personId: string): Promise<void> {
  await apiFetch(`/api/v1/persons/${personId}`, userId, { method: "DELETE" });
}

export async function deleteFace(userId: string, faceId: string): Promise<void> {
  await apiFetch(`/api/v1/faces/${faceId}`, userId, { method: "DELETE" });
}

export async function getSettings(userId: string): Promise<RuntimeSettings> {
  const res = await apiFetch<{ settings: RuntimeSettings }>("/api/v1/settings", userId);
  return res.settings;
}

export async function updateSettings(
  userId: string,
  patch: Partial<RuntimeSettings>
): Promise<RuntimeSettings> {
  const res = await apiFetch<{ settings: RuntimeSettings }>("/api/v1/settings", userId, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return res.settings;
}

export async function resetAllData(userId: string, confirm: string): Promise<void> {
  await apiFetch("/api/v1/admin/reset-all", userId, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm }),
  });
}
