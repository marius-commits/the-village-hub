-- Astrid production build (11 Dec 2026). Additive only.
--
-- 1. Conversations remember who the person is (new, lead, member, customer,
--    staff, test), the language they write in, and the handover note staff
--    see when Astrid escalates (one-line summary + suggested reply).
-- 2. email_messages: every inbound and manually sent outbound mail on
--    hello@villagehub.co.za, synced read-only from Gmail by hello-mail-sync.
--    Service role only. Bodies are kept short (the CRM needs the gist).
-- 3. crm_messages gains the email_messages rows, so the one central CRM view
--    shows WhatsApp, email and website chat together.

alter table public.assistant_conversations
  add column if not exists person_kind text,
  add column if not exists language text,
  add column if not exists handover_summary text,
  add column if not exists handover_category text,
  add column if not exists suggested_reply text,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_by text;

create table if not exists public.email_messages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  gmail_id text not null unique,
  thread_id text not null,
  rfc_message_id text,
  at timestamptz not null,
  direction text not null check (direction in ('in', 'out')),
  from_email text,
  from_name text,
  to_emails text[] not null default '{}',
  subject text,
  body_text text,
  automated boolean not null default false,
  sender_kind text,
  contact_id uuid,
  lead_id uuid,
  conversation_id uuid references public.assistant_conversations(id) on delete set null,
  astrid_message_id uuid,
  gmail_draft_id text,
  sync_note text
);
create index if not exists email_messages_thread_idx on public.email_messages (thread_id, at);
create index if not exists email_messages_from_idx on public.email_messages (lower(from_email));
alter table public.email_messages enable row level security;
revoke all on public.email_messages from anon, authenticated;

create or replace view public.crm_messages as
with wa as (
  select m.id::text as message_id,
         coalesce(m.wa_timestamp, m.created_at) as at,
         'whatsapp'::text as channel,
         m.direction,
         case
           when m.direction = 'in' then 'contact'
           when m.client_ref like 'astrid:%' then 'astrid'
           when m.client_ref like 'team-relay:%' then 'staff'
           when lower(coalesce(m.sent_by_email, '')) like 'hello@%' or m.sent_by_email is null then 'system'
           else 'staff'
         end as author,
         m.sent_by_email as author_email,
         coalesce(m.body, '[' || coalesce(m.msg_type, 'message') || ']') as body,
         m.contact_id,
         null::uuid as lead_id,
         exists (select 1 from wa_team_alerts a where a.trigger_wa_message_id = m.wa_message_id) as escalated,
         m.status,
         'wa_messages'::text as source_table,
         m.conversation_id::text as thread_ref
  from wa_messages m
), em as (
  select l.id::text, l.at, 'email'::text, l.direction, 'system'::text, null::text,
         coalesce(l.template_name || ': ', '') || coalesce(l.body, ''),
         l.contact_id, l.lead_id, false, l.status, 'wa_message_log'::text, l.queue_id::text
  from wa_message_log l
  where l.channel = 'email'
), wifi as (
  select v.id::text, v.email_sent_at, 'email'::text, 'out'::text, 'system'::text, null::text,
         'Wi-Fi code email: ' || coalesce(v.email_subject, '') || ' (content withheld)',
         v.contact_id, null::uuid, false, v.email_status, 'wa_wifi_vouchers'::text, v.booking_ref
  from wa_wifi_vouchers v
  where v.email_status = 'sent' and v.email_sent_at is not null
), ast as (
  select am.id::text, am.created_at, c.channel,
         case when am.role = 'user' then 'in' else 'out' end,
         case am.role when 'user' then 'contact' when 'assistant' then 'astrid' when 'staff' then 'staff' else 'system' end,
         case when am.role = 'staff' then am.author else null end,
         case when am.delivery = any (array['suggested', 'rejected', 'not_sent']) then '[draft ' || am.delivery || '] ' else '' end
           || coalesce(am.final_body, am.body),
         c.contact_id, c.lead_id, am.escalate, am.delivery, 'assistant_messages'::text, c.id::text
  from assistant_messages am
  join assistant_conversations c on c.id = am.conversation_id
  -- Inbound email is already in mail (below); keep Astrid's drafts and replies only.
  where not (c.channel = 'email' and am.role = 'user')
), mail as (
  select e.id::text, e.at, 'email'::text, e.direction,
         case when e.direction = 'in' then 'contact' else 'staff' end,
         case when e.direction = 'out' then e.from_email else null end,
         coalesce('Subject: ' || e.subject || E'\n\n', '') || coalesce(e.body_text, ''),
         e.contact_id, e.lead_id, false, case when e.automated then 'automated' else 'received' end,
         'email_messages'::text, 'gmail:' || e.thread_id
  from email_messages e
), u as (
  select * from wa
  union all select * from em
  union all select * from wifi
  union all select * from ast
  union all select * from mail
)
select u.message_id, u.at, u.channel, u.direction, u.author, u.author_email, u.body, u.contact_id,
       coalesce(u.lead_id, ld.id) as lead_id,
       trim(both from coalesce(ct.first_name, '') || ' ' || coalesce(ct.last_name, '')) as contact_name,
       coalesce(ct.phone_e164, ld.phone) as contact_phone,
       coalesce(ct.email, ld.email) as contact_email,
       u.escalated, u.status, u.source_table, u.thread_ref
from u
left join wa_contacts ct on ct.id = u.contact_id
left join lateral (
  select l.id, l.phone, l.email
  from leads l
  where l.id = u.lead_id
     or (u.lead_id is null and ct.id is not null and (l.phone = ct.phone_e164 or lower(l.email) = lower(ct.email)))
  order by (l.id = u.lead_id) desc, l.created_at desc
  limit 1
) ld on true;
