"""CLI entry point for the Hashmi image-enrichment batch tool.

Zero third-party dependencies. All flags documented in README.md.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .checkpoint import Checkpoint
from .http_client import HttpClient
from .pipeline import Pipeline, read_catalogue
from .policy import DEFAULT_USER_AGENT, DomainRateLimiter, SupplierAllowlist
from .transport import LocalFixtureTransport, UrllibTransport, TransportOptions


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="image-enrichment",
        description="Legal, resumable image enrichment for Hashmi catalogue rows missing image_url.",
    )
    p.add_argument("--input", required=True, help="Catalogue CSV with id, part_number, oem, brand, title, category, source_url, image_url")
    p.add_argument("--output", default="out", help="Output directory for CSV/SQL/JSON (default: out)")
    p.add_argument("--limit", type=int, default=0, help="Process at most N missing-image rows (0 = all)")
    p.add_argument("--batch-size", type=int, default=10, help="Rows processed before checkpoint save (default: 10)")
    p.add_argument("--dry-run", action="store_true", default=True, help="Report only; no DB writes (default)")
    p.add_argument("--no-dry-run", dest="dry_run", action="store_false", help="Allow DB writes (still no writes without a DB target)")
    p.add_argument("--min-confidence", type=int, default=0, help="Minimum confidence for accept (default 0; auto-accept needs >=75)")
    p.add_argument("--resume", action="store_true", help="Resume from checkpoint (skip processed rows)")
    p.add_argument("--rate-limit", type=float, default=1.0, help="Seconds between requests per domain (default 1.0)")
    p.add_argument("--concurrency", type=int, default=4, help="Per-domain concurrency cap / adapters in flight (default 4)")
    p.add_argument("--cache", default=".cache/enrichment", help="URL/image result cache directory")
    p.add_argument("--checkpoint", default=".checkpoint.json", help="Checkpoint file path (use with --resume)")
    p.add_argument("--supplier-allowlist", default="", help="JSON allowlist of ToS+robots-verified supplier domains")
    p.add_argument("--user-agent", default=DEFAULT_USER_AGENT, help="Identified User-Agent string")
    p.add_argument("--offline", action="store_true", help="Skip API-backed sources (Wikimedia/OPF); no external network")
    p.add_argument("--local-fixture-dir", default="", help="Serve sample fixtures from this dir over HTTP (offline demo)")
    p.add_argument("--fixture-port", type=int, default=8777, help="Port for the local fixture server (default 8777)")
    p.add_argument("--timeout", type=float, default=10.0, help="HTTP timeout seconds (default 10)")
    p.add_argument("--json", action="store_true", help="Print summary JSON to stdout")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    rows = read_catalogue(args.input)
    missing = [r for r in rows if not r.image_url]
    if args.limit:
        missing = missing[: args.limit]

    cache_dir = Path(args.cache)
    cache_dir.mkdir(parents=True, exist_ok=True)

    if args.local_fixture_dir:
        # Offline demo mode: local HTTP fixture server, no external network.
        server = _start_fixture_server(args.local_fixture_dir, args.fixture_port)
        base = f"http://127.0.0.1:{args.fixture_port}"
        transport = UrllibTransport(TransportOptions(timeout=args.timeout))
        client = HttpClient(transport=transport, cache_dir=cache_dir,
                            limiter=DomainRateLimiter(args.rate_limit),
                            user_agent=args.user_agent,
                            fixture_port=args.fixture_port)
        print(f"local fixture server: {base} (root: {args.local_fixture_dir})")
    else:
        transport = UrllibTransport(TransportOptions(timeout=args.timeout))
        client = HttpClient(transport=transport, cache_dir=cache_dir,
                            limiter=DomainRateLimiter(args.rate_limit),
                            user_agent=args.user_agent,
                            fixture_port=args.fixture_port or None)

    supplier_allowlist = SupplierAllowlist(args.supplier_allowlist) if args.supplier_allowlist else None
    checkpoint = Checkpoint(args.checkpoint) if (args.checkpoint or args.resume) else Checkpoint(None)
    if args.resume and Path(args.checkpoint).is_file():
        client.limiter.import_state(checkpoint.export_blocked())

    pipeline = Pipeline(
        client=client,
        checkpoint=checkpoint,
        supplier_allowlist=supplier_allowlist,
        min_confidence=args.min_confidence,
        concurrency=args.concurrency,
        dry_run=args.dry_run,
        offline=args.offline,
    )
    summary = pipeline.run(missing, args.output)
    summary["input_rows"] = len(rows)
    summary["missing_rows_considered"] = len(missing)
    if args.local_fixture_dir:
        server.shutdown()
    if args.json:
        print(json.dumps(summary, indent=2, sort_keys=True))
    else:
        print(
            f"processed={summary['processed']} skipped={summary['skipped_existing_or_done']} "
            f"accept={summary['accept']} review={summary['review']} reject={summary['reject']} "
            f"dry_run={summary['dry_run']}"
        )
    return 0


def _start_fixture_server(root: str, port: int):
    from .fixture_server import start_fixture_server

    server, _ = start_fixture_server(root, port)
    return server


if __name__ == "__main__":
    raise SystemExit(main())
