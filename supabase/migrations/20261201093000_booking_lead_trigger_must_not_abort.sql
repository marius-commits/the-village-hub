-- A boardroom or desk booking insert was rolling back because the
-- self-service lead trigger called record_self_service_lead with 14
-- arguments, and two functions matched that call:
--   the 14-argument SQL wrapper, and
--   the 15-argument function, whose last argument has a default.
-- Postgres then raises "function ... is not unique", the AFTER INSERT
-- trigger aborts, and the booking row is never saved.
--
-- The lead copy is a side effect. It must not be able to undo the booking.
-- The 14-argument wrapper is removed so a 14-argument call matches the
-- 15-argument function alone. The triggers also pass the 15th argument
-- and catch their own errors.

create or replace function public.trg_boardroom_self_service_lead()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if new.email is null or btrim(new.email) = '' then return new; end if;
  if new.route = 'quote' then return new; end if;
  if new.status in ('cancelled') then return new; end if;
  if new.status not in ('received', 'held', 'confirmed', 'paid', 'invoiced') and new.paid_at is null then
    return new;
  end if;
  begin
    perform public.record_self_service_lead(
      new.email, new.first_name, new.last_name, new.phone, new.company_name,
      'boardroom'::public.lead_product,
      'Boardroom self-service ' || coalesce(new.reference, new.id::text),
      'boardroom:' || coalesce(new.reference, new.id::text),
      new.amount_ex_vat,
      new.source_page,
      'Boardroom ' || coalesce(new.room_title, new.room_key, '') || ' ' || coalesce(new.reference, ''),
      coalesce(new.paid_at, new.created_at),
      true,
      tg_op <> 'UPDATE' or (old.paid_at is null and new.paid_at is not null) or (old.status is distinct from new.status),
      false
    );
  exception when others then
    raise warning 'boardroom self-service lead failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$function$;

create or replace function public.trg_desk_day_self_service_lead()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if new.email is null or btrim(new.email) = '' then return new; end if;
  if new.status in ('cancelled') then return new; end if;
  if new.status not in ('received', 'held', 'confirmed', 'paid', 'invoiced') and new.paid_at is null then
    return new;
  end if;
  begin
    perform public.record_self_service_lead(
      new.email, new.first_name, new.last_name, new.phone, new.company_name,
      'hot_desk'::public.lead_product,
      'Desk self-service ' || coalesce(new.product_title, new.product, '') || ' ' || coalesce(new.reference, new.id::text),
      'desk_day:' || coalesce(new.reference, new.id::text),
      new.amount_ex_vat,
      new.source_page,
      'Desk ' || coalesce(new.product_title, new.product, '') || ' ' || coalesce(new.reference, ''),
      coalesce(new.paid_at, new.created_at),
      coalesce(new.product, '') not in ('hour', 'half', 'day') and coalesce(new.product, '') <> '',
      tg_op <> 'UPDATE' or (old.paid_at is null and new.paid_at is not null) or (old.status is distinct from new.status),
      false
    );
  exception when others then
    raise warning 'desk self-service lead failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$function$;

create or replace function public.trg_application_self_service_lead()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_product public.lead_product;
  v_high boolean;
begin
  if new.email is null or btrim(new.email) = '' then return new; end if;
  if new.status::text in ('withdrawn', 'rejected', 'declined', 'lost') then return new; end if;
  if new.type::text not in ('desk', 'virtual_office', 'student', 'private_office') then return new; end if;
  v_product := case new.type::text
    when 'desk' then 'hot_desk'::public.lead_product
    when 'virtual_office' then 'virtual_office'::public.lead_product
    when 'student' then 'student'::public.lead_product
    when 'private_office' then 'private_office'::public.lead_product
    else 'other'::public.lead_product
  end;
  v_high := new.type::text in ('desk', 'virtual_office', 'private_office');
  begin
    perform public.record_self_service_lead(
      new.email, new.first_name, new.last_name, new.phone, new.company_name,
      v_product,
      'Plan sign-up ' || coalesce(new.plan, new.type::text) || ' ' || coalesce(new.reference, new.id::text),
      'application:' || coalesce(new.reference, new.id::text),
      null,
      new.source_page,
      'Application ' || coalesce(new.plan, new.type::text) || ' ' || coalesce(new.status::text, ''),
      new.created_at,
      v_high,
      tg_op = 'INSERT' or (old.status is distinct from new.status),
      false
    );
  exception when others then
    raise warning 'application self-service lead failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$function$;

drop function if exists public.record_self_service_lead(
  text, text, text, text, text, lead_product, text, text, numeric, text, text, timestamp with time zone, boolean, boolean
);
