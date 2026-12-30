"""Cached, robots-checked, rate-limited HTTP client with safe retry semantics."""

from __future__ import annotations

import hashlib
import json
import random
import time
from pathlib import Path

from .policy import DEFAULT_USER_AGENT, DomainRateLimiter, RobotsPolicy
from .transport import (
    FetchError,
    Response,
    Transport,
    TransportOptions,
    UrllibTransport,
    domain_of,
    is_bot_wall,
    parse_retry_after,
)

RETRYABLE = ("network_error", "http_error_5xx")


class HttpClient:
    def __init__(
        self,
        transport: Transport | None = None,
        cache_dir: str | Path | None = None,
        robots: RobotsPolicy | None = None,
        limiter: DomainRateLimiter | None = None,
        user_agent: str = DEFAULT_USER_AGENT,
        max_retries: int = 2,
        ttl_html: int = 86_400,
        ttl_image: int = 604_800,
        fixture_port: int | None = None,
    ):
        self.transport = transport or UrllibTransport(TransportOptions())
        self.fixture_port = fixture_port
        self.cache_dir = Path(cache_dir) if cache_dir else None
        if self.cache_dir:
            (self.cache_dir / "meta").mkdir(parents=True, exist_ok=True)
            (self.cache_dir / "bodies").mkdir(parents=True, exist_ok=True)
        self.user_agent = user_agent
        self.limiter = limiter or DomainRateLimiter()
        self.robots = robots or RobotsPolicy(self.transport, user_agent)
        self.max_retries = max_retries
        self.ttl_html = ttl_html
        self.ttl_image = ttl_image

    def _cache_key(self, url: str, kind: str) -> str:
        return hashlib.sha256(f"{url}|{kind}|{self.user_agent}".encode("utf-8")).hexdigest()

    def _cache_get(self, url: str, kind: str) -> Response | None:
        if not self.cache_dir:
            return None
        p = self.cache_dir / "meta" / f"{self._cache_key(url, kind)}.json"
        if not p.is_file():
            return None
        try:
            m = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        ttl = self.ttl_image if kind == "image" else self.ttl_html
        if time.time() - m.get("cached_at", 0) > ttl:
            return None
        body_p = self.cache_dir / "bodies" / m["body_sha"]
        if not body_p.is_file():
            return None
        return Response(m["status"], m["headers"], body_p.read_bytes(), m["final_url"])

    def _cache_put(self, url: str, kind: str, resp: Response) -> None:
        if not self.cache_dir:
            return
        body_sha = hashlib.sha256(resp.body).hexdigest()
        (self.cache_dir / "bodies" / body_sha).write_bytes(resp.body)
        meta = {
            "url": url,
            "kind": kind,
            "status": resp.status,
            "headers": resp.headers,
            "final_url": resp.final_url,
            "body_sha": body_sha,
            "cached_at": time.time(),
        }
        (self.cache_dir / "meta" / f"{self._cache_key(url, kind)}.json").write_text(
            json.dumps(meta, sort_keys=True), encoding="utf-8"
        )

    def _request_once(self, url: str, method: str, headers: dict[str, str]) -> Response:
        domain = domain_of(url)
        verdict = self.robots.check(url)
        if not verdict.allowed:
            raise FetchError(verdict.reason, f"robots.txt forbids {url}")
        self.limiter.acquire(domain, verdict.crawl_delay)
        resp = self.transport.request(url, method, headers)
        if resp.status in (401, 403, 429):
            code = f"domain_blocked_{resp.status}"
            retry_after = parse_retry_after(resp.headers.get("retry-after"))
            self.limiter.mark_blocked(domain, code, retry_after)
            if retry_after:
                self.limiter.wait_for_retry_after(domain, retry_after)
            raise FetchError(code, f"HTTP {resp.status} for {domain}; stopping domain", resp.status, retry_after)
        if resp.status >= 500:
            raise FetchError("http_error_5xx", f"HTTP {resp.status}", resp.status,
                             parse_retry_after(resp.headers.get("retry-after")))
        return resp

    def _with_retries(self, url: str, method: str, headers: dict[str, str]) -> Response:
        last: FetchError | None = None
        for attempt in range(self.max_retries + 1):
            try:
                return self._request_once(url, method, headers)
            except FetchError as exc:
                last = exc
                if exc.code not in RETRYABLE or attempt == self.max_retries:
                    raise
                delay = max(exc.retry_after, 0.5 * (2 ** attempt) + random.uniform(0, 0.25))
                self.limiter.wait_for_retry_after(domain_of(url), delay)
        assert last is not None
        raise last

    def fetch(self, url: str, kind: str = "html", strict_supplier: bool = False) -> Response:
        """Fetch with cache, robots, pacing, HEAD-first image checks and bot-wall stop."""
        domain = domain_of(url)
        blocked = self.limiter.is_blocked(domain)
        if blocked:
            raise FetchError("domain_blocked", f"{domain} blocked: {blocked}")
        if strict_supplier:
            v = self.robots.check(url, strict_supplier=True)
            if not v.allowed:
                raise FetchError(v.reason, f"Strict supplier policy forbids {url}")

        cached = self._cache_get(url, kind)
        if cached is not None:
            return cached

        if kind == "image":
            # HEAD first: avoids downloading wrong content-type / tiny assets.
            try:
                head = self._with_retries(url, "HEAD", {"User-Agent": self.user_agent})
                ct = head.headers.get("content-type", "").split(";")[0].strip().lower()
                length = head.headers.get("content-length")
                if ct and not ct.startswith("image/"):
                    raise FetchError("wrong_content_type", f"HEAD reported {ct}")
                if length and length.isdigit() and int(length) < 2048:
                    raise FetchError("too_small_bytes", f"HEAD content-length={length}")
            except FetchError as exc:
                if exc.code.startswith("domain_blocked") or exc.code in ("robots_disallow", "robots_429_backoff"):
                    raise
                # HEAD unsupported -> fall through to GET.
            resp = self._with_retries(
                url, "GET",
                {"User-Agent": self.user_agent,
                 "Accept": "image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1"},
            )
        else:
            resp = self._with_retries(
                url, "GET",
                {"User-Agent": self.user_agent,
                 "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.1"},
            )
            wall = is_bot_wall(resp.body) if "html" in resp.headers.get("content-type", "text/html") else None
            if wall:
                self.limiter.mark_blocked(domain, f"bot_wall:{wall}")
                raise FetchError("bot_wall", f"Login/CAPTCHA wall detected ({wall}); no bypass attempted")

        self._cache_put(url, kind, resp)
        return resp
