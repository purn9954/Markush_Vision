from __future__ import annotations

import hashlib
import io
import math
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional


def compute_avatar_phash(image_bytes: bytes) -> str:
    """Compute a 64-bit perceptual hash (dHash) if Pillow is available, else SHA-256 prefix."""
    try:
        from PIL import Image  # type: ignore

        img = Image.open(io.BytesIO(image_bytes)).convert("L").resize((9, 8))
        pixels = list(img.getdata())
        bits = []
        for row in range(8):
            for col in range(8):
                left = pixels[row * 9 + col]
                right = pixels[row * 9 + col + 1]
                bits.append("1" if left > right else "0")
        return f"{int(''.join(bits), 2):016x}"
    except Exception:
        return hashlib.sha256(image_bytes).hexdigest()[:16]


def phash_distance(h1: str, h2: str) -> int:
    try:
        return bin(int(h1, 16) ^ int(h2, 16)).count("1")
    except Exception:
        return 64


def cosine_similarity(v1: List[float], v2: List[float]) -> float:
    if not v1 or not v2 or len(v1) != len(v2):
        return 0.0
    dot = sum(a * b for a, b in zip(v1, v2))
    n1 = math.sqrt(sum(a * a for a in v1))
    n2 = math.sqrt(sum(b * b for b in v2))
    if n1 == 0.0 or n2 == 0.0:
        return 0.0
    return dot / (n1 * n2)


def compute_face_embedding(image_bytes: bytes) -> Optional[List[float]]:
    """Compute ArcFace embedding via insightface if available; returns None otherwise."""
    try:
        import numpy as np  # type: ignore
        import cv2  # type: ignore
        from insightface.app import FaceAnalysis  # type: ignore

        arr = np.frombuffer(image_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            return None
        app = FaceAnalysis(name="buffalo_l", providers=["CPUExecutionProvider"])
        app.prepare(ctx_id=-1, det_size=(320, 320))
        faces = app.get(img)
        if not faces:
            return None
        return faces[0].embedding.tolist()
    except Exception:
        return None


class ReverseImageAdapter:
    def __init__(self, engine: str, timeout: int = 10) -> None:
        self.engine = engine
        self.timeout = timeout

    def search(
        self,
        image_path: str,
        known_hashes: Optional[List[Dict[str, Any]]] = None,
        max_distance: int = 8,
    ) -> List[Dict[str, Any]]:
        """Run local perceptual hash (dHash) matching when engine == 'local_phash'.

        Remote reverse-image engines (yandex, google_lens, search4faces, tineye)
        are not wired to external scraping APIs and return an empty list.
        """
        if self.engine != "local_phash" or not known_hashes:
            return []
        from pathlib import Path

        path = Path(image_path)
        if not path.is_file():
            return []
        target_hash = compute_avatar_phash(path.read_bytes())
        hits: List[Dict[str, Any]] = []
        for entry in known_hashes:
            cand_hash = entry.get("phash") or entry.get("avatar_hash")
            if not cand_hash:
                continue
            dist = phash_distance(target_hash, str(cand_hash))
            if dist <= max_distance:
                hits.append(
                    {
                        "engine": "local_phash",
                        "source_url": entry.get("source_url", ""),
                        "matched_image_url": entry.get("matched_image_url", ""),
                        "page_url": entry.get("page_url", ""),
                        "title": entry.get("title", "Local pHash Match"),
                        "distance": dist,
                    }
                )
        hits.sort(key=lambda h: h["distance"])
        return hits


def run_reverse_image_search(
    image_path: str,
    engines: Optional[List[str]] = None,
    known_hashes: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    target_engines = engines or ["local_phash"]
    adapters = [ReverseImageAdapter(e) for e in target_engines]
    results: List[Dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=min(4, max(1, len(adapters)))) as pool:
        for batch in pool.map(
            lambda a: a.search(image_path, known_hashes=known_hashes), adapters
        ):
            results.extend(batch)
    return results

