#!/usr/bin/env python3
"""Refine and clean /home/purn/datasets/CJP CSVs into *.cleaned.csv without altering originals."""

from __future__ import annotations

import csv
import re
from pathlib import Path
from typing import Dict, List

ROOT = Path("/home/purn/datasets/CJP")
MASTER_IN = ROOT / "india_all_in_one_persons_master.csv"
CJP_IN = ROOT / "cjp_99_persons_directory_updated.csv"
MASTER_OUT = ROOT / "india_all_in_one_persons_master.cleaned.csv"
CJP_OUT = ROOT / "cjp_99_persons_directory_updated.cleaned.csv"

PLACEHOLDERS = {
    "none",
    "none reported",
    "not found - manual check needed",
    "not verified (manual solo-face check required)",
    "n/a",
    "na",
    "unknown",
}

HONORIFIC_RE = re.compile(r"^(dr|advocate|adv|shri|smt|mr|mrs|ms|prof)\.?\s+", re.IGNORECASE)

EXPLICIT_CJP_TO_MASTER = {
    "arundhati roy": "IND-0066",
    "uddhav thackeray": "IND-0104",
}


def norm_name(s: str, strip_honorific: bool = False) -> str:
    val = (s or "").strip()
    if strip_honorific:
        val = HONORIFIC_RE.sub("", val).strip()
    val = val.lower()
    val = re.sub(r"[^\w\s]", " ", val, flags=re.UNICODE)
    return re.sub(r"\s+", " ", val).strip()


def clean_cell(val: str) -> str:
    s = re.sub(r"\s+", " ", (val or "").replace("\r", " ").replace("\n", " ")).strip()
    if s.lower() in PLACEHOLDERS:
        return ""
    return s


def clean_url_list(val: str) -> str:
    seen = set()
    urls: List[str] = []
    for part in (val or "").split("|"):
        u = part.strip()
        if not u or u.lower() in PLACEHOLDERS:
            continue
        if u not in seen:
            seen.add(u)
            urls.append(u)
    return " | ".join(urls)


def main() -> int:
    with MASTER_IN.open(newline="", encoding="utf-8", errors="replace") as f:
        mr = csv.DictReader(f)
        m_fields = list(mr.fieldnames or [])
        m_rows = list(mr)

    with CJP_IN.open(newline="", encoding="utf-8", errors="replace") as f:
        cr = csv.DictReader(f)
        c_fields = list(cr.fieldnames or [])
        c_rows = list(cr)

    cleaned_placeholders = 0
    for row in m_rows:
        for k in m_fields:
            raw = row.get(k) or ""
            cleaned = clean_url_list(raw) if k in {"Online_Account_Link", "Source_URLs"} else clean_cell(raw)
            if raw.strip() and not cleaned:
                cleaned_placeholders += 1
            row[k] = cleaned

    for row in c_rows:
        for k in c_fields:
            raw = row.get(k) or ""
            cleaned = clean_url_list(raw) if k in {"Online_Account_Link", "Source_URLs"} else clean_cell(raw)
            if raw.strip() and not cleaned:
                cleaned_placeholders += 1
            row[k] = cleaned

    # Build lookup from Master
    uid_to_master: Dict[str, Dict[str, str]] = {r["Person_UID"]: r for r in m_rows if r.get("Person_UID")}
    name_to_uid: Dict[str, str] = {}
    for r in m_rows:
        n1 = norm_name(r["Full_Name"], strip_honorific=False)
        n2 = norm_name(r["Full_Name"], strip_honorific=True)
        if n1:
            name_to_uid.setdefault(n1, r["Person_UID"])
        if n2:
            name_to_uid.setdefault(n2, r["Person_UID"])

    # Link every CJP row to its Master Person_UID
    if "Master_Person_UID" not in c_fields:
        c_fields.append("Master_Person_UID")
    matched_cjp = 0
    unmatched_cjp: List[str] = []
    for r in c_rows:
        cname = r.get("Person_Name", "")
        n_exact = norm_name(cname, strip_honorific=False)
        n_stripped = norm_name(cname, strip_honorific=True)
        uid = (
            EXPLICIT_CJP_TO_MASTER.get(n_exact)
            or name_to_uid.get(n_exact)
            or name_to_uid.get(n_stripped)
        )
        if uid and uid in uid_to_master:
            r["Master_Person_UID"] = uid
            matched_cjp += 1
            # Ensure CJP name is preserved as an alias if different from Master Full_Name
            m_row = uid_to_master[uid]
            if norm_name(m_row["Full_Name"]) != n_exact and cname:
                existing_short = m_row.get("Short_Name", "")
                parts = [p.strip() for p in existing_short.split("|") if p.strip()]
                if cname not in parts:
                    parts.append(cname)
                m_row["Short_Name"] = " | ".join(parts)
            if not m_row.get("CJP_Sr_No") and r.get("Sr_No"):
                m_row["CJP_Sr_No"] = r["Sr_No"]
            m_row["Linked_To_CJP_Directory"] = "Yes"
        else:
            r["Master_Person_UID"] = ""
            unmatched_cjp.append(cname)

    with MASTER_OUT.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=m_fields)
        w.writeheader()
        w.writerows(m_rows)

    with CJP_OUT.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=c_fields)
        w.writeheader()
        w.writerows(c_rows)

    print(f"Cleaned placeholders removed: {cleaned_placeholders}")
    print(f"CJP rows linked to Master_Person_UID: {matched_cjp} / {len(c_rows)}")
    if unmatched_cjp:
        print("Unmatched CJP:", unmatched_cjp)
    print(f"Wrote: {MASTER_OUT}")
    print(f"Wrote: {CJP_OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

