-- How many estate security gate access codes the person asked for when
-- booking a desk by the hour or day, or a boardroom.
--   null  not asked (bookings from before this question)
--   0     asked, none needed
-- Additive only. Apply BEFORE deploying the website change: the booking forms
-- write this column.
alter table public.desk_day_bookings
  add column if not exists gate_codes integer check (gate_codes between 0 and 60);
alter table public.boardroom_bookings
  add column if not exists gate_codes integer check (gate_codes between 0 and 60);
