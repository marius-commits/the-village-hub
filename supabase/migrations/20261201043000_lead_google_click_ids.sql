-- Google Ads click ids besides gclid.
--
-- gbraid (app) and wbraid (iOS web) are paid clicks, the same role as gclid.
-- The leads table had a gclid column and no metadata/json column, so these
-- two text columns are where a booking keeps the click after the person
-- leaves the ad landing page. Nullable, no default: existing rows stay as
-- they are and the add is metadata-only.

alter table public.leads
  add column if not exists gbraid text,
  add column if not exists wbraid text;

comment on column public.leads.gbraid is
  'Google Ads app click id. Same role as gclid: a paid click, stored so a booking can be attributed after the person leaves the landing page.';

comment on column public.leads.wbraid is
  'Google Ads iOS web click id. Same role as gclid: a paid click, stored so a booking can be attributed after the person leaves the landing page.';
