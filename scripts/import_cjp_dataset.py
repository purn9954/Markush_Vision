#!/usr/bin/env python3
"""Import /home/purn/datasets/CJP into Markush_Vision with full metadata, AdaFace dedup, and 3 investigations."""

from __future__ import annotations

import argparse
import csv
import hashlib
import http.cookiejar
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

DATASET_ROOT = Path("/home/purn/datasets/CJP")
MASTER_CSV = (
    DATASET_ROOT / "india_all_in_one_persons_master.cleaned.csv"
    if (DATASET_ROOT / "india_all_in_one_persons_master.cleaned.csv").is_file()
    else DATASET_ROOT / "india_all_in_one_persons_master.csv"
)
CJP_CSV = (
    DATASET_ROOT / "cjp_99_persons_directory_updated.cleaned.csv"
    if (DATASET_ROOT / "cjp_99_persons_directory_updated.cleaned.csv").is_file()
    else DATASET_ROOT / "cjp_99_persons_directory_updated.csv"
)
LOG_FILE = Path("cjp_import.log")

ANTI_HINDU_RECORD_TYPES = {
    "Official Law-Enforcement / Wanted",
    "UAPA Designated / Banned Org",
    "Active Legal Case / FIR / Probe",
    "Public Debate / Controversy Only",
}

WATCHLIST_RECORD_TYPES = {
    "Official Law-Enforcement / Wanted",
    "UAPA Designated / Banned Org",
    "Active Legal Case / FIR / Probe",
}

REQUIRED_MASTER_COLS = {
    "Full_Name",
    "Local_Image_Path",
    "Record_Type",
    "Official_Legal_Or_Controversy_Status",
    "Location_Base",
    "Profession_Category",
    "What_They_Do",
    "Online_Account_Link",
    "Source_URLs",
    "Person_UID",
}

REQUIRED_CJP_COLS = {
    "Person_Name",
    "Local_Image_Path",
    "Official_Legal_Status",
    "Category",
    "State_City_Base",
    "What_They_Do",
    "Online_Account_Link",
    "Source_URLs",
    "Sr_No",
}


def log_msg(msg: str, is_err: bool = False) -> None:
    stream = sys.stderr if is_err else sys.stdout
    print(msg, file=stream, flush=True)
    with LOG_FILE.open("a", encoding="utf-8") as f:
        f.write(msg + "\n")


def normalize_name(name: str) -> str:
    s = (name or "").strip().lower()
    s = re.sub(r"[^\w\s]", " ", s, flags=re.UNICODE)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_urls(raw: str) -> List[Dict[str, Optional[str]]]:
    out: List[Dict[str, Optional[str]]] = []
    seen: Set[str] = set()
    for part in (raw or "").split("|"):
        u = part.strip()
        if not u or not (u.startswith("http://") or u.startswith("https://")) or u in seen:
            continue
        seen.add(u)
        low = u.lower()
        if "wikipedia.org" in low:
            platform = "wikipedia"
        elif "x.com" in low or "twitter.com" in low:
            platform = "x"
        elif "instagram.com" in low:
            platform = "instagram"
        elif "facebook.com" in low:
            platform = "facebook"
        elif "youtube.com" in low or "youtu.be" in low:
            platform = "youtube"
        elif "linkedin.com" in low:
            platform = "linkedin"
        else:
            platform = "web"
        out.append({"platform": platform, "url": u, "handle": None})
    return out


def format_csv_bio_lines(source_label: str, row: Dict[str, str], fieldnames: List[str]) -> List[str]:
    lines = [f"[{source_label}]"]
    for col in fieldnames:
        val = (row.get(col) or "").strip()
        if val and val.lower() not in {"none", "none reported", "not found - manual check needed"}:
            lines.append(f"{col}: {val}")
    return lines


def merge_bio(existing_bio: Optional[str], new_lines: List[str]) -> str:
    existing = (existing_bio or "").splitlines()
    seen = {line.strip() for line in existing if line.strip()}
    merged = list(existing)
    for line in new_lines:
        s = line.strip()
        if not s:
            continue
        if s.startswith("[") and s.endswith("]"):
            if s not in seen:
                if merged and merged[-1].strip():
                    merged.append("")
                merged.append(s)
                seen.add(s)
        elif s not in seen:
            merged.append(s)
            seen.add(s)
    return "\n".join(merged).strip()


class ApiClient:
    def __init__(self, base_url: str, user_id: str, password: Optional[str]):
        self.base_url = base_url.rstrip("/")
        self.user_id = user_id
        self.cj = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cj))
        if password:
            self.login(password)

    def login(self, password: str) -> None:
        self.request_json(
            "POST",
            "/api/v1/auth/login-password",
            {"password": password},
            include_user=False,
        )

    def request_json(
        self,
        method: str,
        path: str,
        body: Optional[Any] = None,
        include_user: bool = True,
        retries: int = 2,
    ) -> Any:
        headers: Dict[str, str] = {}
        if include_user:
            headers["X-User-Id"] = self.user_id
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"

        last_exc: Optional[Exception] = None
        for attempt in range(retries + 1):
            req = urllib.request.Request(
                f"{self.base_url}{path}", data=data, headers=headers, method=method
            )
            try:
                with self.opener.open(req, timeout=120) as resp:
                    raw = resp.read().decode("utf-8")
                    return json.loads(raw) if raw else {}
            except urllib.error.HTTPError as e:
                err_body = e.read().decode("utf-8", errors="replace")
                if e.code >= 500 and attempt < retries:
                    time.sleep(1.0 * (attempt + 1))
                    continue
                raise RuntimeError(f"{method} {path} -> HTTP {e.code}: {err_body}") from e
            except Exception as e:
                last_exc = e
                if attempt < retries:
                    time.sleep(1.0 * (attempt + 1))
                    continue
        raise RuntimeError(f"{method} {path} failed after {retries + 1} attempts: {last_exc}")

    def request_multipart(
        self,
        path: str,
        fields: List[Tuple[str, str]],
        files: List[Tuple[str, Path]],
        retries: int = 1,
    ) -> Any:
        boundary = "----CjpImportBoundary9x7k2m"
        body = bytearray()
        for k, v in fields:
            body.extend(f"--{boundary}\r\n".encode())
            body.extend(f'Content-Disposition: form-data; name="{k}"\r\n\r\n'.encode())
            body.extend(v.encode("utf-8"))
            body.extend(b"\r\n")
        for field_name, file_path in files:
            mime = "image/png" if file_path.suffix.lower() == ".png" else "image/jpeg"
            body.extend(f"--{boundary}\r\n".encode())
            body.extend(
                f'Content-Disposition: form-data; name="{field_name}"; filename="{file_path.name}"\r\n'.encode()
            )
            body.extend(f"Content-Type: {mime}\r\n\r\n".encode())
            body.extend(file_path.read_bytes())
            body.extend(b"\r\n")
        body.extend(f"--{boundary}--\r\n".encode())
        payload = bytes(body)

        last_exc: Optional[Exception] = None
        for attempt in range(retries + 1):
            req = urllib.request.Request(
                f"{self.base_url}{path}",
                data=payload,
                headers={
                    "X-User-Id": self.user_id,
                    "Content-Type": f"multipart/form-data; boundary={boundary}",
                },
                method="POST",
            )
            try:
                with self.opener.open(req, timeout=180) as resp:
                    raw = resp.read().decode("utf-8")
                    return json.loads(raw) if raw else {}
            except urllib.error.HTTPError as e:
                err_body = e.read().decode("utf-8", errors="replace")
                if e.code >= 500 and attempt < retries:
                    time.sleep(1.0 * (attempt + 1))
                    continue
                raise RuntimeError(f"POST {path} -> HTTP {e.code}: {err_body}") from e
            except Exception as e:
                last_exc = e
                if attempt < retries:
                    time.sleep(1.0 * (attempt + 1))
                    continue
        raise RuntimeError(f"POST {path} failed after {retries + 1} attempts: {last_exc}")


def extract_aliases(person: Dict[str, Any]) -> List[str]:
    cf = person.get("custom_fields") or {}
    raw = cf.get("aliases") if isinstance(cf, dict) else None
    aliases: List[str] = []
    if isinstance(raw, list):
        aliases.extend(str(x).strip() for x in raw if str(x).strip())
    elif isinstance(raw, str) and raw.strip():
        aliases.extend(x.strip() for x in raw.split("|") if x.strip())
    short = cf.get("Short_Name") if isinstance(cf, dict) else None
    if isinstance(short, str) and short.strip():
        aliases.append(short.strip())
    return aliases


def lookup_person_by_name(api: ApiClient, name: str, aliases: List[str]) -> Optional[Dict[str, Any]]:
    candidates = [name] + [a for a in aliases if len(a.strip()) >= 3]
    target_norms = {normalize_name(c) for c in [name, *aliases] if normalize_name(c)}
    for q in candidates:
        encoded = urllib.parse.quote(q.strip())
        res = api.request_json("GET", f"/api/v1/persons?q={encoded}&limit=25&offset=0")
        for p in res.get("persons", []):
            p_norm = normalize_name(p.get("name") or "")
            if p_norm in target_norms:
                return p
            for al in extract_aliases(p):
                if normalize_name(al) in target_norms:
                    return p
    return None


def ensure_investigation(
    api: ApiClient, existing: Dict[str, Dict[str, Any]], title: str, case_number: str, description: str
) -> str:
    key = title.strip().lower()
    if key in existing:
        return existing[key]["id"]
    res = api.request_json(
        "POST",
        "/api/v1/investigations",
        {"title": title, "case_number": case_number, "description": description},
    )
    inv = res.get("investigation") or res
    inv_id = inv.get("id")
    if not inv_id:
        raise RuntimeError(f"Create investigation returned no id: {res}")
    existing[key] = inv
    return inv_id


def preflight_check(api: ApiClient) -> None:
    r_persons = api.request_json("GET", "/api/v1/persons?limit=1&offset=0")
    assert "persons" in r_persons, f"Unexpected /persons response: {r_persons}"

    r_invs = api.request_json("GET", "/api/v1/investigations")
    assert "investigations" in r_invs, f"Unexpected /investigations response: {r_invs}"

    r_sys = api.request_json("GET", "/api/v1/system/info")
    r_rescan = api.request_json("GET", "/api/v1/admin/rescan-qdrant/status")
    stale = r_rescan.get("stale_count", 0)
    log_msg(
        f"Preflight OK: embedder={r_sys.get('embedder_model')} threshold={r_sys.get('match_threshold')} stale_count={stale}"
    )
    if stale and int(stale) > 0:
        raise RuntimeError(f"Refusing to run while stale_count={stale} > 0 (mixed-space risk)")


def main() -> int:
    parser = argparse.ArgumentParser(description="Import /home/purn/datasets/CJP into Markush_Vision")
    parser.add_argument("--api", default="http://127.0.0.1:8080")
    parser.add_argument("--user-id", default="user_1")
    parser.add_argument("--face-threshold", type=float, default=0.36)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    if not MASTER_CSV.is_file() or not CJP_CSV.is_file():
        log_msg("Dataset CSVs not found under /home/purn/datasets/CJP", is_err=True)
        return 1

    with MASTER_CSV.open(newline="", encoding="utf-8", errors="replace") as f:
        r = csv.DictReader(f)
        master_fields = list(r.fieldnames or [])
        master_rows = list(r)

    with CJP_CSV.open(newline="", encoding="utf-8", errors="replace") as f:
        r = csv.DictReader(f)
        cjp_fields = list(r.fieldnames or [])
        cjp_rows = list(r)

    missing_master = REQUIRED_MASTER_COLS - set(master_fields)
    missing_cjp = REQUIRED_CJP_COLS - set(cjp_fields)
    if missing_master:
        log_msg(f"[FATAL] Master CSV missing columns: {sorted(missing_master)}", is_err=True)
        return 1
    if missing_cjp:
        log_msg(f"[FATAL] CJP CSV missing columns: {sorted(missing_cjp)}", is_err=True)
        return 1

    log_msg(f"Loaded {len(master_rows)} master rows ({len(master_fields)} cols) and {len(cjp_rows)} CJP rows ({len(cjp_fields)} cols).")
    if args.dry_run:
        m_imgs = [r.get("Local_Image_Path", "").strip() for r in master_rows if (r.get("Local_Image_Path") or "").strip()]
        c_imgs = [r.get("Local_Image_Path", "").strip() for r in cjp_rows if (r.get("Local_Image_Path") or "").strip()]
        missing_m = [p for p in m_imgs if not (DATASET_ROOT / p).is_file()]
        missing_c = [p for p in c_imgs if not (DATASET_ROOT / p).is_file()]
        log_msg(f"Master with Local_Image_Path: {len(m_imgs)} / {len(master_rows)} (missing on disk: {len(missing_m)})")
        log_msg(f"CJP with Local_Image_Path: {len(c_imgs)} / {len(cjp_rows)} (missing on disk: {len(missing_c)})")
        return 0

    password = os.environ.get("FACE_ADMIN_PASSWORD") or os.environ.get("ADMIN_INITIAL_PASSWORD") or ""
    if not password:
        log_msg("[FATAL] Set FACE_ADMIN_PASSWORD or ADMIN_INITIAL_PASSWORD in environment.", is_err=True)
        return 1

    api = ApiClient(args.api, args.user_id, password)
    preflight_check(api)

    inv_res = api.request_json("GET", "/api/v1/investigations")
    existing_invs = {
        (inv.get("title") or "").strip().lower(): inv
        for inv in inv_res.get("investigations", [])
    }
    inv_anti_india = ensure_investigation(
        api,
        existing_invs,
        "ANTI - INDIA",
        "CASE-ANTI-INDIA-MASTER",
        "Parent / Master Case: all 930 profiles from india_all_in_one_persons_master.csv (all 46 columns).",
    )
    inv_cjp = ensure_investigation(
        api,
        existing_invs,
        "CJP",
        "CASE-CJP-99",
        "Sub-Investigation 1: 99 profiles from cjp_99_persons_directory_updated.csv (all 24 columns).",
    )
    inv_anti_hindu = ensure_investigation(
        api,
        existing_invs,
        "ANTI - HINDU",
        "CASE-ANTI-HINDU",
        "Sub-Investigation 2: Master rows matching Wanted / UAPA / Active Legal / Controversy.",
    )
    log_msg(f"Investigations ready: ANTI-INDIA={inv_anti_india}, CJP={inv_cjp}, ANTI-HINDU={inv_anti_hindu}")

    name_index: Dict[str, Dict[str, Any]] = {}
    uid_index: Dict[str, Dict[str, Any]] = {}
    seen_hashes_by_person: Dict[str, Set[str]] = {}
    stats = {"created": 0, "updated": 0, "face_matched": 0, "faces_added": 0, "linked": 0, "errors": 0}

    def find_or_upsert_person(
        *,
        source_label: str,
        name: str,
        row: Dict[str, str],
        fieldnames: List[str],
        local_img: Optional[Path],
        location: str,
        occupation: str,
        about: str,
        tags: List[str],
        social_links: List[Dict[str, Optional[str]]],
        is_watchlist: bool,
        watchlist_reason: Optional[str],
        extra_cf: Dict[str, Any],
        master_uid: Optional[str] = None,
    ) -> Optional[str]:
        norm = normalize_name(name)
        person = uid_index.get(master_uid) if master_uid else None
        if person is None and not master_uid:
            person = name_index.get(norm) if norm else None
        elif person is None and source_label == "INDIA_MASTER":
            # Avoid merging two distinct NIA/Interpol individuals who share a common name
            pass
        if person is None and norm:
            short = (row.get("Short_Name") or "").strip()
            candidates = lookup_person_by_name(api, name, [short] if short else [])
            if candidates:
                cand_cf = candidates.get("custom_fields") if isinstance(candidates.get("custom_fields"), dict) else {}
                cand_uid = cand_cf.get("Person_UID") or cand_cf.get("external_id")
                if not master_uid or not cand_uid or cand_uid == master_uid:
                    person = candidates
        matched_via_face = False

        if person is None and local_img is not None and local_img.is_file():
            try:
                search_res = api.request_multipart(
                    "/api/v1/search/face",
                    [("threshold", str(args.face_threshold))],
                    [("file", local_img)],
                )
                for f_item in search_res.get("faces", []):
                    matches = f_item.get("matches") or []
                    if matches and float(matches[0].get("similarity", 0.0)) >= args.face_threshold:
                        person = matches[0]["person"]
                        matched_via_face = True
                        stats["face_matched"] += 1
                        break
            except Exception as exc:
                log_msg(f"[warn] search failed for {name}: {exc}", is_err=True)

        bio_lines = format_csv_bio_lines(source_label, row, fieldnames)
        row_cf = {k: (v.strip() if isinstance(v, str) else v) for k, v in row.items() if (v or "").strip()}
        row_cf.update(extra_cf)

        if person is None:
            fields_list: List[Tuple[str, str]] = [("name", name)]
            if bio_lines:
                fields_list.append(("bio", "\n".join(bio_lines)))
            if location:
                fields_list.append(("location", location))
            if occupation:
                fields_list.append(("occupation", occupation))
            if tags:
                fields_list.append(("tags", ",".join(tags)))
            files_list = [("file", local_img)] if (local_img is not None and local_img.is_file()) else []
            created_res = api.request_multipart("/api/v1/persons", fields_list, files_list)
            person = created_res.get("person") or created_res
            pid = person.get("id")
            if not pid:
                raise RuntimeError(f"Create person returned no id: {created_res}")
            if files_list and local_img is not None:
                seen_hashes_by_person.setdefault(pid, set()).add(file_sha256(local_img))
                stats["faces_added"] += 1
            stats["created"] += 1

            cf_payload = dict(row_cf)
            api.request_json(
                "POST",
                f"/api/v1/persons/{pid}/update",
                {
                    "about": about or None,
                    "social_links": social_links,
                    "custom_fields": cf_payload,
                },
            )
            if is_watchlist:
                api.request_json(
                    "PATCH",
                    f"/api/v1/persons/{pid}/watchlist",
                    {"is_watchlist": True, "watchlist_reason": watchlist_reason},
                )
            person["custom_fields"] = cf_payload
            person["bio"] = "\n".join(bio_lines)
            person["about"] = about or None
            person["location"] = location or None
            person["occupation"] = occupation or None
            person["tags"] = tags
            person["is_watchlist"] = is_watchlist
            person["watchlist_reason"] = watchlist_reason
        else:
            pid = person.get("id")
            if not pid:
                raise RuntimeError(f"Matched person missing id: {person}")
            merged_bio = merge_bio(person.get("bio"), bio_lines)
            existing_tags = list(person.get("tags") or [])
            merged_tags = list(dict.fromkeys([*existing_tags, *tags]))

            existing_cf = person.get("custom_fields") if isinstance(person.get("custom_fields"), dict) else {}
            merged_cf = dict(existing_cf)
            merged_cf.update(row_cf)
            if matched_via_face and name:
                aliases = extract_aliases(person)
                if name not in aliases and normalize_name(name) != normalize_name(person.get("name") or ""):
                    aliases.append(name)
                merged_cf["aliases"] = list(dict.fromkeys(aliases))

            try:
                existing_links = json.loads(person.get("social_links") or "[]")
                if not isinstance(existing_links, list):
                    existing_links = []
            except Exception:
                existing_links = []
            seen_urls = {l.get("url") for l in existing_links if isinstance(l, dict)}
            merged_links = list(existing_links) + [l for l in social_links if l["url"] not in seen_urls]

            upd_payload = {
                "bio": merged_bio,
                "about": (person.get("about") or "").strip() or (about or None),
                "location": (person.get("location") or "").strip() or (location or None),
                "occupation": (person.get("occupation") or "").strip() or (occupation or None),
                "tags": merged_tags,
                "social_links": merged_links,
                "custom_fields": merged_cf,
            }
            api.request_json("POST", f"/api/v1/persons/{pid}/update", upd_payload)

            if is_watchlist and not person.get("is_watchlist"):
                api.request_json(
                    "PATCH",
                    f"/api/v1/persons/{pid}/watchlist",
                    {"is_watchlist": True, "watchlist_reason": watchlist_reason},
                )
                person["is_watchlist"] = True
                person["watchlist_reason"] = watchlist_reason

            person["bio"] = merged_bio
            person["tags"] = merged_tags
            person["custom_fields"] = merged_cf
            person["social_links"] = json.dumps(merged_links)
            if upd_payload["location"]:
                person["location"] = upd_payload["location"]
            if upd_payload["occupation"]:
                person["occupation"] = upd_payload["occupation"]
            if upd_payload["about"]:
                person["about"] = upd_payload["about"]
            stats["updated"] += 1

            if local_img is not None and local_img.is_file():
                img_hash = file_sha256(local_img)
                known_hashes = seen_hashes_by_person.setdefault(pid, set())
                has_face = (person.get("face_count") or 0) > 0
                should_upload = (not has_face) or (
                    source_label == "CJP_99" and img_hash not in known_hashes
                )
                if should_upload:
                    try:
                        api.request_multipart(
                            f"/api/v1/persons/{pid}/faces",
                            [],
                            [("files", local_img)],
                        )
                        known_hashes.add(img_hash)
                        person["face_count"] = (person.get("face_count") or 0) + 1
                        stats["faces_added"] += 1
                    except Exception as exc:
                        log_msg(f"[warn] attach face failed for {name}: {exc}", is_err=True)
                else:
                    known_hashes.add(img_hash)

        if master_uid:
            uid_index[master_uid] = person
        if norm:
            name_index.setdefault(norm, person)
        for al in extract_aliases(person):
            na = normalize_name(al)
            if na:
                name_index.setdefault(na, person)
        return pid

    # 1. Process Master CSV (930 rows) -> ANTI - INDIA + ANTI - HINDU
    for idx, row in enumerate(master_rows, 1):
        name = (row.get("Full_Name") or "").strip()
        if not name:
            continue
        rel_img = (row.get("Local_Image_Path") or "").strip()
        local_img = (DATASET_ROOT / rel_img) if rel_img else None
        record_type = (row.get("Record_Type") or "").strip()
        legal_status = (row.get("Official_Legal_Or_Controversy_Status") or "").strip()
        is_watchlist = (
            record_type in WATCHLIST_RECORD_TYPES
            or any(k in legal_status.upper() for k in ("FIR", "LOC", "WANTED", "UAPA"))
        )
        watchlist_reason = " | ".join(
            x for x in [record_type, row.get("NIA_RC_Case_No", "").strip(), row.get("Interpol_Notice_ID", "").strip(), legal_status] if x and x.lower() != "none reported"
        ) or None

        tags = ["ANTI-INDIA"]
        if record_type in ANTI_HINDU_RECORD_TYPES:
            tags.append("ANTI-HINDU")
        if record_type:
            tags.append(record_type)
        for orig in (row.get("Dataset_Origin") or "").split(";"):
            if orig.strip():
                tags.append(orig.strip())
        if (row.get("Linked_To_CJP_Directory") or "").strip().lower() == "yes":
            tags.append("CJP")

        social_links = parse_urls(f"{row.get('Online_Account_Link', '')} | {row.get('Source_URLs', '')}")
        location = (row.get("Location_Base") or "").strip()
        occupation = (row.get("Profession_Category") or row.get("Role_In_Party_Or_Channel") or "").strip()
        about = (row.get("What_They_Do") or "").strip()

        try:
            pid = find_or_upsert_person(
                source_label="INDIA_MASTER",
                name=name,
                row=row,
                fieldnames=master_fields,
                local_img=local_img,
                location=location,
                occupation=occupation,
                about=about,
                tags=list(dict.fromkeys(tags)),
                social_links=social_links,
                is_watchlist=is_watchlist,
                watchlist_reason=watchlist_reason,
                extra_cf={"external_id": (row.get("Person_UID") or "").strip()},
                master_uid=(row.get("Person_UID") or "").strip() or None,
            )
            if pid:
                api.request_json("POST", f"/api/v1/investigations/{inv_anti_india}/persons", {"person_id": pid, "note": f"Master UID: {row.get('Person_UID', '')}"})
                stats["linked"] += 1
                if record_type in ANTI_HINDU_RECORD_TYPES:
                    api.request_json("POST", f"/api/v1/investigations/{inv_anti_hindu}/persons", {"person_id": pid, "note": record_type})
                    stats["linked"] += 1
        except Exception as exc:
            stats["errors"] += 1
            log_msg(f"[error] master row {idx} ({name}): {exc}", is_err=True)

        if idx % 50 == 0 or idx == len(master_rows):
            log_msg(f"[master] {idx}/{len(master_rows)} | created={stats['created']} updated={stats['updated']} faces={stats['faces_added']} errors={stats['errors']}")

    # 2. Process CJP CSV (99 rows) -> CJP (+ ANTI - INDIA, + ANTI - HINDU if watchlist)
    for idx, row in enumerate(cjp_rows, 1):
        name = (row.get("Person_Name") or "").strip()
        if not name:
            continue
        rel_img = (row.get("Local_Image_Path") or "").strip()
        local_img = (DATASET_ROOT / rel_img) if rel_img else None
        legal_status = (row.get("Official_Legal_Status") or "").strip()
        is_watchlist = any(k in legal_status.upper() for k in ("FIR", "LOC", "WANTED", "UAPA", "DETAINED"))
        watchlist_reason = legal_status or None
        tags = ["CJP", "ANTI-INDIA"]
        if (row.get("Category") or "").strip():
            tags.append(row["Category"].strip())

        social_links = parse_urls(f"{row.get('Online_Account_Link', '')} | {row.get('Source_URLs', '')}")
        location = (row.get("State_City_Base") or "").strip()
        occupation = (row.get("Category") or "").strip()
        about = (row.get("What_They_Do") or "").strip()

        try:
            pid = find_or_upsert_person(
                source_label="CJP_99",
                name=name,
                row=row,
                fieldnames=cjp_fields,
                local_img=local_img,
                location=location,
                occupation=occupation,
                about=about,
                tags=list(dict.fromkeys(tags)),
                social_links=social_links,
                is_watchlist=is_watchlist,
                watchlist_reason=watchlist_reason,
                extra_cf={"cjp_sr_no": (row.get("Sr_No") or "").strip()},
                master_uid=(row.get("Master_Person_UID") or "").strip() or None,
            )
            if pid:
                api.request_json("POST", f"/api/v1/investigations/{inv_cjp}/persons", {"person_id": pid, "note": f"CJP Sr_No: {row.get('Sr_No', '')}"})
                api.request_json("POST", f"/api/v1/investigations/{inv_anti_india}/persons", {"person_id": pid, "note": f"CJP Sr_No: {row.get('Sr_No', '')}"})
                stats["linked"] += 2
                if is_watchlist:
                    api.request_json("POST", f"/api/v1/investigations/{inv_anti_hindu}/persons", {"person_id": pid, "note": f"CJP watchlist ({legal_status})"})
                    stats["linked"] += 1
        except Exception as exc:
            stats["errors"] += 1
            log_msg(f"[error] cjp row {idx} ({name}): {exc}", is_err=True)

    log_msg("IMPORT COMPLETE: " + json.dumps(stats, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
