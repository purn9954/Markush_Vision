"""EXIF and media metadata extraction via system exiftool."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict


def extract_exif_metadata(file_path: str) -> Dict[str, Any]:
    """Extract structured EXIF/metadata from a local media file using exiftool."""
    path = Path(file_path)
    if not path.is_file():
        return {"error": f"File not found: {file_path}"}

    exiftool_bin = shutil.which("exiftool")
    if not exiftool_bin:
        return {"error": "exiftool binary not found in PATH"}

    try:
        proc = subprocess.run(
            [exiftool_bin, "-j", "-n", str(path)],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if proc.returncode != 0:
            return {"error": proc.stderr.strip() or f"exiftool exited with {proc.returncode}"}
        data = json.loads(proc.stdout or "[]")
        if isinstance(data, list) and data:
            return data[0]
        return {}
    except Exception as exc:
        return {"error": str(exc)}

