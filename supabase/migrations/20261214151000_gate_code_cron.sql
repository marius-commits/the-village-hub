-- HD-91: invoke gate-code from SQL (cron tick + manual modes). Same key pattern as internal.invoke_wifi_sweep.
create or replace function internal.invoke_gate_code(p_body jsonb default '{"mode":"tick"}'::jsonb)
 returns bigint language plpgsql security definer
 set search_path to 'public','internal','extensions','net','pg_temp'
as $function$
declare req_id bigint; key text;
begin
  if coalesce(p_body->>'mode','') not in ('tick','test','status','resume','templates','template_submit','enqueue','release','mark_notified') then raise exception 'bad mode'; end if;
  key := public.wifi_get_secret('wifi_fn_key');
  if key is null or length(btrim(key)) = 0 then raise exception 'missing function key'; end if;
  select net.http_post(
    url := 'https://lcrjcdlydlfrohtppmky.supabase.co/functions/v1/gate-code',
    headers := jsonb_build_object('Content-Type','application/json','x-vh-key', key),
    body := p_body, timeout_milliseconds := 120000) into req_id;
  return req_id;
end $function$;
revoke all on function internal.invoke_gate_code(jsonb) from public;

select cron.schedule('vh-gate-code-tick', '*/2 * * * *', $$select internal.invoke_gate_code('{"mode":"tick"}'::jsonb);$$);
