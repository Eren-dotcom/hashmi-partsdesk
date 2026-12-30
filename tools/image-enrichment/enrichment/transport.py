"""Low-level HTTP(S) and offline local-fixture transport."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import unquote, urlparse


@dataclass
class Response:
    status: int
    headers: dict[str, str]
    body: bytes
    final_url: str


class Transport:
    """Protocol-like base: any class with request(url, method, headers) -> Response."""

    def request(self, url: str, method: str, headers: dict[str, str]) -> "Response":
        raise NotImplementedError


@dataclass
class FetchError(Exception):
    code: str
    detail: str
    status: int = 0
    retry_after: float = 0.0

    def __str__(self) -> str:
        return f"{self.code}: {self.detail}"


@dataclass
class TransportOptions:
    timeout: float = 10.0
    max_html_bytes: int = 2_000_000
    max_image_bytes: int = 5_000_000


def domain_of(url: str) -> str:
    p = urlparse(url)
    if p.scheme == "file":
        return "local-fixture"
    return (p.hostname or "").lower()


class UrllibTransport(Transport):
    """Standard-library HTTP(S) transport. No auth, no CAPTCHA/proxy evasion."""

    def __init__(self, options: TransportOptions | None = None):
        self.options = options or TransportOptions()

    def request(self, url: str, method: str, headers: dict[str, str]) -> Response:
        req = urllib.request.Request(url, method=method, headers=headers)
        cap = (
            self.options.max_image_bytes
            if any(headers.get("Accept", "").startswith(m) for m in ("image/",))
            else self.options.max_html_bytes
        )
        try:
            with urllib.request.urlopen(req, timeout=self.options.timeout) as resp:
                body = resp.read(cap + 1)
                if len(body) > cap:
                    raise FetchError("response_too_large", f"Body exceeds {cap} bytes", resp.status)
                hdrs = {k.lower(): v for k, v in resp.headers.items()}
                return Response(resp.status, hdrs, body, resp.geturl())
        except urllib.error.HTTPError as exc:
            hdrs = {k.lower(): v for k, v in exc.headers.items()} if exc.headers else {}
            raise FetchError(
                "http_error", f"HTTP {exc.code}", exc.code,
                parse_retry_after(hdrs.get("retry-after")),
            ) from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise FetchError("network_error", str(exc)) from exc


class LocalFixtureTransport(Transport):
    """Deterministic offline transport backed by files under a fixture root.

    Optional sidecars:
      <file>.meta.json          -> {"status": 200, "headers": {...}}
      <file>.head.meta.json     -> headers/status for HEAD requests
    robots.txt in the fixture root governs all file:// requests.
    """

    def __init__(self, root: str | Path):
        self.root = Path(root).resolve()

    def _resolve(self, url: str) -> Path:
        parsed = urlparse(url)
        raw = unquote(parsed.path)
        if parsed.netloc and parsed.netloc not in ("", "localhost"):
            candidate = (self.root / parsed.netloc / raw.lstrip("/")).resolve()
        else:
            candidate = (self.root / raw.lstrip("/")).resolve()
        if not str(candidate).startswith(str(self.root)):
            raise FetchError("unsafe_path", "Fixture path escapes root")
        return candidate

    def request(self, url: str, method: str, headers: dict[str, str]) -> Response:
        path = self._resolve(url)
        meta_path = path.with_name(path.name + (".head.meta.json" if method == "HEAD" else ".meta.json"))
        status = 200
        hdrs: dict[str, str] = {}
        if meta_path.is_file():
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            status = int(meta.get("status", 200))
            hdrs = {k.lower(): str(v) for k, v in meta.get("headers", {}).items()}
        if status >= 400:
            raise FetchError("http_error", f"HTTP {status}", status, parse_retry_after(hdrs.get("retry-after")))
        if method == "HEAD" and not meta_path.is_file() and path.is_file():
            ext = path.suffix.lower()
            hdrs.setdefault("content-type", {
                ".html": "text/html", ".json": "application/json", ".png": "image/png",
                ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
                ".webp": "image/webp",
            }.get(ext, "application/octet-stream"))
            hdrs.setdefault("content-length", str(path.stat().st_size))
            return Response(200, hdrs, b"", url)
        if not path.is_file():
            raise FetchError("http_error", f"HTTP 404 (fixture missing: {path.name})", 404)
        return Response(status, hdrs, path.read_bytes(), url)


def parse_retry_after(value: str | None) -> float:
    if not value:
        return 0.0
    try:
        return max(0.0, min(float(value), 3600.0))
    except ValueError:
        return 0.0


def is_bot_wall(body: bytes) -> str | None:
    """Detect login/CAPTCHA/bot-wall HTML so we stop rather than bypass."""
    if not body or len(body) > 200_000:
        return None
    try:
        text = body[:60_000].decode("utf-8", errors="ignore").lower()
    except UnicodeDecodeError:
        return None
    markers = (
        ("cf-browser-verification", "cloudflare_challenge"),
        ("captcha", "captcha"),
        ("g-recaptcha", "recaptcha"),
        ("hcaptcha", "hcaptcha"),
        ("sign in to view", "login_wall"),
        ("login required", "login_wall"),
        ("please log in to continue", "login_wall"),
        ("access denied", "access_denied"),
        ("are you a robot", "robot_check"),
    )
    for marker, code in markers:
        if marker in text:
            return code
    return None
