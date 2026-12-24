from __future__ import annotations

import json
import sys
from pathlib import Path

# Allow running directly as `python3 python_osint/cli.py`
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from python_osint.connectors import CONNECTOR_REGISTRY
from python_osint.models import make_normalized_record


def main() -> int:
    raw = sys.stdin.read().strip()
    if not raw:
        print("[]")
        return 0

    task = json.loads(raw)
    platform = task.get("platform", "website")
    source_url = task.get("source_url", "")
    investigation_id = task.get("investigation_id", "")
    mode = task.get("mode", "public_osint")
    username = task.get("username")

    connector = CONNECTOR_REGISTRY.get(platform, CONNECTOR_REGISTRY["website"])
    auth_status = connector.check_permissions(mode, source_url)
    if auth_status == "denied":
        print(
            json.dumps(
                [
                    make_normalized_record(
                        investigation_id=investigation_id,
                        platform=platform,
                        source_type="denied",
                        source_url=source_url,
                        username=username,
                        title=f"Access denied: {platform}",
                        description="URL validation failed or requires authorization",
                        collection_method="policy_gate",
                        authorization_status="denied",
                        metadata={"status": "denied"},
                    )
                ]
            )
        )
        return 0

    try:
        raw_items = connector.collect_content(source_url, username=username)
    except Exception as exc:
        raw_items = [
            {
                "source_type": "lookup_result",
                "source_url": source_url,
                "username": username,
                "title": f"{platform.capitalize()} lookup: {source_url}",
                "description": f"Source unavailable or not found ({exc})",
                "collection_method": "http_lookup",
                "metadata": {"status": "not_found", "error": str(exc)},
            }
        ]
    normalized = connector.normalize_data(
        investigation_id=investigation_id,
        source_url=source_url,
        raw_items=raw_items,
        authorization_status=auth_status,
    )
    print(json.dumps(normalized))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

