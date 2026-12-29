// First-booking gate preference: detection, replies, website answers, phone cleaning.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const Pref = require('../netlify/functions/_gate_pref');
const Desk = require('../netlify/functions/submit-desk-day');
const Board = require('../netlify/functions/submit-boardroom');

const NOW = new Date('2026-12-10T01:30:00.000Z');
const who = { first_name: 'Thandi', last_name: 'Mokoena', email: 't@example.co.za', phone: '082 123 4567', terms_accepted: true, popia_consent: true };
const desk = (o) => ({ ...who, product: 'day', date: '2026-12-11', ...o });
const room = (o) => ({ ...who, date: '2026-12-15', start: '09:00', duration_minutes: 120, guests: 4, room: 'either', meeting_type: 'client_meeting', catering: 'none', ...o });

function io() {
  const rows = [], prefs = [];
  return {
    rows, prefs, now: () => NOW, wait: async () => {}, mode: () => 'live', spacebringReady: () => true,
    select: async () => [], update: async (id, patch) => { const r = rows.find(x => x.id === id); if (r) Object.assign(r, patch); },
    log: async () => {}, send: async () => ({ id: 'm' }),
    insert: async (row) => { const b = { id: 'b' + (rows.length + 1), reference: 'XX-2026-0001', created_at: NOW.toISOString(), spacebring: {}, steps: {}, ...row }; rows.push(b); return b; },
    busy: async () => ({ products: { hour: [], half: [], day: [] }, floor: [], rooms: { boardroom: [], chamber: [] }, live: true }),
    provision: async (b) => { b.status = 'held'; b.spacebring = { invoice_title: 'INV-1', membership_ref: 'mem-1' }; return { state: 'held' }; },
    insertLead: async () => {}, findLead: async () => null, updateLead: async () => {},
    staffEmails: ['hello@villagehub.co.za'], notifyEmail: 'hello@villagehub.co.za', villageTableEmails: [],
    prefStore: {
      selectPref: async () => prefs,
      savePref: async (p) => {
        const hit = prefs.find(r => Pref.rowMatches(r, Pref.identityOf(p)));
        const row = { spacebring_customer_id: p.customerId, phone_e164: p.phone, email: p.email, needs_gate_access: p.needs, source: p.source, updated_at: NOW.toISOString() };
        if (hit) Object.assign(hit, row); else prefs.push(row);
        return row;
      },
    },
  };
}

test('phone normaliser strips hidden characters and accepts local SA numbers', async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '../supabase/functions/_shared/gate_pref.js')));
  assert.equal(M.normalisePhone('\u202A+39 392 362 5681\u202C'), '+393923625681');
  assert.equal(M.normalisePhone('0834447080'), '+27834447080');
  assert.equal(M.normalisePhone('\u00A0083 444 7080'), '+27834447080');
  assert.equal(Pref.normalisePhone('\u202A+39 392 362 5681\u202C'), '+393923625681');
  assert.equal(Pref.normalisePhone('0834447080'), '+27834447080');
});

test('yes, no and ambiguous WhatsApp replies', async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '../supabase/functions/_shared/gate_pref.js')));
  for (const t of ['YES', 'yes please', 'Ja', 'yebo', 'please', 'I need one']) assert.equal(M.parseGateReply(t), 'yes', t);
  for (const t of ['no', 'Nee', 'no thanks', 'nee dankie']) assert.equal(M.parseGateReply(t), 'no', t);
  for (const t of ['maybe', 'yes and no', 'what time do you open?', 'ok']) assert.equal(M.parseGateReply(t), 'ambiguous', t);
});

test('first booking asks only when the website form did not already answer', async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '../supabase/functions/_shared/gate_pref.js')));
  assert.equal(M.shouldAskGate({ pref: null, site: null, firstBooking: true, staff: false, test: false }), true);
  assert.equal(M.shouldAskGate({ pref: null, site: { row: { gate_codes: 0 } }, firstBooking: true }), false);
  assert.equal(M.shouldAskGate({ pref: null, site: { row: { gate_codes: 2 } }, firstBooking: true }), false);
  assert.equal(M.shouldAskGate({ pref: { needs_gate_access: true }, site: null, firstBooking: false }), false);
  assert.equal(M.shouldAskGate({ pref: null, site: null, firstBooking: false }), false);
  assert.equal(M.shouldAutoGate({ pref: { needs_gate_access: true }, site: { row: { gate_codes: 0 } } }), true);
  assert.equal(M.shouldAutoGate({ pref: { needs_gate_access: false }, site: null }), false);
});

test('website yes and no are saved as the member preference', async () => {
  const yes = io();
  assert.equal((await Desk.run(desk({ gate_codes: 2 }), yes)).status, 200);
  assert.equal(yes.prefs.length, 1);
  assert.equal(yes.prefs[0].needs_gate_access, true);
  assert.equal(yes.rows[0].gate_codes, 2);

  const no = io();
  assert.equal((await Board.run(room({ gate_codes: 0 }), no)).status, 200);
  assert.equal(no.prefs[0].needs_gate_access, false);
  assert.equal(no.rows[0].gate_codes, 0);
});

test('a later website booking with stored YES gets a gate pass even if the form sends no answer', async () => {
  const x = io();
  x.prefs.push({ email: 't@example.co.za', phone_e164: '+27821234567', needs_gate_access: true, source: 'whatsapp' });
  const r = await Desk.run(desk({ gate_codes: null }), x);
  assert.equal(r.status, 200);
  assert.equal(x.rows[0].gate_codes, 1);
});

test('an explicit website no overrides a stored yes for that booking and is remembered', async () => {
  const x = io();
  x.prefs.push({ email: 't@example.co.za', phone_e164: '+27821234567', needs_gate_access: true });
  await Desk.run(desk({ gate_codes: 0 }), x);
  assert.equal(x.rows[0].gate_codes, 0);
  assert.equal(x.prefs[0].needs_gate_access, false);
});
