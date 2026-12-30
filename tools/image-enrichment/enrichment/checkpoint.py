"""Resumable checkpoint, URL->result cache, and image hash cache (JSON files)."""

from __future__ import annotations

import json
import time
from pathlib import Path


class Checkpoint:
    """Durable JSON checkpoint: processed row ids, blocked domains, result cache."""

    def __init__(self, path: str | Path | None = None):
        self.path = Path(path) if path else None
        self.data: dict = {
            "processed": {},       # row_id -> {status, image_url, ...}
            "url_cache": {},       # image_url -> {status, confidence, sha256, ...}
            "hash_cache": {},      # sha256 -> {row_ids: [...]} (accepted images only)
            "url_owners": {},      # image_url -> [row_ids] (accepted images only)
            "blocked_domains": {},  # domain -> {reason, blocked_at}
            "row_status": {},      # row_id -> final status for resume filtering
        }
        if self.path and self.path.is_file():
            try:
                loaded = json.loads(self.path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    for k in self.data:
                        if k in loaded:
                            self.data[k] = loaded[k]
            except (OSError, ValueError):
                pass

    def save(self) -> None:
        if not self.path:
            return
        tmp = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp.write_text(json.dumps(self.data, indent=2, sort_keys=True), encoding="utf-8")
        tmp.replace(self.path)

    # ----- processed rows --------------------------------------------------
    def is_processed(self, row_id: str) -> bool:
        return row_id in self.data["processed"]

    def mark_processed(self, decision_dict: dict) -> None:
        self.data["processed"][decision_dict["row_id"]] = decision_dict
        self.data["row_status"][decision_dict["row_id"]] = decision_dict.get("status", "")

    def skip_if_done(self, row_id: str) -> bool:
        return self.is_processed(row_id)

    # ----- url result cache -------------------------------------------------
    def url_cached(self, url: str) -> dict | None:
        return self.data["url_cache"].get(url)

    def put_url_result(self, url: str, result: dict) -> None:
        self.data["url_cache"][url] = result

    # ----- hash cache -------------------------------------------------------
    def note_hash(self, sha: str, row_id: str) -> set[str]:
        owners = self.data["hash_cache"].setdefault(sha, {"row_ids": []})
        if row_id not in owners["row_ids"] and len(owners["row_ids"]) < 50:
            owners["row_ids"].append(row_id)
        return set(owners["row_ids"])

    def hash_owners(self, sha: str) -> list[str]:
        return list(self.data["hash_cache"].get(sha, {}).get("row_ids", []))

    def note_url(self, image_url: str, row_id: str) -> None:
        owners = self.data["url_owners"].setdefault(image_url, [])
        if row_id not in owners and len(owners) < 50:
            owners.append(row_id)

    def url_owners(self, image_url: str) -> list[str]:
        return list(self.data["url_owners"].get(image_url, []))

    # ----- blocked domains --------------------------------------------------
    def export_blocked(self) -> dict:
        return dict(self.data.get("blocked_domains", {}))

    def import_blocked(self, blocked: dict) -> None:
        self.data["blocked_domains"] = dict(blocked or {})
