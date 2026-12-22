-- 22 Dec 2026 (Marius: urgent alerts to "Both"). Applied to production via the Supabase MCP.
-- Hand each Astrid handover reply to astrid-urgent-alert, which WhatsApps Marius and Christel only when the
-- handover is urgent and wa_settings.astrid_urgent_wa.enabled is true.
create or replace function public.astrid_urgent_alert_notify()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
begin
  if new.role = 'assistant' and new.escalate is true then
    perform net.http_post(
      url := 'https://lcrjcdlydlfrohtppmky.supabase.co/functions/v1/astrid-urgent-alert',
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := jsonb_build_object('id', new.id),
      timeout_milliseconds := 30000);
  end if;
  return new;
exception when others then
  return new; -- never block Astrid's logging
end $$;

create trigger astrid_urgent_alert after insert on public.assistant_messages
  for each row execute function public.astrid_urgent_alert_notify();
