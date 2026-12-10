// One "Booking confirmed" email per booking.
//
// The Wi-Fi function in Supabase (wifi-booking-voucher-next) sends it, with
// the booking details and the Wi-Fi code together, as soon as the booking is
// paid. The website only steps in when that email has not gone out by the
// next sync run: a longer stay, a member with their own Wi-Fi, or a fault.
//
// The switch is combined_email_enabled in wa_settings.wifi_booking_config,
// read by both sides, so one change moves both. Off: the website confirms
// straight away, as before.
//
// booking_confirmations has one row per Spacebring booking. Whoever inserts
// it first sends the confirmation. The other side never does.

const L = require('./_lib');

const WAIT_MS = 10 * 60_000;

function bookingId(b) { return (b.spacebring && b.spacebring.booking_id) || null; }
function steps(b) { return (b.steps && typeof b.steps === 'object') ? b.steps : {}; }

async function deferring() {
  try {
    const rows = await L.selectRows('wa_settings', 'key=eq.wifi_booking_config&select=value&limit=1');
    return Boolean(rows && rows[0] && rows[0].value && rows[0].value.combined_email_enabled === true);
  } catch (err) { console.error('combined email switch not readable:', err.message); return false; }
}

// 'website' when this call won the booking, otherwise whoever already has it.
async function claim(id) {
  try {
    await L.insertRow('booking_confirmations', { booking_ref: id, sent_by: 'website' });
    return 'website';
  } catch (err) {
    if (!/23505|duplicate key/i.test(err.message)) throw err;
    const rows = await L.selectRows('booking_confirmations', `booking_ref=eq.${encodeURIComponent(id)}&select=sent_by&limit=1`);
    return rows && rows[0] && rows[0].sent_by === 'website' ? 'already' : 'wifi';
  }
}

// A booking has just been confirmed. Returns 'deferred', 'sent' or 'skipped'.
// record(b, step, value, d) is the flow's own step recorder.
async function confirm(b, d, record, value, send) {
  const c = d.confirm;
  if (c && bookingId(b) && await c.deferring()) {
    await record(b, 'confirmed_mail', { ...(value || {}), deferred: true }, d);
    return 'deferred';
  }
  await record(b, 'confirmed_mail', value || null, d);
  if (c && bookingId(b)) {
    let who = 'website';
    try { who = await c.claim(bookingId(b)); }
    catch (err) { console.error('confirmation claim failed, sending anyway:', err.message); }
    if (who !== 'website') return 'skipped';
  }
  await send();
  return 'sent';
}

// Bookings left to the Wi-Fi function on an earlier run. If it sent the
// confirmation, note that. If not, send one now without a code.
async function followUp(d, record, send) {
  const out = { wifi: 0, website: 0 };
  if (!d.confirm) return out;
  const since = new Date(d.now().getTime() - 24 * 3600_000).toISOString();
  const rows = await d.store.select(`status=eq.confirmed&steps->confirmed_mail->>deferred=eq.true&paid_at=gte.${since}&select=*&order=paid_at.asc&limit=50`);
  for (const b of rows || []) {
    const mark = steps(b).confirmed_mail;
    if (!mark || !mark.deferred || d.now().getTime() - new Date(mark.at).getTime() < WAIT_MS) continue;
    try {
      const who = await d.confirm.claim(bookingId(b));
      const member = mark.member ? { member: true } : {};
      await record(b, 'confirmed_mail', { ...member, by: who === 'already' ? 'website' : who }, d);
      if (who === 'website') {
        await send(b, member);
        await d.store.log(b.id, 'confirmation_without_code', 'system', null);
        out.website++;
      } else out.wifi++;
    } catch (err) { console.error('confirmation follow-up failed for', b.reference, err.message); }
  }
  return out;
}

// For a member booking confirmed while they wait. Returns true when the
// confirmation is left to the Wi-Fi function, false when the caller sends it.
async function leaveToWifi(b, flow, d) {
  try {
    if (bookingId(b) && await d.confirm.deferring()) {
      await flow.record(b, 'confirmed_mail', { member: true, deferred: true }, d);
      return true;
    }
    return !bookingId(b) ? false : (await d.confirm.claim(bookingId(b))) !== 'website';
  } catch (err) { console.error('leaveToWifi failed, confirming now:', err.message); return false; }
}

const live = { deferring, claim };

module.exports = { confirm, followUp, leaveToWifi, live, WAIT_MS };
