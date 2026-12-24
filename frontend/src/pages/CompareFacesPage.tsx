import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  compareFaces1to1,
  CompareSideFaceItem,
  FaceCompareResponse,
  listPersons,
  PersonRecord,
  storageUrl,
} from "../api";
import { CompareSidePhoto, usePageState } from "../components/PageStateContext";
import { FaceScanLoader } from "../components/FaceScanLoader";
import { useUi } from "../components/ToastContext";

interface Props {
  userId: string;
}

export function CompareFacesPage({ userId }: Props) {
  const { notify, setGlobalLoading } = useUi();
  const { compareState, setCompareState } = usePageState();

  const { filesA, filesB, personsA, personsB, result, selectedA, selectedB } = compareState;

  const setResult = (r: FaceCompareResponse | null) =>
    setCompareState((p) => ({ ...p, result: r }));
  const setSelectedA = (n: number) => setCompareState((p) => ({ ...p, selectedA: n }));
  const setSelectedB = (n: number) => setCompareState((p) => ({ ...p, selectedB: n }));

  const [tabA, setTabA] = useState<"photos" | "profiles">("photos");
  const [tabB, setTabB] = useState<"photos" | "profiles">("photos");
  const [queryA, setQueryA] = useState("");
  const [queryB, setQueryB] = useState("");
  const [resultsA, setResultsA] = useState<PersonRecord[]>([]);
  const [resultsB, setResultsB] = useState<PersonRecord[]>([]);
  const [comparing, setComparing] = useState(false);
  const [showFullPair, setShowFullPair] = useState(false);
  const [showPairBoxes, setShowPairBoxes] = useState(true);
  const [compareScanPreview, setCompareScanPreview] = useState<{
    previewUrl: string | null;
    secondaryPreviewUrl: string | null;
    filename: string;
    index: number;
    total: number;
  } | null>(null);

  const [pasteTarget, setPasteTarget] = useState<"A" | "B">("A");
  const [dragOverSide, setDragOverSide] = useState<"A" | "B" | null>(null);
  const [inputsExpanded, setInputsExpanded] = useState(true);
  const [resultViewTab, setResultViewTab] = useState<"best" | "ranked" | "matrix">("best");
  const [onlyMatched, setOnlyMatched] = useState(false);
  const [pairFilter, setPairFilter] = useState("");
  const [showAllFilesA, setShowAllFilesA] = useState(false);
  const [showAllFilesB, setShowAllFilesB] = useState(false);

  // Camera Snap Modal State
  const [cameraSide, setCameraSide] = useState<"A" | "B" | null>(null);
  const [cameraStarting, setCameraStarting] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const addFilesToSide = (side: "A" | "B", incoming: File[]) => {
    const imgs = incoming.filter((f) => f.type.startsWith("image/") || /\.(jpg|jpeg|png|webp|bmp)$/i.test(f.name));
    if (imgs.length === 0) {
      notify("Please select or drop image files.", "err");
      return;
    }
    const items: CompareSidePhoto[] = imgs.map((file) => ({
      file,
      preview: URL.createObjectURL(file),
    }));
    setCompareState((p) => ({
      ...p,
      filesA: side === "A" ? [...p.filesA, ...items] : p.filesA,
      filesB: side === "B" ? [...p.filesB, ...items] : p.filesB,
      result: null,
    }));
    setPasteTarget(side);
  };

  const removeFileFromSide = (side: "A" | "B", idx: number) => {
    setCompareState((p) => {
      const target = side === "A" ? p.filesA[idx] : p.filesB[idx];
      if (target?.preview) URL.revokeObjectURL(target.preview);
      return {
        ...p,
        filesA: side === "A" ? p.filesA.filter((_, i) => i !== idx) : p.filesA,
        filesB: side === "B" ? p.filesB.filter((_, i) => i !== idx) : p.filesB,
        result: null,
      };
    });
  };

  const togglePersonOnSide = (side: "A" | "B", person: PersonRecord) => {
    setCompareState((p) => {
      const list = side === "A" ? p.personsA : p.personsB;
      const exists = list.some((x) => x.id === person.id);
      const next = exists ? list.filter((x) => x.id !== person.id) : [...list, person];
      return {
        ...p,
        personsA: side === "A" ? next : p.personsA,
        personsB: side === "B" ? next : p.personsB,
        result: null,
      };
    });
    setPasteTarget(side);
  };

  const handleSwapSides = () => {
    setCompareState((p) => ({
      ...p,
      filesA: p.filesB,
      filesB: p.filesA,
      personsA: p.personsB,
      personsB: p.personsA,
      selectedA: p.selectedB,
      selectedB: p.selectedA,
      result: null,
    }));
    setPasteTarget((t) => (t === "A" ? "B" : "A"));
    notify("Swapped Subject A and Subject B.", "info");
  };

  const handleClearAll = () => {
    for (const f of filesA) if (f.preview) URL.revokeObjectURL(f.preview);
    for (const f of filesB) if (f.preview) URL.revokeObjectURL(f.preview);
    setCompareState({
      filesA: [],
      filesB: [],
      personsA: [],
      personsB: [],
      result: null,
      selectedA: 0,
      selectedB: 0,
    });
  };

  // Clipboard Ctrl+V Paste Support
  const pasteTargetRef = useRef(pasteTarget);
  pasteTargetRef.current = pasteTarget;
  const addFilesRef = useRef(addFilesToSide);
  addFilesRef.current = addFilesToSide;

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const target = pasteTargetRef.current;
      const pastedFiles: File[] = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) {
            pastedFiles.push(
              new File([f], `pasted_${target}_${Date.now()}.png`, {
                type: f.type || "image/png",
              })
            );
          }
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault();
        addFilesRef.current(target, pastedFiles);
        notify(`Pasted ${pastedFiles.length} image(s) into Subject ${target}.`, "ok");
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  // Search Person Profiles
  const handleSearchSide = async (side: "A" | "B", q: string) => {
    try {
      const items = await listPersons(userId, q.trim() || undefined, 16, 0);
      if (side === "A") setResultsA(items);
      else setResultsB(items);
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    if (tabA === "profiles") void handleSearchSide("A", queryA);
  }, [tabA, queryA, userId]);

  useEffect(() => {
    if (tabB === "profiles") void handleSearchSide("B", queryB);
  }, [tabB, queryB, userId]);

  // Camera Snap lifecycle
  const stopCameraModal = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraSide(null);
  };

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const openCameraForSide = async (side: "A" | "B") => {
    if (!navigator.mediaDevices?.getUserMedia) {
      notify("Camera API is not supported in this browser/context.", "err");
      return;
    }
    setCameraStarting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraSide(side);
      setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          void videoRef.current.play().catch(() => { });
        }
      }, 40);
    } catch (err) {
      notify(`Camera error: ${(err as Error).message}`, "err");
    } finally {
      setCameraStarting(false);
    }
  };

  const captureCameraSnap = async () => {
    if (!cameraSide || !videoRef.current) return;
    const video = videoRef.current;
    if (video.videoWidth === 0 || video.videoHeight === 0) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob: Blob | null = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.92)
    );
    if (blob) {
      const file = new File([blob], `camera_${cameraSide}_${Date.now()}.jpg`, {
        type: "image/jpeg",
      });
      addFilesToSide(cameraSide, [file]);
      notify(`Captured snapshot into Subject ${cameraSide}.`, "ok");
    }
    stopCameraModal();
  };

  const handleCompare = async () => {
    const hasA = filesA.length > 0 || personsA.length > 0;
    const hasB = filesB.length > 0 || personsB.length > 0;
    if (!hasA || !hasB) {
      notify("Add at least one photo or profile on both Subject A and Subject B.", "err");
      return;
    }
    setComparing(true);
    setGlobalLoading(true);
    try {
      const rawFilesA = filesA.map((x) => x.file);
      const rawFilesB = filesB.map((x) => x.file);
      const pIdsA = personsA.map((p) => p.id);
      const pIdsB = personsB.map((p) => p.id);

      type CompareRes = Awaited<ReturnType<typeof compareFaces1to1>>;
      let res: CompareRes;
      if (rawFilesA.length > 1 || rawFilesB.length > 1) {
        const chunkSizeA = 2;
        const chunkSizeB = 1;
        const chunksA: File[][] = rawFilesA.length > 0 ? [] : [[]];
        for (let i = 0; i < rawFilesA.length; i += chunkSizeA) {
          chunksA.push(rawFilesA.slice(i, i + chunkSizeA));
        }
        const chunksB: File[][] = rawFilesB.length > 0 ? [] : [[]];
        for (let i = 0; i < rawFilesB.length; i += chunkSizeB) {
          chunksB.push(rawFilesB.slice(i, i + chunkSizeB));
        }

        const mergedA: CompareSideFaceItem[] = [];
        const mergedB: CompareSideFaceItem[] = [];
        const mergedPairs: CompareRes["pairs"] = [];
        let threshold = 0.45;
        const offsetMapA: Record<number, number> = {};
        const offsetMapB: Record<number, number> = {};

        let processedB = 0;
        let nextIdxA = 0;
        let nextIdxB = 0;
        for (let ai = 0; ai < chunksA.length; ai += 1) {
          const photoA = filesA[ai * chunkSizeA] ?? filesA[0];
          const photoB = filesB[0];
          setCompareScanPreview({
            previewUrl: photoA?.preview ?? null,
            secondaryPreviewUrl: photoB?.preview ?? null,
            filename: `${photoA?.file.name ?? "Profile A"} vs ${photoB?.file.name ?? "Profile B"}`,
            index: Math.min(rawFilesA.length + rawFilesB.length, ai * chunkSizeA + processedB + 1),
            total: rawFilesA.length + rawFilesB.length,
          });
          for (let bi = 0; bi < chunksB.length; bi += 1) {
            try {
              const part = await compareFaces1to1(userId, {
                filesA: chunksA[ai],
                filesB: chunksB[bi],
                personIdsA: ai === 0 ? pIdsA : [],
                personIdsB: bi === 0 ? pIdsB : [],
              });
              processedB += chunksB[bi].length;
              threshold = part.threshold;
              if (offsetMapA[ai] === undefined) {
                const baseA = nextIdxA;
                offsetMapA[ai] = baseA;
                for (const fa of part.faces_a) {
                  mergedA.push({
                    ...fa,
                    index: baseA + fa.index,
                    source_index: fa.source_kind === "file" ? ai * chunkSizeA + (fa.source_index ?? 0) : fa.source_index,
                  });
                }
                nextIdxA = baseA + part.faces_a.length;
              }
              if (offsetMapB[bi] === undefined) {
                const baseB = nextIdxB;
                offsetMapB[bi] = baseB;
                for (const fb of part.faces_b) {
                  mergedB.push({
                    ...fb,
                    index: baseB + fb.index,
                    source_index: fb.source_kind === "file" ? bi * chunkSizeB + (fb.source_index ?? 0) : fb.source_index,
                  });
                }
                nextIdxB = baseB + part.faces_b.length;
              }
              for (const pr of part.pairs) {
                mergedPairs.push({
                  ...pr,
                  index_a: offsetMapA[ai] + pr.index_a,
                  index_b: offsetMapB[bi] + pr.index_b,
                });
              }
            } catch {
              // Skip failed chunk so remaining comparisons complete
            }
          }
        }
        mergedPairs.sort((a, b) => b.similarity - a.similarity);
        res = { faces_a: mergedA, faces_b: mergedB, pairs: mergedPairs, threshold };
      } else {
        res = await compareFaces1to1(userId, {
          filesA: rawFilesA,
          filesB: rawFilesB,
          personIdsA: pIdsA,
          personIdsB: pIdsB,
        });
      }
      setResult(res);
      setInputsExpanded(false);
      setResultViewTab("best");
      if (res.pairs.length > 0) {
        setSelectedA(res.pairs[0].index_a);
        setSelectedB(res.pairs[0].index_b);
      } else {
        setSelectedA(0);
        setSelectedB(0);
      }
      notify(
        `Verified ${res.faces_a.length} face(s) on A vs ${res.faces_b.length} face(s) on B (nothing indexed).`,
        "ok"
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Comparison failed", "err");
    } finally {
      setComparing(false);
      setCompareScanPreview(null);
      setGlobalLoading(false);
    }
  };

  const activePair =
    result?.pairs.find((p) => p.index_a === selectedA && p.index_b === selectedB) ?? result?.pairs[0];
  const faceA: CompareSideFaceItem | undefined =
    result?.faces_a.find((f) => f.index === (activePair?.index_a ?? selectedA)) ?? result?.faces_a[0];
  const faceB: CompareSideFaceItem | undefined =
    result?.faces_b.find((f) => f.index === (activePair?.index_b ?? selectedB)) ?? result?.faces_b[0];

  const getPair = (ia: number, ib: number) =>
    result?.pairs.find((p) => p.index_a === ia && p.index_b === ib);

  const renderSideInput = (side: "A" | "B") => {
    const tab = side === "A" ? tabA : tabB;
    const setTab = side === "A" ? setTabA : setTabB;
    const files = side === "A" ? filesA : filesB;
    const persons = side === "A" ? personsA : personsB;
    const query = side === "A" ? queryA : queryB;
    const setQuery = side === "A" ? setQueryA : setQueryB;
    const searchResults = side === "A" ? resultsA : resultsB;
    const detectedFaces = side === "A" ? result?.faces_a ?? [] : result?.faces_b ?? [];
    const activeFaceIdx = side === "A" ? selectedA : selectedB;
    const setActiveFaceIdx = side === "A" ? setSelectedA : setSelectedB;
    const isPasteTarget = pasteTarget === side;
    const isDragOver = dragOverSide === side;

    return (
      <div
        onClick={() => setPasteTarget(side)}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOverSide(side);
        }}
        onDragLeave={() => setDragOverSide((prev) => (prev === side ? null : prev))}
        onDrop={(e) => {
          e.preventDefault();
          setDragOverSide(null);
          const dropped = Array.from(e.dataTransfer.files || []);
          if (dropped.length > 0) addFilesToSide(side, dropped);
        }}
        style={{
          background: "#10161E",
          border: `1px solid ${isDragOver ? "#20D6A0" : isPasteTarget ? "#00C8FF" : "#263443"}`,
          borderRadius: "4px",
          padding: "16px",
          display: "flex",
          flexDirection: "column",
          gap: "12px",
          transition: "border-color 0.14s ease",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#00C8FF", fontWeight: 700 }}>
              SUBJECT {side}
            </span>
            <span
              style={{
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "10px",
                padding: "2px 6px",
                borderRadius: "3px",
                background: isPasteTarget ? "rgba(0, 200, 255, 0.14)" : "#151D27",
                border: `1px solid ${isPasteTarget ? "rgba(0, 200, 255, 0.45)" : "#263443"}`,
                color: isPasteTarget ? "#00C8FF" : "#8A9BB0",
              }}
              title="Click this panel to set it as the Ctrl+V clipboard paste target"
            >
              {isPasteTarget ? "CTRL+V ACTIVE" : "CLICK FOR CTRL+V"}
            </span>
          </div>

          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              onClick={() => setTab("photos")}
              style={{
                padding: "4px 10px",
                borderRadius: "4px",
                border: `1px solid ${tab === "photos" ? "#00C8FF" : "#263443"}`,
                background: tab === "photos" ? "rgba(0, 200, 255, 0.14)" : "#151D27",
                color: tab === "photos" ? "#00C8FF" : "#8A9BB0",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "11px",
                cursor: "pointer",
              }}
            >
              Photos ({files.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("profiles")}
              style={{
                padding: "4px 10px",
                borderRadius: "4px",
                border: `1px solid ${tab === "profiles" ? "#00C8FF" : "#263443"}`,
                background: tab === "profiles" ? "rgba(0, 200, 255, 0.14)" : "#151D27",
                color: tab === "profiles" ? "#00C8FF" : "#8A9BB0",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "11px",
                cursor: "pointer",
              }}
            >
              Profiles ({persons.length})
            </button>
          </div>
        </div>

        {/* Selected Profiles Chips */}
        {persons.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            {persons.map((p) => (
              <div
                key={p.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "4px 8px",
                  borderRadius: "4px",
                  background: "rgba(32, 214, 160, 0.1)",
                  border: "1px solid rgba(32, 214, 160, 0.4)",
                  fontSize: "11px",
                  color: "#E6EDF3",
                }}
              >
                {p.primary_face_path && (
                  <img
                    src={storageUrl(p.primary_face_path)}
                    alt=""
                    style={{ width: 20, height: 20, borderRadius: "2px", objectFit: "cover" }}
                  />
                )}
                <span>{p.name || "Unnamed"}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePersonOnSide(side, p);
                  }}
                  style={{
                    background: "transparent",
                    border: "none",
                    color: "#FF5263",
                    cursor: "pointer",
                    fontSize: "12px",
                    padding: 0,
                  }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}

        {tab === "photos" ? (
          <>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              <label
                style={{
                  flex: "1 1 160px",
                  border: "1px dashed #263443",
                  borderRadius: "4px",
                  padding: "10px 12px",
                  textAlign: "center",
                  cursor: "pointer",
                  background: "#080B0F",
                  fontSize: "12px",
                  color: "#8A9BB0",
                }}
              >
                + Add / Drop Photo(s) or Ctrl+V
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const list = Array.from(e.target.files || []);
                    if (list.length > 0) addFilesToSide(side, list);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={cameraStarting}
                onClick={(e) => {
                  e.stopPropagation();
                  void openCameraForSide(side);
                }}
                style={{ fontSize: "12px", padding: "8px 12px" }}
              >
                Camera Snap
              </button>
            </div>

            {files.length > 0 && (() => {
              const showAll = side === "A" ? showAllFilesA : showAllFilesB;
              const setShowAll = side === "A" ? setShowAllFilesA : setShowAllFilesB;
              const visibleFiles = showAll ? files : files.slice(0, 12);
              return (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 180px), 1fr))", gap: "10px" }}>
                    {visibleFiles.map((item, fileIdx) => {
                      const fileFaces = detectedFaces.filter(
                        (f) => f.source_kind === "file" && f.source_index === fileIdx
                      );
                      return (
                        <div
                          key={`${item.file.name}-${fileIdx}`}
                          style={{
                            position: "relative",
                            background: "#080B0F",
                            border: "1px solid #263443",
                            borderRadius: "4px",
                            overflow: "hidden",
                          }}
                        >
                          <button
                            type="button"
                            title="Remove photo"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeFileFromSide(side, fileIdx);
                            }}
                            style={{
                              position: "absolute",
                              top: 4,
                              right: 4,
                              zIndex: 4,
                              width: 22,
                              height: 22,
                              borderRadius: "3px",
                              border: "1px solid #263443",
                              background: "rgba(8, 11, 15, 0.85)",
                              color: "#FF5263",
                              cursor: "pointer",
                              fontSize: "11px",
                            }}
                          >
                            ✕
                          </button>

                          <div style={{ position: "relative", width: "100%" }}>
                            <img
                              src={item.preview}
                              alt={item.file.name}
                              style={{
                                width: "100%",
                                maxHeight: "220px",
                                objectFit: "contain",
                                display: "block",
                                background: "#080B0F",
                              }}
                            />
                            {fileFaces.map((face) => {
                              if (!face.image_width || !face.image_height) return null;
                              const [x1, y1, x2, y2] = face.bbox;
                              const isSelected = activeFaceIdx === face.index;
                              return (
                                <button
                                  key={face.index}
                                  type="button"
                                  title={`Click to select ${face.label} (${(face.det_confidence * 100).toFixed(0)}%)`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setActiveFaceIdx(face.index);
                                  }}
                                  style={{
                                    position: "absolute",
                                    left: `${(x1 / face.image_width) * 100}%`,
                                    top: `${(y1 / face.image_height) * 100}%`,
                                    width: `${((x2 - x1) / face.image_width) * 100}%`,
                                    height: `${((y2 - y1) / face.image_height) * 100}%`,
                                    border: `2px solid ${isSelected ? "#20D6A0" : "#00C8FF"}`,
                                    background: isSelected ? "rgba(32, 214, 160, 0.16)" : "transparent",
                                    padding: 0,
                                    cursor: "pointer",
                                    zIndex: 3,
                                  }}
                                >
                                  <span
                                    style={{
                                      position: "absolute",
                                      top: -16,
                                      left: -2,
                                      background: isSelected ? "#20D6A0" : "#00C8FF",
                                      color: "#080B0F",
                                      fontFamily: "'JetBrains Mono', monospace",
                                      fontSize: "9px",
                                      fontWeight: 700,
                                      padding: "1px 4px",
                                      borderRadius: "2px",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {face.label}
                                  </span>
                                </button>
                              );
                            })}
                          </div>

                          <div
                            style={{
                              padding: "5px 8px",
                              fontSize: "10px",
                              color: "#8A9BB0",
                              fontFamily: "'JetBrains Mono', monospace",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {item.file.name}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {files.length > 12 && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ fontSize: "11px", padding: "5px 10px", alignSelf: "flex-start" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowAll((v) => !v);
                      }}
                    >
                      {showAll ? "Show only 12 previews" : `Show all ${files.length} photos (+${files.length - 12} hidden)`}
                    </button>
                  )}
                </>
              );
            })()}
          </>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search indexed person profiles (multi-select)..."
              style={{
                padding: "8px 10px",
                background: "#080B0F",
                border: "1px solid #263443",
                borderRadius: "4px",
                color: "#E6EDF3",
                fontSize: "13px",
              }}
            />
            <div style={{ maxHeight: "230px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "6px" }}>
              {searchResults.map((p) => {
                const selected = persons.some((x) => x.id === p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePersonOnSide(side, p);
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "10px",
                      padding: "6px 8px",
                      background: selected ? "rgba(0, 200, 255, 0.14)" : "#080B0F",
                      border: `1px solid ${selected ? "#00C8FF" : "#263443"}`,
                      borderRadius: "4px",
                      cursor: "pointer",
                      textAlign: "left",
                      color: "#E6EDF3",
                    }}
                  >
                    {p.primary_face_path ? (
                      <img
                        src={storageUrl(p.primary_face_path)}
                        alt={p.name ?? ""}
                        style={{ width: 34, height: 34, borderRadius: "4px", objectFit: "cover" }}
                      />
                    ) : (
                      <div style={{ width: 34, height: 34, borderRadius: "4px", background: "#151D27" }} />
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: "13px", fontWeight: 600 }}>
                        {p.name || "Unnamed Subject"}
                      </div>
                      <div style={{ fontSize: "11px", color: "#8A9BB0" }}>
                        {p.face_count} face(s) {p.location ? `· ${p.location}` : ""}
                      </div>
                    </div>
                    <span
                      style={{
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: "11px",
                        color: selected ? "#20D6A0" : "#8A9BB0",
                      }}
                    >
                      {selected ? "✓ ADDED" : "+ ADD"}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  const simPct = activePair ? activePair.similarity * 100 : 0;
  const threshPct = result ? result.threshold * 100 : 45;
  const verdict = !activePair || !result
    ? null
    : activePair.similarity >= result.threshold
      ? { label: "MATCHED ABOVE THRESHOLD", color: "#20D6A0", bg: "rgba(32, 214, 160, 0.12)" }
      : activePair.similarity >= result.threshold - 0.08
        ? { label: "INCONCLUSIVE (NEAR THRESHOLD)", color: "#F4B942", bg: "rgba(244, 185, 66, 0.12)" }
        : { label: "BELOW THRESHOLD", color: "#FF5263", bg: "rgba(255, 82, 99, 0.12)" };

  return (
    <div className="archive-scope" style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: "12px" }}>
        <div>
          <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#00C8FF", letterSpacing: "0.08em" }}>
            DIRECT BIOMETRIC VERIFICATION · MULTI-PHOTO &amp; MULTI-PROFILE
          </div>
          <h1 style={{ margin: "4px 0 0", fontSize: "22px", color: "#E6EDF3" }}>
            1:1 &amp; Batch Face Verification
          </h1>
          <p style={{ margin: "4px 0 0", fontSize: "13px", color: "#8A9BB0" }}>
            Compare single or multiple photos, camera snaps, and Person Profiles on both sides — zero data indexed.
          </p>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleSwapSides}
            title="Swap Subject A and Subject B"
          >
            ⇄ Swap A ↔ B
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleClearAll}
          >
            Clear All
          </button>
        </div>
      </div>

      {/* Camera Snap Modal */}
      {cameraSide && (
        <div
          style={{
            background: "#10161E",
            border: "1px solid #00C8FF",
            borderRadius: "4px",
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="mono" style={{ color: "#00C8FF", fontSize: "12px", fontWeight: 700 }}>
              CAMERA SNAP — SUBJECT {cameraSide}
            </span>
            <button type="button" className="btn btn-secondary" onClick={stopCameraModal}>
              Cancel
            </button>
          </div>
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            style={{ width: "100%", maxHeight: "340px", background: "#000", borderRadius: "4px" }}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <button type="button" className="btn" onClick={() => void captureCameraSnap()}>
              Capture Photo to Subject {cameraSide}
            </button>
          </div>
        </div>
      )}

      {result && !inputsExpanded ? (
        <div
          style={{
            background: "#10161E",
            border: "1px solid #263443",
            borderRadius: "4px",
            padding: "10px 14px",
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "10px",
          }}
        >
          <div className="mono" style={{ fontSize: "11px", color: "#8A9BB0" }}>
            <strong style={{ color: "#00C8FF" }}>SUBJECT A:</strong> {filesA.length} photo(s), {personsA.length} profile(s) ({result.faces_a.length} faces)
            {"  ·  "}
            <strong style={{ color: "#00C8FF" }}>SUBJECT B:</strong> {filesB.length} photo(s), {personsB.length} profile(s) ({result.faces_b.length} faces)
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ fontSize: "11px", padding: "5px 10px" }}
              onClick={() => setInputsExpanded(true)}
            >
              Edit / Add Inputs
            </button>
            <button
              type="button"
              className="btn"
              disabled={comparing}
              style={{ fontSize: "11px", padding: "5px 12px" }}
              onClick={() => void handleCompare()}
            >
              {comparing ? "Verifying..." : "Re-Run"}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: "16px" }}>
            {renderSideInput("A")}
            {renderSideInput("B")}
          </div>

          <div style={{ display: "flex", justifyContent: "center", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              disabled={comparing}
              onClick={() => void handleCompare()}
              style={{
                padding: "11px 28px",
                borderRadius: "4px",
                border: "1px solid #00C8FF",
                background: "rgba(0, 200, 255, 0.16)",
                color: "#00C8FF",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "13px",
                fontWeight: 700,
                cursor: comparing ? "not-allowed" : "pointer",
              }}
            >
              {comparing ? "COMPUTING SIMILARITY..." : "RUN VERIFICATION"}
            </button>
            {result && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setInputsExpanded(false)}
              >
                Collapse Inputs
              </button>
            )}
          </div>
        </>
      )}

      {comparing && (
        <FaceScanLoader
          previewUrl={compareScanPreview?.previewUrl ?? filesA[0]?.preview ?? null}
          secondaryPreviewUrl={compareScanPreview?.secondaryPreviewUrl ?? filesB[0]?.preview ?? null}
          primaryLabel="SUBJECT A"
          secondaryLabel="SUBJECT B"
          mode="compare"
          activeFilename={compareScanPreview?.filename}
          currentFileIndex={compareScanPreview?.index}
          totalFiles={compareScanPreview?.total ?? filesA.length + filesB.length}
        />
      )}

      {result && activePair && verdict && (() => {
        const matchedPairsCount = result.pairs.filter((p) => p.is_match).length;
        const activeRankIdx = result.pairs.findIndex(
          (p) => p.index_a === activePair.index_a && p.index_b === activePair.index_b
        );
        const q = pairFilter.trim().toLowerCase();
        const filteredPairs = result.pairs.filter((p) => {
          if (onlyMatched && !p.is_match) return false;
          if (!q) return true;
          const fa = result.faces_a[p.index_a];
          const fb = result.faces_b[p.index_b];
          return (
            fa?.label.toLowerCase().includes(q) ||
            fb?.label.toLowerCase().includes(q) ||
            (fa?.source_name ?? "").toLowerCase().includes(q) ||
            (fb?.source_name ?? "").toLowerCase().includes(q)
          );
        });
        const bestPerFaceA = result.faces_a
          .map((fa) => {
            const best = result.pairs.find((p) => p.index_a === fa.index);
            return best ? { fa, pair: best, fb: result.faces_b[best.index_b] } : null;
          })
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .filter((x) => {
            if (onlyMatched && !x.pair.is_match) return false;
            if (!q) return true;
            return (
              x.fa.label.toLowerCase().includes(q) ||
              (x.fb?.label ?? "").toLowerCase().includes(q) ||
              (x.fa.source_name ?? "").toLowerCase().includes(q) ||
              (x.fb?.source_name ?? "").toLowerCase().includes(q)
            );
          })
          .sort((a, b) => b.pair.similarity - a.pair.similarity);

        const resolveCrop = (url: string) =>
          url.startsWith("/storage/") ? storageUrl(url.replace("/storage/", "")) : url;

        return (
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            {/* Sticky Side-by-Side Comparison Card (stays visible while browsing 20+ faces) */}
            <div
              style={{
                position: "sticky",
                top: "54px",
                zIndex: 15,
                background: "#10161E",
                border: `1px solid ${verdict.color}`,
                borderRadius: "4px",
                padding: "14px 16px",
                boxShadow: "0 10px 28px rgba(0, 0, 0, 0.55)",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <div className="mono" style={{ fontSize: "11px", color: "#8A9BB0" }}>
                  ACTIVE PAIR #{activeRankIdx >= 0 ? activeRankIdx + 1 : 1} OF {result.pairs.length} ·{" "}
                  <span style={{ color: "#20D6A0" }}>{matchedPairsCount} MATCHED</span>
                </div>
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className={`btn ${showFullPair ? "" : "btn-secondary"}`}
                    style={{ fontSize: "11px", padding: "4px 10px" }}
                    onClick={() => setShowFullPair((v) => !v)}
                  >
                    {showFullPair ? "Hide Full Photos" : "Full Photos"}
                  </button>
                  {showFullPair && (
                    <button
                      type="button"
                      className={`btn ${showPairBoxes ? "" : "btn-secondary"}`}
                      style={{ fontSize: "11px", padding: "4px 10px" }}
                      onClick={() => setShowPairBoxes((v) => !v)}
                    >
                      {showPairBoxes ? "Boxes: ON" : "Boxes: OFF"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ fontSize: "11px", padding: "4px 10px" }}
                    disabled={activeRankIdx <= 0}
                    onClick={() => {
                      if (activeRankIdx > 0) {
                        const prev = result.pairs[activeRankIdx - 1];
                        setSelectedA(prev.index_a);
                        setSelectedB(prev.index_b);
                      }
                    }}
                  >
                    ← Prev Pair
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ fontSize: "11px", padding: "4px 10px" }}
                    disabled={activeRankIdx < 0 || activeRankIdx >= result.pairs.length - 1}
                    onClick={() => {
                      if (activeRankIdx >= 0 && activeRankIdx < result.pairs.length - 1) {
                        const next = result.pairs[activeRankIdx + 1];
                        setSelectedA(next.index_a);
                        setSelectedB(next.index_b);
                      }
                    }}
                  >
                    Next Pair →
                  </button>
                </div>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
                  gap: "12px",
                  alignItems: "center",
                }}
              >
                {/* Crop A */}
                <div style={{ display: "flex", alignItems: "center", gap: "10px", background: "#080B0F", padding: "10px", borderRadius: "4px", border: "1px solid #263443" }}>
                  {faceA && (
                    <img
                      src={resolveCrop(faceA.crop_url)}
                      alt={faceA.label}
                      style={{ width: 68, height: 68, objectFit: "cover", borderRadius: "4px", border: "1px solid #00C8FF", flexShrink: 0 }}
                    />
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div className="mono" style={{ fontSize: "11px", color: "#00C8FF", fontWeight: 700 }}>
                      A · {faceA?.label}
                    </div>
                    {faceA?.source_name && (
                      <div style={{ fontSize: "12px", color: "#E6EDF3", marginTop: "2px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {faceA.source_name}
                      </div>
                    )}
                    <div className="mono" style={{ fontSize: "10px", color: "#8A9BB0", marginTop: "3px" }}>
                      Conf: {((faceA?.det_confidence ?? 0) * 100).toFixed(0)}%
                      {faceA?.quality_score !== undefined ? ` · Qual: ${faceA.quality_score.toFixed(2)}` : ""}
                    </div>
                  </div>
                </div>

                {/* Similarity Meter */}
                <div style={{ textAlign: "center", padding: "4px 8px" }}>
                  <div
                    style={{
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: "28px",
                      fontWeight: 700,
                      color: verdict.color,
                      lineHeight: 1.1,
                    }}
                  >
                    {simPct.toFixed(1)}%
                  </div>
                  <div
                    style={{
                      display: "inline-block",
                      padding: "2px 8px",
                      borderRadius: "4px",
                      background: verdict.bg,
                      border: `1px solid ${verdict.color}`,
                      color: verdict.color,
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: "10px",
                      fontWeight: 700,
                      margin: "6px 0 8px",
                    }}
                  >
                    {verdict.label}
                  </div>

                  <div style={{ position: "relative", height: "8px", background: "#080B0F", border: "1px solid #263443", borderRadius: "4px", overflow: "visible" }}>
                    <div
                      style={{
                        width: `${Math.min(100, Math.max(0, simPct))}%`,
                        height: "100%",
                        background: verdict.color,
                        borderRadius: "3px",
                        transition: "width 0.2s ease",
                      }}
                    />
                    <div
                      title={`Threshold: ${threshPct.toFixed(0)}%`}
                      style={{
                        position: "absolute",
                        left: `${Math.min(100, Math.max(0, threshPct))}%`,
                        top: "-3px",
                        bottom: "-3px",
                        width: "2px",
                        background: "#E6EDF3",
                      }}
                    />
                  </div>
                  <div className="mono" style={{ fontSize: "10px", color: "#8A9BB0", marginTop: "4px" }}>
                    Threshold: {threshPct.toFixed(0)}%
                  </div>
                </div>

                {/* Crop B */}
                <div style={{ display: "flex", alignItems: "center", gap: "10px", background: "#080B0F", padding: "10px", borderRadius: "4px", border: "1px solid #263443" }}>
                  {faceB && (
                    <img
                      src={resolveCrop(faceB.crop_url)}
                      alt={faceB.label}
                      style={{ width: 68, height: 68, objectFit: "cover", borderRadius: "4px", border: "1px solid #00C8FF", flexShrink: 0 }}
                    />
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div className="mono" style={{ fontSize: "11px", color: "#00C8FF", fontWeight: 700 }}>
                      B · {faceB?.label}
                    </div>
                    {faceB?.source_name && (
                      <div style={{ fontSize: "12px", color: "#E6EDF3", marginTop: "2px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {faceB.source_name}
                      </div>
                    )}
                    <div className="mono" style={{ fontSize: "10px", color: "#8A9BB0", marginTop: "3px" }}>
                      Conf: {((faceB?.det_confidence ?? 0) * 100).toFixed(0)}%
                      {faceB?.quality_score !== undefined ? ` · Qual: ${faceB.quality_score.toFixed(2)}` : ""}
                    </div>
                  </div>
                </div>
              </div>

              {showFullPair && (faceA || faceB) && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                    gap: "12px",
                    paddingTop: "10px",
                    borderTop: "1px solid #1E293B",
                  }}
                >
                  {[
                    { side: "A", face: faceA, files: filesA },
                    { side: "B", face: faceB, files: filesB },
                  ].map(({ side, face, files }) => {
                    if (!face) return null;
                    const sIdx = face.source_index ?? -1;
                    const fullSrc =
                      face.source_kind === "file" && sIdx >= 0 && files[sIdx]
                        ? files[sIdx].preview
                        : resolveCrop(face.crop_url);
                    const iw = face.image_width ?? 0;
                    const ih = face.image_height ?? 0;
                    const hasBox = showPairBoxes && iw > 0 && ih > 0 && face.bbox.length === 4;
                    const leftPct = hasBox ? (face.bbox[0] / iw) * 100 : 0;
                    const topPct = hasBox ? (face.bbox[1] / ih) * 100 : 0;
                    const wPct = hasBox ? ((face.bbox[2] - face.bbox[0]) / iw) * 100 : 0;
                    const hPct = hasBox ? ((face.bbox[3] - face.bbox[1]) / ih) * 100 : 0;
                    return (
                      <div key={side} style={{ background: "#080B0F", border: "1px solid #263443", borderRadius: "4px", padding: "10px" }}>
                        <div className="mono" style={{ fontSize: "11px", color: "#00C8FF", marginBottom: "6px" }}>
                          SUBJECT {side} · {face.source_name || face.label}
                        </div>
                        <div className="bbox-container" style={{ width: "100%", display: "block" }}>
                          <img
                            src={fullSrc}
                            alt={`Subject ${side} full`}
                            style={{ width: "100%", maxHeight: "380px", objectFit: "contain", display: "block", borderRadius: "4px" }}
                          />
                          {hasBox && (
                            <div
                              className="bbox-rect matched"
                              style={{
                                left: `${leftPct}%`,
                                top: `${topPct}%`,
                                width: `${wPct}%`,
                                height: `${hPct}%`,
                              }}
                            >
                              <span className="bbox-label">{face.label}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Batch Browser Panel (Best Matches / All Ranked / Matrix) */}
            {(result.faces_a.length > 1 || result.faces_b.length > 1) && (
              <div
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
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {(
                      [
                        { id: "best", label: `Best Matches (${bestPerFaceA.length})` },
                        { id: "ranked", label: `All Pairs (${filteredPairs.length})` },
                        { id: "matrix", label: `Matrix (${result.faces_a.length}×${result.faces_b.length})` },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setResultViewTab(t.id)}
                        style={{
                          padding: "5px 11px",
                          borderRadius: "4px",
                          border: `1px solid ${resultViewTab === t.id ? "#00C8FF" : "#263443"}`,
                          background: resultViewTab === t.id ? "rgba(0, 200, 255, 0.14)" : "#151D27",
                          color: resultViewTab === t.id ? "#00C8FF" : "#8A9BB0",
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: "11px",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", cursor: "pointer", color: "#E6EDF3" }}>
                      <input
                        type="checkbox"
                        checked={onlyMatched}
                        onChange={(e) => setOnlyMatched(e.target.checked)}
                      />
                      Matched Only
                    </label>
                    <input
                      type="text"
                      value={pairFilter}
                      onChange={(e) => setPairFilter(e.target.value)}
                      placeholder="Filter face or name..."
                      style={{
                        padding: "5px 9px",
                        background: "#080B0F",
                        border: "1px solid #263443",
                        borderRadius: "4px",
                        color: "#E6EDF3",
                        fontSize: "12px",
                        width: "170px",
                      }}
                    />
                  </div>
                </div>

                {resultViewTab === "best" && (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 280px), 1fr))",
                      gap: "10px",
                      maxHeight: "460px",
                      overflowY: "auto",
                      paddingRight: "2px",
                    }}
                  >
                    {bestPerFaceA.length === 0 ? (
                      <div style={{ color: "#8A9BB0", fontSize: "12px" }}>
                        No faces match the current filter.
                      </div>
                    ) : (
                      bestPerFaceA.map(({ fa, pair, fb }) => {
                        const isSel = selectedA === pair.index_a && selectedB === pair.index_b;
                        return (
                          <button
                            key={fa.index}
                            type="button"
                            onClick={() => {
                              setSelectedA(pair.index_a);
                              setSelectedB(pair.index_b);
                            }}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "10px",
                              padding: "10px",
                              borderRadius: "4px",
                              border: `1px solid ${isSel ? "#00C8FF" : pair.is_match ? "rgba(32, 214, 160, 0.45)" : "#263443"}`,
                              background: isSel ? "rgba(0, 200, 255, 0.12)" : "#080B0F",
                              cursor: "pointer",
                              textAlign: "left",
                              color: "#E6EDF3",
                            }}
                          >
                            <img
                              src={resolveCrop(fa.crop_url)}
                              alt={fa.label}
                              style={{ width: 44, height: 44, objectFit: "cover", borderRadius: "4px", border: "1px solid #263443", flexShrink: 0 }}
                            />
                            <span className="mono" style={{ color: "#8A9BB0", fontSize: "12px" }}>↔</span>
                            {fb && (
                              <img
                                src={resolveCrop(fb.crop_url)}
                                alt={fb.label}
                                style={{ width: 44, height: 44, objectFit: "cover", borderRadius: "4px", border: "1px solid #263443", flexShrink: 0 }}
                              />
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div className="mono" style={{ fontSize: "11px", fontWeight: 700, color: pair.is_match ? "#20D6A0" : "#E6EDF3" }}>
                                {(pair.similarity * 100).toFixed(1)}% {pair.is_match ? "· MATCH" : ""}
                              </div>
                              <div style={{ fontSize: "11px", color: "#8A9BB0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {fa.label} → {fb?.label ?? "?"}
                              </div>
                              {(fa.source_name || fb?.source_name) && (
                                <div style={{ fontSize: "10px", color: "#6E7F94", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {fa.source_name || ""} {fb?.source_name ? `/ ${fb.source_name}` : ""}
                                </div>
                              )}
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}

                {resultViewTab === "ranked" && (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 260px), 1fr))",
                      gap: "8px",
                      maxHeight: "460px",
                      overflowY: "auto",
                    }}
                  >
                    {filteredPairs.slice(0, 120).map((p) => {
                      const fa = result.faces_a[p.index_a];
                      const fb = result.faces_b[p.index_b];
                      const isSel = selectedA === p.index_a && selectedB === p.index_b;
                      return (
                        <button
                          key={`${p.index_a}-${p.index_b}`}
                          type="button"
                          onClick={() => {
                            setSelectedA(p.index_a);
                            setSelectedB(p.index_b);
                          }}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                            padding: "8px",
                            borderRadius: "4px",
                            border: `1px solid ${isSel ? "#00C8FF" : p.is_match ? "rgba(32, 214, 160, 0.45)" : "#263443"}`,
                            background: isSel ? "rgba(0, 200, 255, 0.14)" : "#080B0F",
                            cursor: "pointer",
                            textAlign: "left",
                            color: "#E6EDF3",
                          }}
                        >
                          {fa && (
                            <img
                              src={resolveCrop(fa.crop_url)}
                              alt=""
                              style={{ width: 34, height: 34, objectFit: "cover", borderRadius: "3px", flexShrink: 0 }}
                            />
                          )}
                          {fb && (
                            <img
                              src={resolveCrop(fb.crop_url)}
                              alt=""
                              style={{ width: 34, height: 34, objectFit: "cover", borderRadius: "3px", flexShrink: 0 }}
                            />
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="mono" style={{ fontSize: "11px", fontWeight: 700, color: p.is_match ? "#20D6A0" : "#E6EDF3" }}>
                              {(p.similarity * 100).toFixed(1)}%
                            </div>
                            <div style={{ fontSize: "11px", color: "#8A9BB0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {fa?.label ?? `A${p.index_a + 1}`} ↔ {fb?.label ?? `B${p.index_b + 1}`}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {resultViewTab === "matrix" && (
                  <div style={{ overflow: "auto", maxHeight: "460px", border: "1px solid #263443", borderRadius: "4px" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px", fontFamily: "'JetBrains Mono', monospace" }}>
                      <thead>
                        <tr style={{ background: "#080B0F", borderBottom: "1px solid #263443", position: "sticky", top: 0, zIndex: 2 }}>
                          <th style={{ padding: "8px 10px", textAlign: "left", color: "#8A9BB0", background: "#080B0F", position: "sticky", left: 0, zIndex: 3 }}>
                            A \ B
                          </th>
                          {result.faces_b.map((fb) => (
                            <th key={fb.index} style={{ padding: "8px 10px", textAlign: "center", color: "#E6EDF3", whiteSpace: "nowrap" }}>
                              {fb.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {result.faces_a.map((fa) => (
                          <tr key={fa.index} style={{ borderBottom: "1px solid #1C2632" }}>
                            <td style={{ padding: "8px 10px", color: "#E6EDF3", background: "#080B0F", fontWeight: 600, position: "sticky", left: 0, whiteSpace: "nowrap" }}>
                              {fa.label}
                            </td>
                            {result.faces_b.map((fb) => {
                              const p = getPair(fa.index, fb.index);
                              const sim = p ? p.similarity * 100 : 0;
                              const isSel = selectedA === fa.index && selectedB === fb.index;
                              const hiddenByFilter = onlyMatched && !p?.is_match;
                              const cellColor = hiddenByFilter
                                ? "#263443"
                                : p?.is_match
                                  ? "#20D6A0"
                                  : p && p.similarity >= result.threshold - 0.08
                                    ? "#F4B942"
                                    : "#8A9BB0";
                              return (
                                <td
                                  key={fb.index}
                                  onClick={() => {
                                    setSelectedA(fa.index);
                                    setSelectedB(fb.index);
                                  }}
                                  style={{
                                    padding: "8px 10px",
                                    textAlign: "center",
                                    cursor: "pointer",
                                    color: cellColor,
                                    fontWeight: isSel || p?.is_match ? 700 : 500,
                                    background: isSel ? "rgba(0, 200, 255, 0.16)" : "transparent",
                                    border: isSel ? "1px solid #00C8FF" : undefined,
                                  }}
                                >
                                  {hiddenByFilter ? "·" : `${sim.toFixed(1)}%`}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Quick links to selected Person Profiles if any */}
            {(personsA.length > 0 || personsB.length > 0) && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                {personsA.map((p) => (
                  <Link key={`a-${p.id}`} to={`/persons/${p.id}`} className="btn btn-secondary" style={{ fontSize: "11px" }}>
                    Open A: {p.name || "Unnamed"} →
                  </Link>
                ))}
                {personsB.map((p) => (
                  <Link key={`b-${p.id}`} to={`/persons/${p.id}`} className="btn btn-secondary" style={{ fontSize: "11px" }}>
                    Open B: {p.name || "Unnamed"} →
                  </Link>
                ))}
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
