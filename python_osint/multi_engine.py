"""Multi-engine OSINT pipeline (Maigret, Sherlock, Blackbird) with multi-layer scoring."""

from __future__ import annotations

import asyncio
import contextlib
import importlib.util
import io
import json
import logging
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List

from python_osint.models import make_normalized_record


def _is_module_available(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


async def _run_maigret_async(username: str, top_sites: int = 300) -> List[Dict[str, Any]]:
    if not _is_module_available("maigret"):
        return []
    try:
        import maigret  # type: ignore
        from maigret.sites import MaigretDatabase  # type: ignore

        db_path = Path(maigret.__file__).resolve().parent / "resources" / "data.json"
        if not db_path.is_file():
            return []
        db = MaigretDatabase().load_from_path(str(db_path))
        sites = db.ranked_sites_dict(top=top_sites)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            results = await maigret.search(
                username=username,
                site_dict=sites,
                logger=logging.getLogger("maigret"),
                timeout=15,
                is_parsing_enabled=True,
                no_progressbar=True,
            )
        records: List[Dict[str, Any]] = []
        for site_name, res in results.items():
            status = res.get("status")
            if status and status.is_found():
                ids_data = res.get("ids_data") or {}
                records.append(
                    make_normalized_record(
                        investigation_id="live-search",
                        platform=site_name.lower(),
                        source_type="profile",
                        source_url=res.get("url_user") or "",
                        username=username,
                        display_name=ids_data.get("fullname") or ids_data.get("name"),
                        title=f"{site_name}: {username}",
                        description=ids_data.get("bio") or ids_data.get("description"),
                        collection_method="maigret",
                        authorization_status="permitted",
                        metadata={"engine": "maigret", "rank": res.get("rank"), "ids_data": ids_data},
                    )
                )
        return records
    except Exception:
        return []


def run_maigret(username: str, top_sites: int = 300) -> List[Dict[str, Any]]:
    """Run Maigret async search if installed, safe from both sync and async contexts."""
    try:
        try:
            asyncio.get_running_loop()
            in_running_loop = True
        except RuntimeError:
            in_running_loop = False

        if not in_running_loop:
            return asyncio.run(_run_maigret_async(username, top_sites=top_sites))

        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=1) as ex:
            return ex.submit(asyncio.run, _run_maigret_async(username, top_sites=top_sites)).result(timeout=20)
    except Exception:
        return []


def run_sherlock(username: str, timeout: int = 15) -> List[Dict[str, Any]]:
    """Run Sherlock CLI if installed and return normalized records."""
    sherlock_bin = shutil.which("sherlock")
    if not sherlock_bin and not _is_module_available("sherlock_project"):
        return []
    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            out_file = Path(tmpdir) / f"{username}.json"
            cmd = (
                [sherlock_bin, username, "--json", str(out_file), "--timeout", "10"]
                if sherlock_bin
                else [sys.executable, "-m", "sherlock_project", username, "--json", str(out_file), "--timeout", "10"]
            )
            subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
            if not out_file.is_file():
                return []
            data = json.loads(out_file.read_text(encoding="utf-8") or "{}")
            records: List[Dict[str, Any]] = []
            for site_name, info in data.items():
                if isinstance(info, dict) and info.get("url_user"):
                    records.append(
                        make_normalized_record(
                            investigation_id="live-search",
                            platform=site_name.lower(),
                            source_type="profile",
                            source_url=info["url_user"],
                            username=username,
                            title=f"{site_name}: {username}",
                            collection_method="sherlock",
                            authorization_status="permitted",
                            metadata={"engine": "sherlock", "http_status": info.get("http_status")},
                        )
                    )
            return records
    except Exception:
        return []


def run_blackbird(username: str, timeout: int = 15) -> List[Dict[str, Any]]:
    """Run Blackbird CLI if installed and return normalized records."""
    blackbird_bin = shutil.which("blackbird")
    if not blackbird_bin:
        return []
    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            proc = subprocess.run(
                [blackbird_bin, "-u", username, "--json"],
                cwd=tmpdir,
                capture_output=True,
                text=True,
                timeout=timeout,
                check=False,
            )
            if proc.returncode != 0:
                return []
            json_files = list(Path(tmpdir).glob("*.json"))
            if not json_files:
                return []
            data = json.loads(json_files[0].read_text(encoding="utf-8") or "[]")
            records: List[Dict[str, Any]] = []
            for item in data if isinstance(data, list) else []:
                url = item.get("url") or item.get("uri_check")
                site_name = item.get("name") or item.get("platform") or "unknown"
                if url:
                    records.append(
                        make_normalized_record(
                            investigation_id="live-search",
                            platform=str(site_name).lower(),
                            source_type="profile",
                            source_url=url,
                            username=username,
                            title=f"{site_name}: {username}",
                            collection_method="blackbird",
                            authorization_status="permitted",
                            metadata={"engine": "blackbird", "raw": item},
                        )
                    )
            return records
    except Exception:
        return []


def score_and_rank_results(records: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Multi-layer consensus & metadata richness scoring, deduplicated by URL."""
    by_url: Dict[str, Dict[str, Any]] = {}
    engines_by_url: Dict[str, set] = {}

    for rec in records:
        url = (rec.get("source_url") or "").strip().rstrip("/")
        if not url:
            continue
        engine = rec.get("collection_method") or "connector"
        engines_by_url.setdefault(url, set()).add(engine)

        if url not in by_url:
            by_url[url] = rec
        else:
            # Prefer record with richer metadata
            existing = by_url[url]
            if not existing.get("display_name") and rec.get("display_name"):
                existing["display_name"] = rec["display_name"]
            if not existing.get("description") and rec.get("description"):
                existing["description"] = rec["description"]

    ranked: List[Dict[str, Any]] = []
    for url, rec in by_url.items():
        engines = sorted(engines_by_url[url])
        score = len(engines) * 2
        if rec.get("display_name"):
            score += 2
        if rec.get("description"):
            score += 2
        if rec.get("metadata"):
            score += 1
        meta = dict(rec.get("metadata") or {})
        meta["engines_confirmed"] = engines
        meta["confidence_score"] = score
        rec["metadata"] = meta
        ranked.append(rec)

    ranked.sort(key=lambda r: r["metadata"]["confidence_score"], reverse=True)
    return ranked

