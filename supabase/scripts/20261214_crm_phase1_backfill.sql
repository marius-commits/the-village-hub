-- Reviewed data backfill for the Phase 1 CRM. NOT a migration.
-- Do not run this with the migration files. Do not run it until both of
-- these have been applied and have committed:
--   1. supabase/migrations/20261214100000_crm_phase1_statuses.sql
--   2. supabase/migrations/20261214101000_crm_phase1.sql
-- The WhatsApp trigger file is separate. This script does not depend on it,
-- but the "recompute WhatsApp replies" section is the historical twin of
-- that trigger. Run it once, after reading each section.
--
-- It updates existing rows. It does not delete rows, drop columns, insert
-- leads, or send email or WhatsApp.
--
-- Kind rules, in order:
--   test     first name, last name or company starts with "test",
--            or the email local-part is "test"
--   booking  source is spacebring, spacebring_self_service or repeat_booking
--   internal staff_access email, hello@ / schalk@, or an internal WhatsApp phone
--   enquiry  everything else, including the default already on the column
-- A test wins over booking and internal. A booking stays a booking even when
-- the email is a staff address (it shows on the Bookings tab with an
-- Internal label). Internal is only for rows that are not a booking.
--
-- Phone: a recognised South African number is rewritten to E.164
-- (+27…) in phone and copied to phone_e164. Other numbers are left as typed.

begin;

-- 1. Tag bookings, then internal, then tests (tests overwrite the other two).
update public.leads
set kind = 'booking'
where source in ('spacebring', 'spacebring_self_service', 'repeat_booking')
  and kind is distinct from 'booking';

update public.leads l
set kind = 'internal'
where l.kind = 'enquiry'
  and (
    lower(btrim(l.email)) in (select lower(email) from public.staff_access)
    or lower(btrim(l.email)) in ('hello@villagehub.co.za', 'schalk@villagehub.co.za')
    or (
      public.wa_hd_norm_phone_za(l.phone) is not null
      and public.wa_hd_norm_phone_za(l.phone) in (
        select public.wa_hd_norm_phone_za(c.phone_e164)
        from public.wa_contacts c
        where coalesce(c.is_internal, false)
          and public.wa_hd_norm_phone_za(c.phone_e164) is not null
      )
    )
  );

update public.leads
set kind = 'test'
where (
    coalesce(first_name, '') ~* '^test\M'
    or coalesce(last_name, '') ~* '^test\M'
    or coalesce(company, '') ~* '^test\M'
    or coalesce(email, '') ~* '^test([.+@]|$)'
  )
  and kind is distinct from 'test';

-- 2. Owner email for the legacy "christel" label. Only where that address
-- is actually a staff_access primary key, so the foreign key holds.
update public.leads
set owner_email = s.email
from public.staff_access s
where owner_email is null
  and lower(btrim(owner)) in ('christel', lower(s.email))
  and lower(s.email) = 'christel@villagehub.co.za';

-- 3. Standardise South African phone numbers. Unrecognised numbers stay.
update public.leads
set phone = public.wa_hd_norm_phone_za(phone)
where public.wa_hd_norm_phone_za(phone) is not null
  and phone is distinct from public.wa_hd_norm_phone_za(phone);

update public.leads
set phone_e164 = public.wa_hd_norm_phone_za(phone)
where phone is not null
  and phone_e164 is distinct from public.wa_hd_norm_phone_za(phone);

-- 4. Monthly value mirror, and a stage time for rows that never changed
-- after the column was added.
update public.leads
set value_monthly_zar = won_value_zar
where value_monthly_zar is null
  and won_value_zar is not null;

update public.leads
set stage_changed_at = coalesce(updated_at, created_at)
where stage_changed_at is null;

-- 5. Recompute WhatsApp first response on existing Hub conversations.
-- A qualifying outbound (not rating / wifi / voucher / staff alert, and not
-- failed or deleted) fills first_response_at and moves New to Contacted.
-- Won and Lost are not touched. No other status is moved.
-- This is the catch-up for replies that were sent before the trigger
-- watched outbound messages. It does not insert leads.
with stats as (
  select
    'wa_contact:' || c.id as external_ref,
    public.wa_hd_norm_phone_za(c.phone_e164) as phone,
    min(m.created_at) filter (
      where m.direction = 'out'
        and internal.is_awaiting_outbound(m.template_name, m.send_kind)
        and coalesce(m.status, '') not in ('failed', 'deleted')
    ) as first_out,
    max(m.created_at) filter (
      where m.direction = 'out'
        and internal.is_awaiting_outbound(m.template_name, m.send_kind)
        and coalesce(m.status, '') not in ('failed', 'deleted')
    ) as last_out,
    max(m.created_at) filter (
      where m.direction = 'in'
        and coalesce(m.status, '') not in ('failed', 'deleted')
    ) as last_in
  from public.wa_contacts c
  join public.wa_messages m on m.contact_id = c.id
  where c.kind = 'lead'
    and coalesce(c.is_internal, false) = false
    and coalesce(c.is_test, false) = false
  group by c.id, c.phone_e164
)
update public.leads l
set
  first_response_at = coalesce(l.first_response_at, s.first_out),
  last_contacted_at = case
    when s.last_out is not null and (l.last_contacted_at is null or s.last_out > l.last_contacted_at)
    then s.last_out else l.last_contacted_at
  end,
  last_contact_channel = case
    when s.last_out is not null
     and (l.last_contacted_at is null or s.last_out >= coalesce(l.last_contacted_at, s.last_out))
    then 'whatsapp' else l.last_contact_channel
  end,
  status = case
    when l.status = 'new' and s.last_out is not null then 'contacted'::public.lead_status
    else l.status
  end,
  last_inbound_at = case
    when s.last_in is not null and (l.last_inbound_at is null or s.last_in > l.last_inbound_at)
    then s.last_in else l.last_inbound_at
  end,
  last_activity_at = (
    select max(v)
    from (
      values
        (l.last_activity_at),
        (l.last_contacted_at),
        (s.last_out),
        (s.last_in),
        (coalesce(l.first_response_at, s.first_out))
    ) as t(v)
  )
from stats s
where l.source = 'whatsapp'
  and l.status not in ('won', 'lost')
  and (
    l.external_ref = s.external_ref
    or (
      s.phone is not null
      and public.wa_hd_norm_phone_za(l.phone) = s.phone
    )
  );

-- Rows the WhatsApp pass did not touch: activity is the latest contact,
-- inbound, or the day the lead was created. updated_at is not used, because
-- the statement above just moved it.
update public.leads
set last_activity_at = (
  select max(v)
  from (
    values (last_contacted_at), (last_inbound_at), (first_response_at), (created_at)
  ) as t(v)
)
where last_activity_at is null;

commit;

-- Read this back before you trust it. Expect bookings and tests off
-- kind = 'enquiry', and WhatsApp rows that already have an outbound reply
-- to be Contacted with first_response_at set.
-- select kind, source, status, count(*) from public.leads group by 1, 2, 3 order by 1, 2, 3;
