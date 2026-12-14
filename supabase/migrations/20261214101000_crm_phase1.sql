-- Phase 1 CRM columns, indexes, a read-only board view, and a wider
-- leads_touch. Additive only: new columns, new indexes, one view, and a
-- replacement of leads_touch that keeps every rule it already had.
--
-- Apply 20261214100000_crm_phase1_statuses.sql first and let it commit.
-- Do not run the backfill script as part of this file. Nothing here updates
-- existing lead rows, drops a column, renames a column, or sends mail.
--
-- leads_instant_alert, record_self_service_lead, the Spacebring ingest and
-- both digests are untouched. New inserts still default kind to 'enquiry',
-- so a booking row is still inserted the same way. The admin treats booking
-- sources as bookings even before the backfill sets kind.
--
-- Safe to deploy the new admin before this file is applied: the page retries
-- without these columns.

begin;

alter table public.leads
  add column if not exists kind text not null default 'enquiry',
  add column if not exists owner_email text,
  add column if not exists stage_changed_at timestamptz,
  add column if not exists board_position numeric,
  add column if not exists value_monthly_zar numeric,
  add column if not exists lost_reason_code text,
  add column if not exists phone_e164 text,
  add column if not exists snoozed_until timestamptz,
  add column if not exists spacebring_customer_ref text,
  add column if not exists last_inbound_at timestamptz,
  add column if not exists last_activity_at timestamptz;

-- Stored lowercase email for matching. Null stays null. Not unique:
-- one person can have more than one lead until a later merge.
alter table public.leads
  add column if not exists email_norm text
  generated always as (lower(btrim(email))) stored;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'leads_kind_chk'
  ) then
    alter table public.leads
      add constraint leads_kind_chk
      check (kind in ('enquiry', 'booking', 'test', 'internal'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'leads_lost_reason_code_chk'
  ) then
    alter table public.leads
      add constraint leads_lost_reason_code_chk
      check (
        lost_reason_code is null
        or lost_reason_code in (
          'price', 'location', 'timing', 'no_response',
          'went_elsewhere', 'spam', 'duplicate', 'other'
        )
      );
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'leads_owner_email_fkey'
  ) then
    alter table public.leads
      add constraint leads_owner_email_fkey
      foreign key (owner_email) references public.staff_access (email)
      on delete set null
      on update cascade;
  end if;
end
$$;

comment on column public.leads.kind is
  'enquiry (sales board), booking (Spacebring self-service or repeat), test, or internal. Default enquiry so existing inserts stay valid.';
comment on column public.leads.owner_email is
  'Staff owner. The older owner text column is still written for the current page.';
comment on column public.leads.stage_changed_at is
  'When status last changed. Set by leads_touch.';
comment on column public.leads.board_position is
  'Order of a card inside its column. Null sorts with created_at.';
comment on column public.leads.value_monthly_zar is
  'Expected or won monthly value in rand. won_value_zar remains the value the current page writes.';
comment on column public.leads.lost_reason_code is
  'price, location, timing, no_response, went_elsewhere, spam, duplicate, other. lost_reason keeps the words.';
comment on column public.leads.phone_e164 is
  'South African E.164 from wa_hd_norm_phone_za. The original phone text is kept.';
comment on column public.leads.last_inbound_at is
  'When the customer last wrote. Used for the customer-waiting badge.';
comment on column public.leads.last_activity_at is
  'Last staff or customer activity. Used for the stale badge.';

create index if not exists leads_phone_e164_idx on public.leads (phone_e164);
create index if not exists leads_email_norm_idx on public.leads (email_norm);
create index if not exists leads_kind_status_idx on public.leads (kind, status);
create index if not exists leads_owner_email_idx on public.leads (owner_email);

-- Same rules as before, plus phone_e164 and stage_changed_at.
-- first_response_at is still stamped only when a row leaves "new" with no
-- response time of its own. won_at is still stamped the first time status
-- becomes won. updated_at still moves on every write.
create or replace function public.leads_touch()
returns trigger
language plpgsql
set search_path to public, pg_temp
as $$
begin
  new.updated_at := now();

  if tg_op = 'INSERT' then
    new.phone_e164 := public.wa_hd_norm_phone_za(new.phone);
    if new.stage_changed_at is null then
      new.stage_changed_at := coalesce(new.created_at, now());
    end if;
    return new;
  end if;

  if new.phone is distinct from old.phone then
    new.phone_e164 := public.wa_hd_norm_phone_za(new.phone);
  end if;

  if new.status is distinct from old.status then
    if old.status = 'new' and new.first_response_at is null then
      new.first_response_at := now();
    end if;
    if new.status = 'won' and new.won_at is null then
      new.won_at := now();
    end if;
    new.stage_changed_at := now();
  end if;

  return new;
end;
$$;

comment on function public.leads_touch() is
  'Sets updated_at, stamps first_response_at when a new lead is progressed with no response time, stamps won_at, and fills phone_e164 and stage_changed_at.';

create or replace view public.v_crm_board
with (security_invoker = true) as
select
  l.*,
  (l.status = 'new' and l.first_response_at is null) as awaiting_first_reply,
  (
    l.last_inbound_at is not null
    and l.first_response_at is not null
    and (
      l.last_contacted_at is null
      or l.last_inbound_at > l.last_contacted_at
    )
  ) as customer_waiting
from public.leads l
where l.kind = 'enquiry';

comment on view public.v_crm_board is
  'Enquiry rows for the sales board, with first-reply and customer-waiting flags. security_invoker so leads RLS still applies. The admin page does not depend on this view.';

revoke all on public.v_crm_board from public, anon;
grant select on public.v_crm_board to authenticated, service_role;

commit;
