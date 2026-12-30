"""Stdlib HTML extraction for og:image, twitter:image, JSON-LD Product and main <img>."""

from __future__ import annotations

import html
import json
from dataclasses import dataclass, field
from html.parser import HTMLParser
from urllib.parse import urljoin

from .images import suspicious_tokens
from .normalize import tokens

JSONLD_IMAGE_KEYS = ("image", "images", "thumbnailUrl")


@dataclass
class ExtractedImage:
    url: str
    source_kind: str
    alt: str = ""
    declared_width: int = 0
    declared_height: int = 0
    structured: bool = False
    context_sku: str = ""
    context_mpn: str = ""
    context_brand: str = ""
    context_title: str = ""


@dataclass
class PageData:
    images: list[ExtractedImage] = field(default_factory=list)
    title: str = ""
    h1: str = ""
    meta_description: str = ""
    text: str = ""
    jsonld_products: list[dict] = field(default_factory=list)
    jsonld_errors: int = 0


def _first_str(value: object) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list) and value:
        return _first_str(value[0])
    if isinstance(value, dict) and "url" in value:
        return _first_str(value["url"])
    if isinstance(value, dict) and "@value" in value:
        return _first_str(value["@value"])
    return ""


def _walk_jsonld(node: object, products: list[dict]) -> None:
    if isinstance(node, list):
        for item in node:
            _walk_jsonld(item, products)
    elif isinstance(node, dict):
        if node.get("@graph"):
            _walk_jsonld(node["@graph"], products)
        types = node.get("@type", "")
        type_list = types if isinstance(types, list) else [types]
        if any(str(t).lower() in ("product", "productmodel", "individualproduct") for t in type_list):
            products.append(node)
        for key, val in node.items():
            if key not in ("@graph",):
                _walk_jsonld(val, products)


class _CatalogueHTMLParser(HTMLParser):
    def __init__(self, base_url: str):
        super().__init__(convert_charrefs=True)
        self.base_url = base_url
        self.page = PageData()
        self._in_script = False
        self._script_type = ""
        self._script_attrs: dict[str, str] = {}
        self._script_buf: list[str] = []
        self._in_title = False
        self._in_h1 = False
        self._in_style = False
        self._text_buf: list[str] = []
        self._meta: dict[str, str] = {}
        self._imgs: list[dict] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag == "script":
            self._in_script = True
            self._script_type = a.get("type", "").lower()
            self._script_attrs = a
            self._script_buf = []
        elif tag == "title":
            self._in_title = True
        elif tag == "h1":
            self._in_h1 = True
        elif tag in ("style", "noscript"):
            self._in_style = True
        elif tag == "meta":
            key = (a.get("property") or a.get("name") or "").lower()
            if key and a.get("content"):
                self._meta[key] = a["content"].strip()
        elif tag == "img":
            self._imgs.append(a)

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self._in_script:
            self._in_script = False
            if "ld+json" in self._script_type or "json" in self._script_type:
                raw = "".join(self._script_buf).strip()
                if raw:
                    try:
                        _walk_jsonld(json.loads(raw), self.page.jsonld_products)
                    except (ValueError, TypeError):
                        self.page.jsonld_errors += 1
        elif tag == "title":
            self._in_title = False
        elif tag == "h1":
            self._in_h1 = False
        elif tag in ("style", "noscript"):
            self._in_style = False

    def handle_data(self, data: str) -> None:
        if self._in_script:
            self._script_buf.append(data)
            return
        s = data.strip()
        if not s:
            return
        if self._in_title:
            self.page.title = (self.page.title + " " + s).strip()
        if self._in_h1 and not self.page.h1:
            self.page.h1 = s
        if not self._in_style:
            self._text_buf.append(s)

    def finalize(self) -> PageData:
        p = self.page
        p.text = " ".join(self._text_buf)[:20000]
        p.meta_description = self._meta.get("description", "")
        jp = p.jsonld_products[0] if p.jsonld_products else {}
        sku = _first_str(jp.get("sku"))
        mpn = _first_str(jp.get("mpn"))
        brand = _first_str(jp.get("brand"))
        jtitle = _first_str(jp.get("name"))
        ctx = {
            "sku": sku,
            "mpn": mpn,
            "brand": brand,
            "title": jtitle,
        }

        def add(url: str, kind: str, structured: bool, alt: str = "", w: int = 0, h: int = 0) -> None:
            if not url:
                return
            full = urljoin(self.base_url, html.unescape(url.strip()))
            if not full.lower().startswith(("http://", "https://", "file://")):
                return
            p.images.append(
                ExtractedImage(
                    url=full,
                    source_kind=kind,
                    alt=alt,
                    declared_width=w,
                    declared_height=h,
                    structured=structured,
                    context_sku=sku,
                    context_mpn=mpn,
                    context_brand=brand,
                    context_title=jtitle,
                )
            )

        # JSON-LD Product image first (structured, strongest identity context).
        for prod in p.jsonld_products:
            for key in JSONLD_IMAGE_KEYS:
                val = prod.get(key)
                if isinstance(val, list):
                    for item in val:
                        add(_first_str(item), "jsonld", True)
                else:
                    add(_first_str(val), "jsonld", True)
        for key in ("og:image", "og:image:secure_url"):
            add(self._meta.get(key, ""), "og_image", True)
        for key in ("twitter:image", "twitter:image:src"):
            add(self._meta.get(key, ""), "twitter_image", True)

        # Rank ordinary <img> tags so the main product image beats logos/icons.
        scored: list[tuple[int, dict]] = []
        for img in self._imgs:
            src = img.get("src") or img.get("data-src") or ""
            if not src and img.get("srcset"):
                src = img["srcset"].split(",")[0].strip().split(" ")[0]
            if not src:
                continue
            flag = " ".join(
                [img.get("class", ""), img.get("id", ""), img.get("itemprop", ""),
                 img.get("alt", ""), src]
            ).lower()
            hits = suspicious_tokens(src, img.get("alt", ""))
            score = 0
            if img.get("itemprop") == "image":
                score += 50
            if any(w in flag for w in ("product", "hero", "primary", "main-image", "main_image", "detail")):
                score += 30
            if any(w in flag for w in ("logo", "icon", "banner", "footer", "header", "nav", "avatar", "badge")):
                score -= 60
            score -= 25 * len(hits)
            try:
                score += min(int(img.get("width", "0")), 2000) / 100
                score += min(int(img.get("height", "0")), 2000) / 100
            except ValueError:
                pass
            try:
                w = int(img.get("width", "0") or 0)
                h = int(img.get("height", "0") or 0)
            except ValueError:
                w = h = 0
            scored.append((score, {"src": src, "alt": img.get("alt", ""), "w": w, "h": h}))
        scored.sort(key=lambda x: x[0], reverse=True)
        for score, img in scored[:6]:
            if score >= -20:
                add(img["src"], "product_img", False, img["alt"], img["w"], img["h"])
        return p

    @property
    def context(self) -> dict[str, str]:
        return {}


def parse_page(html_text: str, base_url: str) -> PageData:
    parser = _CatalogueHTMLParser(base_url)
    parser.feed(html_text or "")
    parser.close()
    return parser.finalize()


def category_tokens(category: str) -> set[str]:
    return tokens(category)
