import { useEffect, useState } from "react";
import {
  compareFaces1to1,
  FaceCompareResponse,
  listPersons,
  PersonRecord,
  storageUrl,
} from "../api";
import { usePageState } from "../components/PageStateContext";
import { useUi } from "../components/ToastContext";

interface Props {
  userId: string;
}

export function CompareFacesPage({ userId }: Props) {
  const { notify, setGlobalLoading } = useUi();
  const { compareState, setCompareState } = usePageState();

  const { modeA, modeB, fileA, fileB, previewA, previewB, personA, personB, result, selectedA, selectedB } =
    compareState;
  const setModeA = (v: "file" | "person") => setCompareState((p) => ({ ...p, modeA: v }));
  const setModeB = (v: "file" | "person") => setCompareState((p) => ({ ...p, modeB: v }));
  const setFileA = (f: File | null) =>
    setCompareState((p) => ({
      ...p,
      fileA: f,
      previewA: f ? URL.createObjectURL(f) : null,
    }));
  const setFileB = (f: File | null) =>
    setCompareState((p) => ({
      ...p,
      fileB: f,
      previewB: f ? URL.createObjectURL(f) : null,
    }));
  const setPersonA = (per: PersonRecord | null) => setCompareState((p) => ({ ...p, personA: per }));
  const setPersonB = (per: PersonRecord | null) => setCompareState((p) => ({ ...p, personB: per }));
  const setResult = (r: FaceCompareResponse | null) => setCompareState((p) => ({ ...p, result: r }));
  const setSelectedA = (n: number) => setCompareState((p) => ({ ...p, selectedA: n }));
  const setSelectedB = (n: number) => setCompareState((p) => ({ ...p, selectedB: n }));

  const [queryA, setQueryA] = useState("");
  const [queryB, setQueryB] = useState("");
  const [resultsA, setResultsA] = useState<PersonRecord[]>([]);
  const [resultsB, setResultsB] = useState<PersonRecord[]>([]);
  const [comparing, setComparing] = useState(false);

  const handleSearchSide = async (side: "A" | "B", q: string) => {
    try {
      const items = await listPersons(userId, q.trim() || undefined, 12, 0);
      if (side === "A") setResultsA(items);
      else setResultsB(items);
    } catch {
      // ignore transient search errors
    }
  };

  useEffect(() => {
    if (modeA === "person") void handleSearchSide("A", queryA);
  }, [modeA, queryA, userId]);

  useEffect(() => {
    if (modeB === "person") void handleSearchSide("B", queryB);
  }, [modeB, queryB, userId]);

  const handleCompare = async () => {
    const hasA = modeA === "file" ? Boolean(fileA) : Boolean(personA);
    const hasB = modeB === "file" ? Boolean(fileB) : Boolean(personB);
    if (!hasA || !hasB) {
      notify("Provide a photo or profile for both Side A and Side B.", "err");
      return;
    }
    setComparing(true);
    setGlobalLoading(true);
    try {
      const res = await compareFaces1to1(userId, {
        fileA: modeA === "file" ? fileA : null,
        fileB: modeB === "file" ? fileB : null,
        personIdA: modeA === "person" ? personA?.id : null,
        personIdB: modeB === "person" ? personB?.id : null,
      });
      setResult(res);
      setSelectedA(0);
      setSelectedB(0);
      notify("1:1 face verification complete (no data indexed).", "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Comparison failed", "err");
    } finally {
      setComparing(false);
      setGlobalLoading(false);
    }
  };

  const activePair = result?.pairs.find((p) => p.index_a === selectedA && p.index_b === selectedB) ?? result?.pairs[0];

  const renderSideInput = (
    side: "A" | "B",
    mode: "file" | "person",
    setMode: (m: "file" | "person") => void,
    file: File | null,
    setFile: (f: File | null) => void,
    preview: string | null,
    query: string,
    setQuery: (q: string) => void,
    results: PersonRecord[],
    selectedPerson: PersonRecord | null,
    setSelectedPerson: (p: PersonRecord | null) => void
  ) => (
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
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "12px", color: "#00C8FF", fontWeight: 600 }}>
          SUBJECT {side}
        </span>
        <div style={{ display: "flex", gap: "6px" }}>
          {(["file", "person"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              style={{
                padding: "4px 10px",
                borderRadius: "4px",
                border: `1px solid ${mode === m ? "#00C8FF" : "#263443"}`,
                background: mode === m ? "rgba(0, 200, 255, 0.14)" : "#151D27",
                color: mode === m ? "#00C8FF" : "#8A9BB0",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "11px",
                cursor: "pointer",
              }}
            >
              {m === "file" ? "Upload Photo" : "Pick Profile"}
            </button>
          ))}
        </div>
      </div>

      {mode === "file" ? (
        <>
          <input
            type="file"
            accept="image/*"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            style={{ color: "#E6EDF3", fontSize: "12px" }}
          />
          {preview ? (
            <img
              src={preview}
              alt={`Subject ${side}`}
              style={{
                width: "100%",
                maxHeight: "260px",
                objectFit: "contain",
                background: "#080B0F",
                border: "1px solid #263443",
                borderRadius: "4px",
              }}
            />
          ) : (
            <div
              style={{
                height: "180px",
                background: "#080B0F",
                border: "1px dashed #263443",
                borderRadius: "4px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#8A9BB0",
                fontSize: "12px",
              }}
            >
              {file ? file.name : `Select image for Subject ${side}`}
            </div>
          )}
        </>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search person by name..."
            style={{
              padding: "7px 10px",
              background: "#080B0F",
              border: "1px solid #263443",
              borderRadius: "4px",
              color: "#E6EDF3",
              fontSize: "12px",
            }}
          />
          {selectedPerson && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "10px",
                padding: "8px",
                background: "rgba(32, 214, 160, 0.08)",
                border: "1px solid rgba(32, 214, 160, 0.4)",
                borderRadius: "4px",
              }}
            >
              <img
                src={storageUrl(selectedPerson.primary_face_path)}
                alt={selectedPerson.name ?? "Selected"}
                style={{ width: "44px", height: "44px", objectFit: "cover", borderRadius: "4px" }}
              />
              <div style={{ flex: 1 }}>
                <div style={{ color: "#E6EDF3", fontWeight: 600, fontSize: "13px" }}>
                  {selectedPerson.name ?? "Unnamed Subject"}
                </div>
                <div style={{ fontSize: "11px", color: "#20D6A0" }}>Selected for Subject {side}</div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPerson(null)}
                style={{ background: "transparent", border: "none", color: "#8A9BB0", cursor: "pointer" }}
              >
                ×
              </button>
            </div>
          )}
          <div style={{ maxHeight: "180px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "4px" }}>
            {results.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedPerson(p)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "6px 8px",
                  background: selectedPerson?.id === p.id ? "#151D27" : "#080B0F",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  cursor: "pointer",
                  textAlign: "left",
                }}
              >
                <img
                  src={storageUrl(p.primary_face_path)}
                  alt={p.name ?? "Person"}
                  style={{ width: "30px", height: "30px", objectFit: "cover", borderRadius: "4px" }}
                />
                <span style={{ fontSize: "12px" }}>{p.name ?? "Unnamed Subject"}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      <div
        style={{
          padding: "16px 20px",
          background: "#10161E",
          border: "1px solid #263443",
          borderRadius: "4px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <div>
          <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#00C8FF" }}>
            FORENSIC VERIFICATION // 1:1 COMPARE
          </div>
          <h1 style={{ margin: "4px 0 0", fontSize: "20px", fontWeight: 600, color: "#E6EDF3" }}>
            1:1 Face Verification
          </h1>
          <p style={{ margin: "4px 0 0", fontSize: "13px", color: "#8A9BB0" }}>
            Compare two photos or existing profiles directly without indexing any faces into the database.
          </p>
        </div>

        <button
          type="button"
          disabled={comparing}
          onClick={() => void handleCompare()}
          style={{
            padding: "10px 18px",
            borderRadius: "4px",
            border: "1px solid #00C8FF",
            background: "rgba(0, 200, 255, 0.14)",
            color: "#00C8FF",
            fontFamily: "'JetBrains Mono', monospace",
            fontSize: "12px",
            fontWeight: 600,
            cursor: comparing ? "not-allowed" : "pointer",
          }}
        >
          {comparing ? "VERIFYING..." : "RUN 1:1 VERIFICATION"}
        </button>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: "16px" }}>
        {renderSideInput("A", modeA, setModeA, fileA, setFileA, previewA, queryA, setQueryA, resultsA, personA, setPersonA)}
        {renderSideInput("B", modeB, setModeB, fileB, setFileB, previewB, queryB, setQueryB, resultsB, personB, setPersonB)}
      </div>

      {result && activePair && (
        <div
          style={{
            background: "#10161E",
            border: `1px solid ${activePair.is_match ? "#20D6A0" : "#F4B942"}`,
            borderRadius: "4px",
            padding: "20px",
            display: "flex",
            flexDirection: "column",
            gap: "16px",
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
            <div>
              <div
                style={{
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: "12px",
                  color: activePair.is_match ? "#20D6A0" : "#F4B942",
                  fontWeight: 700,
                }}
              >
                {activePair.is_match ? "SIMILARITY ABOVE THRESHOLD (LIKELY SAME SUBJECT)" : "BELOW MATCH THRESHOLD"}
              </div>
              <div style={{ fontSize: "12px", color: "#8A9BB0", marginTop: "2px" }}>
                System match threshold: {(result.threshold * 100).toFixed(1)}%
              </div>
            </div>

            <div
              style={{
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "26px",
                fontWeight: 700,
                color: activePair.is_match ? "#20D6A0" : "#E6EDF3",
              }}
            >
              {(activePair.similarity * 100).toFixed(1)}%
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "16px" }}>
            <div>
              <div style={{ fontSize: "11px", color: "#8A9BB0", fontFamily: "'JetBrains Mono', monospace", marginBottom: "6px" }}>
                SIDE A DETECTED FACES ({result.faces_a.length})
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                {result.faces_a.map((f) => (
                  <button
                    key={f.index}
                    type="button"
                    onClick={() => setSelectedA(f.index)}
                    style={{
                      padding: "4px",
                      borderRadius: "4px",
                      border: `2px solid ${selectedA === f.index ? "#00C8FF" : "#263443"}`,
                      background: "#080B0F",
                      cursor: "pointer",
                    }}
                  >
                    <img
                      src={f.crop_url.startsWith("data:") ? f.crop_url : storageUrl(f.crop_url.replace(/^\/storage\//, ""))}
                      alt={f.label}
                      style={{ width: "86px", height: "86px", objectFit: "cover", borderRadius: "2px", display: "block" }}
                    />
                    <div style={{ fontSize: "10px", color: "#E6EDF3", marginTop: "4px" }}>{f.label}</div>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div style={{ fontSize: "11px", color: "#8A9BB0", fontFamily: "'JetBrains Mono', monospace", marginBottom: "6px" }}>
                SIDE B DETECTED FACES ({result.faces_b.length})
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                {result.faces_b.map((f) => (
                  <button
                    key={f.index}
                    type="button"
                    onClick={() => setSelectedB(f.index)}
                    style={{
                      padding: "4px",
                      borderRadius: "4px",
                      border: `2px solid ${selectedB === f.index ? "#00C8FF" : "#263443"}`,
                      background: "#080B0F",
                      cursor: "pointer",
                    }}
                  >
                    <img
                      src={f.crop_url.startsWith("data:") ? f.crop_url : storageUrl(f.crop_url.replace(/^\/storage\//, ""))}
                      alt={f.label}
                      style={{ width: "86px", height: "86px", objectFit: "cover", borderRadius: "2px", display: "block" }}
                    />
                    <div style={{ fontSize: "10px", color: "#E6EDF3", marginTop: "4px" }}>{f.label}</div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

