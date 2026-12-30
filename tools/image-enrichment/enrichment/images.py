"""Dependency-free image validation, placeholder rejection, and hashing.

Parses PNG / JPEG / WebP / GIF headers with stdlib only; computes exact SHA-256
for all formats and an 8x8 difference hash (dHash) for 8-bit non-interlaced PNG
using zlib. JPEG/WebP near-duplicate hashing is deliberately documented as a
gap (would need a decoder such as optional Pillow).
"""

from __future__ import annotations

import hashlib
import re
import struct
import zlib
from dataclasses import dataclass
from urllib.parse import unquote, urlparse

from .models import ValidationResult

ALLOWED_MIME = frozenset({"image/jpeg", "image/png", "image/webp", "image/gif"})
MIME_TO_EXT = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif"}

MIN_BYTES = 2048
MIN_WIDTH = 200
MIN_HEIGHT = 150
PREFERRED_WIDTH = 400
PREFERRED_HEIGHT = 300
MIN_ASPECT = 0.25
MAX_ASPECT = 4.0

# Tokens that strongly suggest a UI asset, logo, placeholder or unrelated artwork.
SUSPICIOUS_TOKENS = (
    "logo", "icon", "sprite", "placeholder", "no-image", "noimage", "no_image",
    "notfound", "not-found", "404", "missing", "default", "blank", "spacer",
    "pixel", "tracking", "beacon", "banner", "advert", "share",
    "social", "avatar", "minion", "minions", "cartoon", "dummy", "sample",
    "generic", "silhouette", "loading", "spinner", "favicon", "watermark",
    "copyright", "soldout", "sold-out", "coming-soon", "star", "badge",
    "flag", "payment", "paypal", "visa", "mastercard", "certificate",
)
SUSPICIOUS_ALT_EXACT = frozenset(
    {"logo", "image", "photo", "picture", "product", "no image", "not available",
     "placeholder", "spacer", "banner", "icon", "default"}
)

# Canonical bytes of known tiny/blank placeholder images (1x1 GIF, 1x1 PNG,
# 1x1 transparent GIF variant, and a 4x4 blank white PNG generated below).
KNOWN_PLACEHOLDER_BYTES = (
    b"GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00"
    b",\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;",
    b"GIF89a\x01\x00\x01\x00\x80\x01\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x01\x00"
    b",\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;",
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00"
    b"\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00"
    b"\x00\x00IEND\xaeB`\x82",
)
PLACEHOLDER_HASH_DENYLIST: set[str] = {
    hashlib.sha256(b).hexdigest() for b in KNOWN_PLACEHOLDER_BYTES
}


@dataclass(frozen=True)
class ImageHeader:
    width: int
    height: int
    fmt: str


def parse_image_dimensions(data: bytes) -> ImageHeader | None:
    """Return (width, height, format) from file headers, or None if unparseable."""
    if not data or len(data) < 12:
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        if len(data) < 24 or data[12:16] != b"IHDR":
            return None
        w, h = struct.unpack(">II", data[16:24])
        return ImageHeader(w, h, "png") if w > 0 and h > 0 else None
    if data.startswith((b"GIF87a", b"GIF89a")):
        w, h = struct.unpack("<HH", data[6:10])
        return ImageHeader(w, h, "gif") if w > 0 and h > 0 else None
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        chunk = data[12:16]
        if chunk == b"VP8X" and len(data) >= 30:
            w = int.from_bytes(data[24:27], "little") + 1
            h = int.from_bytes(data[27:30], "little") + 1
            return ImageHeader(w, h, "webp")
        if chunk == b"VP8 " and len(data) >= 30:
            w = int.from_bytes(data[26:28], "little") & 0x3FFF
            h = int.from_bytes(data[28:30], "little") & 0x3FFF
            return ImageHeader(w, h, "webp")
        if chunk == b"VP8L" and len(data) >= 25:
            b0, b1, b2, b3 = data[21:25]
            w = (b0 | ((b1 & 0x3F) << 8)) + 1
            h = (((b1 & 0xC0) >> 6) | (b2 << 2) | ((b3 & 0x0F) << 10)) + 1
            return ImageHeader(w, h, "webp")
        return None
    if data.startswith(b"\xff\xd8"):  # JPEG
        i = 2
        n = len(data)
        sof = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB,
               0xCD, 0xCE, 0xCF}
        while i + 4 <= n:
            if data[i] != 0xFF:
                i += 1
                continue
            while i < n and data[i] == 0xFF:
                i += 1
            if i >= n:
                break
            marker = data[i]
            i += 1
            if marker in (0xD8, 0xD9, 0x01) or 0xD0 <= marker <= 0xD7:
                continue
            if i + 2 > n:
                break
            seg_len = struct.unpack(">H", data[i:i + 2])[0]
            if seg_len < 2 or i + seg_len > n:
                break
            if marker in sof and seg_len >= 7:
                h, w = struct.unpack(">HH", data[i + 3:i + 7])
                return ImageHeader(w, h, "jpeg") if w > 0 and h > 0 else None
            i += seg_len
        return None
    return None


def _build_suspicious_regex() -> re.Pattern:
    # Word-boundary matching: "star" must not match "starter", "icon" must not
    # match "iconography". Longer tokens win via length-sorted alternation.
    tokens_sorted = sorted(SUSPICIOUS_TOKENS, key=len, reverse=True)
    pattern = r"(?<![a-z0-9])(" + "|".join(re.escape(t) for t in tokens_sorted) + r")(?![a-z0-9])"
    return re.compile(pattern, re.IGNORECASE)


_SUSPICIOUS_RE = _build_suspicious_regex()


def suspicious_tokens(url: str, alt: str = "") -> list[str]:
    """Return suspicious filename / URL / alt tokens for UI/placeholder assets."""
    parsed = urlparse(url or "")
    path = unquote(parsed.path or "")
    query = unquote(parsed.query or "")
    hay = f"{path} {query} {alt or ''}".lower()
    hits = sorted(set(m.group(1).lower() for m in _SUSPICIOUS_RE.finditer(hay)))
    if alt and alt.strip().lower() in SUSPICIOUS_ALT_EXACT:
        hits.append("generic_alt")
    return hits


def png_dhash(data: bytes, grid: int = 8) -> str:
    """8x8 dHash for 8-bit non-interlaced grayscale/RGB/RGBA PNG via zlib.

    Returns '' for unsupported PNG encodings or corrupted image data.
    """
    if not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data) < 45:
        return ""
    pos = 8
    width = height = bit_depth = color_type = interlace = 0
    idat = bytearray()
    while pos + 8 <= len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        ctype = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            if length < 13:
                return ""
            width, height, bit_depth, color_type, _, _, interlace = struct.unpack(
                ">IIBBBBB", chunk[:13]
            )
        elif ctype == b"IDAT":
            idat.extend(chunk)
        elif ctype == b"IEND":
            break
    if not (width >= 2 and height >= 2 and bit_depth == 8 and interlace == 0
            and color_type in (0, 2, 6) and idat):
        return ""
    channels = {0: 1, 2: 3, 6: 4}[color_type]
    stride = width * channels
    try:
        raw = zlib.decompress(bytes(idat))
    except zlib.error:
        return ""
    expected = height * (stride + 1)
    if len(raw) < expected:
        return ""
    prev = bytearray(stride)
    rows: list[bytes] = []
    offset = 0
    for _ in range(height):
        filt = raw[offset]
        row = bytearray(raw[offset + 1:offset + 1 + stride])
        offset += stride + 1
        if filt == 1:  # Sub
            for x in range(channels, stride):
                row[x] = (row[x] + row[x - channels]) & 0xFF
        elif filt == 2:  # Up
            for x in range(stride):
                row[x] = (row[x] + prev[x]) & 0xFF
        elif filt == 3:  # Average
            for x in range(stride):
                left = row[x - channels] if x >= channels else 0
                row[x] = (row[x] + ((left + prev[x]) >> 1)) & 0xFF
        elif filt == 4:  # Paeth
            for x in range(stride):
                a = row[x - channels] if x >= channels else 0
                b = prev[x]
                c = prev[x - channels] if x >= channels else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pred = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                row[x] = (row[x] + pred) & 0xFF
        elif filt != 0:
            return ""
        rows.append(bytes(row))
        prev = row

    # Sample an (grid+1) x grid luminance grid, then encode left>right bits.
    def lum(row: bytes, x: int) -> int:
        base = min(x, width - 1) * channels
        if channels == 1:
            return row[base]
        return (77 * row[base] + 150 * row[base + 1] + 29 * row[base + 2]) >> 8

    bits: list[str] = []
    for gy in range(grid):
        y = min((gy * height) // grid, height - 1)
        r = rows[y]
        for gx in range(grid):
            x0 = min((gx * width) // (grid + 1), width - 1)
            x1 = min(((gx + 1) * width) // (grid + 1), width - 1)
            bits.append("1" if lum(r, x0) > lum(r, x1) else "0")
    return f"{int(''.join(bits), 2):016x}"


def dhash_distance(a: str, b: str) -> int:
    if not a or not b or len(a) != len(b):
        return 999
    try:
        return (int(a, 16) ^ int(b, 16)).bit_count()
    except ValueError:
        return 999


def validate_image_bytes(
    data: bytes,
    content_type: str,
    url: str = "",
    alt: str = "",
    min_bytes: int = MIN_BYTES,
    min_width: int = MIN_WIDTH,
    min_height: int = MIN_HEIGHT,
) -> ValidationResult:
    """Full validation: MIME, size, denylist, header dimensions, aspect, UI tokens."""
    ct = (content_type or "").split(";")[0].strip().lower()
    sha = hashlib.sha256(data or b"").hexdigest()

    def bad(code: str, detail: str) -> ValidationResult:
        return ValidationResult(False, code, detail, content_type=ct, byte_size=len(data or b""), sha256=sha)

    if not data:
        return bad("empty_body", "Empty image body")
    if ct and ct not in ALLOWED_MIME:
        return bad("wrong_content_type", f"Disallowed content-type: {ct}")
    if sha in PLACEHOLDER_HASH_DENYLIST:
        return bad("placeholder_hash", "Exact hash matches known 1x1/blank placeholder denylist")
    hdr = parse_image_dimensions(data)
    if hdr is None:
        return bad("unparseable_image", "Could not parse PNG/JPEG/WebP/GIF header")
    detected_mime = {"png": "image/png", "jpeg": "image/jpeg", "webp": "image/webp", "gif": "image/gif"}[hdr.fmt]
    if ct and detected_mime != ct:
        return bad("mime_header_mismatch", f"Declared {ct} but bytes are {detected_mime}")
    if hdr.width <= 1 and hdr.height <= 1:
        return bad("tracking_pixel", "1x1 tracking pixel")
    if hdr.width < min_width or hdr.height < min_height:
        return bad("tiny_dimensions", f"{hdr.width}x{hdr.height} below {min_width}x{min_height}")
    if len(data) < min_bytes:
        return bad("too_small_bytes", f"Image is {len(data)} bytes (< {min_bytes})")
    aspect = hdr.width / hdr.height
    if aspect < MIN_ASPECT or aspect > MAX_ASPECT:
        return bad("bad_aspect", f"Aspect ratio {aspect:.2f} outside [{MIN_ASPECT}, {MAX_ASPECT}]")
    hits = suspicious_tokens(url, alt)
    if hits:
        return bad("placeholder_or_ui_asset", f"Suspicious tokens: {', '.join(hits)}")
    return ValidationResult(
        ok=True,
        width=hdr.width,
        height=hdr.height,
        fmt=hdr.fmt,
        content_type=detected_mime,
        byte_size=len(data),
        sha256=sha,
        dhash=png_dhash(data) if hdr.fmt == "png" else "",
    )
