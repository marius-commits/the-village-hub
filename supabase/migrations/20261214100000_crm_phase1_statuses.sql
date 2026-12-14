-- Phase 1 CRM: new pipeline stages.
--
-- Apply this file first, on its own, and let it commit before the column
-- migration. PostgreSQL will not let a transaction both add an enum value
-- and use that value. This file only adds values. It does not update rows,
-- drop anything, or send mail.
--
-- Existing readers that list the original six statuses keep working.
-- 'toured' and 'nurture' are ignored by those lists until the code that
-- knows them is deployed. Old writes cannot accidentally set them.

alter type public.lead_status add value if not exists 'toured';
alter type public.lead_status add value if not exists 'nurture';
