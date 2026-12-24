#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Markush Vision — IMDB-WIKI Dataset Extraction Script
# Target directory: /home/purn/datasets/deepseek
# ==============================================================================

DATASET_DIR="/home/purn/datasets/deepseek"
IMDB_OUT="${DATASET_DIR}/extracted_imdb"
WIKI_OUT="${DATASET_DIR}/extracted_wiki"

echo "[1/4] Verifying dataset directory: ${DATASET_DIR}"
if [[ ! -d "${DATASET_DIR}" ]]; then
  echo "ERROR: Directory ${DATASET_DIR} does not exist." >&2
  exit 1
fi

cd "${DATASET_DIR}"

echo "[2/4] Creating extraction directories..."
mkdir -p "${IMDB_OUT}" "${WIKI_OUT}"

echo "[3/4] Extracting IMDB archives into ${IMDB_OUT}..."
for archive in "imdb_crop.tar" "imdb_meta.tar"; do
  if [[ -f "${archive}" ]]; then
    echo "  -> Extracting ${archive}..."
    tar -xf "${archive}" -C "${IMDB_OUT}"
  else
    echo "  WARNING: ${archive} not found in ${DATASET_DIR}, skipping."
  fi
done

echo "[4/4] Extracting WIKI archives into ${WIKI_OUT}..."
if [[ -f "wiki_crop.tar" ]]; then
  echo "  -> Extracting wiki_crop.tar..."
  tar -xf "wiki_crop.tar" -C "${WIKI_OUT}"
else
  echo "  WARNING: wiki_crop.tar not found in ${DATASET_DIR}, skipping."
fi

if [[ -f "wiki.tar.gz" ]]; then
  echo "  -> Extracting wiki.tar.gz..."
  tar -xzf "wiki.tar.gz" -C "${WIKI_OUT}"
else
  echo "  WARNING: wiki.tar.gz not found in ${DATASET_DIR}, skipping."
fi

echo ""
echo "=============================================================================="
echo "Extraction Summary"
echo "=============================================================================="

echo "--- Top-level contents of ${IMDB_OUT} ---"
ls -la "${IMDB_OUT}"
echo "--- .mat metadata files in ${IMDB_OUT} ---"
find "${IMDB_OUT}" -maxdepth 3 -name "*.mat" -exec ls -lh {} +
echo "--- Sample image folders in ${IMDB_OUT} ---"
find "${IMDB_OUT}" -maxdepth 3 -type d | head -n 15

echo ""
echo "--- Top-level contents of ${WIKI_OUT} ---"
ls -la "${WIKI_OUT}"
echo "--- .mat metadata files in ${WIKI_OUT} ---"
find "${WIKI_OUT}" -maxdepth 3 -name "*.mat" -exec ls -lh {} +
echo "--- Sample image folders in ${WIKI_OUT} ---"
find "${WIKI_OUT}" -maxdepth 3 -type d | head -n 15

echo ""
echo "Done. Verify the .mat paths above before running process_datasets.py."

