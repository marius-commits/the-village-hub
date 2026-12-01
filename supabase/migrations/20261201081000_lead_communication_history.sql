-- Read-only communication history for one lead.
--
-- Unions the message stores that already exist and matches them to the lead
-- by normalised South African phone (E.164) and lowercase email.
-- Nothing here sends, updates, or deletes a message.
--
-- Callable only by an approved staff session. anon has no execute grant,
-- and the body refuses anyone is_approved_staff() does not recognise.

create or replace function public.lead_communication_history(p_lead_id uuid)
returns table (
  lead_id uuid,
  ts timestamptz,
  channel text,
  direction text,
  subject_or_preview text,
  body text,
  status text,
  source text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_lead_id is null then
    return;
  end if;

  if not public.is_approved_staff() then
    raise exception 'not authorised' using errcode = '42501';
  end if;

  return query
  with lead as (
    select
      l.id,
      public.wa_hd_norm_phone_za(l.phone) as phone,
      nullif(lower(btrim(l.email)), '') as email
    from public.leads l
    where l.id = p_lead_id
  ),
  matched_contacts as (
    select distinct c.id
    from public.wa_contacts c
    cross join lead l
    where (l.phone is not null and public.wa_hd_norm_phone_za(c.phone_e164) = l.phone)
       or (l.email is not null and nullif(lower(btrim(c.email)), '') = l.email)
  ),
  history as (
    -- WhatsApp inbox (in and out) and logged email: rating alerts to hello@
    -- and the guest thank-you / system emails the sender wrote into this log.
    -- wa_messages is the same text as these rows (matched on wa_message_id),
    -- so it is not unioned again.
    select
      l.id as lead_id,
      g.at as ts,
      g.channel,
      case g.direction
        when 'in' then 'inbound'
        when 'out' then 'outbound'
        else g.direction
      end as direction,
      left(regexp_replace(coalesce(g.body, ''), '\s+', ' ', 'g'), 180) as subject_or_preview,
      left(coalesce(g.body, ''), 8000) as body,
      coalesce(g.status, '') as status,
      'wa_message_log'::text as source
    from public.wa_message_log g
    cross join lead l
    where g.channel in ('whatsapp', 'email')
      and (
        g.lead_id = l.id
        or g.contact_id in (select matched_contacts.id from matched_contacts)
      )

    union all

    -- Sent queue rows that never received a log line. Drafts and rows still
    -- waiting for approval are not messages that were sent.
    select
      l.id,
      coalesce(q.approved_at, q.created_at),
      'whatsapp',
      'outbound',
      left(regexp_replace(coalesce(q.rendered_text, q.template_name, ''), '\s+', ' ', 'g'), 180),
      left(coalesce(q.rendered_text, ''), 8000),
      coalesce(q.status, ''),
      'wa_message_queue'
    from public.wa_message_queue q
    cross join lead l
    where q.status = 'sent'
      and q.channel = 'whatsapp'
      and (
        q.lead_id = l.id
        or q.contact_id in (select matched_contacts.id from matched_contacts)
      )
      and not exists (
        select 1 from public.wa_message_log g where g.queue_id = q.id
      )

    union all

    -- Staff "Emailed" / "WhatsApped" taps. Calls and status notes stay off
    -- this timeline; they are not a message from either inbox.
    select
      e.lead_id,
      e.at,
      case
        when e.detail ~* 'whatsapp' then 'whatsapp'
        else 'email'
      end,
      'outbound',
      left(coalesce(e.detail, ''), 180),
      left(coalesce(e.detail, ''), 8000),
      'logged',
      'lead_events'
    from public.lead_events e
    join lead l on l.id = e.lead_id
    where e.kind = 'contact'
      and e.detail ~* 'email|whatsapp'

    union all

    select
      l.id,
      e.created_at,
      'email',
      'outbound',
      'System email sent',
      'Application emails were sent to the applicant and the team.',
      'sent',
      'application_events'
    from public.application_events e
    join public.applications a on a.id = e.application_id
    cross join lead l
    where e.event_type = 'emails_sent'
      and (
        (l.email is not null and nullif(lower(btrim(a.email)), '') = l.email)
        or (l.phone is not null and public.wa_hd_norm_phone_za(a.phone) = l.phone)
      )

    union all

    select
      l.id,
      e.created_at,
      'email',
      'outbound',
      'System email sent',
      'Boardroom booking emails were sent to the guest and the team.',
      'sent',
      'boardroom_booking_events'
    from public.boardroom_booking_events e
    join public.boardroom_bookings b on b.id = e.booking_id
    cross join lead l
    where e.event_type = 'emails_sent'
      and (
        (l.email is not null and nullif(lower(btrim(b.email)), '') = l.email)
        or (l.phone is not null and public.wa_hd_norm_phone_za(b.phone) = l.phone)
      )

    union all

    select
      l.id,
      e.created_at,
      'email',
      'outbound',
      'System email sent',
      'Desk booking emails were sent to the guest and the team.',
      'sent',
      'desk_day_booking_events'
    from public.desk_day_booking_events e
    join public.desk_day_bookings b on b.id = e.booking_id
    cross join lead l
    where e.event_type = 'emails_sent'
      and (
        (l.email is not null and nullif(lower(btrim(b.email)), '') = l.email)
        or (l.phone is not null and public.wa_hd_norm_phone_za(b.phone) = l.phone)
      )
  )
  select
    h.lead_id,
    h.ts,
    h.channel,
    h.direction,
    h.subject_or_preview,
    h.body,
    h.status,
    h.source
  from history h
  order by h.ts desc nulls last
  limit 400;
end;
$$;

comment on function public.lead_communication_history(uuid) is
  'Read-only timeline for one lead: WhatsApp log, sent queue orphans, rating and system emails, and logged contact taps. Approved staff only. Does not send.';

revoke all on function public.lead_communication_history(uuid) from public;
revoke all on function public.lead_communication_history(uuid) from anon;
revoke all on function public.lead_communication_history(uuid) from authenticated;
grant execute on function public.lead_communication_history(uuid) to authenticated;
