-- One booking confirmation per Spacebring booking. The Wi-Fi function and the
-- website both insert here before sending; the primary key decides who sends.
-- Service role only: row level security is on and there are no policies.
create table if not exists public.booking_confirmations (
  booking_ref text primary key,
  sent_by     text not null check (sent_by in ('wifi', 'website')),
  claimed_at  timestamptz not null default now()
);
alter table public.booking_confirmations enable row level security;
revoke all on public.booking_confirmations from anon, authenticated;
