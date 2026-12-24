"""Unified OSINT Toolkit integrating all 18+ tools with target-type detection and status checks."""

from __future__ import annotations

import importlib.util
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, List

from python_osint.exif_extractor import extract_exif_metadata
from python_osint.models import make_normalized_record
from python_osint.multi_engine import run_blackbird, run_maigret, run_sherlock
from python_osint.permutator import generate_from_query, generate_permutations

ALL_TOOLS = [
    "permutator",
    "sherlock",
    "maigret",
    "blackbird",
    "holehe",
    "phoneinfoga",
    "socialscan",
    "socid_extractor",
    "theHarvester",
    "subfinder",
    "amass",
    "sublist3r",
    "certstream",
    "trufflehog",
    "gitleaks",
    "waybackurls",
    "waybackpy",
    "exiftool",
    "recon-ng",
]

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_PHONE_RE = re.compile(r"^\+?[0-9][0-9\s\-().]{6,18}[0-9]$")
_DOMAIN_RE = re.compile(r"^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$")


def detect_target_type(query: str) -> str:
    """Classify a query into email, phone, url, domain, or person."""
    q = query.strip()
    if q.startswith("http://") or q.startswith("https://"):
        return "url"
    if _EMAIL_RE.match(q):
        return "email"
    if _PHONE_RE.match(q):
        return "phone"
    if _DOMAIN_RE.match(q) and " " not in q:
        return "domain"
    return "person"


def _has_bin_or_mod(bin_name: str, mod_name: str | None = None) -> bool:
    if shutil.which(bin_name):
        return True
    if mod_name and importlib.util.find_spec(mod_name) is not None:
        return True
    return False


from functools import lru_cache


@lru_cache(maxsize=1)
def _cached_toolkit_status() -> Dict[str, bool]:
    """Return cached availability status for every tool in the OSINT toolkit."""
    return {
        "permutator": True,
        "sherlock": _has_bin_or_mod("sherlock", "sherlock_project"),
        "maigret": _has_bin_or_mod("maigret", "maigret"),
        "blackbird": _has_bin_or_mod("blackbird"),
        "holehe": _has_bin_or_mod("holehe", "holehe"),
        "phoneinfoga": _has_bin_or_mod("phoneinfoga"),
        "socialscan": _has_bin_or_mod("socialscan", "socialscan"),
        "socid_extractor": _has_bin_or_mod("socid_extractor", "socid_extractor"),
        "theHarvester": _has_bin_or_mod("theHarvester", "theHarvester"),
        "subfinder": _has_bin_or_mod("subfinder"),
        "amass": _has_bin_or_mod("amass"),
        "sublist3r": _has_bin_or_mod("sublist3r", "sublist3r"),
        "certstream": _has_bin_or_mod("certstream", "certstream"),
        "trufflehog": _has_bin_or_mod("trufflehog"),
        "gitleaks": _has_bin_or_mod("gitleaks"),
        "waybackurls": _has_bin_or_mod("waybackurls"),
        "waybackpy": _has_bin_or_mod("waybackpy", "waybackpy"),
        "exiftool": _has_bin_or_mod("exiftool"),
        "recon-ng": _has_bin_or_mod("recon-ng"),
    }


def check_toolkit_status() -> Dict[str, bool]:
    """Return availability status for every tool in the OSINT toolkit."""
    return dict(_cached_toolkit_status())


def _rec(
    platform: str,
    url: str,
    method: str,
    title: str,
    description: str | None = None,
    username: str | None = None,
    metadata: Dict[str, Any] | None = None,
) -> Dict[str, Any]:
    return make_normalized_record(
        investigation_id="live-search",
        platform=platform,
        source_type="toolkit_scan",
        source_url=url,
        username=username,
        title=title,
        description=description,
        collection_method=method,
        authorization_status="permitted",
        metadata=metadata or {"engine": method},
    )


def run_holehe(email: str, timeout: int = 25) -> List[Dict[str, Any]]:
    email = email.strip()
    if not _EMAIL_RE.match(email):
        return []
    bin_path = shutil.which("holehe")
    if not bin_path and importlib.util.find_spec("holehe") is None:
        return []
    cmd = [bin_path, "--only-used", "--no-color", email] if bin_path else ["python3", "-m", "holehe", "--only-used", "--no-color", email]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
        records: List[Dict[str, Any]] = []
        for line in proc.stdout.splitlines():
            line = line.strip()
            if line.startswith("[+]"):
                site = line.replace("[+]", "").strip()
                records.append(_rec(site.lower(), f"https://{site}", "holehe", f"Email registered on {site}", email, username=email))
        return records
    except Exception:
        return []


def run_phoneinfoga(phone: str, timeout: int = 20) -> List[Dict[str, Any]]:
    normalized = re.sub(r"[^\d+]", "", phone)
    bin_path = shutil.which("phoneinfoga")
    if not bin_path:
        return []
    try:
        proc = subprocess.run([bin_path, "scan", "-n", normalized], capture_output=True, text=True, timeout=timeout, check=False)
        if proc.returncode == 0 and proc.stdout.strip():
            return [_rec("phoneinfoga", f"tel:{normalized}", "phoneinfoga", f"Phone Scan: {normalized}", proc.stdout.strip()[:500], username=normalized)]
        return []
    except Exception:
        return []


def run_socialscan(target: str, timeout: int = 20) -> List[Dict[str, Any]]:
    bin_path = shutil.which("socialscan")
    if not bin_path and importlib.util.find_spec("socialscan") is None:
        return []
    cmd = [bin_path, target, "--json"] if bin_path else ["python3", "-m", "socialscan", target, "--json"]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
        data = json.loads(proc.stdout or "{}")
        records: List[Dict[str, Any]] = []
        for platform, info in data.items() if isinstance(data, dict) else []:
            if isinstance(info, dict) and info.get("available") is False:
                records.append(_rec(platform.lower(), info.get("url") or f"https://{platform}.com/{target}", "socialscan", f"{platform}: {target}", "Account exists", username=target))
        return records
    except Exception:
        return []


def run_socid_extractor(url: str, timeout: int = 15) -> List[Dict[str, Any]]:
    if importlib.util.find_spec("socid_extractor") is None and not shutil.which("socid_extractor"):
        return []
    bin_path = shutil.which("socid_extractor")
    if not bin_path:
        return []
    try:
        proc = subprocess.run([bin_path, "--url", url], capture_output=True, text=True, timeout=timeout, check=False)
        if proc.stdout.strip():
            return [_rec("socid_extractor", url, "socid_extractor", f"Extracted IDs: {url}", proc.stdout.strip()[:500])]
        return []
    except Exception:
        return []


def run_theharvester(domain: str, timeout: int = 30) -> List[Dict[str, Any]]:
    bin_path = shutil.which("theHarvester")
    if not bin_path:
        return []
    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            out_prefix = str(Path(tmpdir) / "harvester")
            subprocess.run([bin_path, "-d", domain, "-b", "crtsh,duckduckgo", "-f", out_prefix], capture_output=True, text=True, timeout=timeout, check=False)
            json_file = Path(f"{out_prefix}.json")
            if not json_file.is_file():
                return []
            data = json.loads(json_file.read_text(encoding="utf-8") or "{}")
            records: List[Dict[str, Any]] = []
            for host in data.get("hosts", [])[:20]:
                records.append(_rec("theharvester", f"https://{host}", "theHarvester", f"Subdomain: {host}"))
            for email in data.get("emails", [])[:20]:
                records.append(_rec("theharvester", f"mailto:{email}", "theHarvester", f"Email: {email}", username=email))
            return records
    except Exception:
        return []


def run_subfinder(domain: str, timeout: int = 25) -> List[Dict[str, Any]]:
    bin_path = shutil.which("subfinder")
    if not bin_path:
        return []
    try:
        proc = subprocess.run([bin_path, "-d", domain, "-silent"], capture_output=True, text=True, timeout=timeout, check=False)
        return [_rec("subfinder", f"https://{h.strip()}", "subfinder", f"Subdomain: {h.strip()}") for h in proc.stdout.splitlines() if h.strip()][:25]
    except Exception:
        return []


def run_amass(domain: str, timeout: int = 30) -> List[Dict[str, Any]]:
    bin_path = shutil.which("amass")
    if not bin_path:
        return []
    try:
        proc = subprocess.run([bin_path, "enum", "-d", domain, "-passive"], capture_output=True, text=True, timeout=timeout, check=False)
        return [_rec("amass", f"https://{h.strip()}", "amass", f"Asset: {h.strip()}") for h in proc.stdout.splitlines() if h.strip()][:25]
    except Exception:
        return []


def run_sublist3r(domain: str, timeout: int = 25) -> List[Dict[str, Any]]:
    bin_path = shutil.which("sublist3r")
    if not bin_path:
        return []
    try:
        proc = subprocess.run([bin_path, "-d", domain], capture_output=True, text=True, timeout=timeout, check=False)
        return [_rec("sublist3r", f"https://{h.strip()}", "sublist3r", f"Subdomain: {h.strip()}") for h in proc.stdout.splitlines() if "." in h and " " not in h.strip()][:25]
    except Exception:
        return []


def run_trufflehog(target: str, timeout: int = 30) -> List[Dict[str, Any]]:
    bin_path = shutil.which("trufflehog")
    if not bin_path:
        return []
    mode = "git" if target.startswith("http") else "filesystem"
    try:
        proc = subprocess.run([bin_path, mode, target, "--json"], capture_output=True, text=True, timeout=timeout, check=False)
        records: List[Dict[str, Any]] = []
        for line in proc.stdout.splitlines()[:20]:
            try:
                item = json.loads(line)
                records.append(_rec("trufflehog", target, "trufflehog", f"Secret: {item.get('DetectorName', 'finding')}", json.dumps(item)[:300]))
            except Exception:
                pass
        return records
    except Exception:
        return []


def run_gitleaks(source_path: str, timeout: int = 25) -> List[Dict[str, Any]]:
    bin_path = shutil.which("gitleaks")
    if not bin_path:
        return []
    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            report = str(Path(tmpdir) / "gitleaks.json")
            subprocess.run([bin_path, "detect", "--source", source_path, "--report-path", report, "--no-git"], capture_output=True, text=True, timeout=timeout, check=False)
            if not Path(report).is_file():
                return []
            data = json.loads(Path(report).read_text(encoding="utf-8") or "[]")
            return [_rec("gitleaks", source_path, "gitleaks", f"Leak: {d.get('RuleID', 'secret')}", d.get("Description")) for d in (data if isinstance(data, list) else [])[:20]]
    except Exception:
        return []


def run_waybackurls(domain: str, timeout: int = 20) -> List[Dict[str, Any]]:
    bin_path = shutil.which("waybackurls")
    if not bin_path:
        return []
    try:
        proc = subprocess.run([bin_path], input=f"{domain}\n", capture_output=True, text=True, timeout=timeout, check=False)
        return [_rec("waybackurls", u.strip(), "waybackurls", f"Archived URL: {u.strip()}") for u in proc.stdout.splitlines() if u.strip()][:25]
    except Exception:
        return []


def run_waybackpy(url: str, timeout: int = 20) -> List[Dict[str, Any]]:
    bin_path = shutil.which("waybackpy")
    if not bin_path:
        return []
    try:
        proc = subprocess.run([bin_path, "--url", url, "--oldest"], capture_output=True, text=True, timeout=timeout, check=False)
        if proc.stdout.strip():
            return [_rec("waybackpy", url, "waybackpy", f"Oldest Wayback Snapshot: {url}", proc.stdout.strip()[:400])]
        return []
    except Exception:
        return []


def run_exiftool(file_path: str) -> List[Dict[str, Any]]:
    meta = extract_exif_metadata(file_path)
    if not meta or meta.get("error"):
        return []
    return [_rec("exiftool", f"file://{file_path}", "exiftool", f"EXIF Metadata: {Path(file_path).name}", json.dumps(meta)[:500], metadata=meta)]


__all__ = [
    "ALL_TOOLS",
    "check_toolkit_status",
    "detect_target_type",
    "generate_from_query",
    "generate_permutations",
    "run_amass",
    "run_blackbird",
    "run_exiftool",
    "run_gitleaks",
    "run_holehe",
    "run_maigret",
    "run_phoneinfoga",
    "run_sherlock",
    "run_socialscan",
    "run_socid_extractor",
    "run_subfinder",
    "run_sublist3r",
    "run_theharvester",
    "run_trufflehog",
    "run_waybackpy",
    "run_waybackurls",
]

