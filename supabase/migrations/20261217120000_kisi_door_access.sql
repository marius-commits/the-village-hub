-- v25: Kisi door access link per paid desk booking (wifi-booking-voucher).
-- Additive only. Nothing uses these columns until wifi_booking_config.kisi.mode is dry_run or live.
alter table public.wa_wifi_vouchers
  add column if not exists kisi_status text,          -- dry_run | created | error | revoked
  add column if not exists kisi_link_id text,
  add column if not exists kisi_link_url text,
  add column if not exists kisi_valid_from timestamptz,
  add column if not exists kisi_valid_until timestamptz,
  add column if not exists kisi_created_at timestamptz,
  add column if not exists kisi_error text;

-- Let the function read the Kisi key from Vault (same grants as before: service_role, postgres).
create or replace function public.wifi_get_secret(p_name text)
 returns text
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select decrypted_secret from vault.decrypted_secrets
   where name = p_name and p_name in ('ruijie_appid','ruijie_secret','ruijie_group_id','wifi_fn_key','spacebring_webhook_secret','resend_api_key','kisi_api_key')
   order by created_at desc limit 1;
$function$;
