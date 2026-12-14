-- Point the 5-minute Wi-Fi sweep and the Spacebring webhook forwarder at
-- wifi-booking-voucher-v23 (one combined "Booking confirmed" email).
-- Source: supabase/functions/wifi-booking-voucher-next/, deployed under the new
-- slug so the previous version keeps running untouched as the rollback.
-- Rollback: the same two changes with 'wifi-booking-voucher-next', plus revert
-- of the website change, otherwise paid website bookings get no confirmation.
create or replace function internal.invoke_wifi_sweep(p_mode text default 'sweep'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'internal', 'extensions', 'net', 'pg_temp'
as $function$
declare req_id bigint; key text;
begin
  if p_mode not in ('sweep','dry_run') then raise exception 'mode must be sweep or dry_run'; end if;
  key := public.wifi_get_secret('wifi_fn_key');
  if key is null or length(btrim(key)) = 0 then raise exception 'missing function key'; end if;
  select net.http_post(
    url := 'https://lcrjcdlydlfrohtppmky.supabase.co/functions/v1/wifi-booking-voucher-v23',
    headers := jsonb_build_object('Content-Type','application/json','x-vh-key', key),
    body := case when p_mode = 'dry_run' then jsonb_build_object('mode','sweep','dry_run',true) else jsonb_build_object('mode','sweep') end,
    timeout_milliseconds := 120000) into req_id;
  return jsonb_build_object('request_id', req_id, 'mode', p_mode);
end $function$;

update public.wa_settings
   set value = '{"function":"wifi-booking-voucher-v23"}'::jsonb, updated_at = now()
 where key = 'wifi_webhook_target';
