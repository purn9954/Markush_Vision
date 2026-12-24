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
  sha256_hash?: string | null;
  hash_verified_at?: string | null;
  created_at: string;
}

export interface SocialLink {
  platform: string;
  url: string;
  handle?: string;
}

export interface PersonInvestigationBadge {
  investigation_id: string;
  case_number: string;
  title: string;
  status: string;
  match_status: string;
  similarity: number | null;
  note: string | null;
}

export interface InvestigationRecord {
  id: string;
  user_id: string;
  case_number: string;
  title: string;
  description: string | null;
  location: string | null;
  lead_officer: string | null;
  status: "active" | "review" | "closed";
  diagram_json: string;
  created_at: string;
  updated_at: string;
}

export interface InvestigationPersonRecord {
  id: string;
  investigation_id: string;
  person_id: string;
  match_status: string;
  similarity: number | null;
  source_filename: string | null;
  note: string | null;
  name: string | null;
  primary_face_path: string;
  occupation: string | null;
  location: string | null;
  face_count: number;
  is_watchlist?: boolean;
  watchlist_reason?: string | null;
  custom_fields?: Record<string, string>;
  created_at: string;
}

export interface TrackObservation {
  timestamp_ms: number;
  bbox: [number, number, number, number];
  det_confidence: number;
}

export interface InvestigationMediaDetection {
  bbox: [number, number, number, number];
  det_confidence: number;
  timestamp_ms?: number | null;
  observations?: TrackObservation[];
  frame_width?: number | null;
  frame_height?: number | null;
  crop_path: string;
  status: string;
  person_id?: string | null;
  person_name?: string | null;
  similarity?: number | null;
  is_watchlist?: boolean;
  watchlist_reason?: string | null;
}

export interface InvestigationMediaRecord {
  id: string;
  user_id: string;
  investigation_id: string;
  original_filename: string;
  media_type: "image" | "video";
  mime_type: string;
  storage_path: string;
  detections_json: string;
  created_at: string;
}

export interface InvestigationEventRecord {
  id: string;
  user_id: string;
  investigation_id: string;
  event_type: string;
  summary: string;
  metadata_json: string;
  created_at: string;
}

export interface CompareSideFaceItem {
  index: number;
  label: string;
  source_kind?: "file" | "person";
  source_index?: number;
  source_name?: string;
  crop_url: string;
  det_confidence: number;
  quality_score?: number;
  bbox: [number, number, number, number];
  image_width?: number;
  image_height?: number;
}

export interface FaceCompareResponse {
  faces_a: CompareSideFaceItem[];
  faces_b: CompareSideFaceItem[];
  pairs: Array<{
    index_a: number;
    index_b: number;
    similarity: number;
    is_match: boolean;
  }>;
  threshold: number;
}

export interface InvestigationDocumentRecord {
  id: string;
  user_id: string;
  investigation_id: string;
  linked_person_id: string | null;
  original_filename: string;
  mime_type: string;
  file_size: number;
  storage_path: string;
  description: string | null;
  created_at: string;
}

export interface InvestigationNoteRecord {
  id: string;
  user_id: string;
  investigation_id: string;
  linked_person_id: string | null;
  title: string;
  content: string;
  created_at: string;
}

export interface StagedInvestigationFace {
  index: number;
  preview_path: string;
  source_filename: string;
  det_confidence: number;
  quality_score: number;
}

export interface PersonFileRecord {
  id: string;
  user_id: string;
  person_id: string;
  original_filename: string;
  mime_type: string;
  file_size: number;
  storage_path: string;
  description: string | null;
  created_at: string;
}

export interface PersonRecord {
  id: string;
  user_id: string;
  name: string | null;
  bio: string | null;
  about?: string | null;
  location: string | null;
  occupation: string | null;
  tags: string[];
  social_links?: string | SocialLink[];
  primary_face_path: string;
  face_count: number;
  is_watchlist?: boolean;
  watchlist_reason?: string | null;
  custom_fields?: Record<string, string>;
  created_at: string;
  updated_at: string;
}

export function parseSocialLinks(raw?: string | SocialLink[] | null): SocialLink[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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
  person_bbox?: [number, number, number, number] | null;
  det_confidence: number;
  quality_score?: number;
  blur_score?: number;
  frame_timestamp_ms?: number | null;
  observations?: TrackObservation[];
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
  crowd_recall_mode?: boolean;
  min_index_quality?: number;
  cctv_match_threshold?: number;
  auto_maintenance_enabled?: boolean;
  maintenance_interval_hours?: number;
  retention_jobs_days?: number;
  retention_sightings_days?: number;
  retention_audit_days?: number;
  auto_backup_enabled?: boolean;
  backup_interval_hours?: number;
  backup_keep_count?: number;
  backup_dir?: string;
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
    credentials: "include",
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/api/v1/auth/")) {
      const now = Date.now();
      const win = window as unknown as { __mvLastUnauthAt?: number };
      if (!win.__mvLastUnauthAt || now - win.__mvLastUnauthAt > 1500) {
        win.__mvLastUnauthAt = now;
        window.dispatchEvent(new CustomEvent("mv:unauthorized"));
      }
    }
    throw new Error(data?.error?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

export type AuthMode =
  | "password_only"
  | "face_only"
  | "face_or_password"
  | "face_and_password";

export interface AuthStatusResponse {
  authenticated: boolean;
  admin_name: string;
  auth_mode: AuthMode;
  has_face_enrolled: boolean;
  has_password: boolean;
  needs_initial_setup: boolean;
}

export interface AuthConfigResponse {
  admin_name: string;
  auth_mode: AuthMode;
  has_face_enrolled: boolean;
  admin_face_preview: string | null;
  admin_person_id?: string | null;
  has_password: boolean;
}

export async function getAuthStatus(): Promise<AuthStatusResponse> {
  return apiFetch<AuthStatusResponse>("/api/v1/auth/status", "user_1");
}

export async function loginWithPassword(
  password: string,
  preauthToken?: string | null
): Promise<{
  authenticated: boolean;
  requires_second_factor?: "face" | "password";
  preauth_token?: string;
  admin_name?: string;
}> {
  return apiFetch("/api/v1/auth/login-password", "user_1", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      password,
      preauth_token: preauthToken || undefined,
    }),
  });
}

export async function issueFaceChallenge(): Promise<{
  challenge_id: string;
  instruction: string;
  expires_in_secs: number;
}> {
  return apiFetch("/api/v1/auth/face/challenge", "user_1", {
    method: "POST",
  });
}

export async function loginWithFace(
  challengeId: string,
  frames: Blob[],
  preauthToken?: string | null
): Promise<{
  authenticated: boolean;
  requires_second_factor?: "face" | "password";
  preauth_token?: string;
  similarity?: number;
  admin_name?: string;
}> {
  const form = new FormData();
  form.append("challenge_id", challengeId);
  if (preauthToken) form.append("preauth_token", preauthToken);
  frames.forEach((b, i) => form.append("frames", b, `frame_${i}.jpg`));
  return apiFetch("/api/v1/auth/login-face", "user_1", {
    method: "POST",
    body: form,
  });
}

export async function logoutAuth(): Promise<void> {
  await apiFetch("/api/v1/auth/logout", "user_1", { method: "POST" });
}

export async function getAuthConfig(userId = "user_1"): Promise<AuthConfigResponse> {
  return apiFetch<AuthConfigResponse>("/api/v1/auth/config", userId);
}

export async function updateAuthConfig(
  userId: string,
  data: {
    admin_name?: string;
    auth_mode?: AuthMode;
    current_password?: string;
    new_password?: string;
  }
): Promise<AuthConfigResponse> {
  return apiFetch<AuthConfigResponse>("/api/v1/auth/config", userId, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export async function enrollAdminFace(
  userId: string,
  file: File
): Promise<AuthConfigResponse> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch<AuthConfigResponse>("/api/v1/auth/enroll-face", userId, {
    method: "POST",
    body: form,
  });
}

export async function listPinnedPersons(
  userId: string
): Promise<{ persons: PersonRecord[]; count: number; max: number }> {
  return apiFetch<{ persons: PersonRecord[]; count: number; max: number }>(
    "/api/v1/persons/pinned",
    userId
  );
}

export async function setPersonPinned(
  userId: string,
  personId: string,
  pinned: boolean
): Promise<{ pinned: boolean; count: number; max: number; pinned_ids: string[] }> {
  return apiFetch<{ pinned: boolean; count: number; max: number; pinned_ids: string[] }>(
    `/api/v1/persons/${personId}/pin`,
    userId,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned }),
    }
  );
}

export async function enrollAdminFromPerson(
  userId: string,
  personId: string
): Promise<AuthConfigResponse> {
  return apiFetch<AuthConfigResponse>("/api/v1/auth/enroll-from-person", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ person_id: personId }),
  });
}

export async function clearAdminFace(userId: string): Promise<AuthConfigResponse> {
  return apiFetch<AuthConfigResponse>("/api/v1/auth/enroll-face", userId, {
    method: "DELETE",
  });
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
): Promise<{
  person: PersonRecord;
  faces: FaceRecord[];
  links: LinkedPersonRecord[];
  files?: PersonFileRecord[];
  investigations?: PersonInvestigationBadge[];
}> {
  return apiFetch(`/api/v1/persons/${personId}`, userId);
}

export async function uploadPersonFile(
  userId: string,
  personId: string,
  file: File,
  description?: string
): Promise<PersonFileRecord> {
  const form = new FormData();
  form.append("file", file);
  if (description && description.trim()) {
    form.append("description", description.trim());
  }
  const res = await apiFetch<{ file: PersonFileRecord }>(
    `/api/v1/persons/${personId}/files`,
    userId,
    { method: "POST", body: form }
  );
  return res.file;
}

export async function deletePersonFile(
  userId: string,
  personId: string,
  fileId: string
): Promise<void> {
  await apiFetch(`/api/v1/persons/${personId}/files/${fileId}`, userId, {
    method: "DELETE",
  });
}

export interface WikipediaImportReport {
  title: string;
  canonical_url: string;
  detection: {
    classification: "person" | "uncertain" | "non_person";
    confidence_signals: string[];
  };
  imported: boolean;
  infobox_fields_count: number;
  faces_added: number;
}

export async function importWikipediaProfile(
  userId: string,
  personId: string,
  url: string,
  force = false
): Promise<{
  report: WikipediaImportReport;
  person: PersonRecord | null;
}> {
  return apiFetch(`/api/v1/persons/${personId}/import-wikipedia`, userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, force }),
  });
}

export async function uploadPersonFacePhotos(
  userId: string,
  personId: string,
  files: File[]
): Promise<{
  faces_added: number;
  faces: FaceRecord[];
  person: PersonRecord | null;
}> {
  const form = new FormData();
  for (const f of files) {
    form.append("files", f);
  }
  return apiFetch(`/api/v1/persons/${personId}/faces`, userId, {
    method: "POST",
    body: form,
  });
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

export interface VerifyHashResult {
  media_id: string;
  match: boolean;
  original_hash: string;
  current_hash: string;
  backfilled?: boolean;
  verified_at?: string | null;
}

export async function verifyMediaHash(userId: string, mediaId: string): Promise<VerifyHashResult> {
  return apiFetch<VerifyHashResult>(`/api/v1/media/${mediaId}/verify-hash`, userId, {
    method: "POST",
  });
}

export interface PersonGraphNode {
  id: string;
  name: string;
  photo: string;
}

export interface PersonGraphLink {
  source: string;
  target: string;
  weight: number;
}

export interface PersonGraphResponse {
  nodes: PersonGraphNode[];
  links: PersonGraphLink[];
}

export async function getPersonGraph(
  userId: string,
  personId: string
): Promise<PersonGraphResponse> {
  return apiFetch<PersonGraphResponse>(`/api/v1/persons/${personId}/graph`, userId);
}

export async function suggestDuplicates(
  userId: string,
  minSimilarity = 0.72,
  maxSimilarity = 0.99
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
    about?: string;
    location?: string;
    occupation?: string;
    tags?: string[];
    social_links?: SocialLink[];
    custom_fields?: Record<string, string>;
  }
): Promise<PersonRecord> {
  const res = await apiFetch<{ person: PersonRecord }>(`/api/v1/persons/${personId}/update`, userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(details),
  });
  return res.person;
}

export async function bulkDeletePersons(
  userId: string,
  ids: string[]
): Promise<{ deleted: number }> {
  return apiFetch<{ deleted: number }>("/api/v1/persons/bulk-delete", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
}

export async function bulkMergePersons(
  userId: string,
  ids: string[],
  targetId: string
): Promise<{ target_id: string; merged_count: number }> {
  return apiFetch<{ target_id: string; merged_count: number }>("/api/v1/persons/bulk-merge", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, target_id: targetId }),
  });
}

export async function getCustomFieldSchema(userId: string): Promise<string[]> {
  const res = await apiFetch<{ fields: string[] }>("/api/v1/settings/custom-fields", userId);
  return res.fields || [];
}

export async function setCustomFieldSchema(
  userId: string,
  fields: string[]
): Promise<string[]> {
  const res = await apiFetch<{ fields: string[] }>("/api/v1/settings/custom-fields", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields }),
  });
  return res.fields || [];
}

export interface CameraRecord {
  id: string;
  user_id: string;
  rtsp_url: string;
  name: string;
  hls_url?: string | null;
  watchlist_id?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface WatchlistMemberRecord {
  person_id: string;
  name: string | null;
  primary_face_path: string;
}

export interface WatchlistRecord {
  id: string;
  name: string;
  created_at: string;
  members: WatchlistMemberRecord[];
}

export interface CctvAlertEvent {
  type: "CCTV_ALERT";
  camera_id: string;
  camera_name: string;
  person_id: string;
  matched_person: string;
  similarity: number;
  snapshot_url: string;
  snapshot_jpeg_b64?: string;
  timestamp: string;
}

export function getWebSocketUrl(): string {
  if (API_BASE) {
    return `${API_BASE.replace(/^http/, "ws")}/api/v1/ws`;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/v1/ws`;
}

export async function listCameras(userId: string): Promise<CameraRecord[]> {
  const res = await apiFetch<{ cameras: CameraRecord[] }>("/api/v1/cameras", userId);
  return res.cameras || [];
}

export async function createCamera(
  userId: string,
  payload: {
    name: string;
    rtsp_url: string;
    hls_url?: string;
    watchlist_id?: string | null;
    is_active?: boolean;
  }
): Promise<CameraRecord> {
  const res = await apiFetch<{ camera: CameraRecord }>("/api/v1/cameras", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.camera;
}

export async function toggleCamera(
  userId: string,
  cameraId: string,
  isActive: boolean
): Promise<CameraRecord> {
  const res = await apiFetch<{ camera: CameraRecord }>(`/api/v1/cameras/${cameraId}/toggle`, userId, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: isActive }),
  });
  return res.camera;
}

export async function deleteCamera(userId: string, cameraId: string): Promise<void> {
  await apiFetch(`/api/v1/cameras/${cameraId}`, userId, { method: "DELETE" });
}

export async function listWatchlists(userId: string): Promise<WatchlistRecord[]> {
  const res = await apiFetch<{ watchlists: WatchlistRecord[] }>("/api/v1/watchlists", userId);
  return res.watchlists || [];
}

export async function createWatchlist(userId: string, name: string): Promise<WatchlistRecord> {
  const res = await apiFetch<{ watchlist: WatchlistRecord }>("/api/v1/watchlists", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return { ...res.watchlist, members: [] };
}

export async function deleteWatchlist(userId: string, watchlistId: string): Promise<void> {
  await apiFetch(`/api/v1/watchlists/${watchlistId}`, userId, { method: "DELETE" });
}

export async function addWatchlistMember(
  userId: string,
  watchlistId: string,
  personId: string
): Promise<void> {
  await apiFetch(`/api/v1/watchlists/${watchlistId}/members`, userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ person_id: personId }),
  });
}

export async function removeWatchlistMember(
  userId: string,
  watchlistId: string,
  personId: string
): Promise<void> {
  await apiFetch(`/api/v1/watchlists/${watchlistId}/members/${personId}`, userId, {
    method: "DELETE",
  });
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
  file: File,
  liveMode = false
): Promise<{
  media_type?: "image" | "video";
  frames_analyzed?: number;
  frame_width?: number | null;
  frame_height?: number | null;
  faces: SearchFaceResult[];
}> {
  const form = new FormData();
  form.append("file", file);
  if (liveMode) {
    form.append("live_mode", "true");
  }
  return apiFetch("/api/v1/search/face", userId, { method: "POST", body: form });
}

export async function deletePerson(userId: string, personId: string): Promise<void> {
  await apiFetch(`/api/v1/persons/${personId}`, userId, { method: "DELETE" });
}

export async function listInvestigations(userId: string): Promise<InvestigationRecord[]> {
  const res = await apiFetch<{ investigations: InvestigationRecord[] }>("/api/v1/investigations", userId);
  return res.investigations;
}

export async function createInvestigation(
  userId: string,
  data: {
    case_number?: string;
    title: string;
    description?: string;
    location?: string;
    lead_officer?: string;
    status?: "active" | "review" | "closed";
  }
): Promise<InvestigationRecord> {
  const res = await apiFetch<{ investigation: InvestigationRecord }>("/api/v1/investigations", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return res.investigation;
}

export async function getInvestigationDetail(
  userId: string,
  id: string
): Promise<{
  investigation: InvestigationRecord;
  persons: InvestigationPersonRecord[];
  documents: InvestigationDocumentRecord[];
  notes: InvestigationNoteRecord[];
  media: InvestigationMediaRecord[];
  events: InvestigationEventRecord[];
}> {
  return apiFetch(`/api/v1/investigations/${id}`, userId);
}

export async function setPersonWatchlist(
  userId: string,
  personId: string,
  isWatchlist: boolean,
  watchlistReason?: string
): Promise<PersonRecord> {
  const res = await apiFetch<{ person: PersonRecord }>(
    `/api/v1/persons/${personId}/watchlist`,
    userId,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        is_watchlist: isWatchlist,
        watchlist_reason: watchlistReason,
      }),
    }
  );
  return res.person;
}

export async function compareFaces1to1(
  userId: string,
  opts: {
    fileA?: File | null;
    fileB?: File | null;
    filesA?: File[];
    filesB?: File[];
    personIdA?: string | null;
    personIdB?: string | null;
    personIdsA?: string[];
    personIdsB?: string[];
    threshold?: number;
    crowd_mode?: boolean;
  }
): Promise<FaceCompareResponse> {
  const form = new FormData();
  if (opts.fileA) form.append("file_a", opts.fileA);
  if (opts.fileB) form.append("file_b", opts.fileB);
  for (const f of opts.filesA ?? []) form.append("files_a", f);
  for (const f of opts.filesB ?? []) form.append("files_b", f);
  if (opts.personIdA) form.append("person_id_a", opts.personIdA);
  if (opts.personIdB) form.append("person_id_b", opts.personIdB);
  for (const id of opts.personIdsA ?? []) form.append("person_ids_a", id);
  for (const id of opts.personIdsB ?? []) form.append("person_ids_b", id);
  if (opts.threshold !== undefined) form.append("threshold", String(opts.threshold));
  if (opts.crowd_mode) form.append("crowd_mode", "true");
  return apiFetch<FaceCompareResponse>("/api/v1/search/compare", userId, {
    method: "POST",
    body: form,
  });
}

export async function updateInvestigation(
  userId: string,
  id: string,
  data: {
    title?: string;
    description?: string;
    location?: string;
    lead_officer?: string;
    status?: "active" | "review" | "closed";
    diagram_json?: string;
  }
): Promise<InvestigationRecord> {
  const res = await apiFetch<{ investigation: InvestigationRecord }>(`/api/v1/investigations/${id}`, userId, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return res.investigation;
}

export async function deleteInvestigation(userId: string, id: string): Promise<void> {
  await apiFetch(`/api/v1/investigations/${id}`, userId, { method: "DELETE" });
}

export interface StagedInvestigationCluster {
  cluster_id: number;
  label: string;
  occurrence_count: number;
  representative_index: number;
  representative_preview: string;
  face_indices: number[];
  previews: StagedInvestigationFace[];
}

export async function analyzeInvestigationMedia(
  userId: string,
  id: string,
  files: File[],
  autoApprove: boolean,
  scanOnly = false
): Promise<{
  matched: Array<{
    person: PersonRecord;
    similarity: number;
    source_filename: string;
    crop_path: string;
  }>;
  auto_created: Array<{
    person: PersonRecord;
    source_filename: string;
    crop_path: string;
  }>;
  staging_id: string | null;
  unmatched_staged: StagedInvestigationFace[];
  unmatched_clusters?: StagedInvestigationCluster[];
}> {
  const form = new FormData();
  form.append("auto_approve", autoApprove ? "true" : "false");
  form.append("scan_only", scanOnly ? "true" : "false");
  for (const f of files) {
    form.append("files", f);
  }
  return apiFetch(`/api/v1/investigations/${id}/analyze`, userId, {
    method: "POST",
    body: form,
  });
}

export async function approveInvestigationFaces(
  userId: string,
  id: string,
  stagingId: string,
  approvedItems: Array<{ index: number; face_indices?: number[]; name?: string; note?: string }>,
  keepStaging = false
): Promise<{
  approved_count: number;
  created_persons?: Array<{ index: number; person: PersonRecord }>;
}> {
  return apiFetch(`/api/v1/investigations/${id}/approve`, userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      staging_id: stagingId,
      approved_items: approvedItems,
      keep_staging: keepStaging,
    }),
  });
}

export async function linkPersonToInvestigation(
  userId: string,
  invId: string,
  personId: string,
  note?: string
): Promise<InvestigationPersonRecord[]> {
  const res = await apiFetch<{ persons: InvestigationPersonRecord[] }>(
    `/api/v1/investigations/${invId}/persons`,
    userId,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ person_id: personId, note }),
    }
  );
  return res.persons;
}

export async function unlinkPersonFromInvestigation(
  userId: string,
  invId: string,
  personId: string
): Promise<void> {
  await apiFetch(`/api/v1/investigations/${invId}/persons/${personId}`, userId, {
    method: "DELETE",
  });
}

export async function uploadInvestigationDocument(
  userId: string,
  invId: string,
  file: File,
  description?: string,
  linkedPersonId?: string
): Promise<InvestigationDocumentRecord> {
  const form = new FormData();
  form.append("file", file);
  if (description?.trim()) form.append("description", description.trim());
  if (linkedPersonId?.trim()) form.append("linked_person_id", linkedPersonId.trim());
  const res = await apiFetch<{ document: InvestigationDocumentRecord }>(
    `/api/v1/investigations/${invId}/documents`,
    userId,
    { method: "POST", body: form }
  );
  return res.document;
}

export async function deleteInvestigationDocument(
  userId: string,
  invId: string,
  docId: string
): Promise<void> {
  await apiFetch(`/api/v1/investigations/${invId}/documents/${docId}`, userId, {
    method: "DELETE",
  });
}

export async function createInvestigationNote(
  userId: string,
  invId: string,
  data: { title: string; content: string; linked_person_id?: string }
): Promise<InvestigationNoteRecord> {
  const res = await apiFetch<{ note: InvestigationNoteRecord }>(
    `/api/v1/investigations/${invId}/notes`,
    userId,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }
  );
  return res.note;
}

export async function deleteInvestigationNote(
  userId: string,
  invId: string,
  noteId: string
): Promise<void> {
  await apiFetch(`/api/v1/investigations/${invId}/notes/${noteId}`, userId, {
    method: "DELETE",
  });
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

export interface PersistedPathConfig {
  storage_root: string;
  migrations_path: string;
  models_path: string;
  database_url: string;
  qdrant_url: string;
}

export interface PathsResponse {
  active: PersistedPathConfig;
  defaults: PersistedPathConfig;
  status: {
    storage_exists: boolean;
    migrations_exists: boolean;
    models_exists: boolean;
  };
}

export interface ExportDataResponse {
  exported_at: string;
  target: string;
  is_remote: boolean;
  storage_files: number;
  storage_bytes: number;
  migrations_files: number;
  migrations_bytes: number;
  models_files: number;
  models_bytes: number;
  total_bytes: number;
}

export async function getPathsConfig(userId: string): Promise<PathsResponse> {
  return apiFetch<PathsResponse>("/api/v1/admin/paths", userId);
}

export async function savePathsConfig(
  userId: string,
  config: PersistedPathConfig
): Promise<{ active: PersistedPathConfig; restart_required: boolean; message: string }> {
  return apiFetch("/api/v1/admin/paths", userId, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  });
}

export async function resetPathsConfig(
  userId: string
): Promise<{ active: PersistedPathConfig; message: string }> {
  return apiFetch("/api/v1/admin/paths/reset", userId, {
    method: "POST",
  });
}

export async function exportAllData(
  userId: string,
  body: {
    target: string;
    include_storage: boolean;
    include_migrations: boolean;
    include_models: boolean;
  }
): Promise<ExportDataResponse> {
  return apiFetch<ExportDataResponse>("/api/v1/admin/export-data", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export interface WebSearchResponse {
  query: string;
  wikipedia: {
    found: boolean;
    title: string;
    url: string;
    extract: string;
    occupation: string | null;
    location: string | null;
    facts: Array<{ key: string; value: string }>;
    infobox_bio: string;
  } | null;
  web_info: {
    abstract: string | null;
    abstract_url: string | null;
    related_links: Array<{ title: string; url: string }>;
  };
  candidate_images: Array<{
    url: string;
    source: string;
    title: string;
  }>;
  google_search_url: string;
  google_images_url: string;
}

export async function webSearchForPerson(
  userId: string,
  personId: string,
  query?: string
): Promise<WebSearchResponse> {
  return apiFetch<WebSearchResponse>(`/api/v1/persons/${personId}/web-search`, userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: query?.trim() || null }),
  });
}

export async function applyWebSearchToPerson(
  userId: string,
  personId: string,
  payload: {
    apply_name?: string;
    apply_bio?: string;
    apply_about?: string;
    apply_location?: string;
    apply_occupation?: string;
    apply_links?: Array<{ platform: string; url: string }>;
    image_urls?: string[];
  }
): Promise<{
  person: PersonRecord | null;
  faces_added: number;
  image_results: Array<{ url: string; status: string }>;
}> {
  return apiFetch(`/api/v1/persons/${personId}/web-apply`, userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export interface JobViewRecord {
  id: string;
  media_id: string;
  original_filename: string;
  media_type: string;
  status: string;
  media_status: string;
  faces_detected: number;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface JobsListResponse {
  jobs: JobViewRecord[];
  counts: {
    pending: number;
    processing: number;
    completed: number;
    failed: number;
    cancelled: number;
  };
}

export interface StorageCategoryUsage {
  key: string;
  label: string;
  path: string;
  files: number;
  bytes: number;
}

export interface StorageUsageResponse {
  categories: StorageCategoryUsage[];
  total_files: number;
  total_bytes: number;
}

export interface IntegrityCheckResponse {
  healthy: boolean;
  db_faces_checked: number;
  qdrant_vectors_checked: number;
  orphaned_qdrant_vectors: number;
  missing_qdrant_vectors: number;
  missing_disk_files: number;
  missing_media_files?: number;
  face_count_mismatches: number;
}

export interface IntegrityRepairResponse {
  deleted_orphan_vectors: number;
  deleted_missing_faces: number;
  deleted_missing_media?: number;
  deleted_orphan_files?: number;
  repaired_primary_faces?: number;
  fixed_face_counts: number;
}

export async function listJobs(
  userId: string,
  status?: string,
  limit = 100
): Promise<JobsListResponse> {
  const qs = new URLSearchParams();
  if (status && status !== "all") qs.set("status", status);
  qs.set("limit", String(limit));
  return apiFetch<JobsListResponse>(`/api/v1/jobs?${qs.toString()}`, userId);
}

export async function retryJob(userId: string, mediaId: string): Promise<void> {
  await apiFetch(`/api/v1/jobs/${mediaId}/retry`, userId, { method: "POST" });
}

export async function cancelJob(userId: string, jobId: string): Promise<void> {
  await apiFetch(`/api/v1/jobs/${jobId}/cancel`, userId, { method: "POST" });
}

export async function retryAllFailedJobs(userId: string): Promise<{ requeued_count: number }> {
  return apiFetch("/api/v1/jobs/retry-all-failed", userId, { method: "POST" });
}

export async function getStorageUsage(userId: string): Promise<StorageUsageResponse> {
  return apiFetch<StorageUsageResponse>("/api/v1/admin/storage-usage", userId);
}

export async function checkIntegrity(userId: string): Promise<IntegrityCheckResponse> {
  return apiFetch<IntegrityCheckResponse>("/api/v1/admin/integrity", userId);
}

export async function repairIntegrity(userId: string): Promise<IntegrityRepairResponse> {
  return apiFetch<IntegrityRepairResponse>("/api/v1/admin/integrity/repair", userId, {
    method: "POST",
  });
}

export interface DbTableStat {
  table_name: string;
  row_estimate: number;
  total_bytes: number;
  size_pretty: string;
  last_vacuum?: string | null;
  last_analyze?: string | null;
}

export interface DbAutomationStatus {
  running_operation?: string | null;
  last_maintenance_at?: string | null;
  last_maintenance_duration_ms?: number | null;
  last_maintenance_summary?: Record<string, unknown> | null;
  last_maintenance_error?: string | null;
  last_backup_at?: string | null;
  last_backup_file?: string | null;
  last_backup_size_bytes?: number | null;
  last_backup_error?: string | null;
}

export interface DbOverviewResponse {
  postgres_version: string;
  database_size_bytes: number;
  tables: DbTableStat[];
  qdrant: {
    collection: string;
    points_count?: number | null;
  };
  backup_dir: string;
  disk_free_bytes?: number | null;
  automation: DbAutomationStatus;
}

export interface DbBackupManifest {
  db_file: string;
  qdrant_file?: string | null;
  db_size_bytes: number;
  qdrant_size_bytes: number;
  db_sha256: string;
  postgres_version: string;
  qdrant_collection: string;
  verified: boolean;
  created_at: string;
}

export async function getDbOverview(userId: string): Promise<DbOverviewResponse> {
  return apiFetch<DbOverviewResponse>("/api/v1/admin/db/overview", userId);
}

export async function runDbMaintenance(
  userId: string,
  dryRun = false
): Promise<{
  dry_run: boolean;
  duration_ms: number;
  preview?: Record<string, number>;
  summary?: Record<string, unknown>;
}> {
  return apiFetch(`/api/v1/admin/db/maintenance/run?dry_run=${dryRun ? "true" : "false"}`, userId, {
    method: "POST",
  });
}

export async function cleanupUnnamedEmpty(userId: string): Promise<{ deleted: number }> {
  return apiFetch("/api/v1/admin/db/cleanup-unnamed-empty", userId, { method: "POST" });
}

export async function createDbBackup(userId: string): Promise<{ backup: DbBackupManifest }> {
  return apiFetch("/api/v1/admin/db/backup", userId, { method: "POST" });
}

export async function listDbBackups(userId: string): Promise<{ backups: DbBackupManifest[] }> {
  return apiFetch("/api/v1/admin/db/backups", userId);
}

export async function deleteDbBackup(userId: string, filename: string): Promise<void> {
  await apiFetch(`/api/v1/admin/db/backups/${encodeURIComponent(filename)}`, userId, {
    method: "DELETE",
  });
}

export async function restoreDbBackup(
  userId: string,
  filename: string,
  confirm: string
): Promise<{ restored: boolean; filename: string }> {
  return apiFetch("/api/v1/admin/db/restore", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, confirm }),
  });
}

export async function recomputeCentroids(
  userId: string
): Promise<{ total_persons: number; updated_centroids: number }> {
  return apiFetch<{ total_persons: number; updated_centroids: number }>(
    "/api/v1/admin/recompute-centroids",
    userId,
    { method: "POST" }
  );
}

export interface WikiSyncStatusResponse {
  counts: {
    total: number;
    synced: number;
    pending: number;
    failed: number;
    skipped: number;
  };
  runner: {
    running: boolean;
    paused: boolean;
    stop_requested: boolean;
    current_person_id: string | null;
    current_person_name: string | null;
    processed_this_run: number;
    synced_this_run: number;
    failed_this_run: number;
    last_message: string | null;
  };
  pending_persons: Array<{
    id: string;
    name: string | null;
    occupation: string | null;
    wiki_sync_status: string;
    wiki_sync_error: string | null;
    wiki_synced_at: string | null;
  }>;
  recent_persons: Array<{
    id: string;
    name: string | null;
    occupation: string | null;
    wiki_sync_status: string;
    wiki_sync_error: string | null;
    wiki_synced_at: string | null;
  }>;
}

export async function getWikiSyncStatus(userId: string): Promise<WikiSyncStatusResponse> {
  return apiFetch<WikiSyncStatusResponse>("/api/v1/wiki-sync/status", userId);
}

export async function startWikiSync(userId: string): Promise<void> {
  await apiFetch("/api/v1/wiki-sync/start", userId, { method: "POST" });
}

export async function pauseWikiSync(userId: string): Promise<void> {
  await apiFetch("/api/v1/wiki-sync/pause", userId, { method: "POST" });
}

export async function stopWikiSync(userId: string): Promise<void> {
  await apiFetch("/api/v1/wiki-sync/stop", userId, { method: "POST" });
}

export async function retryFailedWikiSync(userId: string): Promise<{ reset_count: number }> {
  return apiFetch("/api/v1/wiki-sync/retry-failed", userId, { method: "POST" });
}

export interface CoAppearancePair {
  person_a: PersonRecord;
  person_b: PersonRecord;
  shared_media_count: number;
  sample_filenames: string[];
  already_linked: boolean;
}

export async function discoverCoAppearances(userId: string): Promise<CoAppearancePair[]> {
  const res = await apiFetch<{ pairs: CoAppearancePair[] }>("/api/v1/persons/co-appearances", userId);
  return res.pairs;
}

export async function getPersonCoAppearances(
  userId: string,
  personId: string
): Promise<CoAppearancePair[]> {
  const res = await apiFetch<{ pairs: CoAppearancePair[] }>(
    `/api/v1/persons/${personId}/co-appearances`,
    userId
  );
  return res.pairs;
}

export async function autoLinkCoAppearances(
  userId: string,
  minSharedMedia = 1
): Promise<{ linked_pairs_count: number }> {
  return apiFetch("/api/v1/persons/co-appearances/auto-link", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ min_shared_media: minSharedMedia }),
  });
}

export interface PersonTimelineEvent {
  kind: "media" | "investigation" | "cctv";
  timestamp: string;
  title: string;
  subtitle: string;
  similarity?: number | null;
  quality_score?: number;
  media_id?: string;
  crop_path?: string;
  frame_timestamp_ms?: number | null;
  investigation_id?: string;
  note?: string | null;
  camera_id?: string;
  snapshot_url?: string | null;
}

export async function getPersonTimeline(
  userId: string,
  personId: string
): Promise<PersonTimelineEvent[]> {
  const res = await apiFetch<{ events: PersonTimelineEvent[] }>(
    `/api/v1/persons/${personId}/timeline`,
    userId
  );
  return res.events || [];
}

export interface UnknownClusterMember {
  person_id: string;
  primary_face_path: string;
  face_count: number;
  similarity: number;
}

export interface UnknownClusterRecord {
  id: string;
  label: string;
  representative_person_id?: string | null;
  member_count: number;
  case_count: number;
  suggested_similarity?: number | null;
  suggested_person?: PersonRecord | null;
  created_at: string;
  members: UnknownClusterMember[];
}

export async function listUnknownClusters(userId: string): Promise<UnknownClusterRecord[]> {
  const res = await apiFetch<{ clusters: UnknownClusterRecord[] }>(
    "/api/v1/investigations/unknown-clusters",
    userId
  );
  return res.clusters || [];
}

export async function clusterUnknowns(
  userId: string,
  threshold?: number
): Promise<{ scanned_unknowns: number; clusters: UnknownClusterRecord[] }> {
  return apiFetch("/api/v1/investigations/cluster-unknowns", userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(threshold !== undefined ? { threshold } : {}),
  });
}

export async function mergeUnknownCluster(
  userId: string,
  clusterId: string,
  body: { target_person_id?: string; new_name?: string }
): Promise<{ cluster_id: string; target_person_id: string; merged_count: number }> {
  return apiFetch(`/api/v1/investigations/unknown-clusters/${clusterId}/merge`, userId, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
