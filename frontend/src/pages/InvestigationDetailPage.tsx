import { ChangeEvent, FormEvent, PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  analyzeInvestigationMedia,
  approveInvestigationFaces,
  createInvestigationNote,
  deleteInvestigationDocument,
  deleteInvestigationNote,
  getInvestigationDetail,
  InvestigationDocumentRecord,
  InvestigationEventRecord,
  InvestigationMediaDetection,
  InvestigationMediaRecord,
  InvestigationNoteRecord,
  InvestigationPersonRecord,
  InvestigationRecord,
  linkPersonToInvestigation,
  listPersons,
  PersonRecord,
  StagedInvestigationCluster,
  StagedInvestigationFace,
  storageUrl,
  unlinkPersonFromInvestigation,
  updateInvestigation,
  uploadInvestigationDocument,
} from "../api";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { EmptyState } from "../components/EmptyState";
import { FaceScanLoader } from "../components/FaceScanLoader";
import { useUi } from "../components/ToastContext";
import { VideoFaceOverlayPlayer } from "../components/VideoFaceOverlayPlayer";
import { downloadInvestigationPdf } from "../utils/pdfInvestigation";

interface Props {
  userId: string;
}

type TabKey = "analyze" | "media" | "evidence" | "timeline" | "visuals";

interface StagedSelection {
  selected: boolean;
  name: string;
  note: string;
}

interface CustomNode {
  id: string;
  label: string;
  kind: "entity" | "location" | "event" | "evidence";
  x: number;
  y: number;
}

interface CustomEdge {
  id: string;
  from: string;
  to: string;
  label: string;
}

interface DiagramPayload {
  customNodes: CustomNode[];
  customEdges: CustomEdge[];
  nodePositions?: Record<string, { x: number; y: number }>;
}

function parseDiagramJson(raw?: string | null): DiagramPayload {
  if (!raw) return { customNodes: [], customEdges: [], nodePositions: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<DiagramPayload>;
    return {
      customNodes: Array.isArray(parsed.customNodes) ? parsed.customNodes : [],
      customEdges: Array.isArray(parsed.customEdges) ? parsed.customEdges : [],
      nodePositions: parsed.nodePositions && typeof parsed.nodePositions === "object" ? parsed.nodePositions : {},
    };
  } catch {
    return { customNodes: [], customEdges: [], nodePositions: {} };
  }
}

function parseDetections(raw: string): InvestigationMediaDetection[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatMs(ms?: number | null): string {
  if (typeof ms !== "number" || ms < 0) return "00:00";
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

const STATUS_STYLE: Record<string, { color: string; bg: string; border: string }> = {
  active: { color: "#20D6A0", bg: "rgba(32, 214, 160, 0.12)", border: "rgba(32, 214, 160, 0.35)" },
  review: { color: "#F4B942", bg: "rgba(244, 185, 66, 0.12)", border: "rgba(244, 185, 66, 0.35)" },
  closed: { color: "#8A9BB0", bg: "rgba(138, 155, 176, 0.12)", border: "rgba(138, 155, 176, 0.35)" },
};

export function InvestigationDetailPage({ userId }: Props) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { notify, setGlobalLoading } = useUi();

  const [investigation, setInvestigation] = useState<InvestigationRecord | null>(null);
  const [persons, setPersons] = useState<InvestigationPersonRecord[]>([]);
  const [documents, setDocuments] = useState<InvestigationDocumentRecord[]>([]);
  const [notes, setNotes] = useState<InvestigationNoteRecord[]>([]);
  const [mediaList, setMediaList] = useState<InvestigationMediaRecord[]>([]);
  const [events, setEvents] = useState<InvestigationEventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabKey>("analyze");
  const [exportingPdf, setExportingPdf] = useState(false);
  const [watchlistExpanded, setWatchlistExpanded] = useState(false);
  const [subjectQuery, setSubjectQuery] = useState("");
  const [subjectFilter, setSubjectFilter] = useState<"all" | "watchlist" | "with_photo" | "text_only">("all");
  const [subjectsLimit, setSubjectsLimit] = useState(48);

  // Media Analysis State
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [showAllSelectedFiles, setShowAllSelectedFiles] = useState(false);
  const [analyzeBatchProgress, setAnalyzeBatchProgress] = useState<{
    done: number;
    total: number;
    file: string;
    previewUrl?: string | null;
  } | null>(null);
  const [scanMode, setScanMode] = useState<"selected" | "scan_only" | "auto">("selected");
  const [analyzing, setAnalyzing] = useState(false);
  const [matchedResults, setMatchedResults] = useState<
    Array<{ person: PersonRecord; similarity: number; source_filename: string; crop_path: string }>
  >([]);
  const [autoCreatedResults, setAutoCreatedResults] = useState<
    Array<{ person: PersonRecord; source_filename: string; crop_path: string }>
  >([]);
  const [stagingId, setStagingId] = useState<string | null>(null);
  const [stagedFaces, setStagedFaces] = useState<StagedInvestigationFace[]>([]);
  const [stagedSelections, setStagedSelections] = useState<Record<number, StagedSelection>>({});
  const [createdFromStaged, setCreatedFromStaged] = useState<Record<number, PersonRecord>>({});
  const [stagedClusters, setStagedClusters] = useState<StagedInvestigationCluster[]>([]);
  const [clusterSelections, setClusterSelections] = useState<Record<number, StagedSelection>>({});
  const [createdClusters, setCreatedClusters] = useState<Record<number, PersonRecord>>({});
  const [approvingClusterId, setApprovingClusterId] = useState<number | null>(null);
  const [unmatchedViewMode, setUnmatchedViewMode] = useState<"clusters" | "faces">("clusters");
  const [approving, setApproving] = useState(false);
  const [approvingIndex, setApprovingIndex] = useState<number | null>(null);

  // Link Existing Person Modal
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [linkSearchQuery, setLinkSearchQuery] = useState("");
  const [linkSearchResults, setLinkSearchResults] = useState<PersonRecord[]>([]);
  const [linkNote, setLinkNote] = useState("");
  const [linkingPerson, setLinkingPerson] = useState(false);

  // Evidence Media Refs & Natural Dimensions
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const [imgDims, setImgDims] = useState<Record<string, { w: number; h: number }>>({});
  const [highlightedDet, setHighlightedDet] = useState<string | null>(null);

  // Documents & Notes State
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docDesc, setDocDesc] = useState("");
  const [docPersonId, setDocPersonId] = useState("");
  const [uploadingDoc, setUploadingDoc] = useState(false);

  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [notePersonId, setNotePersonId] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Diagram State
  const [diagram, setDiagram] = useState<DiagramPayload>({ customNodes: [], customEdges: [], nodePositions: {} });
  const [newNodeLabel, setNewNodeLabel] = useState("");
  const [newNodeKind, setNewNodeKind] = useState<CustomNode["kind"]>("entity");
  const [newEdgeFrom, setNewEdgeFrom] = useState("");
  const [newEdgeTo, setNewEdgeTo] = useState("");
  const [newEdgeLabel, setNewEdgeLabel] = useState("linked");
  const [savingDiagram, setSavingDiagram] = useState(false);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  // Confirm Dialogs
  const [unlinkTarget, setUnlinkTarget] = useState<InvestigationPersonRecord | null>(null);
  const [deleteDocTarget, setDeleteDocTarget] = useState<InvestigationDocumentRecord | null>(null);
  const [deleteNoteTarget, setDeleteNoteTarget] = useState<InvestigationNoteRecord | null>(null);

  const loadDetail = async () => {
    if (!id) return;
    setLoading(true);
    try {
      const data = await getInvestigationDetail(userId, id);
      setInvestigation(data.investigation);
      setPersons(data.persons);
      setDocuments(data.documents);
      setNotes(data.notes);
      setMediaList(data.media ?? []);
      setEvents(data.events ?? []);
      setDiagram(parseDiagramJson(data.investigation.diagram_json));
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to load investigation", "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDetail();
  }, [id, userId]);

  useEffect(() => {
    if (!linkModalOpen) return;
    const t = setTimeout(() => {
      void (async () => {
        try {
          const list = await listPersons(userId, linkSearchQuery.trim() || undefined, 20, 0);
          setLinkSearchResults(list);
        } catch {
          // ignore
        }
      })();
    }, 150);
    return () => clearTimeout(t);
  }, [linkModalOpen, linkSearchQuery, userId]);

  const handleStatusChange = async (newStatus: "active" | "review" | "closed") => {
    if (!id || !investigation) return;
    try {
      const updated = await updateInvestigation(userId, id, { status: newStatus });
      setInvestigation(updated);
      notify(`Case status updated to ${newStatus.toUpperCase()}.`, "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to update status", "err");
    }
  };

  const handleExportPdf = async () => {
    if (!investigation) return;
    setExportingPdf(true);
    try {
      await downloadInvestigationPdf({
        investigation,
        persons,
        documents,
        notes,
        events,
      });
      notify("Investigation PDF report downloaded.", "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to export PDF", "err");
    } finally {
      setExportingPdf(false);
    }
  };

  const handleFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length > 0) {
      setSelectedFiles((prev) => [...prev, ...files]);
    }
  };

  const handleAnalyzeMedia = async () => {
    if (!id || selectedFiles.length === 0) {
      notify("Select at least one photo or video to analyze.", "err");
      return;
    }
    setAnalyzing(true);
    setGlobalLoading(true);
    setAnalyzeBatchProgress({ done: 0, total: selectedFiles.length, file: selectedFiles[0]?.name ?? "" });
    try {
      const chunkSize = Math.min(10, selectedFiles.length);
      const allMatched: Array<{ person: PersonRecord; similarity: number; source_filename: string; crop_path: string }> = [];
      const allAutoCreated: Array<{ person: PersonRecord; source_filename: string; crop_path: string }> = [];
      let lastRes: Awaited<ReturnType<typeof analyzeInvestigationMedia>> | null = null;
      let failedChunks = 0;

      for (let i = 0; i < selectedFiles.length; i += chunkSize) {
        const chunk = selectedFiles.slice(i, i + chunkSize);
        const firstImg = chunk.find((f) => f.type.startsWith("image/"));
        setAnalyzeBatchProgress({
          done: i,
          total: selectedFiles.length,
          file: chunk[0]?.name ?? "",
          previewUrl: firstImg ? URL.createObjectURL(firstImg) : null,
        });
        try {
          const chunkRes = await analyzeInvestigationMedia(
            userId,
            id,
            chunk,
            scanMode === "auto",
            scanMode === "scan_only"
          );
          allMatched.push(...chunkRes.matched);
          allAutoCreated.push(...chunkRes.auto_created);
          lastRes = chunkRes;
        } catch {
          failedChunks += 1;
        }
        setAnalyzeBatchProgress({
          done: Math.min(selectedFiles.length, i + chunk.length),
          total: selectedFiles.length,
          file: chunk[chunk.length - 1]?.name ?? "",
        });
      }

      if (failedChunks > 0) {
        notify(`${failedChunks} batch chunk(s) failed; remaining results were preserved.`, "info");
      }
      if (!lastRes) return;
      const res = {
        ...lastRes,
        matched: allMatched,
        auto_created: allAutoCreated,
      };
      setMatchedResults(res.matched);
      setAutoCreatedResults(res.auto_created);
      setStagingId(res.staging_id);
      setStagedFaces(res.unmatched_staged);
      setCreatedFromStaged({});
      const clusters = res.unmatched_clusters ?? [];
      setStagedClusters(clusters);
      setCreatedClusters({});
      setUnmatchedViewMode(clusters.length > 0 ? "clusters" : "faces");

      const initialSelections: Record<number, StagedSelection> = {};
      res.unmatched_staged.forEach((face) => {
        initialSelections[face.index] = {
          selected: scanMode !== "scan_only",
          name: "",
          note: `Detected in ${face.source_filename}`,
        };
      });
      setStagedSelections(initialSelections);

      const initialClusterSelections: Record<number, StagedSelection> = {};
      clusters.forEach((cluster) => {
        const files = Array.from(new Set(cluster.previews.map((p) => p.source_filename))).slice(0, 3).join(", ");
        initialClusterSelections[cluster.cluster_id] = {
          selected: scanMode !== "scan_only",
          name: cluster.label,
          note: `${cluster.occurrence_count} appearance(s) in ${files}`,
        };
      });
      setClusterSelections(initialClusterSelections);
      setSelectedFiles([]);
      setShowAllSelectedFiles(false);
      await loadDetail();
      notify(
        `Analysis complete: ${res.matched.length} matched, ${res.auto_created.length} auto-created, ${res.unmatched_staged.length} unmatched (${clusters.length} subject cluster(s)).`,
        "ok"
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Media analysis failed", "err");
    } finally {
      setAnalyzing(false);
      setAnalyzeBatchProgress(null);
      setGlobalLoading(false);
    }
  };

  const handleSelectAllStaged = (checked: boolean) => {
    setStagedSelections((prev) => {
      const next: Record<number, StagedSelection> = {};
      for (const face of stagedFaces) {
        next[face.index] = {
          ...(prev[face.index] ?? { name: "", note: "" }),
          selected: checked,
        };
      }
      return next;
    });
  };

  const handleApproveSelected = async () => {
    if (!id || !stagingId) return;
    const approvedItems = stagedFaces
      .filter((f) => stagedSelections[f.index]?.selected && !createdFromStaged[f.index])
      .map((f) => ({
        index: f.index,
        name: stagedSelections[f.index]?.name.trim() || undefined,
        note: stagedSelections[f.index]?.note.trim() || undefined,
      }));

    if (approvedItems.length === 0) {
      notify("Select at least one unmatched face to approve.", "err");
      return;
    }

    setApproving(true);
    setGlobalLoading(true);
    try {
      const res = await approveInvestigationFaces(userId, id, stagingId, approvedItems, false);
      notify(`Created and linked ${res.approved_count} new subject profile(s).`, "ok");
      setStagingId(null);
      setStagedFaces([]);
      setStagedSelections({});
      setCreatedFromStaged({});
      await loadDetail();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to approve faces", "err");
    } finally {
      setApproving(false);
      setGlobalLoading(false);
    }
  };

  const handleMakeSingleProfile = async (faceIndex: number) => {
    if (!id || !stagingId) return;
    const sel = stagedSelections[faceIndex];
    setApprovingIndex(faceIndex);
    try {
      const res = await approveInvestigationFaces(
        userId,
        id,
        stagingId,
        [
          {
            index: faceIndex,
            name: sel?.name.trim() || undefined,
            note: sel?.note.trim() || undefined,
          },
        ],
        true
      );
      const created = res.created_persons?.find((c) => c.index === faceIndex)?.person;
      if (created) {
        setCreatedFromStaged((prev) => ({ ...prev, [faceIndex]: created }));
      }
      setStagedSelections((prev) => ({
        ...prev,
        [faceIndex]: { ...(prev[faceIndex] ?? { name: "", note: "" }), selected: false },
      }));
      await loadDetail();
      notify(`Created profile "${created?.name ?? "Unnamed Subject"}" and linked to case.`, "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to create profile", "err");
    } finally {
      setApprovingIndex(null);
    }
  };

  const handleSelectAllClusters = (selected: boolean) => {
    setClusterSelections((prev) => {
      const next = { ...prev };
      for (const c of stagedClusters) {
        if (!createdClusters[c.cluster_id]) {
          next[c.cluster_id] = { ...(next[c.cluster_id] ?? { name: c.label, note: "" }), selected };
        }
      }
      return next;
    });
  };

  const handleMakeClusterProfile = async (cluster: StagedInvestigationCluster) => {
    if (!id || !stagingId) return;
    const sel = clusterSelections[cluster.cluster_id];
    setApprovingClusterId(cluster.cluster_id);
    try {
      const res = await approveInvestigationFaces(
        userId,
        id,
        stagingId,
        [
          {
            index: cluster.representative_index,
            face_indices: cluster.face_indices,
            name: sel?.name.trim() || cluster.label,
            note: sel?.note.trim() || undefined,
          },
        ],
        true
      );
      const created = res.created_persons?.find((c) => c.index === cluster.representative_index)?.person;
      if (created) {
        setCreatedClusters((prev) => ({ ...prev, [cluster.cluster_id]: created }));
        setCreatedFromStaged((prev) => {
          const next = { ...prev };
          for (const idx of cluster.face_indices) next[idx] = created;
          return next;
        });
      }
      setClusterSelections((prev) => ({
        ...prev,
        [cluster.cluster_id]: { ...(prev[cluster.cluster_id] ?? { name: cluster.label, note: "" }), selected: false },
      }));
      await loadDetail();
      notify(
        `Created unified profile "${created?.name ?? cluster.label}" with ${cluster.face_indices.length} appearance(s).`,
        "ok"
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to create cluster profile", "err");
    } finally {
      setApprovingClusterId(null);
    }
  };

  const handleApproveSelectedClusters = async () => {
    if (!id || !stagingId) return;
    const targetClusters = stagedClusters.filter(
      (c) => clusterSelections[c.cluster_id]?.selected && !createdClusters[c.cluster_id]
    );
    if (targetClusters.length === 0) {
      notify("Select at least one unknown subject cluster to create profiles.", "err");
      return;
    }
    const approvedItems = targetClusters.map((c) => ({
      index: c.representative_index,
      face_indices: c.face_indices,
      name: clusterSelections[c.cluster_id]?.name.trim() || c.label,
      note: clusterSelections[c.cluster_id]?.note.trim() || undefined,
    }));
    setApproving(true);
    setGlobalLoading(true);
    try {
      const res = await approveInvestigationFaces(userId, id, stagingId, approvedItems, true);
      if (res.created_persons) {
        setCreatedClusters((prev) => {
          const next = { ...prev };
          for (const c of targetClusters) {
            const found = res.created_persons?.find((p) => p.index === c.representative_index)?.person;
            if (found) next[c.cluster_id] = found;
          }
          return next;
        });
        setCreatedFromStaged((prev) => {
          const next = { ...prev };
          for (const c of targetClusters) {
            const found = res.created_persons?.find((p) => p.index === c.representative_index)?.person;
            if (found) {
              for (const idx of c.face_indices) next[idx] = found;
            }
          }
          return next;
        });
      }
      await loadDetail();
      notify(`Created ${res.approved_count} unified profile(s) from selected clusters.`, "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to approve clusters", "err");
    } finally {
      setApproving(false);
      setGlobalLoading(false);
    }
  };

  const handleLinkExistingPerson = async (person: PersonRecord) => {
    if (!id) return;
    setLinkingPerson(true);
    try {
      const updated = await linkPersonToInvestigation(userId, id, person.id, linkNote.trim() || undefined);
      setPersons(updated);
      setLinkModalOpen(false);
      setLinkNote("");
      await loadDetail();
      notify(`Linked ${person.name ?? "Subject"} to investigation.`, "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to link person", "err");
    } finally {
      setLinkingPerson(false);
    }
  };

  const handleUnlinkPerson = async () => {
    if (!id || !unlinkTarget) return;
    try {
      await unlinkPersonFromInvestigation(userId, id, unlinkTarget.person_id);
      setPersons((prev) => prev.filter((p) => p.person_id !== unlinkTarget.person_id));
      await loadDetail();
      notify(`Unlinked ${unlinkTarget.name ?? "subject"} from case.`, "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to unlink subject", "err");
    } finally {
      setUnlinkTarget(null);
    }
  };

  const handleUploadDocument = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !docFile) {
      notify("Choose a document file to upload.", "err");
      return;
    }
    setUploadingDoc(true);
    try {
      const created = await uploadInvestigationDocument(
        userId,
        id,
        docFile,
        docDesc.trim() || undefined,
        docPersonId || undefined
      );
      setDocuments((prev) => [created, ...prev]);
      setDocFile(null);
      setDocDesc("");
      setDocPersonId("");
      await loadDetail();
      notify(`Uploaded document "${created.original_filename}".`, "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Document upload failed", "err");
    } finally {
      setUploadingDoc(false);
    }
  };

  const handleDeleteDoc = async () => {
    if (!id || !deleteDocTarget) return;
    try {
      await deleteInvestigationDocument(userId, id, deleteDocTarget.id);
      setDocuments((prev) => prev.filter((d) => d.id !== deleteDocTarget.id));
      notify("Document removed from investigation.", "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to delete document", "err");
    } finally {
      setDeleteDocTarget(null);
    }
  };

  const handleCreateNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !noteTitle.trim() || !noteContent.trim()) {
      notify("Note title and content are required.", "err");
      return;
    }
    setSavingNote(true);
    try {
      const created = await createInvestigationNote(userId, id, {
        title: noteTitle.trim(),
        content: noteContent.trim(),
        linked_person_id: notePersonId || undefined,
      });
      setNotes((prev) => [created, ...prev]);
      setNoteTitle("");
      setNoteContent("");
      setNotePersonId("");
      await loadDetail();
      notify("Investigation note saved.", "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to save note", "err");
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteNote = async () => {
    if (!id || !deleteNoteTarget) return;
    try {
      await deleteInvestigationNote(userId, id, deleteNoteTarget.id);
      setNotes((prev) => prev.filter((n) => n.id !== deleteNoteTarget.id));
      notify("Note removed.", "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to delete note", "err");
    } finally {
      setDeleteNoteTarget(null);
    }
  };

  // Diagram helpers (with draggable positions)
  const allDiagramNodes = useMemo(() => {
    const posMap = diagram.nodePositions ?? {};
    const resolvePos = (nodeId: string, defX: number, defY: number) => {
      const saved = posMap[nodeId];
      return saved ? { x: saved.x, y: saved.y } : { x: defX, y: defY };
    };

    const nodes: Array<{ id: string; label: string; kind: string; x: number; y: number; color: string }> = [];
    if (investigation) {
      const nid = `case-${investigation.id}`;
      const pos = resolvePos(nid, 420, 50);
      nodes.push({
        id: nid,
        label: `${investigation.case_number}: ${investigation.title}`,
        kind: "case",
        ...pos,
        color: "#00C8FF",
      });
    }
    persons.forEach((p, idx) => {
      const nid = `person-${p.person_id}`;
      const pos = resolvePos(nid, 120 + (idx % 3) * 280, 165 + Math.floor(idx / 3) * 90);
      nodes.push({
        id: nid,
        label: p.name ?? "Unnamed Subject",
        kind: p.is_watchlist ? "watchlist" : "person",
        ...pos,
        color: p.is_watchlist ? "#FF5263" : "#20D6A0",
      });
    });
    const baseDocY = 165 + Math.max(1, Math.ceil(persons.length / 3)) * 90;
    documents.forEach((d, idx) => {
      const nid = `doc-${d.id}`;
      const pos = resolvePos(nid, 120 + (idx % 3) * 280, baseDocY + Math.floor(idx / 3) * 80);
      nodes.push({
        id: nid,
        label: d.original_filename,
        kind: "document",
        ...pos,
        color: "#F4B942",
      });
    });
    const baseNoteY = baseDocY + Math.max(1, Math.ceil(documents.length / 3)) * 80;
    notes.forEach((n, idx) => {
      const nid = `note-${n.id}`;
      const pos = resolvePos(nid, 120 + (idx % 3) * 280, baseNoteY + Math.floor(idx / 3) * 80);
      nodes.push({
        id: nid,
        label: n.title,
        kind: "note",
        ...pos,
        color: "#8B7CFF",
      });
    });
    diagram.customNodes.forEach((cn) => {
      const pos = resolvePos(cn.id, cn.x, cn.y);
      nodes.push({
        id: cn.id,
        label: cn.label,
        kind: cn.kind,
        ...pos,
        color: "#FF5263",
      });
    });
    return nodes;
  }, [investigation, persons, documents, notes, diagram.customNodes, diagram.nodePositions]);

  const allDiagramEdges = useMemo(() => {
    const edges: Array<{ id: string; from: string; to: string; label: string; custom?: boolean }> = [];
    if (investigation) {
      const caseId = `case-${investigation.id}`;
      persons.forEach((p) => {
        edges.push({
          id: `auto-p-${p.person_id}`,
          from: caseId,
          to: `person-${p.person_id}`,
          label: p.match_status === "matched" ? "matched" : "subject",
        });
      });
      documents.forEach((d) => {
        edges.push({
          id: `auto-d-${d.id}`,
          from: d.linked_person_id ? `person-${d.linked_person_id}` : caseId,
          to: `doc-${d.id}`,
          label: "document",
        });
      });
      notes.forEach((n) => {
        edges.push({
          id: `auto-n-${n.id}`,
          from: n.linked_person_id ? `person-${n.linked_person_id}` : caseId,
          to: `note-${n.id}`,
          label: "note",
        });
      });
    }
    diagram.customEdges.forEach((ce) => {
      edges.push({ ...ce, custom: true });
    });
    return edges;
  }, [investigation, persons, documents, notes, diagram.customEdges]);

  const handleSvgPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!draggingNodeId || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const x = Math.max(100, Math.min(rect.width - 100, e.clientX - rect.left));
    const y = Math.max(30, Math.min(720, e.clientY - rect.top));
    setDiagram((prev) => ({
      ...prev,
      nodePositions: {
        ...(prev.nodePositions ?? {}),
        [draggingNodeId]: { x, y },
      },
    }));
  };

  const handleAddCustomNode = () => {
    if (!newNodeLabel.trim()) return;
    const count = diagram.customNodes.length;
    const node: CustomNode = {
      id: `custom-${Date.now()}`,
      label: newNodeLabel.trim(),
      kind: newNodeKind,
      x: 130 + (count % 3) * 230,
      y: 440 + Math.floor(count / 3) * 80,
    };
    setDiagram((prev) => ({ ...prev, customNodes: [...prev.customNodes, node] }));
    setNewNodeLabel("");
  };

  const handleAddCustomEdge = () => {
    if (!newEdgeFrom || !newEdgeTo || newEdgeFrom === newEdgeTo) return;
    const edge: CustomEdge = {
      id: `edge-${Date.now()}`,
      from: newEdgeFrom,
      to: newEdgeTo,
      label: newEdgeLabel.trim() || "linked",
    };
    setDiagram((prev) => ({ ...prev, customEdges: [...prev.customEdges, edge] }));
  };

  const handleSaveDiagram = async () => {
    if (!id) return;
    setSavingDiagram(true);
    try {
      const updated = await updateInvestigation(userId, id, {
        diagram_json: JSON.stringify(diagram),
      });
      setInvestigation(updated);
      notify("Investigation diagram & layout saved.", "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to save diagram", "err");
    } finally {
      setSavingDiagram(false);
    }
  };

  // Watchlist alert subjects
  const watchlistSubjects = useMemo(() => {
    const map = new Map<string, { name: string; reason?: string | null; personId: string }>();
    persons.forEach((p) => {
      if (p.is_watchlist) {
        map.set(p.person_id, {
          name: p.name ?? "Unnamed Subject",
          reason: p.watchlist_reason,
          personId: p.person_id,
        });
      }
    });
    matchedResults.forEach((m) => {
      if (m.person.is_watchlist) {
        map.set(m.person.id, {
          name: m.person.name ?? "Unnamed Subject",
          reason: m.person.watchlist_reason,
          personId: m.person.id,
        });
      }
    });
    return Array.from(map.values());
  }, [persons, matchedResults]);

  const filteredSubjects = useMemo(() => {
    const q = subjectQuery.trim().toLowerCase();
    return persons.filter((p) => {
      if (subjectFilter === "watchlist" && !p.is_watchlist) return false;
      if (subjectFilter === "with_photo" && !p.primary_face_path) return false;
      if (subjectFilter === "text_only" && Boolean(p.primary_face_path)) return false;
      if (!q) return true;
      return (
        (p.name || "").toLowerCase().includes(q) ||
        (p.occupation || "").toLowerCase().includes(q) ||
        (p.location || "").toLowerCase().includes(q) ||
        (p.note || "").toLowerCase().includes(q) ||
        (p.watchlist_reason || "").toLowerCase().includes(q)
      );
    });
  }, [persons, subjectQuery, subjectFilter]);

  // Chart calculations (strictly real counts)
  const matchedCount = persons.filter((p) => p.match_status === "matched").length;
  const createdOrManualCount = persons.length - matchedCount;
  const chartBars = [
    { label: "Matched Subjects", value: matchedCount, color: "#00C8FF" },
    { label: "New / Manual Subjects", value: createdOrManualCount, color: "#20D6A0" },
    { label: "Evidence Media", value: mediaList.length, color: "#00C8FF" },
    { label: "Case Documents", value: documents.length, color: "#F4B942" },
    { label: "Case Notes", value: notes.length, color: "#8B7CFF" },
  ];
  const maxBar = Math.max(1, ...chartBars.map((b) => b.value));

  if (loading) {
    return (
      <div
        style={{
          padding: "40px",
          background: "#10161E",
          border: "1px solid #263443",
          borderRadius: "4px",
          color: "#8A9BB0",
          fontFamily: "'JetBrains Mono', monospace",
          fontSize: "12px",
          textAlign: "center",
        }}
      >
        LOADING INVESTIGATION WORKSPACE...
      </div>
    );
  }

  if (!investigation) {
    return (
      <EmptyState
        title="Investigation not found"
        description="The requested case file does not exist or belongs to another workspace."
        action={
          <Link
            to="/investigations"
            style={{
              padding: "8px 14px",
              borderRadius: "4px",
              border: "1px solid #00C8FF",
              color: "#00C8FF",
              textDecoration: "none",
              fontSize: "12px",
            }}
          >
            Back to Investigations
          </Link>
        }
      />
    );
  }

  const stStyle = STATUS_STYLE[investigation.status] ?? STATUS_STYLE.active;
  const svgHeight = Math.max(540, ...allDiagramNodes.map((n) => n.y + 80));

  return (
    <div className="archive-scope" style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      {/* Watchlist Alert Banner */}
      {watchlistSubjects.length > 0 && (
        <div
          style={{
            background: "rgba(255, 82, 99, 0.12)",
            border: "1px solid rgba(255, 82, 99, 0.6)",
            borderRadius: "4px",
            padding: "12px 16px",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#FF5263", fontWeight: 700 }}>
                PRIORITY WATCHLIST ALERT ({watchlistSubjects.length} SUBJECT{watchlistSubjects.length > 1 ? "S" : ""})
              </div>
              <div style={{ fontSize: "12px", color: "#E6EDF3", marginTop: "3px" }}>
                {watchlistSubjects
                  .slice(0, 4)
                  .map((w) => w.name)
                  .join(" • ")}
                {watchlistSubjects.length > 4 && (
                  <span style={{ color: "#8A9BB0" }}> • +{watchlistSubjects.length - 4} more</span>
                )}
              </div>
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              {watchlistSubjects.slice(0, 2).map((w) => (
                <Link
                  key={w.personId}
                  to={`/persons/${w.personId}`}
                  style={{
                    padding: "5px 10px",
                    borderRadius: "4px",
                    border: "1px solid #FF5263",
                    color: "#FF5263",
                    fontSize: "11px",
                    fontFamily: "'JetBrains Mono', monospace",
                    textDecoration: "none",
                  }}
                >
                  Inspect {w.name} →
                </Link>
              ))}
              {watchlistSubjects.length > 2 && (
                <button
                  type="button"
                  onClick={() => setWatchlistExpanded((v) => !v)}
                  style={{
                    padding: "5px 10px",
                    borderRadius: "4px",
                    border: "1px solid rgba(255, 82, 99, 0.55)",
                    background: "rgba(255, 82, 99, 0.14)",
                    color: "#FF5263",
                    fontSize: "11px",
                    fontFamily: "'JetBrains Mono', monospace",
                    cursor: "pointer",
                  }}
                >
                  {watchlistExpanded ? "Collapse List" : `View All (${watchlistSubjects.length})`}
                </button>
              )}
            </div>
          </div>

          {watchlistExpanded && (
            <div
              style={{
                maxHeight: "240px",
                overflowY: "auto",
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
                gap: "6px",
                paddingTop: "8px",
                borderTop: "1px solid rgba(255, 82, 99, 0.25)",
              }}
            >
              {watchlistSubjects.map((w) => (
                <Link
                  key={w.personId}
                  to={`/persons/${w.personId}`}
                  style={{
                    padding: "6px 8px",
                    borderRadius: "4px",
                    border: "1px solid rgba(255, 82, 99, 0.35)",
                    background: "#080B0F",
                    color: "#E6EDF3",
                    fontSize: "11px",
                    textDecoration: "none",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={w.reason ? `${w.name} — ${w.reason}` : w.name}
                >
                  <strong style={{ color: "#FF5263" }}>{w.name}</strong>
                  {w.reason ? <span style={{ color: "#8A9BB0" }}> · {w.reason}</span> : null}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Case Header */}
      <div
        style={{
          background: "#10161E",
          border: "1px solid #263443",
          borderRadius: "4px",
          padding: "18px 20px",
          display: "flex",
          flexDirection: "column",
          gap: "12px",
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
          }}
        >
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "6px" }}>
              <button
                type="button"
                onClick={() => {
                  if (window.history.length > 1) navigate(-1);
                  else navigate("/investigations");
                }}
                style={{
                  padding: "3px 9px",
                  borderRadius: "4px",
                  border: "1px solid #263443",
                  background: "#151D27",
                  color: "#E6EDF3",
                  fontSize: "11px",
                  fontFamily: "'JetBrains Mono', monospace",
                  cursor: "pointer",
                }}
              >
                ← BACK
              </button>
              <Link
                to="/investigations"
                style={{
                  color: "#8A9BB0",
                  fontSize: "12px",
                  textDecoration: "none",
                  fontFamily: "'JetBrains Mono', monospace",
                }}
              >
                INVESTIGATIONS
              </Link>
              <span style={{ color: "#263443" }}>/</span>
              <span
                style={{
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: "12px",
                  color: "#00C8FF",
                  fontWeight: 600,
                }}
              >
                {investigation.case_number}
              </span>
            </div>
            <h1 style={{ margin: 0, fontSize: "22px", fontWeight: 600, color: "#E6EDF3" }}>
              {investigation.title}
            </h1>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              disabled={exportingPdf}
              onClick={() => void handleExportPdf()}
              style={{
                padding: "6px 12px",
                borderRadius: "4px",
                border: "1px solid #00C8FF",
                background: "rgba(0, 200, 255, 0.12)",
                color: "#00C8FF",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "11px",
                fontWeight: 600,
                cursor: exportingPdf ? "not-allowed" : "pointer",
              }}
            >
              {exportingPdf ? "BUILDING PDF..." : "EXPORT CASE PDF"}
            </button>
            <span
              style={{
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "11px",
                color: stStyle.color,
                background: stStyle.bg,
                border: `1px solid ${stStyle.border}`,
                padding: "4px 10px",
                borderRadius: "4px",
                textTransform: "uppercase",
              }}
            >
              {investigation.status}
            </span>
            <select
              value={investigation.status}
              onChange={(e) => void handleStatusChange(e.target.value as "active" | "review" | "closed")}
              style={{
                padding: "6px 10px",
                background: "#080B0F",
                border: "1px solid #263443",
                borderRadius: "4px",
                color: "#E6EDF3",
                fontSize: "12px",
              }}
            >
              <option value="active">Status: Active</option>
              <option value="review">Status: Review</option>
              <option value="closed">Status: Closed</option>
            </select>
          </div>
        </div>

        {investigation.description && (
          <p style={{ margin: 0, fontSize: "13px", color: "#8A9BB0", lineHeight: 1.5 }}>
            {investigation.description}
          </p>
        )}

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "18px",
            paddingTop: "8px",
            borderTop: "1px solid #263443",
            fontFamily: "'JetBrains Mono', monospace",
            fontSize: "11px",
            color: "#8A9BB0",
          }}
        >
          {investigation.location && <span>LOCATION: {investigation.location}</span>}
          {investigation.lead_officer && <span>LEAD: {investigation.lead_officer}</span>}
          <span style={{ color: "#20D6A0" }}>SUBJECTS: {persons.length}</span>
          <span style={{ color: "#00C8FF" }}>EVIDENCE MEDIA: {mediaList.length}</span>
          <span style={{ color: "#F4B942" }}>DOCUMENTS: {documents.length}</span>
          <span style={{ color: "#8B7CFF" }}>NOTES: {notes.length}</span>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", borderBottom: "1px solid #263443", paddingBottom: "8px" }}>
        {[
          { key: "analyze", label: "Media Sweep & Subjects" },
          { key: "media", label: `Evidence Media & Video Tracks (${mediaList.length})` },
          { key: "evidence", label: "Documents & Notes" },
          { key: "timeline", label: `Case Timeline (${events.length})` },
          { key: "visuals", label: "Charts & Diagram" },
        ].map((tab) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key as TabKey)}
              style={{
                padding: "8px 14px",
                borderRadius: "4px",
                border: `1px solid ${active ? "#00C8FF" : "#263443"}`,
                background: active ? "rgba(0, 200, 255, 0.12)" : "#10161E",
                color: active ? "#00C8FF" : "#8A9BB0",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "11px",
                fontWeight: active ? 600 : 400,
                cursor: "pointer",
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: MEDIA SWEEP & SUBJECTS */}
      {activeTab === "analyze" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          <div
            style={{
              background: "#10161E",
              border: "1px solid #263443",
              borderRadius: "4px",
              padding: "18px",
              display: "flex",
              flexDirection: "column",
              gap: "14px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
              <div>
                <div style={{ fontSize: "15px", fontWeight: 600, color: "#E6EDF3" }}>
                  Batch Photo & Video Analysis
                </div>
                <div style={{ fontSize: "12px", color: "#8A9BB0", marginTop: "2px" }}>
                  Upload photos or videos. Detected faces are checked against the Qdrant database; unmatched faces can be auto-approved, batch-approved, or created individually.
                </div>
              </div>

              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                {[
                  {
                    key: "selected" as const,
                    label: "Selected Approve",
                    title: "Match database faces and choose which new faces to make profiles",
                  },
                  {
                    key: "scan_only" as const,
                    label: "Investigation Only (Scan Only)",
                    title: "Scan photos/videos without creating profiles; each detected face gets a Make Profile button",
                  },
                  {
                    key: "auto" as const,
                    label: "Auto-Approve All",
                    title: "Automatically create profiles for all unmatched faces",
                  },
                ].map((m) => {
                  const active = scanMode === m.key;
                  return (
                    <button
                      key={m.key}
                      type="button"
                      title={m.title}
                      onClick={() => setScanMode(m.key)}
                      style={{
                        padding: "7px 11px",
                        borderRadius: "4px",
                        border: `1px solid ${active ? "#00C8FF" : "#263443"}`,
                        background: active ? "rgba(0, 200, 255, 0.14)" : "#151D27",
                        color: active ? "#00C8FF" : "#8A9BB0",
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: "11px",
                        fontWeight: active ? 600 : 400,
                        cursor: "pointer",
                      }}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              style={{
                border: "1px dashed #263443",
                background: "#080B0F",
                borderRadius: "4px",
                padding: "18px",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
              }}
            >
              <input
                type="file"
                multiple
                accept="image/*,video/*"
                onChange={handleFilePick}
                style={{ color: "#E6EDF3", fontSize: "12px" }}
              />
              <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#8A9BB0" }}>
                  {selectedFiles.length} FILE(S) QUEUED
                </span>
                {selectedFiles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedFiles([])}
                    style={{
                      padding: "6px 10px",
                      borderRadius: "4px",
                      border: "1px solid #263443",
                      background: "#151D27",
                      color: "#8A9BB0",
                      fontSize: "11px",
                      cursor: "pointer",
                    }}
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  disabled={analyzing || selectedFiles.length === 0}
                  onClick={() => void handleAnalyzeMedia()}
                  style={{
                    padding: "8px 16px",
                    borderRadius: "4px",
                    border: "1px solid #00C8FF",
                    background: "rgba(0, 200, 255, 0.14)",
                    color: "#00C8FF",
                    fontFamily: "'JetBrains Mono', monospace",
                    fontSize: "12px",
                    fontWeight: 600,
                    cursor: analyzing || selectedFiles.length === 0 ? "not-allowed" : "pointer",
                  }}
                >
                  {analyzing ? "SCANNING MEDIA..." : "RUN INTELLIGENCE SCAN"}
                </button>
              </div>
            </div>

            {analyzing && (
              <FaceScanLoader
                previewUrl={analyzeBatchProgress?.previewUrl ?? null}
                mode="investigate"
                activeFilename={analyzeBatchProgress?.file || selectedFiles[0]?.name}
                currentFileIndex={analyzeBatchProgress?.done}
                totalFiles={analyzeBatchProgress?.total ?? selectedFiles.length}
              />
            )}

            {selectedFiles.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                {(showAllSelectedFiles ? selectedFiles : selectedFiles.slice(0, 12)).map((f, i) => (
                  <span
                    key={`${f.name}-${i}`}
                    style={{
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: "11px",
                      padding: "4px 8px",
                      borderRadius: "4px",
                      background: "#151D27",
                      border: "1px solid #263443",
                      color: "#E6EDF3",
                    }}
                  >
                    {f.name}
                  </span>
                ))}
                {selectedFiles.length > 12 && (
                  <button
                    type="button"
                    onClick={() => setShowAllSelectedFiles((v) => !v)}
                    style={{
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: "11px",
                      padding: "4px 10px",
                      borderRadius: "4px",
                      background: "rgba(0, 200, 255, 0.12)",
                      border: "1px solid rgba(0, 200, 255, 0.35)",
                      color: "#00C8FF",
                      cursor: "pointer",
                    }}
                  >
                    {showAllSelectedFiles
                      ? "Collapse list"
                      : `+${selectedFiles.length - 12} more (${selectedFiles.length} total) · Show all`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFiles([]);
                    setShowAllSelectedFiles(false);
                  }}
                  style={{
                    fontFamily: "'JetBrains Mono', monospace",
                    fontSize: "11px",
                    padding: "4px 8px",
                    borderRadius: "4px",
                    background: "rgba(255, 82, 99, 0.1)",
                    border: "1px solid rgba(255, 82, 99, 0.35)",
                    color: "#FF5263",
                    cursor: "pointer",
                  }}
                >
                  Clear ({selectedFiles.length})
                </button>
              </div>
            )}
          </div>

          {/* Pending Unmatched Faces Approval Queue */}
          {stagedFaces.length > 0 && stagingId && (
            <div
              style={{
                background: "#10161E",
                border: "1px solid #F4B942",
                borderRadius: "4px",
                padding: "18px",
                display: "flex",
                flexDirection: "column",
                gap: "14px",
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
                <div>
                  <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#F4B942", fontWeight: 600 }}>
                    UNMATCHED FACES — REVIEW &amp; PROFILE CREATION ({stagedFaces.length} FACES · {stagedClusters.length} CLUSTERS)
                  </div>
                  <div style={{ fontSize: "12px", color: "#8A9BB0", marginTop: "2px" }}>
                    Repeated unknown faces across photos/videos are grouped into unified subjects. Approve a cluster to create 1 profile with all appearances, or switch to Individual Faces.
                  </div>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                  {stagedClusters.length > 0 && (
                    <div style={{ display: "flex", border: "1px solid #263443", borderRadius: "4px", overflow: "hidden" }}>
                      <button
                        type="button"
                        onClick={() => setUnmatchedViewMode("clusters")}
                        style={{
                          padding: "5px 10px",
                          border: "none",
                          background: unmatchedViewMode === "clusters" ? "#00C8FF" : "#151D27",
                          color: unmatchedViewMode === "clusters" ? "#080B0F" : "#8A9BB0",
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: "11px",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        Grouped Clusters ({stagedClusters.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setUnmatchedViewMode("faces")}
                        style={{
                          padding: "5px 10px",
                          border: "none",
                          background: unmatchedViewMode === "faces" ? "#00C8FF" : "#151D27",
                          color: unmatchedViewMode === "faces" ? "#080B0F" : "#8A9BB0",
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: "11px",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        Individual Faces ({stagedFaces.length})
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      unmatchedViewMode === "clusters" && stagedClusters.length > 0
                        ? handleSelectAllClusters(true)
                        : handleSelectAllStaged(true)
                    }
                    style={{
                      padding: "6px 10px",
                      borderRadius: "4px",
                      border: "1px solid #263443",
                      background: "#151D27",
                      color: "#E6EDF3",
                      fontSize: "11px",
                      cursor: "pointer",
                    }}
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      unmatchedViewMode === "clusters" && stagedClusters.length > 0
                        ? handleSelectAllClusters(false)
                        : handleSelectAllStaged(false)
                    }
                    style={{
                      padding: "6px 10px",
                      borderRadius: "4px",
                      border: "1px solid #263443",
                      background: "#151D27",
                      color: "#8A9BB0",
                      fontSize: "11px",
                      cursor: "pointer",
                    }}
                  >
                    Select None
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStagingId(null);
                      setStagedFaces([]);
                      setStagedClusters([]);
                    }}
                    style={{
                      padding: "6px 10px",
                      borderRadius: "4px",
                      border: "1px solid rgba(255, 82, 99, 0.35)",
                      background: "rgba(255, 82, 99, 0.1)",
                      color: "#FF5263",
                      fontSize: "11px",
                      cursor: "pointer",
                    }}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    disabled={approving}
                    onClick={() =>
                      void (unmatchedViewMode === "clusters" && stagedClusters.length > 0
                        ? handleApproveSelectedClusters()
                        : handleApproveSelected())
                    }
                    style={{
                      padding: "6px 14px",
                      borderRadius: "4px",
                      border: "1px solid #20D6A0",
                      background: "rgba(32, 214, 160, 0.14)",
                      color: "#20D6A0",
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: "11px",
                      fontWeight: 600,
                      cursor: approving ? "not-allowed" : "pointer",
                    }}
                  >
                    {approving ? "CREATING PROFILES..." : "APPROVE SELECTED"}
                  </button>
                </div>
              </div>

              {unmatchedViewMode === "clusters" && stagedClusters.length > 0 ? (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 290px), 1fr))", gap: "12px" }}>
                  {stagedClusters.map((cluster) => {
                    const sel = clusterSelections[cluster.cluster_id] ?? {
                      selected: false,
                      name: cluster.label,
                      note: "",
                    };
                    const createdPerson = createdClusters[cluster.cluster_id];
                    const isCreatingThis = approvingClusterId === cluster.cluster_id;
                    return (
                      <div
                        key={cluster.cluster_id}
                        style={{
                          background: "#080B0F",
                          border: `1px solid ${createdPerson ? "#20D6A0" : sel.selected ? "#00C8FF" : "#263443"}`,
                          borderRadius: "4px",
                          padding: "12px",
                          display: "flex",
                          flexDirection: "column",
                          gap: "10px",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                          {createdPerson ? (
                            <span
                              style={{
                                fontFamily: "'JetBrains Mono', monospace",
                                fontSize: "11px",
                                color: "#20D6A0",
                                fontWeight: 600,
                              }}
                            >
                              ✓ PROFILE CREATED ({cluster.occurrence_count} FACES)
                            </span>
                          ) : (
                            <label
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "6px",
                                cursor: "pointer",
                                fontSize: "12px",
                                color: "#E6EDF3",
                                fontWeight: 600,
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={sel.selected}
                                onChange={(e) =>
                                  setClusterSelections((prev) => ({
                                    ...prev,
                                    [cluster.cluster_id]: { ...sel, selected: e.target.checked },
                                  }))
                                }
                              />
                              {cluster.label}
                            </label>
                          )}
                          <span
                            style={{
                              fontFamily: "'JetBrains Mono', monospace",
                              fontSize: "10px",
                              padding: "2px 6px",
                              borderRadius: "3px",
                              background: "rgba(0, 200, 255, 0.12)",
                              border: "1px solid rgba(0, 200, 255, 0.3)",
                              color: "#00C8FF",
                              whiteSpace: "nowrap",
                            }}
                          >
                            seen {cluster.occurrence_count} {cluster.occurrence_count === 1 ? "time" : "times"}
                          </span>
                        </div>

                        <div style={{ display: "flex", gap: "10px", alignItems: "flex-start" }}>
                          <img
                            src={storageUrl(cluster.representative_preview)}
                            alt={cluster.label}
                            style={{
                              width: "76px",
                              height: "76px",
                              objectFit: "cover",
                              borderRadius: "4px",
                              border: "1px solid #263443",
                              flexShrink: 0,
                            }}
                          />
                          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", flex: 1 }}>
                            {cluster.previews.slice(0, 6).map((p) => (
                              <img
                                key={p.index}
                                src={storageUrl(p.preview_path)}
                                alt={`Appearance ${p.index}`}
                                title={`${p.source_filename} (${(p.det_confidence * 100).toFixed(0)}%)`}
                                style={{
                                  width: "34px",
                                  height: "34px",
                                  objectFit: "cover",
                                  borderRadius: "3px",
                                  border: "1px solid #263443",
                                }}
                              />
                            ))}
                            {cluster.previews.length > 6 && (
                              <div
                                style={{
                                  width: "34px",
                                  height: "34px",
                                  borderRadius: "3px",
                                  border: "1px solid #263443",
                                  background: "#10161E",
                                  color: "#8A9BB0",
                                  fontFamily: "'JetBrains Mono', monospace",
                                  fontSize: "10px",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                +{cluster.previews.length - 6}
                              </div>
                            )}
                          </div>
                        </div>

                        {createdPerson ? (
                          <Link
                            to={`/persons/${createdPerson.id}`}
                            style={{
                              marginTop: "2px",
                              padding: "6px 10px",
                              borderRadius: "4px",
                              border: "1px solid rgba(32, 214, 160, 0.4)",
                              background: "rgba(32, 214, 160, 0.12)",
                              color: "#20D6A0",
                              fontSize: "11px",
                              fontWeight: 600,
                              textDecoration: "none",
                              textAlign: "center",
                            }}
                          >
                            View "{createdPerson.name || "Unnamed Subject"}" →
                          </Link>
                        ) : (
                          <>
                            <input
                              type="text"
                              value={sel.name}
                              onChange={(e) =>
                                setClusterSelections((prev) => ({
                                  ...prev,
                                  [cluster.cluster_id]: { ...sel, name: e.target.value },
                                }))
                              }
                              placeholder="Subject name (e.g. Unknown Subject A)"
                              style={{
                                width: "100%",
                                padding: "6px 8px",
                                borderRadius: "4px",
                                border: "1px solid #263443",
                                background: "#10161E",
                                color: "#E6EDF3",
                                fontSize: "12px",
                              }}
                            />
                            <input
                              type="text"
                              value={sel.note}
                              onChange={(e) =>
                                setClusterSelections((prev) => ({
                                  ...prev,
                                  [cluster.cluster_id]: { ...sel, note: e.target.value },
                                }))
                              }
                              placeholder="Case note for this subject..."
                              style={{
                                width: "100%",
                                padding: "6px 8px",
                                borderRadius: "4px",
                                border: "1px solid #263443",
                                background: "#10161E",
                                color: "#E6EDF3",
                                fontSize: "11px",
                              }}
                            />
                            <button
                              type="button"
                              disabled={isCreatingThis || approving}
                              onClick={() => void handleMakeClusterProfile(cluster)}
                              style={{
                                width: "100%",
                                padding: "7px 10px",
                                borderRadius: "4px",
                                border: "1px solid #00C8FF",
                                background: "rgba(0, 200, 255, 0.12)",
                                color: "#00C8FF",
                                fontFamily: "'JetBrains Mono', monospace",
                                fontSize: "11px",
                                fontWeight: 600,
                                cursor: isCreatingThis || approving ? "not-allowed" : "pointer",
                              }}
                            >
                              {isCreatingThis
                                ? "CREATING PROFILE..."
                                : `+ MAKE 1 PROFILE (${cluster.occurrence_count} ${
                                    cluster.occurrence_count === 1 ? "FACE" : "FACES"
                                  })`}
                            </button>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 250px), 1fr))", gap: "12px" }}>
                {stagedFaces.map((face) => {
                  const sel = stagedSelections[face.index] ?? { selected: false, name: "", note: "" };
                  const createdPerson = createdFromStaged[face.index];
                  const isCreatingThis = approvingIndex === face.index;
                  return (
                    <div
                      key={face.index}
                      style={{
                        background: "#080B0F",
                        border: `1px solid ${createdPerson ? "#20D6A0" : sel.selected ? "#00C8FF" : "#263443"}`,
                        borderRadius: "4px",
                        padding: "12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        {createdPerson ? (
                          <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#20D6A0", fontWeight: 600 }}>
                            PROFILE CREATED
                          </span>
                        ) : (
                          <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#E6EDF3", cursor: "pointer" }}>
                            <input
                              type="checkbox"
                              checked={sel.selected}
                              onChange={(e) =>
                                setStagedSelections((prev) => ({
                                  ...prev,
                                  [face.index]: { ...sel, selected: e.target.checked },
                                }))
                              }
                            />
                            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px" }}>
                              FACE-{String(face.index + 1).padStart(3, "0")}
                            </span>
                          </label>
                        )}
                        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "10px", color: "#8A9BB0" }}>
                          CONF {(face.det_confidence * 100).toFixed(0)}%
                        </span>
                      </div>

                      <img
                        src={storageUrl(face.preview_path)}
                        alt={`Staged face ${face.index}`}
                        style={{
                          width: "100%",
                          height: "140px",
                          objectFit: "cover",
                          borderRadius: "4px",
                          border: "1px solid #263443",
                        }}
                      />

                      <div style={{ fontSize: "11px", color: "#8A9BB0", fontFamily: "'JetBrains Mono', monospace" }}>
                        SRC: {face.source_filename}
                      </div>

                      {createdPerson ? (
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            padding: "8px 10px",
                            background: "rgba(32, 214, 160, 0.08)",
                            border: "1px solid rgba(32, 214, 160, 0.35)",
                            borderRadius: "4px",
                          }}
                        >
                          <span style={{ color: "#E6EDF3", fontSize: "12px", fontWeight: 600 }}>
                            {createdPerson.name ?? "Unnamed Subject"}
                          </span>
                          <Link
                            to={`/persons/${createdPerson.id}`}
                            style={{
                              color: "#20D6A0",
                              fontSize: "11px",
                              fontFamily: "'JetBrains Mono', monospace",
                              textDecoration: "none",
                              fontWeight: 600,
                            }}
                          >
                            Open Profile →
                          </Link>
                        </div>
                      ) : (
                        <>
                          <input
                            type="text"
                            value={sel.name}
                            onChange={(e) =>
                              setStagedSelections((prev) => ({
                                ...prev,
                                [face.index]: { ...sel, name: e.target.value },
                              }))
                            }
                            placeholder="Assign subject name (optional)"
                            style={{
                              padding: "6px 8px",
                              background: "#10161E",
                              border: "1px solid #263443",
                              borderRadius: "4px",
                              color: "#E6EDF3",
                              fontSize: "12px",
                            }}
                          />
                          <input
                            type="text"
                            value={sel.note}
                            onChange={(e) =>
                              setStagedSelections((prev) => ({
                                ...prev,
                                [face.index]: { ...sel, note: e.target.value },
                              }))
                            }
                            placeholder="Case mark / note (optional)"
                            style={{
                              padding: "6px 8px",
                              background: "#10161E",
                              border: "1px solid #263443",
                              borderRadius: "4px",
                              color: "#E6EDF3",
                              fontSize: "12px",
                            }}
                          />
                          <button
                            type="button"
                            disabled={isCreatingThis || approving}
                            onClick={() => void handleMakeSingleProfile(face.index)}
                            style={{
                              padding: "7px 10px",
                              borderRadius: "4px",
                              border: "1px solid #00C8FF",
                              background: "rgba(0, 200, 255, 0.12)",
                              color: "#00C8FF",
                              fontFamily: "'JetBrains Mono', monospace",
                              fontSize: "11px",
                              fontWeight: 600,
                              cursor: isCreatingThis || approving ? "not-allowed" : "pointer",
                            }}
                          >
                            {isCreatingThis ? "CREATING PROFILE..." : "+ MAKE PROFILE"}
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
                </div>
              )}
            </div>
          )}

          {/* Latest Scan Matches & Auto-Created */}
          {(matchedResults.length > 0 || autoCreatedResults.length > 0) && (
            <div
              style={{
                background: "#10161E",
                border: "1px solid #263443",
                borderRadius: "4px",
                padding: "18px",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
              }}
            >
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#00C8FF" }}>
                LATEST SCAN DETECTIONS ({matchedResults.length} MATCHED / {autoCreatedResults.length} AUTO-CREATED)
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 260px), 1fr))", gap: "12px" }}>
                {matchedResults.map((m, idx) => (
                  <div
                    key={`m-${m.person.id}-${idx}`}
                    style={{
                      background: "#080B0F",
                      border: `1px solid ${m.person.is_watchlist ? "#FF5263" : "rgba(0, 200, 255, 0.35)"}`,
                      borderRadius: "4px",
                      padding: "10px",
                      display: "flex",
                      gap: "10px",
                      alignItems: "center",
                    }}
                  >
                    <img
                      src={storageUrl(m.crop_path)}
                      alt={m.person.name ?? "Matched Subject"}
                      style={{ width: "56px", height: "56px", objectFit: "cover", borderRadius: "4px" }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <Link
                        to={`/persons/${m.person.id}`}
                        style={{ color: "#E6EDF3", fontWeight: 600, fontSize: "13px", textDecoration: "none" }}
                      >
                        {m.person.name ?? "Unnamed Subject"}
                      </Link>
                      {m.person.is_watchlist && (
                        <div style={{ fontSize: "10px", color: "#FF5263", fontFamily: "'JetBrains Mono', monospace", fontWeight: 700 }}>
                          WATCHLIST ALERT
                        </div>
                      )}
                      <div style={{ fontSize: "11px", color: "#20D6A0", fontFamily: "'JetBrains Mono', monospace" }}>
                        SIMILARITY: {(m.similarity * 100).toFixed(1)}%
                      </div>
                      <div style={{ fontSize: "11px", color: "#8A9BB0" }}>{m.source_filename}</div>
                    </div>
                  </div>
                ))}
                {autoCreatedResults.map((a, idx) => (
                  <div
                    key={`a-${a.person.id}-${idx}`}
                    style={{
                      background: "#080B0F",
                      border: "1px solid rgba(32, 214, 160, 0.35)",
                      borderRadius: "4px",
                      padding: "10px",
                      display: "flex",
                      gap: "10px",
                      alignItems: "center",
                    }}
                  >
                    <img
                      src={storageUrl(a.crop_path)}
                      alt={a.person.name ?? "Auto-Created Subject"}
                      style={{ width: "56px", height: "56px", objectFit: "cover", borderRadius: "4px" }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <Link
                        to={`/persons/${a.person.id}`}
                        style={{ color: "#E6EDF3", fontWeight: 600, fontSize: "13px", textDecoration: "none" }}
                      >
                        {a.person.name ?? "Unnamed Subject"}
                      </Link>
                      <div style={{ fontSize: "11px", color: "#20D6A0", fontFamily: "'JetBrains Mono', monospace" }}>
                        AUTO-CREATED PROFILE
                      </div>
                      <div style={{ fontSize: "11px", color: "#8A9BB0" }}>{a.source_filename}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Linked Case Subjects */}
          <div
            style={{
              background: "#10161E",
              border: "1px solid #263443",
              borderRadius: "4px",
              padding: "18px",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#00C8FF" }}>
                LINKED CASE SUBJECTS ({persons.length})
              </div>
              <button
                type="button"
                onClick={() => setLinkModalOpen(true)}
                style={{
                  padding: "6px 12px",
                  borderRadius: "4px",
                  border: "1px solid #20D6A0",
                  background: "rgba(32, 214, 160, 0.12)",
                  color: "#20D6A0",
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: "11px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                + LINK EXISTING PERSON
              </button>
            </div>

            {persons.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                <input
                  className="input"
                  type="text"
                  value={subjectQuery}
                  onChange={(e) => {
                    setSubjectQuery(e.target.value);
                    setSubjectsLimit(48);
                  }}
                  placeholder={`Filter ${persons.length} subjects by name, location, occupation, or note...`}
                  style={{ flex: "1 1 240px", minHeight: "34px", fontSize: "12px" }}
                />
                {(["all", "watchlist", "with_photo", "text_only"] as const).map((fKey) => (
                  <button
                    key={fKey}
                    type="button"
                    onClick={() => {
                      setSubjectFilter(fKey);
                      setSubjectsLimit(48);
                    }}
                    style={{
                      padding: "6px 10px",
                      borderRadius: "4px",
                      border: subjectFilter === fKey ? "1px solid #00C8FF" : "1px solid #263443",
                      background: subjectFilter === fKey ? "rgba(0, 200, 255, 0.14)" : "#080B0F",
                      color: subjectFilter === fKey ? "#00C8FF" : "#8A9BB0",
                      fontSize: "11px",
                      fontFamily: "'JetBrains Mono', monospace",
                      cursor: "pointer",
                    }}
                  >
                    {fKey === "all"
                      ? `All (${persons.length})`
                      : fKey === "watchlist"
                      ? "Watchlist"
                      : fKey === "with_photo"
                      ? "With Photo"
                      : "Text-Only"}
                  </button>
                ))}
              </div>
            )}

            {persons.length === 0 ? (
              <EmptyState
                title="No subjects linked yet"
                description="Run a batch photo/video intelligence scan above or link an existing person profile from the database."
              />
            ) : filteredSubjects.length === 0 ? (
              <EmptyState
                title="No matching subjects"
                description="Clear the search query or switch the subject filter."
              />
            ) : (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 290px), 1fr))", gap: "12px" }}>
                  {filteredSubjects.slice(0, subjectsLimit).map((p) => (
                  <div
                    key={p.id}
                    style={{
                      background: "#080B0F",
                      border: `1px solid ${p.is_watchlist ? "#FF5263" : "#263443"}`,
                      borderRadius: "4px",
                      padding: "12px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                    }}
                  >
                    <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
                      {p.primary_face_path ? (
                        <img
                          src={storageUrl(p.primary_face_path)}
                          alt={p.name ?? "Subject"}
                          loading="lazy"
                          style={{
                            width: "58px",
                            height: "58px",
                            objectFit: "cover",
                            borderRadius: "4px",
                            border: "1px solid #263443",
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            width: "58px",
                            height: "58px",
                            borderRadius: "4px",
                            background: "#151D27",
                            border: "1px solid #263443",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: "#8A9BB0",
                            fontSize: "11px",
                          }}
                        >
                          NO IMG
                        </div>
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <Link
                          to={`/persons/${p.person_id}`}
                          style={{ color: "#E6EDF3", fontWeight: 600, fontSize: "14px", textDecoration: "none" }}
                        >
                          {p.name ?? "Unnamed Subject"}
                        </Link>
                        {p.is_watchlist && (
                          <div style={{ fontSize: "10px", color: "#FF5263", fontFamily: "'JetBrains Mono', monospace", fontWeight: 700 }}>
                            PRIORITY WATCHLIST
                          </div>
                        )}
                        <div style={{ fontSize: "11px", color: "#8A9BB0", marginTop: "2px" }}>
                          {p.occupation || "Occupation unrecorded"} {p.location ? `• ${p.location}` : ""}
                        </div>
                        <div
                          style={{
                            fontFamily: "'JetBrains Mono', monospace",
                            fontSize: "10px",
                            color: p.match_status === "matched" ? "#00C8FF" : "#20D6A0",
                            marginTop: "4px",
                          }}
                        >
                          {p.match_status.toUpperCase()}
                          {typeof p.similarity === "number" ? ` • ${(p.similarity * 100).toFixed(1)}%` : ""}
                        </div>
                      </div>
                    </div>

                    {p.note && (
                      <div style={{ fontSize: "12px", color: "#8A9BB0", background: "#10161E", padding: "6px 8px", borderRadius: "4px" }}>
                        {p.note}
                      </div>
                    )}

                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <button
                        type="button"
                        onClick={() => setUnlinkTarget(p)}
                        style={{
                          padding: "4px 10px",
                          borderRadius: "4px",
                          border: "1px solid rgba(255, 82, 99, 0.35)",
                          background: "rgba(255, 82, 99, 0.08)",
                          color: "#FF5263",
                          fontSize: "11px",
                          cursor: "pointer",
                        }}
                      >
                        Unlink
                      </button>
                      <Link
                        to={`/persons/${p.person_id}`}
                        style={{
                          padding: "4px 10px",
                          borderRadius: "4px",
                          border: "1px solid #00C8FF",
                          background: "rgba(0, 200, 255, 0.1)",
                          color: "#00C8FF",
                          fontSize: "11px",
                          textDecoration: "none",
                        }}
                      >
                        Open Dossier →
                      </Link>
                    </div>
                  </div>
                ))}
                </div>
                {filteredSubjects.length > subjectsLimit && (
                  <div style={{ display: "flex", justifyContent: "center", paddingTop: "8px" }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setSubjectsLimit((n) => n + 48)}
                    >
                      Load 48 More (Showing {Math.min(subjectsLimit, filteredSubjects.length)} / {filteredSubjects.length})
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: EVIDENCE MEDIA & VIDEO TRACKS */}
      {activeTab === "media" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          {mediaList.length === 0 ? (
            <EmptyState
              title="No evidence media stored yet"
              description="Upload photos or videos in the Media Sweep & Subjects tab to inspect bounding boxes and video track timelines here."
            />
          ) : (
            mediaList.map((m) => {
              const dets = parseDetections(m.detections_json);
              const dims = imgDims[m.id];
              return (
                <div
                  key={m.id}
                  style={{
                    background: "#10161E",
                    border: "1px solid #263443",
                    borderRadius: "4px",
                    padding: "16px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "12px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                    <div>
                      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#00C8FF" }}>
                        {m.media_type.toUpperCase()}
                      </span>
                      <h3 style={{ margin: "2px 0 0", fontSize: "15px", color: "#E6EDF3" }}>{m.original_filename}</h3>
                    </div>
                    <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#8A9BB0" }}>
                      {dets.length} DETECTION(S) • {new Date(m.created_at).toLocaleString()}
                    </span>
                  </div>

                  {m.media_type === "image" ? (
                    <div style={{ position: "relative", display: "inline-block", maxWidth: "100%", alignSelf: "flex-start" }}>
                      <img
                        src={storageUrl(m.storage_path)}
                        alt={m.original_filename}
                        onLoad={(e) => {
                          const el = e.currentTarget;
                          setImgDims((prev) => ({
                            ...prev,
                            [m.id]: { w: el.naturalWidth || 1, h: el.naturalHeight || 1 },
                          }));
                        }}
                        style={{
                          maxWidth: "100%",
                          maxHeight: "480px",
                          display: "block",
                          borderRadius: "4px",
                          border: "1px solid #263443",
                        }}
                      />
                      {dims &&
                        dets.map((d, idx) => {
                          const [x1, y1, x2, y2] = d.bbox;
                          const leftPct = (x1 / dims.w) * 100;
                          const topPct = (y1 / dims.h) * 100;
                          const wPct = ((x2 - x1) / dims.w) * 100;
                          const hPct = ((y2 - y1) / dims.h) * 100;
                          const key = `${m.id}-${idx}`;
                          const isHi = highlightedDet === key;
                          const borderColor = d.is_watchlist
                            ? "#FF5263"
                            : d.status === "matched"
                              ? "#20D6A0"
                              : "#00C8FF";
                          return (
                            <div
                              key={key}
                              onClick={() => setHighlightedDet(key)}
                              title={d.person_name || `Face #${idx + 1}`}
                              style={{
                                position: "absolute",
                                left: `${leftPct}%`,
                                top: `${topPct}%`,
                                width: `${wPct}%`,
                                height: `${hPct}%`,
                                border: `${isHi ? 3 : 2}px solid ${borderColor}`,
                                boxSizing: "border-box",
                                cursor: "pointer",
                              }}
                            >
                              <span
                                style={{
                                  position: "absolute",
                                  top: "-18px",
                                  left: 0,
                                  background: "#080B0F",
                                  color: borderColor,
                                  fontFamily: "'JetBrains Mono', monospace",
                                  fontSize: "10px",
                                  padding: "1px 4px",
                                  whiteSpace: "nowrap",
                                  borderRadius: "2px",
                                }}
                              >
                                {d.person_name || `FACE-${idx + 1}`}
                                {typeof d.similarity === "number" ? ` ${(d.similarity * 100).toFixed(0)}%` : ""}
                              </span>
                            </div>
                          );
                        })}
                    </div>
                  ) : (
                    <div
                      className="split-2col"
                      style={{ gap: "16px" }}
                    >
                      <VideoFaceOverlayPlayer
                        src={storageUrl(m.storage_path)}
                        frameWidth={dets[0]?.frame_width ?? null}
                        frameHeight={dets[0]?.frame_height ?? null}
                        externalVideoRef={(el) => {
                          videoRefs.current[m.id] = el;
                        }}
                        tracks={dets.map((d, idx) => ({
                          id: `${m.id}-${idx}`,
                          label: d.person_name || `FACE-${String(idx + 1).padStart(3, "0")}`,
                          matched: d.status === "matched",
                          isWatchlist: Boolean(d.is_watchlist),
                          similarity: d.similarity ?? null,
                          bestTimestampMs: d.timestamp_ms ?? null,
                          bestBbox: d.bbox,
                          observations: d.observations,
                        }))}
                        selectedIndex={
                          highlightedDet?.startsWith(`${m.id}-`)
                            ? Number(highlightedDet.split("-").pop())
                            : null
                        }
                        onSelectTrack={(idx) => {
                          const key = `${m.id}-${idx}`;
                          setHighlightedDet(key);
                          const d = dets[idx];
                          if (d && typeof d.timestamp_ms === "number") {
                            const vid = videoRefs.current[m.id];
                            if (vid) {
                              vid.currentTime = d.timestamp_ms / 1000;
                            }
                          }
                        }}
                      />

                      {/* Side Person & Track Details Block */}
                      <div
                        style={{
                          background: "#080B0F",
                          border: "1px solid #263443",
                          borderRadius: "4px",
                          padding: "12px",
                          display: "flex",
                          flexDirection: "column",
                          gap: "10px",
                          maxHeight: "460px",
                          overflowY: "auto",
                        }}
                      >
                        <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#00C8FF" }}>
                          DETECTED SUBJECTS IN VIDEO ({dets.length})
                        </div>
                        {dets.length === 0 ? (
                          <div style={{ fontSize: "12px", color: "#8A9BB0" }}>No faces detected in this video.</div>
                        ) : (
                          dets.map((d, idx) => {
                            const key = `${m.id}-${idx}`;
                            const isSel = highlightedDet === key;
                            return (
                              <div
                                key={key}
                                onClick={() => {
                                  setHighlightedDet(key);
                                  if (typeof d.timestamp_ms === "number") {
                                    const vid = videoRefs.current[m.id];
                                    if (vid) {
                                      vid.currentTime = d.timestamp_ms / 1000;
                                      void vid.play().catch(() => {});
                                    }
                                  }
                                }}
                                style={{
                                  display: "flex",
                                  gap: "10px",
                                  alignItems: "center",
                                  padding: "8px 10px",
                                  background: isSel ? "#151D27" : "#10161E",
                                  border: `1px solid ${isSel ? "#00C8FF" : d.is_watchlist ? "#FF5263" : "#263443"}`,
                                  borderRadius: "4px",
                                  cursor: "pointer",
                                }}
                              >
                                {d.crop_path && (
                                  <img
                                    src={storageUrl(d.crop_path)}
                                    alt={d.person_name || `Face ${idx + 1}`}
                                    style={{ width: "48px", height: "48px", objectFit: "cover", borderRadius: "4px" }}
                                  />
                                )}
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ color: "#E6EDF3", fontWeight: 600, fontSize: "13px" }}>
                                    {d.person_name || `Unmatched Face #${idx + 1}`}
                                  </div>
                                  {d.is_watchlist && (
                                    <div style={{ color: "#FF5263", fontSize: "10px", fontFamily: "'JetBrains Mono', monospace", fontWeight: 700 }}>
                                      WATCHLIST ALERT{d.watchlist_reason ? ` — ${d.watchlist_reason}` : ""}
                                    </div>
                                  )}
                                  <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "10px", color: "#8A9BB0", marginTop: "2px" }}>
                                    {d.status.toUpperCase()}
                                    {typeof d.similarity === "number" ? ` • ${(d.similarity * 100).toFixed(1)}%` : ""}
                                    {typeof d.timestamp_ms === "number" ? ` • @ ${formatMs(d.timestamp_ms)}` : ""}
                                  </div>
                                </div>
                                {d.person_id && (
                                  <Link
                                    to={`/persons/${d.person_id}`}
                                    onClick={(e) => e.stopPropagation()}
                                    style={{
                                      padding: "4px 8px",
                                      borderRadius: "4px",
                                      border: "1px solid #00C8FF",
                                      color: "#00C8FF",
                                      fontSize: "11px",
                                      textDecoration: "none",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    Profile →
                                  </Link>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}

                  {/* Clickable Face / Video Track Timeline Strip */}
                  {dets.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
                      {dets.map((d, idx) => {
                        const key = `${m.id}-${idx}`;
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setHighlightedDet(key);
                              if (m.media_type === "video" && typeof d.timestamp_ms === "number") {
                                const vid = videoRefs.current[m.id];
                                if (vid) {
                                  vid.currentTime = d.timestamp_ms / 1000;
                                  void vid.play().catch(() => {});
                                }
                              }
                            }}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "8px",
                              padding: "6px 10px",
                              background: highlightedDet === key ? "#151D27" : "#080B0F",
                              border: `1px solid ${highlightedDet === key ? "#00C8FF" : d.is_watchlist ? "#FF5263" : "#263443"}`,
                              borderRadius: "4px",
                              color: "#E6EDF3",
                              cursor: "pointer",
                              textAlign: "left",
                            }}
                          >
                            {d.crop_path && (
                              <img
                                src={storageUrl(d.crop_path)}
                                alt={`Detection ${idx + 1}`}
                                style={{ width: "36px", height: "36px", objectFit: "cover", borderRadius: "3px" }}
                              />
                            )}
                            <div>
                              <div style={{ fontSize: "12px", fontWeight: 600 }}>
                                {d.person_name || `Face #${idx + 1}`}
                              </div>
                              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "10px", color: "#8A9BB0" }}>
                                {m.media_type === "video" ? `JUMP @ ${formatMs(d.timestamp_ms)}` : `CONF ${(d.det_confidence * 100).toFixed(0)}%`}
                                {typeof d.similarity === "number" ? ` • ${(d.similarity * 100).toFixed(1)}%` : ""}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: DOCUMENTS & NOTES */}
      {activeTab === "evidence" && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))",
              gap: "18px",
            }}
          >
          <div
            style={{
              background: "#10161E",
              border: "1px solid #263443",
              borderRadius: "4px",
              padding: "18px",
              display: "flex",
              flexDirection: "column",
              gap: "14px",
            }}
          >
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#F4B942" }}>
              CASE DOCUMENTS ({documents.length})
            </div>

            <form
              onSubmit={handleUploadDocument}
              style={{
                background: "#080B0F",
                border: "1px solid #263443",
                borderRadius: "4px",
                padding: "12px",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <input
                type="file"
                onChange={(e) => setDocFile(e.target.files?.[0] ?? null)}
                style={{ color: "#E6EDF3", fontSize: "12px" }}
              />
              <input
                type="text"
                value={docDesc}
                onChange={(e) => setDocDesc(e.target.value)}
                placeholder="Document description (e.g. Gate Log PDF, Witness Statement)"
                style={{
                  padding: "7px 10px",
                  background: "#10161E",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontSize: "12px",
                }}
              />
              <select
                value={docPersonId}
                onChange={(e) => setDocPersonId(e.target.value)}
                style={{
                  padding: "7px 10px",
                  background: "#10161E",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontSize: "12px",
                }}
              >
                <option value="">Link to Subject (Optional)</option>
                {persons.map((p) => (
                  <option key={p.person_id} value={p.person_id}>
                    {p.name ?? "Unnamed Subject"}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={uploadingDoc || !docFile}
                style={{
                  padding: "8px 12px",
                  borderRadius: "4px",
                  border: "1px solid #F4B942",
                  background: "rgba(244, 185, 66, 0.14)",
                  color: "#F4B942",
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: "11px",
                  fontWeight: 600,
                  cursor: uploadingDoc || !docFile ? "not-allowed" : "pointer",
                }}
              >
                {uploadingDoc ? "UPLOADING..." : "UPLOAD & LINK DOCUMENT"}
              </button>
            </form>

            {documents.length === 0 ? (
              <div style={{ fontSize: "12px", color: "#8A9BB0" }}>No documents uploaded to this investigation yet.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {documents.map((doc) => {
                  const linkedPerson = persons.find((p) => p.person_id === doc.linked_person_id);
                  return (
                    <div
                      key={doc.id}
                      style={{
                        background: "#080B0F",
                        border: "1px solid #263443",
                        borderRadius: "4px",
                        padding: "10px 12px",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "10px",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <a
                          href={storageUrl(doc.storage_path)}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: "#00C8FF", fontSize: "13px", fontWeight: 600, textDecoration: "none" }}
                        >
                          {doc.original_filename}
                        </a>
                        {doc.description && (
                          <div style={{ fontSize: "12px", color: "#8A9BB0", marginTop: "2px" }}>{doc.description}</div>
                        )}
                        {linkedPerson && (
                          <div style={{ fontSize: "11px", color: "#20D6A0", marginTop: "3px", fontFamily: "'JetBrains Mono', monospace" }}>
                            LINKED: {linkedPerson.name ?? "Unnamed Subject"}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setDeleteDocTarget(doc)}
                        style={{
                          padding: "4px 8px",
                          borderRadius: "4px",
                          border: "1px solid rgba(255, 82, 99, 0.35)",
                          background: "rgba(255, 82, 99, 0.08)",
                          color: "#FF5263",
                          fontSize: "11px",
                          cursor: "pointer",
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div
            style={{
              background: "#10161E",
              border: "1px solid #263443",
              borderRadius: "4px",
              padding: "18px",
              display: "flex",
              flexDirection: "column",
              gap: "14px",
            }}
          >
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#8B7CFF" }}>
              INVESTIGATION NOTES ({notes.length})
            </div>

            <form
              onSubmit={handleCreateNote}
              style={{
                background: "#080B0F",
                border: "1px solid #263443",
                borderRadius: "4px",
                padding: "12px",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <input
                type="text"
                required
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder="Note title"
                style={{
                  padding: "7px 10px",
                  background: "#10161E",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontSize: "12px",
                }}
              />
              <textarea
                rows={3}
                required
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Write analytical observations, timeline entries, or follow-up leads..."
                style={{
                  padding: "7px 10px",
                  background: "#10161E",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontSize: "12px",
                  resize: "vertical",
                }}
              />
              <select
                value={notePersonId}
                onChange={(e) => setNotePersonId(e.target.value)}
                style={{
                  padding: "7px 10px",
                  background: "#10161E",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontSize: "12px",
                }}
              >
                <option value="">Link to Subject (Optional)</option>
                {persons.map((p) => (
                  <option key={p.person_id} value={p.person_id}>
                    {p.name ?? "Unnamed Subject"}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={savingNote}
                style={{
                  padding: "8px 12px",
                  borderRadius: "4px",
                  border: "1px solid #8B7CFF",
                  background: "rgba(139, 124, 255, 0.14)",
                  color: "#8B7CFF",
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: "11px",
                  fontWeight: 600,
                  cursor: savingNote ? "not-allowed" : "pointer",
                }}
              >
                {savingNote ? "SAVING..." : "ADD INVESTIGATION NOTE"}
              </button>
            </form>

            {notes.length === 0 ? (
              <div style={{ fontSize: "12px", color: "#8A9BB0" }}>No notes added to this investigation yet.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {notes.map((n) => {
                  const linkedPerson = persons.find((p) => p.person_id === n.linked_person_id);
                  return (
                    <div
                      key={n.id}
                      style={{
                        background: "#080B0F",
                        border: "1px solid #263443",
                        borderRadius: "4px",
                        padding: "10px 12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ color: "#E6EDF3", fontSize: "13px", fontWeight: 600 }}>{n.title}</span>
                        <button
                          type="button"
                          onClick={() => setDeleteNoteTarget(n)}
                          style={{
                            padding: "3px 8px",
                            borderRadius: "4px",
                            border: "1px solid rgba(255, 82, 99, 0.35)",
                            background: "rgba(255, 82, 99, 0.08)",
                            color: "#FF5263",
                            fontSize: "11px",
                            cursor: "pointer",
                          }}
                        >
                          Delete
                        </button>
                      </div>
                      <div style={{ fontSize: "12px", color: "#8A9BB0", whiteSpace: "pre-wrap", lineHeight: 1.45 }}>
                        {n.content}
                      </div>
                      {linkedPerson && (
                        <div style={{ fontSize: "11px", color: "#20D6A0", fontFamily: "'JetBrains Mono', monospace" }}>
                          LINKED: {linkedPerson.name ?? "Unnamed Subject"}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: CASE TIMELINE */}
      {activeTab === "timeline" && (
        <div
          style={{
            background: "#10161E",
            border: "1px solid #263443",
            borderRadius: "4px",
            padding: "18px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#00C8FF" }}>
            CHRONOLOGICAL CASE TIMELINE ({events.length})
          </div>

          {events.length === 0 ? (
            <EmptyState
              title="No timeline events recorded yet"
              description="Case creation, media scans, subject approvals, document uploads, and notes appear here chronologically."
            />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {events.map((ev) => (
                <div
                  key={ev.id}
                  style={{
                    background: "#080B0F",
                    border: "1px solid #263443",
                    borderLeft: "3px solid #00C8FF",
                    borderRadius: "4px",
                    padding: "10px 14px",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "12px",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <span
                      style={{
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: "10px",
                        color: "#00C8FF",
                        textTransform: "uppercase",
                      }}
                    >
                      {ev.event_type.replace(/_/g, " ")}
                    </span>
                    <div style={{ fontSize: "13px", color: "#E6EDF3", marginTop: "2px" }}>{ev.summary}</div>
                  </div>
                  <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#8A9BB0" }}>
                    {new Date(ev.created_at).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: CHARTS & DRAGGABLE DIAGRAM */}
      {activeTab === "visuals" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          <div
            style={{
              background: "#10161E",
              border: "1px solid #263443",
              borderRadius: "4px",
              padding: "18px",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#00C8FF" }}>
              CASE EVIDENCE &amp; SUBJECT BREAKDOWN CHART
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {chartBars.map((bar) => (
                <div key={bar.label} style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <div style={{ width: "170px", fontSize: "12px", color: "#E6EDF3" }}>{bar.label}</div>
                  <div
                    style={{
                      flex: 1,
                      height: "18px",
                      background: "#080B0F",
                      border: "1px solid #263443",
                      borderRadius: "4px",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${(bar.value / maxBar) * 100}%`,
                        height: "100%",
                        background: bar.color,
                        transition: "width 0.3s ease",
                      }}
                    />
                  </div>
                  <div
                    style={{
                      width: "40px",
                      textAlign: "right",
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: "12px",
                      color: bar.color,
                    }}
                  >
                    {bar.value}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div
            style={{
              background: "#10161E",
              border: "1px solid #263443",
              borderRadius: "4px",
              padding: "18px",
              display: "flex",
              flexDirection: "column",
              gap: "14px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
              <div>
                <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#00C8FF" }}>
                  INTERACTIVE INVESTIGATION RELATIONSHIP DIAGRAM (DRAG NODES TO ARRANGE)
                </div>
                <div style={{ fontSize: "12px", color: "#8A9BB0", marginTop: "2px" }}>
                  Drag any node to reposition it, add custom nodes &amp; links, rename or delete edges, and click Save Diagram.
                </div>
              </div>
              <div style={{ display: "flex", gap: "8px" }}>
                <button
                  type="button"
                  onClick={() => setDiagram((prev) => ({ ...prev, nodePositions: {} }))}
                  style={{
                    padding: "7px 12px",
                    borderRadius: "4px",
                    border: "1px solid #263443",
                    background: "#151D27",
                    color: "#8A9BB0",
                    fontFamily: "'JetBrains Mono', monospace",
                    fontSize: "11px",
                    cursor: "pointer",
                  }}
                >
                  RESET LAYOUT
                </button>
                <button
                  type="button"
                  disabled={savingDiagram}
                  onClick={() => void handleSaveDiagram()}
                  style={{
                    padding: "7px 14px",
                    borderRadius: "4px",
                    border: "1px solid #20D6A0",
                    background: "rgba(32, 214, 160, 0.14)",
                    color: "#20D6A0",
                    fontFamily: "'JetBrains Mono', monospace",
                    fontSize: "11px",
                    fontWeight: 600,
                    cursor: savingDiagram ? "not-allowed" : "pointer",
                  }}
                >
                  {savingDiagram ? "SAVING..." : "SAVE DIAGRAM"}
                </button>
              </div>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))",
                gap: "12px",
                background: "#080B0F",
                border: "1px solid #263443",
                borderRadius: "4px",
                padding: "12px",
              }}
            >
              <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                <input
                  type="text"
                  value={newNodeLabel}
                  onChange={(e) => setNewNodeLabel(e.target.value)}
                  placeholder="Custom node label (e.g. Vehicle #MH01)"
                  style={{
                    flex: 1,
                    padding: "6px 8px",
                    background: "#10161E",
                    border: "1px solid #263443",
                    borderRadius: "4px",
                    color: "#E6EDF3",
                    fontSize: "12px",
                  }}
                />
                <select
                  value={newNodeKind}
                  onChange={(e) => setNewNodeKind(e.target.value as CustomNode["kind"])}
                  style={{
                    padding: "6px 8px",
                    background: "#10161E",
                    border: "1px solid #263443",
                    borderRadius: "4px",
                    color: "#E6EDF3",
                    fontSize: "12px",
                  }}
                >
                  <option value="entity">Entity</option>
                  <option value="location">Location</option>
                  <option value="event">Event</option>
                  <option value="evidence">Evidence</option>
                </select>
                <button
                  type="button"
                  onClick={handleAddCustomNode}
                  style={{
                    padding: "6px 10px",
                    borderRadius: "4px",
                    border: "1px solid #00C8FF",
                    background: "rgba(0, 200, 255, 0.12)",
                    color: "#00C8FF",
                    fontSize: "11px",
                    cursor: "pointer",
                  }}
                >
                  + Node
                </button>
              </div>

              <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                <select
                  value={newEdgeFrom}
                  onChange={(e) => setNewEdgeFrom(e.target.value)}
                  style={{
                    flex: "1 1 110px",
                    padding: "6px 8px",
                    background: "#10161E",
                    border: "1px solid #263443",
                    borderRadius: "4px",
                    color: "#E6EDF3",
                    fontSize: "11px",
                  }}
                >
                  <option value="">From Node...</option>
                  {allDiagramNodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label}
                    </option>
                  ))}
                </select>
                <select
                  value={newEdgeTo}
                  onChange={(e) => setNewEdgeTo(e.target.value)}
                  style={{
                    flex: "1 1 110px",
                    padding: "6px 8px",
                    background: "#10161E",
                    border: "1px solid #263443",
                    borderRadius: "4px",
                    color: "#E6EDF3",
                    fontSize: "11px",
                  }}
                >
                  <option value="">To Node...</option>
                  {allDiagramNodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={newEdgeLabel}
                  onChange={(e) => setNewEdgeLabel(e.target.value)}
                  placeholder="Relation"
                  style={{
                    width: "80px",
                    padding: "6px 8px",
                    background: "#10161E",
                    border: "1px solid #263443",
                    borderRadius: "4px",
                    color: "#E6EDF3",
                    fontSize: "11px",
                  }}
                />
                <button
                  type="button"
                  onClick={handleAddCustomEdge}
                  style={{
                    padding: "6px 10px",
                    borderRadius: "4px",
                    border: "1px solid #20D6A0",
                    background: "rgba(32, 214, 160, 0.12)",
                    color: "#20D6A0",
                    fontSize: "11px",
                    cursor: "pointer",
                  }}
                >
                  + Link
                </button>
              </div>
            </div>

            {/* Draggable SVG Diagram Canvas */}
            <div style={{ overflowX: "auto", background: "#080B0F", border: "1px solid #263443", borderRadius: "4px" }}>
              <svg
                ref={svgRef}
                width="860"
                height={svgHeight}
                onPointerMove={handleSvgPointerMove}
                onPointerUp={() => setDraggingNodeId(null)}
                onPointerLeave={() => setDraggingNodeId(null)}
                style={{ display: "block", minWidth: "860px", userSelect: "none" }}
              >
                {allDiagramEdges.map((edge) => {
                  const fromNode = allDiagramNodes.find((n) => n.id === edge.from);
                  const toNode = allDiagramNodes.find((n) => n.id === edge.to);
                  if (!fromNode || !toNode) return null;
                  const midX = (fromNode.x + toNode.x) / 2;
                  const midY = (fromNode.y + toNode.y) / 2;
                  return (
                    <g key={edge.id}>
                      <line
                        x1={fromNode.x}
                        y1={fromNode.y}
                        x2={toNode.x}
                        y2={toNode.y}
                        stroke={edge.custom ? "#FF5263" : "#263443"}
                        strokeWidth={edge.custom ? 1.8 : 1.3}
                      />
                      <text
                        x={midX}
                        y={midY - 4}
                        fill="#8A9BB0"
                        fontSize="10"
                        textAnchor="middle"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {edge.label}
                      </text>
                    </g>
                  );
                })}

                {allDiagramNodes.map((node) => (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setDraggingNodeId(node.id);
                    }}
                    style={{ cursor: draggingNodeId === node.id ? "grabbing" : "grab" }}
                  >
                    <rect
                      x={-95}
                      y={-22}
                      width={190}
                      height={44}
                      rx={4}
                      fill="#10161E"
                      stroke={node.color}
                      strokeWidth={draggingNodeId === node.id ? 2.2 : 1.4}
                    />
                    <text
                      x={0}
                      y={-5}
                      fill={node.color}
                      fontSize="9"
                      textAnchor="middle"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {node.kind.toUpperCase()}
                    </text>
                    <text
                      x={0}
                      y={11}
                      fill="#E6EDF3"
                      fontSize="11"
                      textAnchor="middle"
                      fontFamily="IBM Plex Sans, sans-serif"
                    >
                      {node.label.length > 24 ? `${node.label.slice(0, 22)}...` : node.label}
                    </text>
                  </g>
                ))}
              </svg>
            </div>

            {/* Custom Nodes & Edges Management */}
            {(diagram.customNodes.length > 0 || diagram.customEdges.length > 0) && (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {diagram.customNodes.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                    {diagram.customNodes.map((cn) => (
                      <span
                        key={cn.id}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px",
                          padding: "4px 8px",
                          borderRadius: "4px",
                          background: "#080B0F",
                          border: "1px solid #263443",
                          fontSize: "11px",
                          color: "#E6EDF3",
                        }}
                      >
                        <span>Node: {cn.label}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setDiagram((prev) => ({
                              ...prev,
                              customNodes: prev.customNodes.filter((n) => n.id !== cn.id),
                              customEdges: prev.customEdges.filter((e) => e.from !== cn.id && e.to !== cn.id),
                            }))
                          }
                          style={{ border: "none", background: "transparent", color: "#FF5263", cursor: "pointer", fontSize: "11px" }}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {diagram.customEdges.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                    {diagram.customEdges.map((ce) => {
                      const fromLabel = allDiagramNodes.find((n) => n.id === ce.from)?.label ?? ce.from;
                      const toLabel = allDiagramNodes.find((n) => n.id === ce.to)?.label ?? ce.to;
                      return (
                        <div
                          key={ce.id}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "6px",
                            padding: "4px 8px",
                            borderRadius: "4px",
                            background: "#080B0F",
                            border: "1px solid #263443",
                            fontSize: "11px",
                            color: "#E6EDF3",
                          }}
                        >
                          <span>
                            {fromLabel} → {toLabel}
                          </span>
                          <input
                            type="text"
                            value={ce.label}
                            onChange={(e) =>
                              setDiagram((prev) => ({
                                ...prev,
                                customEdges: prev.customEdges.map((item) =>
                                  item.id === ce.id ? { ...item, label: e.target.value } : item
                                ),
                              }))
                            }
                            style={{
                              width: "80px",
                              padding: "2px 5px",
                              background: "#10161E",
                              border: "1px solid #263443",
                              borderRadius: "3px",
                              color: "#00C8FF",
                              fontSize: "10px",
                            }}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setDiagram((prev) => ({
                                ...prev,
                                customEdges: prev.customEdges.filter((item) => item.id !== ce.id),
                              }))
                            }
                            style={{ border: "none", background: "transparent", color: "#FF5263", cursor: "pointer", fontSize: "11px" }}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Link Existing Person Modal */}
      {linkModalOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(8, 11, 15, 0.8)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 200,
            padding: "16px",
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "540px",
              background: "#10161E",
              border: "1px solid #263443",
              borderRadius: "4px",
              padding: "18px",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#00C8FF", fontWeight: 600 }}>
                LINK EXISTING SUBJECT PROFILE TO CASE
              </div>
              <button
                type="button"
                onClick={() => setLinkModalOpen(false)}
                style={{ background: "transparent", border: "none", color: "#8A9BB0", fontSize: "16px", cursor: "pointer" }}
              >
                ×
              </button>
            </div>

            <input
              type="text"
              value={linkSearchQuery}
              onChange={(e) => setLinkSearchQuery(e.target.value)}
              placeholder="Search database by name, occupation, or location..."
              style={{
                padding: "8px 10px",
                background: "#080B0F",
                border: "1px solid #263443",
                borderRadius: "4px",
                color: "#E6EDF3",
                fontSize: "13px",
              }}
            />

            <input
              type="text"
              value={linkNote}
              onChange={(e) => setLinkNote(e.target.value)}
              placeholder="Optional case mark / note when linking"
              style={{
                padding: "8px 10px",
                background: "#080B0F",
                border: "1px solid #263443",
                borderRadius: "4px",
                color: "#E6EDF3",
                fontSize: "12px",
              }}
            />

            <div style={{ maxHeight: "280px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "6px" }}>
              {linkSearchResults.map((p) => {
                const already = persons.some((lp) => lp.person_id === p.id);
                return (
                  <div
                    key={p.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "10px",
                      padding: "8px 10px",
                      background: "#080B0F",
                      border: "1px solid #263443",
                      borderRadius: "4px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
                      <img
                        src={storageUrl(p.primary_face_path)}
                        alt={p.name ?? "Person"}
                        style={{ width: "40px", height: "40px", objectFit: "cover", borderRadius: "4px" }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ color: "#E6EDF3", fontSize: "13px", fontWeight: 600 }}>
                          {p.name ?? "Unnamed Subject"}
                        </div>
                        <div style={{ fontSize: "11px", color: "#8A9BB0" }}>
                          {p.occupation || "No role"} {p.location ? `• ${p.location}` : ""}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={linkingPerson || already}
                      onClick={() => void handleLinkExistingPerson(p)}
                      style={{
                        padding: "5px 10px",
                        borderRadius: "4px",
                        border: `1px solid ${already ? "#263443" : "#20D6A0"}`,
                        background: already ? "#151D27" : "rgba(32, 214, 160, 0.14)",
                        color: already ? "#8A9BB0" : "#20D6A0",
                        fontSize: "11px",
                        fontFamily: "'JetBrains Mono', monospace",
                        cursor: already ? "default" : "pointer",
                      }}
                    >
                      {already ? "LINKED" : "LINK"}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialogs */}
      <ConfirmDialog
        open={Boolean(unlinkTarget)}
        title="Unlink Subject from Investigation"
        message={
          unlinkTarget
            ? `Remove "${unlinkTarget.name ?? "Unnamed Subject"}" from investigation ${investigation.case_number}? Their person profile will remain in the database.`
            : ""
        }
        confirmLabel="Unlink Subject"
        danger
        onConfirm={() => void handleUnlinkPerson()}
        onCancel={() => setUnlinkTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteDocTarget)}
        title="Delete Case Document"
        message={deleteDocTarget ? `Remove document "${deleteDocTarget.original_filename}" from this investigation?` : ""}
        confirmLabel="Delete Document"
        danger
        onConfirm={() => void handleDeleteDoc()}
        onCancel={() => setDeleteDocTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteNoteTarget)}
        title="Delete Investigation Note"
        message={deleteNoteTarget ? `Delete note "${deleteNoteTarget.title}"?` : ""}
        confirmLabel="Delete Note"
        danger
        onConfirm={() => void handleDeleteNote()}
        onCancel={() => setDeleteNoteTarget(null)}
      />
    </div>
  );
}
