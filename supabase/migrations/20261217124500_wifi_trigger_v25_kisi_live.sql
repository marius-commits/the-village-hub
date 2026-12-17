-- 17 Dec 2026, approved by Marius ("Go live now"): live traffic to wifi-booking-voucher-v25, Kisi door links on.
CREATE OR REPLACE FUNCTION internal.invoke_wifi_sweep(p_mode text DEFAULT 'sweep'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal', 'extensions', 'net', 'pg_temp'
AS $function$
declare req_id bigint; key text;
begin
  if p_mode not in ('sweep','dry_run') then raise exception 'mode must be sweep or dry_run'; end if;
  key := public.wifi_get_secret('wifi_fn_key');
  if key is null or length(btrim(key)) = 0 then raise exception 'missing function key'; end if;
  select net.http_post(
    url := 'https://lcrjcdlydlfrohtppmky.supabase.co/functions/v1/wifi-booking-voucher-v25',
    headers := jsonb_build_object('Content-Type','application/json','x-vh-key', key),
    body := case when p_mode = 'dry_run' then jsonb_build_object('mode','sweep','dry_run',true) else jsonb_build_object('mode','sweep') end,
    timeout_milliseconds := 120000) into req_id;
  return jsonb_build_object('request_id', req_id, 'mode', p_mode);
end $function$;

update public.wa_settings set value = '{"function":"wifi-booking-voucher-v25"}'::jsonb, updated_at = now() where key = 'wifi_webhook_target';
update public.wa_settings set value = jsonb_set(value, '{kisi,mode}', '"live"'), updated_at = now() where key = 'wifi_booking_config';
