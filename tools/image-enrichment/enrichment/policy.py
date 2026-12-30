"""Legal access policy: robots.txt, per-domain rate limits, block state, allowlists.

Fail-closed on robots 5xx/unreachable, honours Crawl-delay and Retry-After,
403/429 = stop for that domain in this run (and persisted to checkpoint),
no login/CAPTCHA/bot-wall bypass, no proxy rotation.
"""

from __future__ import annotations

import json
import random
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse
from urllib.robotparser import RobotFileParser

from .transport import FetchError, Response, Transport, domain_of

DEFAULT_USER_AGENT = (
    "HashmiImageEnrichment/1.0 (+https://hashmi.example/bot; "
    "contact: data-team@hashmi.example)"
)
BOT_WALL_MARKERS = ("captcha", "login", "access denied", "robot")


@dataclass
class RobotsVerdict:
    allowed: bool
    reason: str
    crawl_delay: float | None = None
    request_rate: tuple[int, int] | None = None


class RobotsPolicy:
    """RFC 9309-ish robots handling. Cached per origin."""

    def __init__(self, transport: Transport, user_agent: str = DEFAULT_USER_AGENT):
        self.transport = transport
        self.user_agent = user_agent
        self._cache: dict[str, RobotsVerdict] = {}
        self._lock = threading.Lock()

    @staticmethod
    def origin(url: str) -> str:
        p = urlparse(url)
        if p.scheme == "file":
            return "file://"
        return f"{p.scheme}://{p.netloc}"

    def check(self, url: str, strict_supplier: bool = False) -> RobotsVerdict:
        origin = self.origin(url)
        with self._lock:
            if origin in self._cache:
                return self._cache[origin]
        robots_url = f"{origin}/robots.txt"
        try:
            resp: Response = self.transport.request(
                robots_url, "GET", {"User-Agent": self.user_agent, "Accept": "text/plain"}
            )
        except FetchError as exc:
            if exc.status == 429:
                verdict = RobotsVerdict(False, "robots_429_backoff")
            elif exc.status in (401, 403):
                verdict = RobotsVerdict(False, "robots_401_403")
            elif 400 <= exc.status < 500:
                # RFC 9309: 4xx (404/410) means no rules; for supplier sites we
                # still require an explicit ToS+robots verified allowlist.
                verdict = RobotsVerdict(
                    not strict_supplier,
                    "robots_4xx_no_rules" if not strict_supplier else "robots_missing_supplier_strict",
                )
            else:
                # 5xx / timeout / DNS: unreachable -> assume complete disallow.
                verdict = RobotsVerdict(False, f"robots_unreachable({exc.code})")
        else:
            if resp.status != 200:
                verdict = RobotsVerdict(not strict_supplier, f"robots_status_{resp.status}")
            else:
                rp = RobotFileParser()
                rp.parse(resp.body.decode("utf-8", errors="replace").splitlines())
                allowed = rp.can_fetch(self.user_agent, url)
                cd = rp.crawl_delay(self.user_agent)
                rr = rp.request_rate(self.user_agent)
                verdict = RobotsVerdict(
                    allowed,
                    "robots_allow" if allowed else "robots_disallow",
                    float(cd) if cd is not None else None,
                    (rr.requests, rr.seconds) if rr else None,
                )
        with self._lock:
            self._cache[origin] = verdict
        return verdict

    def clear_origin(self, url: str) -> None:
        with self._lock:
            self._cache.pop(self.origin(url), None)


class DomainRateLimiter:
    """Per-domain pacing with concurrency-safe lock and persistent block state."""

    def __init__(self, rate_limit: float = 1.0, max_requests_per_min: int | None = None):
        self.rate_limit = max(0.05, float(rate_limit))
        self.max_requests_per_min = max_requests_per_min
        self._lock = threading.Lock()
        self._last: dict[str, float] = {}
        self._hits: dict[str, list[float]] = {}
        self.blocked: dict[str, dict] = {}

    def acquire(self, domain: str, crawl_delay: float | None = None) -> None:
        min_interval = 1.0 / self.rate_limit
        if crawl_delay:
            min_interval = max(min_interval, float(crawl_delay))
        if self.max_requests_per_min:
            min_interval = max(min_interval, 60.0 / self.max_requests_per_min)
        with self._lock:
            while True:
                now = time.monotonic()
                last = self._last.get(domain, -1e9)
                wait = max(0.0, min_interval - (now - last))
                hits = [t for t in self._hits.get(domain, []) if now - t < 60.0]
                if self.max_requests_per_min and len(hits) >= self.max_requests_per_min:
                    wait = max(wait, 60.0 - (now - hits[0]) + 0.05)
                if wait <= 0:
                    self._last[domain] = now
                    hits.append(now)
                    self._hits[domain] = hits
                    return
                time.sleep(wait + random.uniform(0.0, 0.02))

    def wait_for_retry_after(self, domain: str, seconds: float) -> None:
        """Honour Retry-After by pausing that domain (capped at 60s in-run)."""
        with self._lock:
            self._last[domain] = time.monotonic() + min(max(0.0, seconds), 60.0)

    def mark_blocked(self, domain: str, reason: str, retry_after: float = 0.0) -> None:
        with self._lock:
            self.blocked[domain] = {
                "reason": reason,
                "blocked_at": time.time(),
                "retry_after": retry_after,
            }

    def is_blocked(self, domain: str) -> str | None:
        with self._lock:
            entry = self.blocked.get(domain)
            if not entry:
                return None
            # Retry-After is honoured even after a resumed run.
            if entry.get("retry_after", 0) > 0 and time.time() - entry["blocked_at"] < entry["retry_after"]:
                return entry["reason"]
            # 403/429 = stop for this domain for the whole run (persisted).
            return entry["reason"]

    def export_state(self) -> dict[str, dict]:
        with self._lock:
            return json.loads(json.dumps(self.blocked))

    def import_state(self, state: dict[str, dict]) -> None:
        with self._lock:
            self.blocked.update(state or {})


@dataclass
class SupplierRule:
    domain: str
    enabled: bool
    tos_verified: bool
    robots_verified: bool
    tos_checked_on: str
    contact: str = ""
    allowed_paths: list[str] = field(default_factory=list)
    search_url_template: str = ""
    max_requests_per_min: int = 10
    attribution_required: bool = True
    attribution_template: str = ""
    notes: str = ""


class SupplierAllowlist:
    """Loads explicit, human-verified ToS/robots permissions for supplier domains."""

    def __init__(self, path: str | Path | None = None, data: dict | None = None):
        raw = data
        if raw is None and path and Path(path).is_file():
            raw = json.loads(Path(path).read_text(encoding="utf-8"))
        self.rules: dict[str, SupplierRule] = {}
        for item in (raw or {}).get("domains", []):
            rule = SupplierRule(**item)
            self.rules[rule.domain.lower()] = rule

    def get(self, url: str) -> SupplierRule | None:
        host = domain_of(url)
        return self.rules.get(host) or self.rules.get(host.removeprefix("www."))

    def is_allowed(self, url: str) -> tuple[bool, str]:
        rule = self.get(url)
        if not rule:
            return False, "domain_not_in_tos_verified_allowlist"
        if not (rule.enabled and rule.tos_verified and rule.robots_verified):
            return False, "supplier_not_verified_or_disabled"
        if not rule.tos_checked_on:
            return False, "supplier_tos_date_missing"
        path = urlparse(url).path
        if rule.allowed_paths and not any(path.startswith(p) for p in rule.allowed_paths):
            return False, "path_outside_allowlist"
        return True, "supplier_allowed"
