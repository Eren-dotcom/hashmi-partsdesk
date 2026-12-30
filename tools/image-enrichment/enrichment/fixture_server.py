"""Local HTTP fixture server that honours .meta.json sidecars.

Each file may have a sibling `<file>.meta.json`:
  {"status": 200, "headers": {"Content-Type": "text/html"}}
Status >= 400 is returned as-is (used to exercise 403/404 handling).
Used by the CLI demo (--local-fixture-dir) and by the test suite so the
offline demo exercises the exact same code paths as production.
"""

from __future__ import annotations

import json
import shutil
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class FixtureHTTPRequestHandler(SimpleHTTPRequestHandler):
    def _sidecar(self, path: str) -> dict | None:
        p = Path(path)
        meta = p.with_name(p.name + ".meta.json")
        if meta.is_file():
            try:
                return json.loads(meta.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return None
        return None

    def do_GET(self):
        self._serve(head=False)

    def do_HEAD(self):
        self._serve(head=True)

    def _serve(self, head: bool) -> None:
        path = self.translate_path(self.path)
        meta = self._sidecar(path)
        status = int(meta.get("status", 200)) if meta else 200
        if status >= 400:
            self.send_response(status)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        fpath = Path(path)
        if not fpath.is_file():
            self.send_error(404, "fixture not found")
            return
        headers = dict(meta.get("headers", {})) if meta else {}
        content_type = headers.get("Content-Type") or self.guess_type(str(fpath))
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(fpath.stat().st_size))
        for k, v in headers.items():
            if k.lower() not in ("content-type", "content-length"):
                self.send_header(k, v)
        self.end_headers()
        if head:
            return
        with open(fpath, "rb") as f:
            shutil.copyfileobj(f, self.wfile)

    def log_message(self, *args):
        pass


def start_fixture_server(root: str | Path, port: int = 0) -> tuple[ThreadingHTTPServer, int]:
    """Start a fixture server on `port` (0 = ephemeral). Returns (server, port)."""
    root = str(Path(root).resolve())
    handler = partial(FixtureHTTPRequestHandler, directory=root)
    server = ThreadingHTTPServer(("0.0.0.0", port), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]
