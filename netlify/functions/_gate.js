// Access codes for the estate security gate.
//
// Both booking forms ask whether the person needs codes and how many. When
// they do, the people below get an email straight away. The codes themselves
// are made automatically once the booking is paid. The team only steps in if
// a "Gate code needed by hand" email arrives. The same people are told when
// that booking is paid, or when an unpaid hold lapses.

const T = require('./_emails');
const { shell, esc, BRAND } = T;

const MAX_CODES = 60;

// Marius, Francois and Christel (Marius, 10 Dec 2026), with a copy to the
// shared inbox. francois@villagehub.co.za hard-bounced on 7 Dec 2026, so
// Francois is on his Brickfield address. Override with GATE_CODE_EMAILS
// (comma-separated) in Netlify.
const GATE_EMAILS = (process.env.GATE_CODE_EMAILS ||
  'marius@brick-field.co.za,francois@brick-field.co.za,christel@villagehub.co.za,hello@villagehub.co.za')
  .split(',').map(e => e.trim()).filter(Boolean);

// From the form: { value } or { error }. Missing means an older page that did
// not ask, which must never stop a booking.
function parse(raw) {
  if (raw === undefined || raw === null || raw === '') return { value: null };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > MAX_CODES) {
    return { error: `Please tell us how many gate access codes you need, up to ${MAX_CODES}.` };
  }
  return { value: n };
}

function count(b) { const n = Number(b && b.gate_codes); return n > 0 ? n : 0; }
function codes(n) { return `${n} ${n === 1 ? 'code' : 'codes'}`; }

// One line for the booking box in every email. Empty when none were asked for.
function boxLine(b) { return count(b) ? [`<strong>Gate access</strong> ${codes(count(b))} requested`] : []; }

// Who hears about this booking: the usual people, plus the gate people.
function withGate(to, b) {
  if (!count(b)) return to;
  const seen = new Set();
  return [...to, ...GATE_EMAILS].filter(e => { const k = e.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

// what: { space, date, time, people, state }
function alert(b, what) {
  const n = count(b);
  const name = `${b.first_name} ${b.last_name}`;
  const status = what.state === 'confirmed' ? 'Confirmed on their membership.'
    : what.state === 'quote' ? 'This is a quote request, not a confirmed booking yet.'
    : what.state === 'held' ? 'Not paid yet. You get another email when it is paid, or if the booking lapses.'
    : 'Not confirmed yet. The team still has to finish this booking by hand.';
  const rows = [
    ['Codes needed', n], ['Date', what.date], ['Time', what.time], ['Space', what.space], ['People', what.people],
    ['Name', name], ['Company', b.company_name], ['Phone', b.phone], ['Email', b.email], ['Reference', b.reference], ['Notes', b.notes],
  ].filter(r => r[1] !== null && r[1] !== undefined && r[1] !== '');
  return {
    subject: `Gate access: ${codes(n)} needed for ${what.date}, ${name} (${b.reference})`,
    html: shell(`
      <p style="margin:0 0 14px;font:600 16px/1.4 Arial,sans-serif;">${codes(n)} needed for the estate security gate</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 14px;">${rows.map(r =>
    `<tr><td style="padding:3px 14px 3px 0;vertical-align:top;font:600 13px/1.6 Arial,sans-serif;color:${BRAND.muted};white-space:nowrap;">${r[0]}</td><td style="padding:3px 0;font:400 14px/1.6 Arial,sans-serif;color:${BRAND.ink};">${esc(r[1])}</td></tr>`).join('')}</table>
      <p style="margin:0 0 14px;"><strong>Booking status</strong> ${status}</p>
      <p style="margin:0 0 6px;">The ${n === 1 ? 'code is' : 'codes are'} made automatically once the booking is paid. You only need to act if you get a 'Gate code needed by hand' email.</p>
    `, `${codes(n)} for ${esc(name)} on ${what.date}.`),
  };
}

module.exports = { MAX_CODES, GATE_EMAILS, parse, count, codes, boxLine, withGate, alert };
