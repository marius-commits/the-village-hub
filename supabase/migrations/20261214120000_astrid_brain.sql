-- Astrid retrieval, persistent rate limit and daily spend.
-- Apply in the Supabase project before the nightly refresh and the spend cap
-- can persist across function instances. Service role bypasses RLS.

create table if not exists public.assistant_chunks (
  id bigserial primary key,
  source text not null,
  url text,
  title text,
  content text not null,
  content_hash text,
  kind text not null default 'page',
  updated_at timestamptz not null default now()
);
create index if not exists assistant_chunks_source on public.assistant_chunks (source);

create table if not exists public.assistant_price_flags (
  id bigserial primary key,
  source text not null,
  old_text text,
  new_text text,
  status text not null default 'pending',
  created_at timestamptz not null default now()
);

create table if not exists public.astrid_daily_spend (
  day date primary key,
  zar numeric not null default 0,
  calls integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.astrid_rate_hits (
  bucket text primary key,
  hits integer not null default 0,
  window_start timestamptz not null default now()
);

alter table public.assistant_chunks enable row level security;
alter table public.assistant_price_flags enable row level security;
alter table public.astrid_daily_spend enable row level security;
alter table public.astrid_rate_hits enable row level security;
