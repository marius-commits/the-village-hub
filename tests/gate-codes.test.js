// The booking forms ask about estate security gate codes; Marius, Francois and
// Christel are told when any are needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Gate = require('../netlify/functions/_gate');
const D = require('../netlify/functions/_deskday');
const B = require('../netlify/functions/_boardroom');
const Desk = require('../netlify/functions/submit-desk-day');
const Board = require('../netlify/functions/submit-boardroom');
const DeskMail = require('../netlify/functions/_deskday_emails');
const DeskFlow = require('../netlify/functions/_deskday_flow');

const NOW = new Date('2026-11-27T08:00:00Z');
const who = { first_name: 'Thandi', last_name: 'Mokoena', email: 't@example.co.za', phone: '082 123 4567', terms_accepted: true, popia_consent: true };
const desk = (o) => ({ ...who, product: 'hour', date: '2026-11-30', start: '09:00', duration_minutes: 120, ...o });
const room = (o) => ({ ...who, date: '2026-12-03', start: '09:00', duration_minutes: 120, guests: 8, room: 'either', meeting_type: 'client_meeting', catering: 'none', ...o });

function io(o = {}) {
  const sent = [], events = [], rows = [];
  return {
    sent, events, rows, now: () => NOW, wait: async () => {}, mode: () => 'live', spacebringReady: () => true,
    select: async () => [], update: async () => {}, log: async (id, type, a, detail) => events.push({ type, detail }),
    insert: async (row) => { const b = { id: 'b1', reference: 'XX-2026-0001', created_at: NOW.toISOString(), spacebring: {}, steps: {}, ...row }; rows.push(b); return b; },
    busy: async () => ({ products: { hour: [], half: [], day: [] }, floor: [], rooms: { boardroom: [], chamber: [] }, live: true }),
    provision: async (b) => { b.status = 'held'; b.spacebring = { invoice_title: 'INV-1' }; return { state: 'held' }; },
    send: async (a) => { if (o.gateFails && a.to === Gate.GATE_EMAILS) return { error: 'down' }; sent.push(a); return { id: 'm' }; },
    insertLead: async () => {}, findLead: async () => null, updateLead: async () => {},
    prefStore: { prefs: [], selectPref: async function () { return this.prefs; }, savePref: async function (p) { this.prefs.push({ ...p, needs_gate_access: p.needs, phone_e164: p.phone, email: p.email, spacebring_customer_id: p.customerId }); return p; } },
    staffEmails: ['hello@villagehub.co.za', 'schalk@villagehub.co.za'], notifyEmail: 'hello@villagehub.co.za', villageTableEmails: [],
  };
}
const gateMail = (x) => x.sent.filter(m => /^Gate access/.test(m.subject));

test('the people who arrange codes: Marius, Francois and Christel, at addresses that work', () => {
  for (const e of ['marius@brick-field.co.za', 'francois@brick-field.co.za', 'christel@villagehub.co.za']) assert.ok(Gate.GATE_EMAILS.includes(e), e);
  assert.ok(!Gate.GATE_EMAILS.includes('francois@villagehub.co.za')); // bounces
});

for (const [name, S, make] of [['desk', Desk, desk], ['boardroom', Board, room]]) {
  test(`${name}: asking for codes saves the number and sends one alert`, async () => {
    const x = io();
    const r = await S.run(make({ gate_codes: 3 }), x);
    assert.equal(r.status, 200);
    assert.equal(x.rows[0].gate_codes, 3);
    assert.equal(gateMail(x).length, 1);
    const m = gateMail(x)[0];
    assert.deepEqual(m.to, Gate.GATE_EMAILS);
    assert.equal(m.replyTo, 't@example.co.za');
    assert.match(m.subject, /3 codes needed for .* Thandi Mokoena \(XX-2026-0001\)/);
    for (const re of [/082 123 4567/, /09:00 to 11:00/, /Not paid yet/]) assert.match(m.html, re);
    assert.match(m.html, /The codes are made automatically once the booking is paid/);
    assert.match(m.html, /Gate code needed by hand/);
    assert.doesNotMatch(m.html, /Arrange the codes/);
    assert.doesNotMatch(m.subject + m.html, /—/);
    assert.match(x.sent[0].html, /Gate access<\/strong> 3 codes requested/); // the customer's own email
    assert.ok(x.events.some(e => e.type === 'gate_codes_alert' && e.detail.sent));
  });
  test(`${name}: no codes, or a page that did not ask, books as before and alerts nobody`, async () => {
    for (const v of [0, undefined, null]) {
      const x = io();
      const r = await S.run(make({ gate_codes: v }), x);
      assert.equal(r.status, 200);
      assert.equal(x.rows[0].gate_codes, v === 0 ? 0 : null);
      assert.equal(gateMail(x).length, 0);
      assert.ok(x.sent.every(m => !/Gate access/.test(m.html)));
    }
  });
  test(`${name}: a silly number is refused before anything is saved; a failed alert never loses the booking`, async () => {
    for (const v of [-1, 2.5, 61, 'lots']) {
      const x = io();
      assert.equal((await S.run(make({ gate_codes: v }), x)).status, 400);
      assert.equal(x.rows.length, 0);
    }
    const x = io({ gateFails: true });
    assert.equal((await S.run(make({ gate_codes: 1 }), x)).status, 200);
    assert.ok(x.events.some(e => e.type === 'gate_codes_alert' && e.detail.sent === false));
  });
}

test('a large group that needs a quote is asked and alerted too', async () => {
  const x = io();
  const r = await Board.run(room({ guests: 30, date: '2026-12-05', gate_codes: 12 }), x);
  assert.equal(r.body.route, 'quote');
  assert.match(gateMail(x)[0].html, /quote request, not a confirmed booking/);
});

test('when the booking is paid or lapses, the gate people hear, with nobody emailed twice', () => {
  const staff = ['hello@villagehub.co.za', 'schalk@villagehub.co.za'];
  const to = Gate.withGate(staff, { gate_codes: 2 });
  assert.equal(to.length, new Set(to).size);
  assert.equal(to.length, 5);
  assert.deepEqual(Gate.withGate(staff, { gate_codes: 0 }), staff);
  const b = { ...D.parse(desk({ gate_codes: 1 }), NOW).row, reference: 'HD-1', hold_expires_at: NOW.toISOString() };
  assert.match(DeskMail.staffPaid(b, D.price('hour', 120)).html, /3\. Security gate: 1 code to arrange/);
  assert.match(DeskFlow.memo(b), /Security gate: 1 code needed/);
});

test('one code and several codes tell the team they are made automatically', () => {
  const what = { space: 'Hot desk', date: '1 December 2026', time: '09:00 to 11:00', people: 1, state: 'held' };
  const one = Gate.alert({ ...who, gate_codes: 1, reference: 'HD-1', company_name: 'Mokoena Design', notes: '' }, what);
  assert.match(one.html, /The code is made automatically once the booking is paid/);
  assert.doesNotMatch(one.html, /The codes are made/);
  const many = Gate.alert({ ...who, gate_codes: 3, reference: 'HD-1', company_name: 'Mokoena Design', notes: '' }, what);
  assert.match(many.html, /The codes are made automatically once the booking is paid/);
});

test('both pages ask, and allow the same maximum as the server', () => {
  for (const p of ['hot-desk-stellenbosch.html', 'book-boardroom.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    assert.match(html, /Will you need access codes for the estate security gate\?/);
    assert.ok(html.includes(`var MAX_GATE = ${Gate.MAX_CODES};`));
    assert.ok(html.includes(`max="${Gate.MAX_CODES}"`));
    assert.match(html, /gate_codes: gateCodes\(\)|p\.gate_codes = gateCodes\(\)/);
    assert.match(html, /Your gate access ' \+ \(n === 1 \? 'code comes' : 'codes come'\) \+ ' with your booking confirmation by email and WhatsApp\./);
    assert.doesNotMatch(html, /We will contact you with/);
  }
});
