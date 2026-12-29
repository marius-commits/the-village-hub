# First-booking gate preference: deploy notes

Do not deploy from this PR automatically. Apply in this order.

## What clients will see

On a first paid booking, if they did not already answer the estate-gate question on the website form, the booking-confirmed WhatsApp and email ask:

> Driving in from outside Nooitgedacht Village? Reply YES and we'll send you an estate gate pass.

If they reply YES (or ja / yebo / please / I need one), the system remembers that and sends a gate pass for this booking and later bookings. A clear NO is remembered too, and they are not asked again. An unclear reply is left for staff.

A website yes or no is remembered for later website and Spacebring bookings. A later website booking by someone who already said yes gets a pass even if they leave the question blank. The form pre-fills yes or no when the same email and phone already have a stored answer.

No Wi-Fi or gate code is sent until payment has succeeded. Staff bookings, test rows, and unpaid holds are left out. The Meta template wording, prices, review asks, and email signature are unchanged.

## 1. Migration

Apply `supabase/migrations/20261229040000_member_gate_preferences.sql` on project `lcrjcdlydlfrohtppmky`.

It adds:

- table `member_gate_preferences` (service role only)
- columns `wa_wifi_vouchers.gate_ask` and `gate_needed`
- SQL function `staff_set_gate_preference`

Staff example:

```sql
select public.staff_set_gate_preference(true, null, '0834447080', 'guest@example.co.za');
select public.staff_set_gate_preference(false, 'SPACEBRING_CUSTOMER_ID', null, null);
```

A yes also queues gate jobs for that member's upcoming paid bookings.

## 2. Edge functions

Deploy in this order:

1. `gate-code` from `supabase/functions/gate-code/` (v3). WhatsApp uses the approved image template `vh_booking_visitor_pass` when it is available (approved 29 Dec 2026). Its text contains only the guest's first name, booking date, booking reference and validity; the gate code appears only in the attached pass image. A free-form image or text is sent only inside the 24-hour window, for example just after a YES reply. A Meta accept is not treated as delivered: a later 131047 marks WhatsApp failed and alerts staff. Email stays the fallback.
2. `wifi-booking-voucher-v26` from `supabase/functions/wifi-booking-voucher-v25/` (v26 code). Keep `wifi-booking-voucher-v25` running as the rollback.
3. `wa-webhook` from `supabase/functions/wa-webhook/`. Keep `astrid-test.ts` as in this repo: the live pack copy was older than the repo and would turn client drafts off.

Then point the 5-minute sweep and the Spacebring webhook at the new slug:

```sql
-- same shape as 20261210130000_wifi_trigger_v23.sql, with the v26 slug
-- internal.invoke_wifi_sweep url:
--   https://lcrjcdlydlfrohtppmky.supabase.co/functions/v1/wifi-booking-voucher-v26
update public.wa_settings
   set value = '{"function":"wifi-booking-voucher-v26"}'::jsonb, updated_at = now()
 where key = 'wifi_webhook_target';
```

`wa-webhook` reads `wifi_webhook_target`, so YES replies follow the same slug.

Rollback: point the sweep and `wifi_webhook_target` back to `wifi-booking-voucher-v25`. The new table can stay.

## 3. Website (Netlify)

Deploy the site so these go live:

- `netlify/functions/submit-desk-day.js`
- `netlify/functions/submit-boardroom.js`
- `netlify/functions/_gate_pref.js`
- `netlify/functions/gate-preference.js`
- `hot-desk-stellenbosch.html`
- `book-boardroom.html`

No new Netlify environment variables. The lookup uses the existing Supabase service role on the server. The browser only learns yes/no when email and phone both match.

## 4. Settings

No new secrets. Existing `wifi_fn_key`, Resend, WhatsApp, and Spacebring credentials stay as they are.

Kisi, pricing, review asks, and the approved template `vh_booking_welcome_menu` are unchanged. The question is only in `{{arrival_extra}}`.

## 5. Check after deploy

1. Dry-run the sweep: `{"mode":"sweep","dry_run":true}` on the new function.
2. A paid first Spacebring booking with no website row should include the question and should not create a gate job yet.
3. Reply YES on the Hub line: preference stored, one gate job created.
4. A website booking with gate yes still creates the pass after payment, once.
5. Staff can set a preference with `staff_set_gate_preference`.
6. A remembered member's next paid booking holds the confirmation until the pass is ready, then puts the code in `vh_booking_welcome_menu`. It does not send a free-form gate image.
7. A YES reply after the confirmation has already gone may send the pass free-form, because the member just messaged the Hub line.
8. If WhatsApp later fails with 131047, `gate_code_jobs.delivery.wa_failed` is true and Christel gets an alert. The email is still the fallback.
