# Embeddings evaluation — Hashmi catalogue search (v1.2.0 → v1.2.5)

> **v1.2.5 change (crash fix): embeddings are OPT-IN and page-scoped.**
> The reranker used to be built on the first ≥2-character search, which could
> pull in a 23 MB model, a catalogue stamp scan and an ONNX session on the
> scroll path. Now:
> * the model is **off by default** — `shouldUseEmbeddings()` in
>   `src/searchWindow.ts` gates it on the persisted `search_embeddings` user
>   setting (`src/screens/Catalogue.tsx` toggle, default `0`);
> * while off, `semanticRerankerFor()` returns `undefined` before touching any
>   asset, vector or catalogue row — search stays plain SQL + Search v2;
> * when on, embeddings re-rank **only the current page (≤30 rows)** and
>   `getCatalogueStamp()` is read in 2,000-row chunks (no 106k-row fetch);
> * turning the toggle off (or leaving Search) disposes the native session.
> Everything below remains true about the asset contract and the guards.

## Verdict: DEFERRED on-device embeddings; OPTIONAL online pgvector hook shipped dormant

What actually runs in v1.2.0 is the deterministic semantic layer in
`src/semantic.ts` (Hinglish/English parser, synonym dictionary, FTS5
expansion, bounded fuzzy re-ranking, fitment-aware scoring with
why-matched reasons). No AI model runs on the phone and nothing in the UI
claims otherwise.

## Why on-device MiniLM-class embeddings are deferred

Rough, honest numbers for a quantized MiniLM-L6-style model (384-dim,
all-MiniLM-L6-v2 class) on a low-end Android phone (2–3 GB RAM, Expo RN):

| Component | Size / cost |
|---|---|
| Quantized int8 ONNX model | ~23 MB (fp32 ~90 MB) — APK grows by this much |
| ONNX Runtime native libs (RN) | ~15–30 MB native, plus a custom dev build (not Expo Go) |
| Precomputed vectors for 89,084 parts (int8, 384-dim) | ~34 MB binary, shipped inside the catalogue DB or a sidecar file |
| Vector index | sqlite-vss / custom scan: linear scan over 89k×384 int8 ≈ 34M MACs/query — fine (~10–30 ms), but needs a native extension module |
| Query embedding latency | ~50–200 ms per query on low-end CPU (int8, 4 threads) |
| First-run cost | Bundled vectors avoid embedding 89k docs on device (that would take tens of minutes — never do this) |

So the *runtime* cost would be acceptable, but the blockers are packaging:
a native vector-search module and an ONNX runtime require a custom EAS
build, +35–55 MB binary size, and a second large precomputed artifact to
keep in sync with catalogue.db.gz. Expected quality gain over the current
synonym+FTS+fuzzy layer for this vocabulary (Indian auto parts, vehicle
names, part numbers) is modest — exact OEM/part-number lookups and
fitment ranking already dominate real queries.

**Revisit when:** the catalogue ships a release with a precomputed
`parts_vec` sidecar, and the app moves to custom dev builds. Estimated
effort then: 2–4 days including low-end device QA.

## Exact integration point (when un-deferring)

1. `src/catalogue.ts` → `searchCatalogueSemantic()` — insert a vector
   candidate leg between the FTS candidate fetch and `rankCatalogueParts`:
   embed the parsed query (not the raw string), fetch top-200 by cosine
   distance from the sidecar, merge into the candidate set with a
   `vector` score contribution in `src/semantic.ts`.
2. `src/semantic.ts` → `rankCatalogueParts()` — add a `vectorScore`
   option; keep exact-OEM/fitment dominance unchanged.
3. Extraction: `ensureCatalogue()` gains a second artifact
   (`vectors.bin.gz`) with the same marker/validate/rename flow.

## Supabase pgvector (online enhancement) — shipped, dormant

- `supabase/catalogue-vector-migration.sql` creates the `pgvector`
  extension (run once in the SQL editor; requires the extension to be
  enabled on the project), a `catalogue_embeddings` table
  (part_id, embedding vector(384), updated_at) with RLS (authenticated
  read), and a `match_catalogue(query_text, match_count)` RPC mirroring
  the offline row shape. It returns **no rows until embeddings are
  generated server-side** (e.g. pg_cron + an Edge Function calling an
  embedding API over catalogue rows uploaded once by the shop owner).
- Client: `searchCatalogueOnlineVector()` in `src/catalogue.ts` — called
  fire-and-forget from the Catalogue screen; returns `[]` unless Supabase
  is configured and a user is signed in; can never block or alter offline
  search. Results (when they exist) are shown as a count note only.
- Nothing uploads shop data for this feature; the catalogue is global
  reference data, so embeddings can be generated once, centrally.

## v123 update (2026-12-28): guarded adapter shipped; fallback enhanced; model still NOT bundled

- `src/embeddings.ts` now carries the guarded adapter: an `Embedder`
  contract, int8 quantize/cosine helpers, a bounded + versioned vector
  index (invalidation = new catalogue stamp), a hybrid fusion helper that
  pins exact part-number matches first, a per-query timeout, and
  `resolveSearchMode(env)` — embeddings activate ONLY when every guard
  passes (kill-switch off, model asset 5–32 MB, dev-build ONNX/TFLite
  runtime linked, ≤120,000 precomputed vector rows, model+vectors within
  the 220 MB RAM budget). The test suite exercises the switching with a
  clearly-labelled mock embedder (plumbing proof only, not accuracy).
- **Active mode today: `fallback`** (no asset bundled, no runtime linked).
  The catalogue screen shows the resolver's mode label, so the UI never
  claims "AI embeddings" while the model is not running.
- The fallback itself was strengthened in `src/semantic.ts`: symptom
  intents ("gaadi thandi nahi ho rahi" → radiator/thermostat/cooling-fan/
  water-pump hint; AC variant → compressor/condenser/…) add a small
  labelled "Symptom hint" boost (+40, below every explicit-signal tier),
  plus common misspelling aliases ("brek pad", "break pad").
- Storage maths (int8, 384 B/row): 89,084 vectors ≈ 34.2 MB;
  106,227 vectors ≈ 40.8 MB. Model: all-MiniLM-L6-v2, Apache-2.0,
  int8 ONNX ≈ 23 MB (verify the exact asset byte size at bundle time).
- To enable for real (owner, on a build machine): (1) custom dev build
  (not Expo Go) with ONNX Runtime or TFLite linked; (2) bundle the int8
  ONNX asset and pass its true byte size + `runtimeAvailable: true` +
  precomputed row count into `defaultEmbeddingEnv()`; (3) precompute
  vectors OFF-device (never embed ~10⁵ docs on the phone) and ship them
  as a versioned sidecar keyed to the catalogue stamp; (4) measure
  query latency/RAM on the lowest-end target phone before flipping.

## v124 update (2026-12-28): real MiniLM path implemented, still OFF until the owner fetches the model

The full real-model path now exists in source. Nothing is claimed about device
behaviour until the owner runs it on a phone — see "Verified vs NOT verified".

### What is now in the tree
| file | role |
|---|---|
| `src/minilm.ts` | WordPiece tokenizer (vocab-driven, `[CLS]`/`[SEP]`, `MINILM_MAX_LEN=256`), mean pooling, L2 normalization, `OnnxEmbedder` (lazy **shared** session, 256-entry query LRU, `dispose()`, every failure → `null`) |
| `src/vectorSidecar.ts` | sidecar manifest validation, chunked loader with FNV-1a check, RAM/size maths, `rerankWithEmbeddings` (prefilter-rerank) |
| `src/embeddingSearch.ts` | runtime glue: `planEmbeddingLoad()` (pure, tested) + lazy asset probe, model FNV check, vocab load, sidecar load; `semanticRerankerFor(query)`; `embeddingStatusLabel()` |
| `src/embeddings.ts` | v123 guards unchanged + `EMBEDDING_ASSETS` (pinned commit/sizes/hashes) + `resolveSearchModeFull()` |
| `tools/fetch-minilm-model.cjs` | downloads the pinned int8 ONNX model, verifies size + SHA-256 + FNV-1a, writes nothing on mismatch |
| `tools/generate-vectors.py` | embeds the real `catalogue.db` offline into `vectors.bin` + `sidecar-manifest.json` (deterministic, idempotent) |
| `assets/embeddings/` | real `vocab.txt` (231,508 B) + real `config.json`/`tokenizer_config.json`; **placeholder** `model.onnx`/`vectors.bin`/`sidecar-manifest.json`; Apache-2.0 licence + attribution |

### Asset contract (all verified against the real artifact on 2026-12-28)
Pinned commit `1110a243fdf4706b3f48f1d95db1a4f5529b4d41`
(`sentence-transformers/all-MiniLM-L6-v2`, Apache-2.0):

| file | bytes | SHA-256 | runtime check |
|---|---|---|---|
| `onnx/model_qint8_arm64.onnx` → `assets/embeddings/model.onnx` | 23,026,053 | `4278337fd0ff…902474` | size ∈ [5 MB, 32 MB] **and** FNV-1a `f68f426b` |
| `vocab.txt` | 231,508 | `07eced37…2038a3` | ≥1,000 tokens parsed |
| `config.json` / `tokenizer_config.json` | 612 / 350 | pinned in `EMBEDDING_ASSETS` | reference only |

The app verifies FNV-1a (32-bit, chunked 4 MB reads) on device instead of
SHA-256 so a 23 MB hash never blocks the JS thread; SHA-256 is enforced at
fetch time by the script. A wrong, truncated, oversized or missing file keeps
the app on Search v2 with a specific reason on screen.

### Sidecar format
`vectors.bin` = int8, row-major, 384 B/row, rows in `ORDER BY id ASC` (the
exact order `getCatalogueStamp()` hashes). Manifest fields: `formatVersion`,
`modelId`, `dim`, `rows`, `catalogueStamp`, `vectorsBytes`, `vectorsFnv1a`,
`vectorsSha256`, `generatedAt`, `docTemplate`, `idOrder`, `scale`.
Embedded text per row: `name brand category type oem partNumber`.
Any catalogue change alters the stamp → sidecar refused as stale.

### Owner enable steps (in order)
1. `node tools/fetch-minilm-model.cjs` — writes the real 23 MB `model.onnx`
   (aborts on checksum mismatch).
2. `python3 tools/generate-vectors.py --db /path/to/real/catalogue.db` —
   writes `vectors.bin` + `sidecar-manifest.json` (needs `pip install
   onnxruntime numpy`; the 3,000-row lab run took ~7 s on a desktop CPU).
3. `npx expo prebuild --clean && eas build --profile development --platform android`
   — dev client with `expo-dev-client` + `onnxruntime-react-native`.
4. Run on the **lowest-end target phone**, search a few part types, and record
   first-query latency, steady-state query latency and peak RSS.
5. Only then consider a release build. `extra.embeddingsKillSwitch: true` in
   `app.json` forces the Search v2 fallback even with everything bundled.

### Verified vs NOT verified
- **Verified in this workspace:** tokenizer/pooling/normalization maths, int8
  quantize/cosine, manifest + checksum + stamp validation, RAM/size guard
  boundaries, rerank invariants (exact code pinned, part-type gate
  un-overridable), fallback on every failure mode, kill-switch, and the
  generator/fetcher against the **real** model + a real SQLite DB
  (cross-language stamp and FNV-1a match; "oil filter" → Oil Filter rows at
  cosine 0.72 in the lab).
- **NOT verified:** real ONNX inference on a phone, real-model search quality
  on the shop's catalogue, and phone RAM/latency. No claim is made for any of
  these. Until step 3–4 are done the app runs the v123 Search v2 path.
