const test = require('node:test');
const assert = require('node:assert/strict');

const C = require('../netlify/functions/_confirmation');
const Desk = require('../netlify/functions/_deskday_flow');
const Room = require('../netlify/functions/_boardroom_flow');
const DeskMail = require('../netlify/functions/_deskday_emails');
const RoomMail = require('../netlify/functions/_boardroom_emails');

const T0 = new Date('2026-12-10T02:00:00Z');
const later = (min) => new Date(T0.getTime() + min * 60_000);

function world({ on = true, owner = null, claimFails = false } = {}) {
  const w = { now: T0, owner, on, mails: [], logs: [], rows: [] };
  const mail = {};
  for (const k of ['held', 'confirmed', 'staffPaid', 'reminder', 'released', 'staffLapsed', 'attention']) mail[k] = async (b, pr, o) => { w.mails.push([k, o]); };
  w.d = {
    now: () => w.now, mode: () => 'live', autoRelease: () => true, mail,
    sb: { getInvoice: async () => ({ id: 'i', title: 'INV', status: 'paid' }), updateBooking: async () => {}, getBooking: async () => ({ status: 'confirmed' }) },
    store: {
      save: async () => {}, log: async (id, type) => { w.logs.push(type); },
      select: async (q) => /status=eq\.held/.test(q) ? w.rows.filter(b => b.status === 'held') : /deferred/.test(q) ? w.rows.filter(b => b.status === 'confirmed' && b.steps.confirmed_mail && b.steps.confirmed_mail.deferred) : [],
    },
    confirm: {
      deferring: async () => w.on,
      claim: async () => { if (claimFails) throw new Error('db down'); if (w.owner) return w.owner === 'website' ? 'already' : 'wifi'; w.owner = 'website'; return 'website'; },
    },
  };
  return w;
}
const base = { id: 'r1', status: 'held', first_name: 'Thandi', last_name: 'M', email: 't@x.co.za', phone: '0821234567', billing: 'personal', created_at: '2026-12-09T20:00:00Z', hold_expires_at: '2026-12-10T20:00:00Z', steps: {}, spacebring: { booking_id: 'bk', invoice_id: 'iv' } };
const flows = [
  ['desk', Desk, () => ({ ...base, steps: {}, reference: 'HD-1', product: 'day', seats: 1, starts_at: '2026-12-10T04:30:00Z', ends_at: '2026-12-10T19:00:00Z' })],
  ['boardroom', Room, () => ({ ...base, steps: {}, reference: 'BR-1', room_key: 'chamber', room_title: 'Village Chamber', guests: 4, needs: [], catering: 'none', starts_at: '2026-12-10T07:00:00Z', ends_at: '2026-12-10T09:00:00Z' })],
];
const kinds = (w) => w.mails.map(m => m[0]);

for (const [name, F, make] of flows) {
  test(`${name}: the Wi-Fi function sends the confirmation, the website only tells the team`, async () => {
    const w = world(); w.rows = [make()];
    await F.run(w.d);
    assert.equal(w.rows[0].status, 'confirmed');
    assert.deepEqual(kinds(w), ['staffPaid']);
    w.owner = 'wifi'; w.now = later(15);
    await F.run(w.d); w.now = later(30); await F.run(w.d);
    assert.deepEqual(kinds(w), ['staffPaid']);
    assert.equal(w.rows[0].steps.confirmed_mail.by, 'wifi');
  });

  test(`${name}: no code email by the next run, so the website confirms once`, async () => {
    const w = world(); w.rows = [make()];
    await F.run(w.d);
    w.now = later(5); await F.run(w.d);
    assert.deepEqual(kinds(w), ['staffPaid']); // too early
    for (const m of [15, 30, 45]) { w.now = later(m); await F.run(w.d); }
    assert.deepEqual(kinds(w), ['staffPaid', 'confirmed']);
    assert.deepEqual(w.logs.filter(x => x === 'confirmation_without_code').length, 1);
  });

  test(`${name}: switch off works as before, and still never doubles up`, async () => {
    const off = world({ on: false }); off.rows = [make()];
    await F.run(off.d); off.now = later(15); await F.run(off.d);
    assert.deepEqual(kinds(off), ['confirmed', 'staffPaid']);
    const taken = world({ on: false, owner: 'wifi' }); taken.rows = [make()];
    await F.run(taken.d);
    assert.deepEqual(kinds(taken), ['staffPaid']);
  });

  test(`${name}: a claim table fault does not cost the guest the confirmation when the switch is off`, async () => {
    const w = world({ on: false, claimFails: true }); w.rows = [make()];
    await F.run(w.d);
    assert.deepEqual(kinds(w), ['confirmed', 'staffPaid']);
  });
}

test('a member booking confirmed on the spot is left to the Wi-Fi function only when the switch is on', async () => {
  const on = world(), b = flows[0][2]();
  assert.equal(await C.leaveToWifi(b, Desk, on.d), true);
  assert.equal(b.steps.confirmed_mail.deferred, true);
  assert.equal(b.steps.confirmed_mail.member, true);
  assert.equal(await C.leaveToWifi(flows[0][2](), Desk, world({ on: false }).d), false);
  assert.equal(await C.leaveToWifi(flows[0][2](), Desk, world({ on: false, owner: 'wifi' }).d), true);
});

test('no email still says the code comes by WhatsApp or in the morning', () => {
  const desk = flows[0][2](), room = flows[1][2]();
  const pr = { exVat: 250, inclVat: 287.5, hours: 2, rate: 350 };
  for (const m of [DeskMail.held(desk, pr), DeskMail.received(desk, pr), DeskMail.confirmed(desk, pr), DeskMail.confirmed(desk, pr, { member: true }), RoomMail.held(room, pr), RoomMail.received(room, pr), RoomMail.confirmed(room, pr)]) {
    assert.doesNotMatch(m.html, /comes by WhatsApp|first thing in the morning/);
    assert.doesNotMatch(m.html, /undefined|—/);
  }
});
