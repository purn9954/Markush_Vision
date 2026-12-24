#!/usr/bin/env python3
"""
Markush Vision — IMDB-WIKI Metadata Processor (Fast Vectorized + Real-Time Progress)

Dependencies:
    pip install scipy pandas numpy

This script parses `imdb.mat` and `wiki.mat` from the extracted IMDB-WIKI
directories, converts MATLAB datenums to birth years, computes age_at_photo,
filters unrealistic ages, shows a real-time progress bar with speed & ETA,
and outputs `imdb_clean.csv` and `wiki_clean.csv` for PostgreSQL/Rust ingestion.
"""

from __future__ import annotations

import datetime as dt
import sys
import time
from pathlib import Path
from typing import Any, Optional

import numpy as np
import pandas as pd
import scipy.io

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(line_buffering=True)

DATASET_DIR = Path("/home/purn/datasets/deepseek")
IMDB_DIR = DATASET_DIR / "extracted_imdb"
WIKI_DIR = DATASET_DIR / "extracted_wiki"
CURRENT_YEAR = dt.date.today().year

CSV_COLUMNS = [
    "name",
    "gender",
    "birth_year",
    "photo_taken_year",
    "age_at_photo",
    "image_path",
]


def find_mat_file(root: Path, filename: str) -> Path:
    """Locate a .mat file inside root (e.g. root/imdb/imdb.mat or root/imdb.mat)."""
    direct = root / filename
    if direct.is_file():
        return direct
    matches = list(root.rglob(filename))
    if not matches:
        raise FileNotFoundError(f"Could not find {filename} under {root}")
    return matches[0]


def find_image_base_dir(root: Path, crop_subdir_name: str) -> Path:
    """Resolve the base directory containing relative image folders (00/, 01/, ...)."""
    candidate = root / crop_subdir_name
    if candidate.is_dir():
        return candidate
    return root


def extract_str(cell: Any) -> str:
    """Fast extraction of a string from a scipy.io .mat cell element."""
    if cell is None:
        return ""
    if isinstance(cell, str):
        return cell.strip()
    if isinstance(cell, bytes):
        return cell.decode("utf-8", errors="ignore").strip()
    if isinstance(cell, np.ndarray):
        if cell.size == 0:
            return ""
        val = cell.flat[0]
        if isinstance(val, str):
            return val.strip()
        if isinstance(val, bytes):
            return val.decode("utf-8", errors="ignore").strip()
        return str(val).strip()
    return str(cell).strip()


def print_progress(label: str, done: int, total: int, start_ts: float) -> None:
    """Render a real-time single-line progress bar with throughput and ETA."""
    elapsed = max(time.perf_counter() - start_ts, 0.001)
    rate = done / elapsed
    pct = (done / total * 100.0) if total > 0 else 100.0
    eta = ((total - done) / rate) if rate > 0 else 0.0
    bar_width = 24
    filled = int(bar_width * done / total) if total > 0 else bar_width
    bar = "#" * filled + "-" * (bar_width - filled)
    sys.stdout.write(
        f"\r[{label}] [{bar}] {pct:5.1f}% ({done:,}/{total:,}) | {rate:,.0f} rows/s | ETA {eta:4.1f}s   "
    )
    sys.stdout.flush()


def process_mat_dataset(
    dataset_key: str,
    extracted_dir: Path,
    mat_filename: str,
    crop_subdir_name: str,
    output_csv: Path,
    progress_interval: int = 5_000,
) -> None:
    """Parse a .mat file with vectorized NumPy + live progress, and write clean CSV."""
    label = dataset_key.upper()
    mat_path = find_mat_file(extracted_dir, mat_filename)
    image_base_dir = find_image_base_dir(extracted_dir, crop_subdir_name)
    needs_prefix = image_base_dir.name == crop_subdir_name
    prefix_slash = f"{crop_subdir_name}/"

    print(f"[{label}] Loading metadata from {mat_path} ...", flush=True)
    t0 = time.perf_counter()
    mat = scipy.io.loadmat(str(mat_path))
    if dataset_key not in mat:
        raise KeyError(f"Key '{dataset_key}' not found in {mat_path}")

    meta = mat[dataset_key][0, 0]
    dobs = np.asarray(meta["dob"][0], dtype=np.float64)
    photo_takens = np.asarray(meta["photo_taken"][0], dtype=np.float64)
    genders_raw = np.asarray(meta["gender"][0], dtype=np.float64)
    full_paths = meta["full_path"][0]
    names = meta["name"][0]

    total = len(full_paths)
    print(f"[{label}] Loaded {total:,} entries in {time.perf_counter() - t0:.2f}s. Processing...", flush=True)

    # Vectorized gender mapping (instant)
    genders = np.where(
        genders_raw == 0.0,
        "Female",
        np.where(genders_raw == 1.0, "Male", "Unknown"),
    )

    fromordinal = dt.date.fromordinal
    rows_name: list[str] = []
    rows_gender: list[str] = []
    rows_birth_year: list[Optional[int]] = []
    rows_photo_year: list[Optional[int]] = []
    rows_age: list[Optional[int]] = []
    rows_path: list[str] = []

    skipped_missing = 0
    skipped_age = 0
    t_proc = time.perf_counter()

    for idx in range(total):
        if idx > 0 and idx % progress_interval == 0:
            print_progress(label, idx, total, t_proc)

        name = extract_str(names[idx])
        rel_path = extract_str(full_paths[idx]).lstrip("/")
        if not name or not rel_path:
            skipped_missing += 1
            continue

        if needs_prefix and not rel_path.startswith(prefix_slash):
            rel_path = f"{prefix_slash}{rel_path}"

        # Parse birth_year from MATLAB datenum
        birth_year: Optional[int] = None
        dob_val = dobs[idx]
        if np.isfinite(dob_val) and 366 < dob_val < 3652425:
            try:
                yr = fromordinal(int(dob_val) - 366).year
                if 1800 <= yr <= CURRENT_YEAR:
                    birth_year = yr
            except (ValueError, OverflowError):
                birth_year = None

        # Parse photo_taken_year
        pt_val = photo_takens[idx]
        photo_year: Optional[int] = int(pt_val) if np.isfinite(pt_val) and 1800 <= pt_val <= CURRENT_YEAR + 1 else None

        # Calculate and filter age_at_photo
        age_at_photo: Optional[int] = None
        if birth_year is not None and photo_year is not None:
            age = photo_year - birth_year
            if age < 0 or age > 100:
                skipped_age += 1
                continue
            age_at_photo = age

        rows_name.append(name)
        rows_gender.append(str(genders[idx]))
        rows_birth_year.append(birth_year)
        rows_photo_year.append(photo_year)
        rows_age.append(age_at_photo)
        rows_path.append(rel_path)

    print_progress(label, total, total, t_proc)
    sys.stdout.write("\n")
    sys.stdout.flush()

    print(f"[{label}] Building DataFrame & writing {output_csv} ...", flush=True)
    df = pd.DataFrame(
        {
            "name": rows_name,
            "gender": rows_gender,
            "birth_year": pd.array(rows_birth_year, dtype="Int64"),
            "photo_taken_year": pd.array(rows_photo_year, dtype="Int64"),
            "age_at_photo": pd.array(rows_age, dtype="Int64"),
            "image_path": rows_path,
        },
        columns=CSV_COLUMNS,
    )

    counts = (
        df.groupby("name", as_index=False)["image_path"]
        .count()
        .rename(columns={"image_path": "num_images"})
        .sort_values("num_images", ascending=False)
    )

    df.to_csv(output_csv, index=False)

    print(f"[{label}] Finished! Saved {len(df):,} clean image rows to {output_csv}")
    print(
        f"[{label}] Unique persons: {len(counts):,} | "
        f"Skipped (missing name/path): {skipped_missing:,} | "
        f"Skipped (unrealistic age <0 or >100): {skipped_age:,}"
    )
    print(f"[{label}] Top 5 celebrities by num_images:")
    for _, r in counts.head(5).iterrows():
        print(f"   - {r['name']}: {r['num_images']} images")
    print()


def main() -> None:
    process_mat_dataset(
        dataset_key="imdb",
        extracted_dir=IMDB_DIR,
        mat_filename="imdb.mat",
        crop_subdir_name="imdb_crop",
        output_csv=DATASET_DIR / "imdb_clean.csv",
    )
    process_mat_dataset(
        dataset_key="wiki",
        extracted_dir=WIKI_DIR,
        mat_filename="wiki.mat",
        crop_subdir_name="wiki_crop",
        output_csv=DATASET_DIR / "wiki_clean.csv",
    )


if __name__ == "__main__":
    main()
