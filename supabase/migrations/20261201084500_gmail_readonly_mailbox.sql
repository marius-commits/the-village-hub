-- Read-only Gmail connection for hello@villagehub.co.za.
--
-- The refresh token is stored as ciphertext. These tables have no policies,
-- so anon and authenticated cannot read them. The service role, used only
-- inside Netlify functions, is the only reader and writer.
-- Nothing in this migration sends mail or changes an existing table.

create table public.gmail_mailbox (
  mailbox text primary key,
  refresh_token text not null,
  scope text not null,
  connected_at timestamptz not null default now(),
  connected_by text
);

comment on table public.gmail_mailbox is
  'Ciphertext of the hello@ Gmail refresh token. gmail.readonly only. Service role only. Does not send.';

create table public.gmail_oauth_states (
  state text primary key,
  staff_email text not null,
  expires_at timestamptz not null,
  used_at timestamptz
);

comment on table public.gmail_oauth_states is
  'Single-use CSRF state for the hello@ Gmail connect redirect. Service role only.';

create table public.gmail_timeline_cache (
  lead_email text primary key,
  fetched_at timestamptz not null,
  items jsonb not null,
  note text
);

comment on table public.gmail_timeline_cache is
  'Short-lived copy of hello@ messages already shown to approved staff. Service role only.';

alter table public.gmail_mailbox enable row level security;
alter table public.gmail_oauth_states enable row level security;
alter table public.gmail_timeline_cache enable row level security;

revoke all on table public.gmail_mailbox from public, anon, authenticated;
revoke all on table public.gmail_oauth_states from public, anon, authenticated;
revoke all on table public.gmail_timeline_cache from public, anon, authenticated;

grant select, insert, update, delete on table public.gmail_mailbox to service_role;
grant select, insert, update, delete on table public.gmail_oauth_states to service_role;
grant select, insert, update, delete on table public.gmail_timeline_cache to service_role;
