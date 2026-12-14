-- HD-91 Phase A (14 Dec 2026, Hub Desk): automatic My Estate Life visitor gate passes.
-- Additive only: two NEW tables, one NEW private bucket, one NEW secret getter. Nothing existing is altered.
create table if not exists public.gate_code_jobs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  booking_ref text not null,               -- Spacebring booking id, website reference, or TEST-...
  source text not null default 'manual',   -- website_desk | website_boardroom | spacebring | test | manual
  person_index integer not null default 1, -- 1 = booker, 2.. = extra people on the booking
  first_name text not null,
  last_name text not null,
  phone text,                              -- visitor's number as typed into My Estate Life (local 0XXXXXXXXX)
  email text,
  start_date date not null,                -- first day of access (SAST); pass starts 00:00 SAST
  days integer not null default 1 check (days between 1 and 5),
  validity text not null default '24 Hours', -- '24 Hours' or '2 Days'..'5 Days' (My Estate Life options)
  status text not null default 'queued' check (status in ('queued','running','ready','failed','cancelled','manual')),
  attempts integer not null default 0,
  revyl_task_id text,
  revyl_report_url text,
  code text,
  pass_validity text,
  pass_image_path text,                    -- gate-passes bucket object path
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  notified_at timestamptz,
  delivery jsonb not null default '{}'::jsonb,
  is_test boolean not null default false,
  unique (booking_ref, person_index)
);
create index if not exists gate_code_jobs_status_idx on public.gate_code_jobs (status, created_at);
alter table public.gate_code_jobs enable row level security;  -- no policies: service role only

create table if not exists public.gate_code_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.gate_code_settings enable row level security;  -- no policies: service role only

insert into public.gate_code_settings (key, value) values
  ('config', jsonb_build_object(
     'enabled', true,
     'paused', false,
     'pause_reason', null,
     'revyl_test_id', '02a18615-ac58-458f-87ea-83b763e631c0',
     'mel_email', 'marius@brick-field.co.za',
     'max_attempts', 1,
     'run_timeout_minutes', 20,
     'alert_to', jsonb_build_array('christel@villagehub.co.za'),
     'alert_cc', jsonb_build_array('hello@villagehub.co.za'),
     'test_phone', '0827568081',
     'test_email', 'marius@brick-field.co.za'))
on conflict (key) do nothing;

insert into storage.buckets (id, name, public) values ('gate-passes', 'gate-passes', false)
on conflict (id) do nothing;

create or replace function public.gate_get_secret(p_name text)
 returns text language sql stable security definer set search_path to 'public','pg_temp'
as $$
  select decrypted_secret from vault.decrypted_secrets
   where name = p_name and p_name in ('revyl_api_key')
   order by created_at desc limit 1;
$$;
revoke all on function public.gate_get_secret(text) from public, anon, authenticated;
grant execute on function public.gate_get_secret(text) to service_role;
