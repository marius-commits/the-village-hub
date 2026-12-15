-- WhatsApp replies must update the lead, not only inbound customer messages.
--
-- Apply on its own. It does not need the Phase 1 column migration.
-- If last_inbound_at / last_activity_at exist, new messages fill them.
-- If they do not, the stamp is skipped and the message insert still commits.
--
-- What stays the same:
--   * only wa_contacts.kind = 'lead', and not internal or test
--   * insert path, source 'whatsapp', and leads_instant_alert (insert only)
--   * a lead is never moved backwards, and won / lost are never touched
--   * rating, wifi, voucher and staff-alert templates are not a first reply
--     (internal.is_awaiting_outbound)
--
-- What changes:
--   * the message trigger also runs for direction 'out'
--   * an existing lead in New moves to Contacted once a real reply exists
--   * first_response_at and last_contacted_at follow that reply
--   * phone matching uses public.wa_hd_norm_phone_za (0… and +27… are one number)
--   * new rows no longer get the hard-coded "Backfilled … 30 Nov 2026" note
--
-- Historical rows are not rewritten here. That is the reviewed backfill script.

create or replace function internal.crm_stamp_lead_activity(
  p_id uuid,
  p_in timestamptz,
  p_out timestamptz
)
returns void
language plpgsql
security definer
set search_path to public, internal, pg_temp
as $$
begin
  if p_id is null then
    return;
  end if;

  -- Compiled without naming the columns, so this function still loads
  -- before the Phase 1 columns exist.
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'leads'
      and column_name = 'last_activity_at'
  ) then
    execute $sql$
      update public.leads
      set last_inbound_at = case
            when $1 is not null and (last_inbound_at is null or $1 > last_inbound_at) then $1
            else last_inbound_at
          end,
          last_activity_at = (
            select max(v)
            from (values (last_activity_at), (last_contacted_at), ($1), ($2)) as t(v)
          )
      where id = $3
    $sql$
    using p_in, p_out, p_id;
  end if;
exception
  when others then
    -- A stamp must not roll back the WhatsApp message that triggered it.
    return;
end;
$$;

revoke all on function internal.crm_stamp_lead_activity(uuid, timestamptz, timestamptz) from public, anon, authenticated;

create or replace function internal.sync_wa_contact_to_lead(p_contact_id uuid)
returns uuid
language plpgsql
security definer
set search_path to public, internal, pg_temp
as $$
declare
  c public.wa_contacts%rowtype;
  first_in text;
  first_in_at timestamptz;
  last_in_at timestamptz;
  first_out_at timestamptz;
  last_out_at timestamptz;
  existing_id uuid;
  new_id uuid;
  phone_norm text;
  prod public.lead_product;
  st public.lead_status;
begin
  select * into c from public.wa_contacts where id = p_contact_id;
  if not found then
    return null;
  end if;
  if coalesce(c.is_internal, false) or coalesce(c.is_test, false) or c.kind is distinct from 'lead' then
    return null;
  end if;

  phone_norm := public.wa_hd_norm_phone_za(c.phone_e164);

  select l.id into existing_id
    from public.leads l
   where l.external_ref = 'wa_contact:' || c.id
   limit 1;

  if existing_id is null and phone_norm is not null then
    select l.id into existing_id
      from public.leads l
     where public.wa_hd_norm_phone_za(l.phone) = phone_norm
     order by l.created_at
     limit 1;
  end if;

  -- Last resort, unchanged: same first and last name. Phone match is preferred.
  if existing_id is null and c.first_name is not null and length(trim(c.first_name)) > 1
     and c.last_name is not null and length(trim(c.last_name)) > 1 then
    select l.id into existing_id
      from public.leads l
     where lower(trim(l.first_name)) = lower(trim(c.first_name))
       and lower(trim(l.last_name)) = lower(trim(c.last_name))
     order by l.created_at
     limit 1;
  end if;

  select left(m.body, 1000), m.created_at
    into first_in, first_in_at
    from public.wa_messages m
   where m.contact_id = c.id
     and m.direction = 'in'
     and m.body is not null
     and btrim(m.body) <> ''
   order by m.created_at
   limit 1;

  select max(m.created_at)
    into last_in_at
    from public.wa_messages m
   where m.contact_id = c.id
     and m.direction = 'in'
     and coalesce(m.status, '') not in ('failed', 'deleted');

  select min(m.created_at) filter (
           where internal.is_awaiting_outbound(m.template_name, m.send_kind)
             and coalesce(m.status, '') not in ('failed', 'deleted')
         ),
         max(m.created_at) filter (
           where internal.is_awaiting_outbound(m.template_name, m.send_kind)
             and coalesce(m.status, '') not in ('failed', 'deleted')
         )
    into first_out_at, last_out_at
    from public.wa_messages m
   where m.contact_id = c.id and m.direction = 'out';

  prod := internal.infer_lead_product(coalesce(first_in, ''));
  st := case when last_out_at is not null then 'contacted'::public.lead_status else 'new'::public.lead_status end;

  if existing_id is not null then
    update public.leads l set
      external_ref = case
        when l.external_ref is null or l.external_ref = '' then 'wa_contact:' || c.id
        else l.external_ref
      end,
      last_contacted_at = case
        when last_out_at is not null and (l.last_contacted_at is null or last_out_at > l.last_contacted_at)
        then last_out_at else l.last_contacted_at
      end,
      last_contact_channel = case
        when last_out_at is not null and (l.last_contacted_at is null or last_out_at >= coalesce(l.last_contacted_at, last_out_at))
        then 'whatsapp' else l.last_contact_channel
      end,
      first_response_at = coalesce(l.first_response_at, first_out_at),
      -- Only New moves, and only once a real outbound reply exists.
      -- Contacted, tour, quote, nurture, won and lost stay where they are.
      status = case
        when l.status = 'new' and last_out_at is not null then 'contacted'::public.lead_status
        else l.status
      end,
      message = case
        when (l.message is null or btrim(l.message) = '')
         and first_in is not null and btrim(first_in) <> ''
        then first_in
        else l.message
      end
    where l.id = existing_id;

    perform internal.crm_stamp_lead_activity(existing_id, last_in_at, last_out_at);
    return existing_id;
  end if;

  insert into public.leads (
    created_at, source, source_detail, product, first_name, last_name, company, email, phone,
    message, status, owner, first_response_at, external_ref,
    last_contacted_at, last_contact_channel
  ) values (
    coalesce(first_in_at, c.created_at, now()),
    'whatsapp',
    'Hub WhatsApp',
    prod,
    c.first_name,
    c.last_name,
    c.company,
    c.email,
    c.phone_e164,
    first_in,
    st,
    'christel',
    first_out_at,
    'wa_contact:' || c.id,
    last_out_at,
    case when last_out_at is not null then 'whatsapp' else null end
  )
  returning id into new_id;

  perform internal.crm_stamp_lead_activity(new_id, last_in_at, last_out_at);
  return new_id;
end;
$$;

create or replace function internal.trg_wa_message_sync_lead()
returns trigger
language plpgsql
security definer
set search_path to public, internal, pg_temp
as $$
begin
  if new.contact_id is not null and new.direction in ('in', 'out') then
    perform internal.sync_wa_contact_to_lead(new.contact_id);
  end if;
  return new;
end;
$$;

-- WHEN is part of the trigger definition, so the trigger is replaced.
-- The table, its rows, and every other trigger on wa_messages stay.
drop trigger if exists trg_wa_message_sync_lead on public.wa_messages;

create trigger trg_wa_message_sync_lead
  after insert on public.wa_messages
  for each row
  when (new.contact_id is not null and new.direction in ('in', 'out'))
  execute function internal.trg_wa_message_sync_lead();
