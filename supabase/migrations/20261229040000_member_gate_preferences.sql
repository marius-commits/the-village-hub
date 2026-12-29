-- Per-member estate gate preference. A yes is remembered for later bookings
-- on the website and in Spacebring. Service role only.

create table if not exists public.member_gate_preferences (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  answered_at timestamptz not null default now(),
  spacebring_customer_id text,
  phone_e164 text,
  email text,
  needs_gate_access boolean not null,
  source text not null default 'unknown',
  constraint member_gate_preferences_identity check (
    spacebring_customer_id is not null or phone_e164 is not null or email is not null
  )
);

create unique index if not exists member_gate_preferences_customer_uidx
  on public.member_gate_preferences (spacebring_customer_id)
  where spacebring_customer_id is not null;
create unique index if not exists member_gate_preferences_phone_uidx
  on public.member_gate_preferences (phone_e164)
  where phone_e164 is not null;
create unique index if not exists member_gate_preferences_email_uidx
  on public.member_gate_preferences (email)
  where email is not null;

alter table public.member_gate_preferences enable row level security;

alter table public.wa_wifi_vouchers
  add column if not exists gate_ask boolean not null default false;
alter table public.wa_wifi_vouchers
  add column if not exists gate_needed boolean not null default false;

revoke all on table public.member_gate_preferences from public, anon, authenticated;
grant select, insert, update on table public.member_gate_preferences to service_role;

-- Staff: set a member's preference and queue gate jobs for upcoming paid bookings.
-- Run in the SQL editor as postgres / service role. Example:
--   select public.staff_set_gate_preference(true, null, '0834447080', 'guest@example.co.za');
create or replace function public.staff_set_gate_preference(
  p_needs boolean,
  p_customer_id text default null,
  p_phone text default null,
  p_email text default null,
  p_source text default 'staff'
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_phone text;
  v_email text;
  v_row public.member_gate_preferences%rowtype;
  v_jobs integer := 0;
  r record;
  v_first text;
  v_last text;
  v_start date;
  v_end date;
  v_days integer;
begin
  if p_needs is null then
    raise exception 'p_needs must be true or false';
  end if;
  v_phone := public.wa_hd_norm_phone_za(regexp_replace(coalesce(p_phone, ''), '[\s]', '', 'g'));
  if v_phone is null and p_phone is not null and regexp_replace(p_phone, '[^0-9+]', '', 'g') ~ '^\+[0-9]{10,15}$' then
    v_phone := regexp_replace(p_phone, '[^0-9+]', '', 'g');
  end if;
  v_email := nullif(lower(btrim(coalesce(p_email, ''))), '');
  if p_customer_id is null and v_phone is null and v_email is null then
    raise exception 'give a Spacebring customer id, phone or email';
  end if;

  select * into v_row
    from public.member_gate_preferences
   where (p_customer_id is not null and spacebring_customer_id = p_customer_id)
      or (v_phone is not null and phone_e164 = v_phone)
      or (v_email is not null and email = v_email)
   order by updated_at desc
   limit 1;

  if v_row.id is null then
    insert into public.member_gate_preferences (
      spacebring_customer_id, phone_e164, email, needs_gate_access, source, answered_at, updated_at
    ) values (
      nullif(btrim(coalesce(p_customer_id, '')), ''), v_phone, v_email, p_needs, coalesce(p_source, 'staff'), now(), now()
    ) returning * into v_row;
  else
    update public.member_gate_preferences
       set needs_gate_access = p_needs,
           source = coalesce(p_source, 'staff'),
           answered_at = now(),
           updated_at = now(),
           spacebring_customer_id = coalesce(nullif(btrim(coalesce(p_customer_id, '')), ''), spacebring_customer_id),
           phone_e164 = coalesce(v_phone, phone_e164),
           email = coalesce(v_email, email)
     where id = v_row.id
     returning * into v_row;
  end if;

  if p_needs then
    for r in
      select *
        from public.wa_wifi_vouchers w
       where w.is_test = false
         and w.booking_ref not like 'TEST-%'
         and w.payment_state in ('paid', 'free')
         and w.status not in ('cancelled', 'canceled', 'revoked', 'revoke_requested', 'skipped')
         and (w.booking_end is null or w.booking_end > now())
         and (
           (v_row.spacebring_customer_id is not null and w.spacebring_customer_id = v_row.spacebring_customer_id)
           or (v_row.phone_e164 is not null and w.contact_phone = v_row.phone_e164)
           or (v_row.email is not null and lower(w.contact_email) = v_row.email)
         )
    loop
      v_first := split_part(coalesce(nullif(btrim(r.member_name), ''), 'Guest'), ' ', 1);
      v_last := nullif(btrim(substr(coalesce(r.member_name, ''), length(v_first) + 1)), '');
      if v_last is null then v_last := 'Guest'; end if;
      v_start := (r.booking_start at time zone 'Africa/Johannesburg')::date;
      v_end := (r.booking_end at time zone 'Africa/Johannesburg')::date;
      v_days := greatest(1, least(5, (v_end - v_start) + 1));
      insert into public.gate_code_jobs (
        booking_ref, source, person_index, first_name, last_name, phone, email,
        start_date, days, validity, is_test, delivery
      ) values (
        r.booking_ref, 'staff_preference', 1, v_first, v_last, r.contact_phone, r.contact_email,
        v_start, v_days, case when v_days <= 1 then '24 Hours' else v_days || ' Days' end, false,
        case when r.email_status = 'sent' then '{}'::jsonb else jsonb_build_object('hold_for_confirmation', true) end
      )
      on conflict (booking_ref, person_index) do nothing;
      if found then v_jobs := v_jobs + 1; end if;
    end loop;
  end if;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'needs_gate_access', v_row.needs_gate_access,
    'jobs_created', v_jobs
  );
end;
$$;

revoke all on function public.staff_set_gate_preference(boolean, text, text, text, text) from public, anon, authenticated;
grant execute on function public.staff_set_gate_preference(boolean, text, text, text, text) to service_role;
