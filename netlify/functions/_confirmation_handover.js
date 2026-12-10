// One confirmation email per booking (10 Dec 2026).
//
// The customer's "Booking confirmed" email, with the booking details and the
// Wi-Fi code together, is sent by the Supabase edge function
// wifi-booking-voucher-next. The website only hands over:
//
//   steps.confirmed_mail = { via: 'wifi' }      the edge function sends it
//   steps.confirmed_mail = { via: 'fallback' }  the website had to send it
//
// This file is the safety net. If no combined email has gone out 20 minutes
// after payment (no code could be issued, the function is down, a member
// still has something to pay), the website sends the confirmation without a
// code, so nobody who booked is left without one. Both senders use the same
// Resend idempotency key, and the edge function reads `via` before it sends,
// so a booking can never get two confirmations.

const WAIT_MS = 20 * 60_000;
const QUEUED_WAIT_MS = 60 * 60_000;
const LOOK_BACK_MS = 24 * 3600_000;

function confirmationKey(bookingId) { return `vh-confirm-${bookingId}`; }

// What to do about one handed-over booking. v is its wa_wifi_vouchers row.
function decide(b, v, now) {
  const age = now.getTime() - new Date(b.paid_at).getTime();
  if (v && v.email_status === 'sent') return 'sent';
  if (v && ['cancelled', 'revoked', 'revoke_requested'].includes(v.status)) return 'cancelled';
  if (new Date(b.ends_at) <= now) return 'ended';
  if (age < WAIT_MS) return 'wait';
  if (v && ['pending', 'sending'].includes(v.email_status) && age < QUEUED_WAIT_MS) return 'wait';
  return 'fallback';
}

async function run(d, priceOf) {
  const out = { checked: 0, fallback: 0 };
  const now = d.now();
  const iso = (ms) => new Date(now.getTime() - ms).toISOString();
  const rows = await d.store.select(
    `status=eq.confirmed&mode=eq.live&paid_at=gte.${iso(LOOK_BACK_MS)}&paid_at=lte.${iso(WAIT_MS)}` +
    '&steps->confirmed_mail->>via=eq.wifi&steps->confirmation_check=is.null&select=*&order=paid_at.asc&limit=50');
  for (const b of rows || []) {
    out.checked++;
    try {
      const bookingId = b.spacebring && b.spacebring.booking_id;
      const verdict = decide(b, bookingId ? await d.voucher(bookingId) : null, now);
      if (verdict === 'wait') continue;
      const before = b.steps || {};
      const at = now.toISOString();
      const save = async (steps) => { await d.store.save(b.id, { steps }); b.steps = steps; };
      if (verdict !== 'fallback') { await save({ ...before, confirmation_check: { at, result: verdict } }); continue; }

      // Recorded first: from here the edge function sends the code on its own.
      await save({ ...before, confirmed_mail: { ...before.confirmed_mail, at, via: 'fallback' }, confirmation_check: { at, result: 'fallback' } });
      const r = await d.mail.confirmed(b, priceOf(b), { member: Boolean(b.spacebring && b.spacebring.existing_member) });
      if (r && (r.error || r.skipped)) {
        // Either the combined email got there first (same key) or Resend is
        // down. Put it back; the next run looks again.
        await save(before);
        console.error('fallback confirmation not sent for', b.reference);
        continue;
      }
      out.fallback++;
      await d.store.log(b.id, 'confirmation_fallback', 'system', { reason: 'no combined email after 20 minutes' });
    } catch (err) { console.error('confirmation check failed for', b.reference, err.message); }
  }
  return out;
}

module.exports = { run, decide, confirmationKey, WAIT_MS, QUEUED_WAIT_MS };
