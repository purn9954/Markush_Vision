import {
  FaceRecord,
  LinkedPersonRecord,
  PersonFileRecord,
  PersonRecord,
  SocialLink,
  storageUrl,
} from "../api";

interface EmbeddedJpeg {
  bytes: Uint8Array;
  width: number;
  height: number;
}

async function fetchImageAsJpeg(url: string, maxDim = 320): Promise<EmbeddedJpeg | null> {
  let objectUrl: string | null = null;
  try {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) return null;
    const blob = await res.blob();
    objectUrl = URL.createObjectURL(blob);
  } catch {
    return null;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const origW = img.naturalWidth || 1;
        const origH = img.naturalHeight || 1;
        let w = origW;
        let h = origH;
        if (w > maxDim || h > maxDim) {
          const ratio = Math.min(maxDim / w, maxDim / h);
          w = Math.max(1, Math.round(w * ratio));
          h = Math.max(1, Math.round(h * ratio));
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        const b64 = dataUrl.split(",")[1] ?? "";
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
        resolve({ bytes, width: w, height: h });
      } catch {
        resolve(null);
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    img.src = objectUrl!;
  });
}

function pdfEscape(input: string): string {
  // Strip non-Latin1 characters for standard Type1 Helvetica compatibility
  let safe = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      if (input[i] === "\\" || input[i] === "(" || input[i] === ")") {
        safe += "\\" + input[i];
      } else {
        safe += input[i];
      }
    } else if (code >= 160 && code <= 255) {
      safe += input[i];
    } else if (input[i] === "\u2022") {
      safe += "-";
    } else {
      safe += " ";
    }
  }
  return safe;
}

function wrapText(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      out.push("");
      continue;
    }
    const words = trimmed.split(/\s+/);
    let line = "";
    for (const w of words) {
      if (!line) {
        line = w;
      } else if (line.length + 1 + w.length <= maxChars) {
        line += " " + w;
      } else {
        out.push(line);
        line = w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export async function downloadPersonDossierPdf(params: {
  person: PersonRecord;
  socialLinks: SocialLink[];
  facts: Array<{ key: string; value: string }>;
  prose: string;
  files: PersonFileRecord[];
  links: LinkedPersonRecord[];
  faces: FaceRecord[];
}): Promise<void> {
  const { person, socialLinks, facts, prose, files, links, faces } = params;

  // Fetch primary portrait + up to 6 face gallery images
  const primaryImg = person.primary_face_path
    ? await fetchImageAsJpeg(storageUrl(person.primary_face_path), 320)
    : null;

  const faceImgs: Array<{ img: EmbeddedJpeg; label: string }> = [];
  for (const f of faces.slice(0, 6)) {
    const loaded = await fetchImageAsJpeg(storageUrl(f.crop_path), 200);
    if (loaded) {
      faceImgs.push({
        img: loaded,
        label: `Conf ${(f.det_confidence * 100).toFixed(0)}%`,
      });
    }
  }

  // A4 dimensions in points: 595 x 842
  const PAGE_W = 595;
  const PAGE_H = 842;
  const MARGIN = 44;
  const CONTENT_W = PAGE_W - MARGIN * 2;

  interface PdfPageBuilder {
    cmds: string[];
    images: Array<{ name: string; jpeg: EmbeddedJpeg }>;
  }

  const pages: PdfPageBuilder[] = [{ cmds: [], images: [] }];
  let curPage = pages[0];
  let y = PAGE_H - MARGIN;
  let imgCounter = 0;

  const newPage = () => {
    curPage = { cmds: [], images: [] };
    pages.push(curPage);
    y = PAGE_H - MARGIN;
  };

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN) {
      newPage();
    }
  };

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    size: number,
    bold = false,
    rgb: [number, number, number] = [0.1, 0.13, 0.18]
  ) => {
    const font = bold ? "/F2" : "/F1";
    curPage.cmds.push(
      `BT ${font} ${size} Tf ${rgb[0]} ${rgb[1]} ${rgb[2]} rg 1 0 0 1 ${x.toFixed(1)} ${yPos.toFixed(1)} Tm (${pdfEscape(text)}) Tj ET`
    );
  };

  const drawRule = (yPos: number) => {
    curPage.cmds.push(
      `0.82 0.86 0.90 RG 0.7 w ${MARGIN} ${yPos.toFixed(1)} m ${PAGE_W - MARGIN} ${yPos.toFixed(1)} l S`
    );
  };

  const drawSectionHeading = (title: string) => {
    ensureSpace(28);
    y -= 8;
    drawText(title.toUpperCase(), MARGIN, y, 10.5, true, [0.0, 0.45, 0.68]);
    y -= 5;
    drawRule(y);
    y -= 14;
  };

  const drawWrapped = (text: string, size = 9.5, maxChars = 88, indent = 0) => {
    for (const line of wrapText(text, maxChars)) {
      ensureSpace(14);
      if (line) {
        drawText(line, MARGIN + indent, y, size, false, [0.15, 0.18, 0.22]);
      }
      y -= 13;
    }
  };

  const placeImage = (jpeg: EmbeddedJpeg, x: number, topY: number, boxW: number, boxH: number) => {
    imgCounter++;
    const name = `/Im${imgCounter}`;
    curPage.images.push({ name, jpeg });
    const bottomY = topY - boxH;
    curPage.cmds.push(
      `q ${boxW.toFixed(1)} 0 0 ${boxH.toFixed(1)} ${x.toFixed(1)} ${bottomY.toFixed(1)} cm ${name} Do Q`
    );
  };

  // --- HEADER ---
  drawText("MARKUSH VISION — SUBJECT DOSSIER", MARGIN, y, 9, true, [0.0, 0.45, 0.68]);
  drawText(
    `Generated: ${new Date().toLocaleString()}`,
    PAGE_W - MARGIN - 165,
    y,
    8,
    false,
    [0.45, 0.5, 0.56]
  );
  y -= 18;
  drawRule(y);
  y -= 18;

  // --- PORTRAIT + IDENTITY ---
  const headerTopY = y;
  const textStartX = primaryImg ? MARGIN + 114 : MARGIN;
  const maxHeaderChars = primaryImg ? 64 : 86;

  if (primaryImg) {
    placeImage(primaryImg, MARGIN, headerTopY, 98, 98);
  }

  drawText(person.name || "Unnamed Subject", textStartX, y - 4, 16, true, [0.05, 0.08, 0.12]);
  y -= 22;

  if (person.occupation) {
    for (const line of wrapText(`Role: ${person.occupation}`, maxHeaderChars)) {
      drawText(line, textStartX, y, 9.5, false, [0.12, 0.16, 0.22]);
      y -= 13;
    }
  }
  if (person.location) {
    for (const line of wrapText(`Location: ${person.location}`, maxHeaderChars)) {
      drawText(line, textStartX, y, 9.5, false, [0.3, 0.36, 0.44]);
      y -= 13;
    }
  }
  drawText(`Profile ID: ${person.id}`, textStartX, y, 8, false, [0.42, 0.48, 0.55]);
  y -= 12;
  drawText(
    `Faces: ${person.face_count}  |  Links: ${socialLinks.length}  |  Files: ${files.length}`,
    textStartX,
    y,
    8.5,
    true,
    [0.0, 0.45, 0.68]
  );
  y -= 14;

  if (primaryImg) {
    y = Math.min(y, headerTopY - 108);
  }

  if (person.tags.length > 0) {
    drawWrapped(`Tags: ${person.tags.join(", ")}`, 8.5, 92);
  }

  // --- ABOUT ---
  if (person.about?.trim()) {
    drawSectionHeading("About");
    drawWrapped(person.about.trim(), 9.5, 88);
  }

  // --- STRUCTURED FACTS ---
  if (facts.length > 0) {
    drawSectionHeading("Structured Profile Facts");
    for (const f of facts) {
      drawWrapped(`${f.key}: ${f.value}`, 9, 88);
    }
  }

  // --- BIOGRAPHY ---
  if (prose.trim()) {
    drawSectionHeading("Biography & Past History");
    drawWrapped(prose.trim(), 9.2, 88);
  }

  // --- SOCIAL LINKS ---
  if (socialLinks.length > 0) {
    drawSectionHeading("Social Media & Web Links");
    for (const s of socialLinks) {
      const label = s.handle ? `${s.platform} (${s.handle}): ${s.url}` : `${s.platform}: ${s.url}`;
      drawWrapped(label, 8.8, 90);
    }
  }

  // --- RELATED FILES & LINKED PERSONS ---
  if (files.length > 0) {
    drawSectionHeading("Related Files");
    for (const f of files) {
      drawWrapped(`- ${f.original_filename}${f.description ? ` (${f.description})` : ""}`, 8.8, 90);
    }
  }

  if (links.length > 0) {
    drawSectionHeading("Linked Persons");
    for (const l of links) {
      drawWrapped(`- ${l.name || "Unnamed"} [${l.relation}] (${l.face_count} appearances)`, 8.8, 90);
    }
  }

  // --- FACE APPEARANCES GALLERY ---
  if (faceImgs.length > 0) {
    drawSectionHeading(`Face Appearances (${faces.length} total, showing ${faceImgs.length})`);
    const cols = 3;
    const cellW = Math.floor((CONTENT_W - 24) / cols);
    const imgSize = 84;

    for (let i = 0; i < faceImgs.length; i += cols) {
      ensureSpace(imgSize + 24);
      const rowTop = y;
      for (let c = 0; c < cols && i + c < faceImgs.length; c++) {
        const item = faceImgs[i + c];
        const x = MARGIN + c * (cellW + 12);
        placeImage(item.img, x, rowTop, imgSize, imgSize);
        drawText(item.label, x, rowTop - imgSize - 11, 8, false, [0.35, 0.4, 0.48]);
      }
      y -= imgSize + 24;
    }
  }

  // --- ASSEMBLE PDF 1.4 BINARY ---
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let byteLen = 0;

  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    byteLen += b.length;
  };
  const pushStr = (s: string) => pushBytes(encoder.encode(s));

  pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");

  const nextObjId = () => offsets.length;
  const startObj = (id: number) => {
    offsets[id] = byteLen;
    pushStr(`${id} 0 obj\n`);
  };
  const endObj = () => pushStr("\nendobj\n");

  const catalogId = nextObjId();
  offsets.push(0);
  const pagesId = nextObjId();
  offsets.push(0);
  const font1Id = nextObjId();
  offsets.push(0);
  const font2Id = nextObjId();
  offsets.push(0);

  startObj(catalogId);
  pushStr(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  endObj();

  startObj(font1Id);
  pushStr("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  endObj();

  startObj(font2Id);
  pushStr("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  endObj();

  const pageObjIds: number[] = [];

  for (const p of pages) {
    const imgObjIds: Array<{ name: string; id: number }> = [];
    for (const im of p.images) {
      const imId = nextObjId();
      offsets.push(0);
      startObj(imId);
      pushStr(
        `<< /Type /XObject /Subtype /Image /Width ${im.jpeg.width} /Height ${im.jpeg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.jpeg.bytes.length} >>\nstream\n`
      );
      pushBytes(im.jpeg.bytes);
      pushStr("\nendstream");
      endObj();
      imgObjIds.push({ name: im.name, id: imId });
    }

    const contentStr = p.cmds.join("\n");
    const contentBytes = encoder.encode(contentStr);
    const contentId = nextObjId();
    offsets.push(0);
    startObj(contentId);
    pushStr(`<< /Length ${contentBytes.length} >>\nstream\n`);
    pushBytes(contentBytes);
    pushStr("\nendstream");
    endObj();

    const pageId = nextObjId();
    offsets.push(0);
    pageObjIds.push(pageId);

    const xobjDict =
      imgObjIds.length > 0
        ? `/XObject << ${imgObjIds.map((x) => `${x.name} ${x.id} 0 R`).join(" ")} >>`
        : "";

    startObj(pageId);
    pushStr(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${font1Id} 0 R /F2 ${font2Id} 0 R >> ${xobjDict} >> /Contents ${contentId} 0 R >>`
    );
    endObj();
  }

  startObj(pagesId);
  pushStr(
    `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>`
  );
  endObj();

  const xrefOffset = byteLen;
  pushStr(`xref\n0 ${offsets.length}\n`);
  pushStr("0000000000 65535 f \n");
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${offsets.length} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  const blob = new Blob(chunks as unknown as BlobPart[], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `dossier-${(person.name || person.id).replace(/[^a-zA-Z0-9_-]+/g, "_")}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}

