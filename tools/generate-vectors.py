#!/usr/bin/env python3
"""Generate the precomputed catalogue vector sidecar for Hashmi (Feature 6).

Reads a real catalogue SQLite DB, embeds every part row with the int8
all-MiniLM-L6-v2 ONNX model (Apache-2.0), and writes:

    assets/embeddings/vectors.bin             int8, row-major, 384 B/row
    assets/embeddings/sidecar-manifest.json   model id, dim, rows, catalogue
                                              stamp, sizes, checksums

Deterministic + idempotent: same DB + same model ⇒ byte-identical sidecar
(rows are embedded in `ORDER BY id ASC`, no timestamps inside vectors.bin).

Row order contract: vectors.bin row i corresponds to the i-th part in
`ORDER BY id ASC` — the same order `getCatalogueStamp()` uses on the device.

The catalogue stamp is FNV-1a (UTF-8) over, for each row in id order:

    id \\x1f oem \\x1f partNumber \\x1f name \\x1f brand \\x1f category \\x1f type \\n

which matches catalogueStampLine()/catalogueStamp() in src/vectorSidecar.ts
byte for byte (verified by a cross-language test).

Usage:
    python3 tools/generate-vectors.py --db /path/to/catalogue.db \\
        --assets assets/embeddings --limit 120000

Requires: pip install onnxruntime numpy
"""

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import unicodedata

DIM = 384
MODEL_ID = "sentence-transformers/all-MiniLM-L6-v2"
FORMAT_VERSION = 1
MAX_LEN = 256
MAX_ROWS = 120_000
SIDECAR_MAX_BYTES = 64_000_000

# Column aliases mirroring src/catalogue.ts PART_ALIASES (first match wins).
ALIASES = {
    "id": ["id", "part_id", "product_id", "sku_id"],
    "name": ["name", "title", "part_name", "product_name", "item_name"],
    "brand": ["brand", "manufacturer", "make", "part_brand"],
    "category": ["category", "cat", "part_category"],
    "type": ["type", "part_type", "sel_type"],
    "oem": ["oem", "oem_number", "oem_no"],
    "partNumber": ["part_number", "part_no", "partno", "sku"],
}


# ── FNV-1a 32-bit (matches fnv1a32 in src/vectorSidecar.ts) ─────────────────
def fnv1a(data: bytes, seed: int = 0x811C9DC5) -> int:
    h = seed
    for b in data:
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h


def fnv1a_hex(data: bytes) -> str:
    return f"{fnv1a(data):08x}"


# ── BERT WordPiece (matches WordPieceTokenizer in src/minilm.ts) ────────────
def load_vocab(path: str) -> dict:
    vocab = {}
    with open(path, "r", encoding="utf-8") as fh:
        for i, line in enumerate(fh.read().split("\n")):
            tok = line.rstrip("\r")
            if tok and tok not in vocab:
                vocab[tok] = i
    return vocab


def basic_tokenize(text: str):
    lowered = unicodedata.normalize("NFD", (text or "").lower())
    lowered = "".join(ch for ch in lowered if not unicodedata.category(ch).startswith("M"))
    out = []
    for raw in lowered.split():
        cur = ""
        for ch in raw:
            cat = unicodedata.category(ch)
            if cat.startswith("P"):
                if cur:
                    out.append(cur)
                    cur = ""
                out.append(ch)
            elif cat.startswith("C"):
                if cur:
                    out.append(cur)
                    cur = ""
            else:
                cur += ch
        if cur:
            out.append(cur)
    return out


def wordpiece(token: str, vocab: dict):
    if len(token) > 100:
        return ["[UNK]"]
    pieces, start = [], 0
    while start < len(token):
        end, found = len(token), None
        while start < end:
            sub = ("##" if start else "") + token[start:end]
            if sub in vocab:
                found = sub
                break
            end -= 1
        if found is None:
            return ["[UNK]"]
        pieces.append(found)
        start = end
    return pieces


def encode(text: str, vocab: dict, max_len: int = MAX_LEN):
    pieces = []
    for tok in basic_tokenize(text):
        pieces.extend(wordpiece(tok, vocab))
    budget = max_len - 2
    ids = [vocab.get("[CLS]", 101)]
    ids.extend(vocab.get(p, vocab.get("[UNK]", 100)) for p in pieces[:budget])
    ids.append(vocab.get("[SEP]", 102))
    return ids


def embed_batch(session, tokenizer_ids, texts, batch=16):
    import numpy as np
    from onnxruntime import OrtValue

    out = np.zeros((len(texts), DIM), dtype=np.float32)
    for start in range(0, len(texts), batch):
        chunk = [tokenizer_ids(t) for t in texts[start:start + batch]]
        seq = max(len(c) for c in chunk)
        ids = np.zeros((len(chunk), seq), dtype=np.int64)
        mask = np.zeros((len(chunk), seq), dtype=np.int64)
        for i, c in enumerate(chunk):
            ids[i, : len(c)] = c
            mask[i, : len(c)] = 1
        feeds = {
            "input_ids": OrtValue.ortvalue_from_numpy(ids),
            "attention_mask": OrtValue.ortvalue_from_numpy(mask),
            "token_type_ids": OrtValue.ortvalue_from_numpy(np.zeros_like(ids)),
        }
        hidden = session.run(None, feeds)[0]
        m = mask[:, :, None].astype(np.float32)
        pooled = (hidden * m).sum(axis=1) / np.maximum(m.sum(axis=1), 1e-9)
        norms = np.linalg.norm(pooled, axis=1, keepdims=True)
        out[start:start + len(chunk)] = pooled / np.maximum(norms, 1e-12)
    return out


def quantize(vec):
    """Per-row symmetric int8 (same rule as quantizeToInt8 in embeddings.ts)."""
    import numpy as np

    mx = float(np.max(np.abs(vec))) if len(vec) else 0.0
    if mx == 0:
        return np.zeros(len(vec), dtype=np.int8), 0.0
    scale = 127.0 / mx
    q = np.clip(np.rint(vec * scale), -127, 127).astype(np.int8)
    return q, mx / 127.0


def pick_column(columns, key):
    lower = {c.lower(): c for c in columns}
    for alias in ALIASES[key]:
        if alias in lower:
            return lower[alias]
    return None


def doc_text(row):
    return " ".join([v.strip() for v in
                     (row["name"], row["brand"], row["category"], row["type"], row["oem"], row["partNumber"])
                     if v and v.strip()])


def stamp_line(row):
    return "\x1f".join([(row[k] or "").strip() for k in ("id", "oem", "partNumber", "name", "brand", "category", "type")]) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True, help="path to the real catalogue.db")
    ap.add_argument("--assets", default=os.path.join(os.path.dirname(__file__), "..", "assets", "embeddings"))
    ap.add_argument("--limit", type=int, default=MAX_ROWS)
    ap.add_argument("--model", default=None)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    assets = os.path.abspath(args.assets)
    model_path = args.model or os.path.join(assets, "model.onnx")
    vocab_path = os.path.join(assets, "vocab.txt")
    for p, what in ((args.db, "catalogue DB"), (model_path, "model.onnx"), (vocab_path, "vocab.txt")):
        if not os.path.exists(p):
            sys.exit(f"missing {what}: {p}")
    if os.path.getsize(model_path) < 5_000_000:
        sys.exit("model.onnx is the placeholder (too small) — run tools/fetch-minilm-model.cjs first")

    import numpy as np  # noqa: F401  (imported for side-effects/validation)
    import onnxruntime as ort

    con = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    cols = [r[1] for r in con.execute("PRAGMA table_info(parts)")]
    if not cols:
        sys.exit("no parts table in this DB")
    keys = {k: pick_column(cols, k) for k in ALIASES}
    if not keys["id"]:
        sys.exit("no id column found in parts")

    sel = ", ".join(f'"{keys[k]}" AS {k}' if keys[k] else f"'' AS {k}" for k in ALIASES)
    rows = [dict(r) for r in con.execute(f"SELECT {sel} FROM parts ORDER BY \"{keys['id']}\" ASC")]
    total = len(rows)
    if total == 0:
        sys.exit("parts table is empty — nothing to embed")
    if total > args.limit:
        print(f"catalogue has {total:,} rows — capped at {args.limit:,} (raise --limit deliberately)")
        rows = rows[: args.limit]
    print(f"rows to embed: {len(rows):,} (catalogue total {total:,})")

    stamp = fnv1a_hex("".join(stamp_line(r) for r in rows).encode("utf-8"))
    vocab = load_vocab(vocab_path)
    session = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
    texts = [doc_text(r) for r in rows]

    vectors = embed_batch(session, lambda t: encode(t, vocab), texts)
    buf = bytearray()
    scales = []
    for v in vectors:
        q, s = quantize(v)
        buf.extend(q.tobytes())
        scales.append(s)
    data = bytes(buf)
    if len(data) > SIDECAR_MAX_BYTES:
        sys.exit(f"sidecar {len(data):,} B exceeds the {SIDECAR_MAX_BYTES:,} B runtime cap")

    manifest = {
        "formatVersion": FORMAT_VERSION,
        "modelId": MODEL_ID,
        "dim": DIM,
        "rows": len(rows),
        "catalogueStamp": stamp,
        "vectorsBytes": len(data),
        "vectorsFnv1a": fnv1a_hex(data),
        "vectorsSha256": hashlib.sha256(data).hexdigest(),
        "generatedAt": "deterministic (no timestamp: re-runs are byte-identical)",
        "docTemplate": "name brand category type oem partNumber",
        "idOrder": "asc",
        "scale": round(max(scales) if scales else 0.0, 8),
        "catalogueRows": total,
        "source": "tools/generate-vectors.py",
    }
    print(f"stamp={stamp} bytes={len(data):,} fnv1a={manifest['vectorsFnv1a']} sha256={manifest['vectorsSha256'][:16]}…")
    if args.dry_run:
        print("dry run — nothing written")
        return
    with open(os.path.join(assets, "vectors.bin"), "wb") as fh:
        fh.write(data)
    with open(os.path.join(assets, "sidecar-manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2)
        fh.write("\n")
    print(f"wrote {os.path.join(assets, 'vectors.bin')} and sidecar-manifest.json")


if __name__ == "__main__":
    main()
