#!/usr/bin/env python3
"""Enrich text-only investigation persons (face_count = 0) with verified Wikipedia lead photos."""

from __future__ import annotations

import argparse
import http.cookiejar
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple


def norm_tokens(s: str) -> set[str]:
    cleaned = re.sub(r"[^\w\s]", " ", (s or "").lower())
    return {t for t in cleaned.split() if len(t) >= 2}


def pick_person_wiki_url(name: str, social_links_json: str) -> Optional[str]:
    try:
        links = json.loads(social_links_json or "[]")
    except Exception:
        return None
    if not isinstance(links, list):
        return None

    name_toks = norm_tokens(name)
    for item in links:
        if not isinstance(item, dict):
            continue
        url = (item.get("url") or "").strip()
        if "wikipedia.org/wiki/" not in url.lower():
            continue
        slug = urllib.parse.unquote(url.split("/wiki/", 1)[1]).replace("_", " ")
        slug_toks = norm_tokens(slug)
        if name_toks and (name_toks & slug_toks):
            return url
    return None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--api", default="http://127.0.0.1:8080")
    parser.add_argument("--user-id", default="user_1")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    db_url = os.environ.get("DATABASE_URL")
    pw = os.environ.get("ADMIN_INITIAL_PASSWORD") or os.environ.get("FACE_ADMIN_PASSWORD")
    if not db_url:
        print("Missing DATABASE_URL", file=sys.stderr)
        return 1

    sql = (
        "SELECT DISTINCT p.id::text, COALESCE(p.name, ''), p.social_links "
        "FROM persons p "
        "JOIN investigation_persons ip ON ip.person_id = p.id "
        "JOIN investigations i ON i.id = ip.investigation_id "
        "WHERE i.title IN ('ANTI - INDIA', 'ANTI - HINDU', 'CJP') "
        "AND p.face_count = 0 "
        "AND p.social_links ILIKE '%wikipedia.org%' "
        "ORDER BY p.id::text;"
    )
    out = subprocess.check_output(
        ["psql", db_url, "-t", "-A", "-F", "\t", "-c", sql],
        text=True,
    )
    targets: List[Tuple[str, str, str]] = []
    for line in out.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t", 2)
        if len(parts) != 3:
            continue
        pid, name, links = parts
        wiki_url = pick_person_wiki_url(name, links)
        if wiki_url:
            targets.append((pid, name, wiki_url))

    print(f"Matched {len(targets)} text-only persons with person-specific Wikipedia URLs.")
    if args.dry_run:
        for pid, name, url in targets[:15]:
            print(f"  {name} -> {url}")
        return 0

    if not pw:
        print("Missing ADMIN_INITIAL_PASSWORD", file=sys.stderr)
        return 1

    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    login_req = urllib.request.Request(
        f"{args.api.rstrip('/')}/api/v1/auth/login-password",
        data=json.dumps({"password": pw}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    opener.open(login_req, timeout=15).read()

    stats = {"processed": 0, "faces_added": 0, "no_face": 0, "errors": 0}
    for idx, (pid, name, url) in enumerate(targets, 1):
        stats["processed"] += 1
        req = urllib.request.Request(
            f"{args.api.rstrip('/')}/api/v1/persons/{pid}/import-wikipedia",
            data=json.dumps({"url": url, "force": False}).encode(),
            headers={"Content-Type": "application/json", "X-User-Id": args.user_id},
            method="POST",
        )
        try:
            res = json.loads(opener.open(req, timeout=60).read().decode())
            added = int(res.get("faces_added", 0))
            if added > 0:
                stats["faces_added"] += added
                print(f"[{idx}/{len(targets)}] +{added} face(s) for {name}", flush=True)
            else:
                stats["no_face"] += 1
        except Exception as exc:
            stats["errors"] += 1
            print(f"[{idx}/{len(targets)}] ERROR {name}: {exc}", file=sys.stderr, flush=True)

    print("ENRICHMENT COMPLETE:", json.dumps(stats, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

