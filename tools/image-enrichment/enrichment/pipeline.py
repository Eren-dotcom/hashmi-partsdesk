"""Batch pipeline: CSV in, resumable enrichment, CSV+SQL+JSON out."""

from __future__ import annotations

import csv
import json
import time
from dataclasses import asdict
from pathlib import Path
from typing import Iterable

from .checkpoint import Checkpoint
from .http_client import HttpClient
from .images import validate_image_bytes
from .matcher import DuplicateRegistry, make_decision
from .models import CatalogueRow, Decision, ValidationResult
from .normalize import FamilyDescriptor, same_family, tokens
from .policy import DomainRateLimiter, SupplierAllowlist
from .sources import (
    BrandCatalogueAdapter,
    OpenProductsFactsAdapter,
    OwnSourcePageAdapter,
    SourceResult,
    SupplierCatalogueAdapter,
    WikimediaCommonsAdapter,
)
from .transport import FetchError

CATALOGUE_COLUMNS = [
    "id", "part_number", "oem", "brand", "title", "category", "source_url", "image_url",
]
UPDATE_COLUMNS = [
    "id", "part_number", "image_url", "source", "source_page_url", "confidence",
    "licence", "attribution", "licence_url", "status", "image_sha256", "image_dhash",
    "duplicate_note", "reason_detail",
]
REVIEW_COLUMNS = UPDATE_COLUMNS + ["reason_code"]
REJECT_COLUMNS = REVIEW_COLUMNS + ["candidate_count"]


def read_catalogue(path: str | Path) -> list[CatalogueRow]:
    rows: list[CatalogueRow] = []
    with open(path, newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        missing = [c for c in CATALOGUE_COLUMNS if c not in (reader.fieldnames or [])]
        if missing:
            raise ValueError(f"CSV missing required columns: {missing}")
        for raw in reader:
            rows.append(CatalogueRow.from_csv(raw))
    return rows


def write_csv(path: str | Path, columns: list[str], rows: Iterable[dict]) -> int:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow(row)
            n += 1
    return n


class Pipeline:
    def __init__(
        self,
        client: HttpClient,
        checkpoint: Checkpoint,
        supplier_allowlist: SupplierAllowlist | None = None,
        min_confidence: int = 0,
        concurrency: int = 4,
        dry_run: bool = True,
        db_variant: str = "sqlite",
        offline: bool = False,
    ):
        self.client = client
        self.checkpoint = checkpoint
        self.supplier_allowlist = supplier_allowlist
        self.min_confidence = min_confidence
        self.concurrency = max(1, concurrency)
        self.dry_run = dry_run
        self.db_variant = db_variant
        self.offline = offline
        self._rows_by_id: dict[str, CatalogueRow] = {}

    def set_catalogue(self, rows: list[CatalogueRow]) -> None:
        self._rows_by_id = {r.id: r for r in rows}

    def family_lookup(self, row_id: str, other_id: str) -> bool:
        a = self._rows_by_id.get(row_id)
        b = self._rows_by_id.get(other_id)
        if not a or not b:
            return False
        ok, _why = same_family(
            FamilyDescriptor(a.part_number, a.brand, a.category, a.title),
            FamilyDescriptor(b.part_number, b.brand, b.category, b.title),
        )
        return ok

    def process_row(self, row: CatalogueRow) -> Decision:
        """Run all legal source adapters for one row and pick the best candidate."""
        best: Decision | None = None
        candidate_count = 0
        registry = DuplicateRegistry()
        brand_tokens = tokens(row.brand) | tokens(row.title)
        category_tokens = tokens(row.category)

        adapters = [
            OwnSourcePageAdapter(),
            BrandCatalogueAdapter(),
        ]
        if self.supplier_allowlist is not None:
            adapters.append(SupplierCatalogueAdapter())
        if not self.offline:
            # Offline demo/test mode: no external network; skip API-backed sources.
            adapters += [WikimediaCommonsAdapter(), OpenProductsFactsAdapter()]

        for adapter in adapters:
            if isinstance(adapter, SupplierCatalogueAdapter):
                res = adapter.fetch(row, self.client, supplier_allowlist=self.supplier_allowlist)
            else:
                res: SourceResult = adapter.fetch(row, self.client)
            for cand in res.candidates:
                candidate_count += 1
                # URL result cache: skip revalidation of seen image URLs.
                cached = self.checkpoint.url_cached(cand.image_url)
                if cached and cached.get("valid", False):
                    validation = ValidationResult(
                        ok=True,
                        width=cached.get("width", 0),
                        height=cached.get("height", 0),
                        fmt=cached.get("fmt", ""),
                        content_type=cached.get("content_type", "image/*"),
                        byte_size=cached.get("byte_size", 0),
                        sha256=cached.get("sha256", ""),
                        dhash=cached.get("dhash", ""),
                    )
                else:
                    validation = self.validate_candidate(cand)
                    if validation is not None:
                        self.checkpoint.put_url_result(
                            cand.image_url,
                            {
                                "valid": validation.ok,
                                "reason": validation.reason,
                                "width": validation.width,
                                "height": validation.height,
                                "fmt": validation.fmt,
                                "content_type": validation.content_type,
                                "byte_size": validation.byte_size,
                                "sha256": validation.sha256,
                                "dhash": validation.dhash,
                                "fetched_at": time.time(),
                            },
                        )

                # Duplicate registry: only images previously ACCEPTED for other
                # rows count as duplicates. Candidates merely seen during
                # exploration are not registered (they are not assigned yet).
                if validation and validation.ok:
                    for owner in self.checkpoint.hash_owners(validation.sha256):
                        if owner != row.id:
                            registry.sha_owners.setdefault(validation.sha256, set()).add(owner)
                    for owner in self.checkpoint.url_owners(cand.image_url):
                        if owner != row.id:
                            registry.url_owners.setdefault(cand.image_url, set()).add(owner)

                decision = make_decision(
                    row,
                    cand,
                    validation,
                    brand_tokens=brand_tokens,
                    category_tokens=category_tokens,
                    duplicate_registry=registry,
                    min_confidence=self.min_confidence,
                    family_lookup=self.family_lookup,
                )
                decision.candidate_count = candidate_count
                if best is None or (_rank(decision.status) < _rank(best.status)) or (
                    decision.status == best.status and decision.confidence > best.confidence
                ):
                    best = decision
                # Strong accept short-circuits remaining sources for this row.
                if decision.status == "accept" and decision.confidence >= 75:
                    break
            if best is not None and best.status == "accept" and best.confidence >= 75:
                break

        # Register accepted images in the durable duplicate caches so that later
        # rows see them as duplicates (explored-but-not-accepted candidates are
        # intentionally NOT registered).
        if best is not None and best.status == "accept":
            if best.image_sha256:
                self.checkpoint.note_hash(best.image_sha256, row.id)
            if best.image_url:
                self.checkpoint.note_url(best.image_url, row.id)

        if best is None:
            best = Decision(
                row_id=row.id,
                part_number=row.part_number,
                status="reject",
                reason_code="no_candidates",
                reason_detail="No legal source returned any candidate",
                candidate_count=candidate_count,
            )
        return best

    def validate_candidate(self, cand) -> ValidationResult | None:
        try:
            resp = self.client.fetch(cand.image_url, kind="image")
        except FetchError as exc:
            return ValidationResult(False, reason_code="fetch_error", reason=str(exc.code))
        content_type = resp.headers.get("content-type", "")
        return validate_image_bytes(resp.body, content_type, url=cand.image_url, alt=cand.alt)

    def run(self, rows: list[CatalogueRow], output_dir: str | Path) -> dict:
        out = Path(output_dir)
        out.mkdir(parents=True, exist_ok=True)
        self.set_catalogue(rows)
        updates: list[dict] = []
        review: list[dict] = []
        rejects: list[dict] = []
        report_lines: list[str] = []
        processed = skipped = 0

        for row in rows:
            if row.image_url:
                skipped += 1
                continue
            if self.checkpoint.skip_if_done(row.id):
                skipped += 1
                continue
            decision = self.process_row(row)
            d = asdict(decision)
            d["id"] = d.get("row_id", "")
            self.checkpoint.mark_processed(d)
            processed += 1
            row_out = {k: d.get(k, "") for k in UPDATE_COLUMNS}
            row_out["candidate_count"] = d.get("candidate_count", 0)
            if decision.status == "accept":
                updates.append(row_out)
            elif decision.status == "review":
                review.append({**row_out, "reason_code": decision.reason_code})
            else:
                rejects.append({**row_out, "reason_code": decision.reason_code})
            self.checkpoint.save()
            if processed % 10 == 0:
                report_lines.append(f"progress: {processed} processed, {skipped} skipped, checkpoint saved")

        n_up = write_csv(out / "image_url_updates.csv", UPDATE_COLUMNS, updates)
        n_rev = write_csv(out / "review_queue.csv", REVIEW_COLUMNS, review)
        n_rej = write_csv(out / "rejects.csv", REJECT_COLUMNS, rejects)
        sql_path = self.write_sql(out / "updates.sql", updates)
        summary = {
            "processed": processed,
            "skipped_existing_or_done": skipped,
            "accept": len(updates),
            "review": n_rev,
            "reject": n_rej,
            "dry_run": self.dry_run,
            "db_variant": self.db_variant,
            "outputs": {
                "updates_csv": str(out / "image_url_updates.csv"),
                "sql": str(sql_path),
                "review_csv": str(out / "review_queue.csv"),
                "rejects_csv": str(out / "rejects.csv"),
            },
        }
        (out / "summary.json").write_text(
            json.dumps(summary, indent=2, sort_keys=True), encoding="utf-8"
        )
        report_lines.append(json.dumps(summary, indent=2, sort_keys=True))
        (out / "run_report.txt").write_text("\n".join(report_lines), encoding="utf-8")
        return summary

    def write_sql(self, path: str | Path, updates: list[dict]) -> Path:
        """Parameterised-style UPDATE statements for DB/SQLite variant."""
        path = Path(path)
        lines = [
            "-- Hashmi image enrichment: parameterised-style UPDATE statements.",
            "-- Apply with your DB driver's parameter binding (values shown escaped for readability).",
            "BEGIN;",
            "",
        ]
        for u in updates:
            def esc(v: str) -> str:
                return (v or "").replace("'", "''")
            lines.append(
                "UPDATE catalogue SET image_url = '{img}', enrichment_source = '{src}', "
                "enrichment_source_page = '{page}', enrichment_confidence = {conf}, "
                "enrichment_licence = '{lic}', enrichment_attribution = '{attr}', "
                "enrichment_licence_url = '{licurl}' WHERE id = '{id}';".format(
                    img=esc(u.get("image_url", "")),
                    src=esc(u.get("source", "")),
                    page=esc(u.get("source_page_url", "")),
                    conf=int(u.get("confidence", 0) or 0),
                    lic=esc(u.get("licence", "")),
                    attr=esc(u.get("attribution", "")),
                    licurl=esc(u.get("licence_url", "")),
                    id=esc(u.get("id", "")),
                )
            )
        lines += ["", "COMMIT;", ""]
        path.write_text("\n".join(lines), encoding="utf-8")
        return path


def _rank(status: str) -> int:
    return {"accept": 0, "review": 1, "reject": 2}.get(status, 3)
