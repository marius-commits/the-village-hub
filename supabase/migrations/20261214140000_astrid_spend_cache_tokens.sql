-- Additive only. Adds cache-token columns and a 6-argument overload.
-- The existing 4-argument astrid_add_spend stays, so a caller that has not
-- been updated still increments the day's spend.

alter table public.astrid_daily_spend
  add column if not exists cache_read_tokens integer not null default 0,
  add column if not exists cache_creation_tokens integer not null default 0;

create or replace function public.astrid_add_spend(
  p_day date,
  p_zar numeric,
  p_in integer,
  p_out integer,
  p_cache_read integer,
  p_cache_create integer
)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  total numeric;
begin
  insert into public.astrid_daily_spend as s (day, zar, calls, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, updated_at)
  values (p_day, coalesce(p_zar, 0), 1, coalesce(p_in, 0), coalesce(p_out, 0), coalesce(p_cache_read, 0), coalesce(p_cache_create, 0), now())
  on conflict (day) do update
    set zar = s.zar + excluded.zar,
        calls = s.calls + 1,
        input_tokens = s.input_tokens + excluded.input_tokens,
        output_tokens = s.output_tokens + excluded.output_tokens,
        cache_read_tokens = s.cache_read_tokens + excluded.cache_read_tokens,
        cache_creation_tokens = s.cache_creation_tokens + excluded.cache_creation_tokens,
        updated_at = now()
  returning s.zar into total;
  return total;
end;
$$;

revoke all on function public.astrid_add_spend(date, numeric, integer, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.astrid_add_spend(date, numeric, integer, integer, integer, integer) to service_role;
