-- Lead system Phase 0 (17 Dec 2026). Applied live via Supabase MCP as migration lead_system_phase0.
-- 1) Booking mirror rows (self-service and repeat bookings) are created as won, not open leads.
-- 2) Status changes on mirror rows never fake a first response time.
-- 3) WhatsApp leads get the instant email alert.
-- 4) Watchdog mode allowed and scheduled (09:00 and 14:00 SAST, Mon-Sat).
CREATE OR REPLACE FUNCTION public.leads_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  new.updated_at := now();
  if tg_op = 'INSERT' and new.source in ('spacebring_self_service','repeat_booking') and new.status = 'new' then
    new.status := 'won';
    new.won_at := coalesce(new.won_at, new.created_at, now());
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if old.status = 'new' and new.first_response_at is null
       and new.source not in ('spacebring_self_service','repeat_booking') then
      new.first_response_at := now();
    end if;
    if new.status = 'won' and new.won_at is null then new.won_at := now(); end if;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.trg_leads_instant_alert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal', 'pg_temp'
AS $function$
BEGIN
  IF NEW.source IN ('website', 'google_ads', 'spacebring_self_service', 'whatsapp') THEN
    BEGIN
      PERFORM internal.invoke_self_service_lead_alert('alert', NEW.id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'lead instant alert failed for %: %', NEW.id, SQLERRM;
    END;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION internal.invoke_self_service_lead_alert(p_mode text, p_lead_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal', 'extensions', 'net', 'pg_temp'
AS $function$
DECLARE
  req_id bigint;
  key text;
  url text := 'https://lcrjcdlydlfrohtppmky.supabase.co/functions/v1/vh-self-service-lead-alerts';
  body jsonb;
BEGIN
  IF p_mode NOT IN ('alert', 'digest', 'dry_run', 'test', 'backfill', 'watchdog') THEN
    RAISE EXCEPTION 'invalid mode';
  END IF;
  key := public.wifi_get_secret('wifi_fn_key');
  IF key IS NULL OR length(btrim(key)) = 0 THEN
    RAISE EXCEPTION 'missing function key';
  END IF;
  body := jsonb_build_object('mode', p_mode);
  IF p_lead_id IS NOT NULL THEN
    body := body || jsonb_build_object('lead_id', p_lead_id);
  END IF;
  SELECT net.http_post(
    url := url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-vh-key', key),
    body := body,
    timeout_milliseconds := 30000
  ) INTO req_id;
  RETURN jsonb_build_object('request_id', req_id, 'mode', p_mode);
END;
$function$;

SELECT cron.schedule('vh-lead-watchdog', '0 7,12 * * 1-6', $$SELECT internal.invoke_self_service_lead_alert('watchdog', NULL);$$);
