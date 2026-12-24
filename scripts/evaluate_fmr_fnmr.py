#!/usr/bin/env python3
"""Evaluate FMR (False Match Rate) and FNMR (False Non-Match Rate) on face pairs.

Input JSON format:
{
  "pairs": [
    {"img_a": "/path/to/a1.jpg", "img_b": "/path/to/a2.jpg", "same_person": true},
    {"img_a": "/path/to/a1.jpg", "img_b": "/path/to/b1.jpg", "same_person": false}
  ]
}
"""

from __future__ import annotations

import argparse
import http.cookiejar
import json
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List, Tuple

_thread_local = threading.local()


def login_once(api_base: str, password: str | None) -> str | None:
    """Authenticate once on the main thread and return the raw Cookie header value."""
    if not password:
        return None
    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    req = urllib.request.Request(
        f"{api_base.rstrip('/')}/api/v1/auth/login-password",
        data=json.dumps({"password": password}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with opener.open(req, timeout=15) as resp:
        resp.read()
    cookies = [f"{c.name}={c.value}" for c in cj]
    if not cookies:
        raise RuntimeError("Login succeeded but no session cookie was returned")
    return "; ".join(cookies)


def _get_thread_opener() -> urllib.request.OpenerDirector:
    opener = getattr(_thread_local, "opener", None)
    if opener is None:
        opener = urllib.request.build_opener()
        _thread_local.opener = opener
    return opener


def compare_via_api(
    api_base: str,
    user_id: str,
    cookie_header: str | None,
    img_a: str,
    img_b: str,
    max_retries: int = 2,
) -> Tuple[float | None, int]:
    boundary = "----FaceEvalBoundary7MA4YWxkTrZu0gW"
    body = bytearray()
    for field, path_str in [("file_a", img_a), ("file_b", img_b)]:
        p = Path(path_str)
        body.extend(f"--{boundary}\r\n".encode())
        body.extend(
            f'Content-Disposition: form-data; name="{field}"; filename="{p.name}"\r\n'.encode()
        )
        body.extend(b"Content-Type: image/jpeg\r\n\r\n")
        body.extend(p.read_bytes())
        body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())
    payload_bytes = bytes(body)

    retries = 0
    for attempt in range(max_retries + 1):
        opener = _get_thread_opener()
        req_headers = {
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "X-User-Id": user_id,
        }
        if cookie_header:
            req_headers["Cookie"] = cookie_header
        req = urllib.request.Request(
            f"{api_base.rstrip('/')}/api/v1/search/compare",
            data=payload_bytes,
            headers=req_headers,
            method="POST",
        )
        try:
            with opener.open(req, timeout=30) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                pairs = data.get("pairs") or []
                if pairs:
                    # Always read raw `similarity`, never `is_match` (which uses the server's fixed threshold).
                    return pairs[0].get("similarity"), retries
                return data.get("similarity"), retries
        except urllib.error.HTTPError as exc:
            if exc.code == 400:
                return None, retries
            if attempt < max_retries and exc.code >= 500:
                retries += 1
                time.sleep(0.5 * (attempt + 1))
                continue
            raise
        except Exception:
            if attempt < max_retries:
                retries += 1
                time.sleep(0.5 * (attempt + 1))
                continue
            return None, retries
    return None, retries


def compute_metrics(
    scores: List[Dict[str, Any]], thresholds: List[float]
) -> List[Dict[str, float]]:
    genuine = [s["score"] for s in scores if s["same_person"]]
    impostor = [s["score"] for s in scores if not s["same_person"]]
    rows: List[Dict[str, float]] = []
    for t in thresholds:
        fmr = sum(1 for x in impostor if x >= t) / len(impostor) if impostor else 0.0
        fnmr = sum(1 for x in genuine if x < t) / len(genuine) if genuine else 0.0
        rows.append({"threshold": t, "fmr": round(fmr, 4), "fnmr": round(fnmr, 4)})
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark FMR / FNMR via /api/v1/search/compare")
    parser.add_argument("pairs_json", help="Path to JSON file with labeled face pairs")
    parser.add_argument("--api", default="http://127.0.0.1:8080", help="Backend base URL")
    parser.add_argument("--user-id", default="user_1", help="X-User-Id header")
    parser.add_argument("--password", default=None, help="Admin password for /api/v1/auth/login-password")
    parser.add_argument("--workers", type=int, default=8, help="Concurrent ThreadPoolExecutor workers")
    parser.add_argument(
        "--thresholds",
        default="0.35,0.40,0.45,0.50,0.55,0.60,0.65",
        help="Comma-separated cosine thresholds",
    )
    args = parser.parse_args()

    cookie_header = login_once(args.api, args.password)
    payload = json.loads(Path(args.pairs_json).read_text(encoding="utf-8"))
    pairs = payload.get("pairs", [])
    total = len(pairs)
    ordered_scores: List[Dict[str, Any] | None] = [None] * total
    total_retries = 0
    skipped = 0
    done_count = 0

    def _eval_idx(idx: int, item: Dict[str, Any]) -> Tuple[int, float | None, int, bool]:
        sim, retries = compare_via_api(
            args.api, args.user_id, cookie_header, item["img_a"], item["img_b"]
        )
        return idx, sim, retries, bool(item["same_person"])

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = [pool.submit(_eval_idx, i, item) for i, item in enumerate(pairs)]
        for fut in as_completed(futures):
            idx, sim, retries, same_person = fut.result()
            done_count += 1
            total_retries += retries
            if sim is not None:
                ordered_scores[idx] = {"same_person": same_person, "score": float(sim)}
            else:
                skipped += 1
            if done_count % 100 == 0 or done_count == total:
                print(
                    f"[progress] processed {done_count}/{total}, retries={total_retries}, skipped={skipped}",
                    file=sys.stderr,
                    flush=True,
                )

    scored = [s for s in ordered_scores if s is not None]
    thresholds = [float(t.strip()) for t in args.thresholds.split(",") if t.strip()]
    genuine = [s["score"] for s in scored if s["same_person"]]
    impostor = [s["score"] for s in scored if not s["same_person"]]
    g_mean = round(sum(genuine) / len(genuine), 4) if genuine else None
    i_mean = round(sum(impostor) / len(impostor), 4) if impostor else None
    gap = round(g_mean - i_mean, 4) if (g_mean is not None and i_mean is not None) else None
    all_scores = genuine + impostor
    in_cosine_range = all(-1.001 <= x <= 1.001 for x in all_scores) if all_scores else False
    summary = {
        "user_id": args.user_id,
        "workers": args.workers,
        "retries": total_retries,
        "skipped_pairs": skipped,
        "genuine_pairs": len(genuine),
        "impostor_pairs": len(impostor),
        "genuine_mean": g_mean,
        "impostor_mean": i_mean,
        "mean_gap": gap,
        "scores_in_cosine_range": in_cosine_range,
        "smoke_check_passed": bool(
            in_cosine_range
            and g_mean is not None
            and i_mean is not None
            and g_mean >= 0.35
            and i_mean <= 0.20
            and gap is not None
            and gap >= 0.15
        ),
        "sufficient_for_estimate_1e4": len(impostor) >= 10000,
        "sufficient_for_bound_1e4": len(impostor) >= 30000,
    }
    print(json.dumps({"evaluated_pairs": len(scored), "summary": summary, "metrics": compute_metrics(scored, thresholds)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
