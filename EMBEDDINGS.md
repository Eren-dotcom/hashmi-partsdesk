# Embeddings evaluation — Hashmi catalogue search (v1.2.0)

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
