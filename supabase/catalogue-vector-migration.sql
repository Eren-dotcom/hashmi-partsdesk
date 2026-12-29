-- ── Optional ONLINE catalogue vector search (pgvector) ───────────────────────
-- Run ONCE in Supabase → SQL Editor, after schema.sql / catalog-migration.sql.
-- Hashmi's offline catalogue search works fully without this file. This is an
-- optional enhancement: server-side embeddings for the bundled catalogue,
-- queried only when a user is signed in (see EMBEDDINGS.md).
--
-- It returns NO rows until embeddings are generated server-side (e.g. an Edge
-- Function over catalogue rows uploaded once by the owner). The app's client
-- hook (searchCatalogueOnlineVector in src/catalogue.ts) no-ops gracefully
-- until then — offline search is never blocked by this.

create extension if not exists vector;

create table if not exists public.catalogue_embeddings (
  part_id text primary key,              -- catalogue parts.id (as text)
  oem text not null default '',
  part_number text not null default '',
  name text not null default '',
  brand text not null default '',
  category text not null default '',
  price numeric not null default 0,
  mrp numeric not null default 0,
  image_url text not null default '',
  source text not null default '',
  embedding vector(384) not null,        -- MiniLM-class dimension
  updated_at bigint not null default 0   -- epoch-ms, matches app convention
);

alter table public.catalogue_embeddings enable row level security;

drop policy if exists catalogue_embeddings_select on public.catalogue_embeddings;
create policy catalogue_embeddings_select
  on public.catalogue_embeddings for select
  to authenticated
  using (true);
-- No insert/update/delete policies for authenticated users: embeddings are
-- written only by service-role jobs (offline generation pipeline).

create index if not exists catalogue_embeddings_embedding_idx
  on public.catalogue_embeddings
  using ivfflat (embedding vector_l2_ops)
  with (lists = 100);

-- Mirrors the offline catalogue row shape so the client can map it 1:1.
create or replace function public.match_catalogue(query_text text, match_count int default 10)
returns table (
  id text, name text, brand text, category text, oem text, part_number text,
  barcode text, price numeric, mrp numeric, image text, source text,
  fitment_text text, description text, similarity double precision
)
language sql
stable
as $$
  -- Dormant until the embedding column is populated AND a query embedding is
  -- supplied by the calling Edge Function. The app's client currently calls
  -- this RPC with text only; with no server-side embedding step wired, it
  -- intentionally returns zero rows rather than fake matches.
  select null::text, null::text, null::text, null::text, null::text, null::text,
         null::text, null::numeric, null::numeric, null::text, null::text,
         null::text, null::text, null::double precision
  where false;
$$;
