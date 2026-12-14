// One "Booking confirmed" email per booking, with the Wi-Fi code in it.
// Runs the real edge function (supabase/functions/wifi-booking-voucher-next)
// against an in-memory database and fake Spacebring, Ruijie, WhatsApp and Resend.

const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { stripTypeScriptTypes } = require('node:module');

const Handover = require('../netlify/functions/_confirmation_handover');
const Closed = require('../netlify/functions/_closed_days');
const Board = require('../netlify/functions/_boardroom');
const DeskFlow = require('../netlify/functions/_deskday_flow');
const DeskMail = require('../netlify/functions/_deskday_emails');
const BoardMail = require('../netlify/functions/_boardroom_emails');

const FN = path.join(__dirname, '../supabase/functions/wifi-booking-voucher-next');
const NOW = '2026-12-10T01:30:00.000Z'; // 03:30 SAST: codes go out at any hour
let M, handler, db, net;

// ---------- in-memory Supabase ----------
const pluck = (row, col) => {
  const m = col.match(/^(\w+)->>(\w+)$/);
  return m ? (row[m[1]] || {})[m[2]] : row[col];
};
function table(name) {
  const rows = (db[name] = db[name] || []);
  const f = []; let op = 'select', patch, max = Infinity, one = false;
  const q = {
    select() { return q; }, order() { return q; },
    limit(n) { max = n; return q; },
    eq(c, v) { f.push(r => pluck(r, c) === v); return q; },
    in(c, v) { f.push(r => v.includes(pluck(r, c))); return q; },
    not(c, _o, v) { f.push(r => (pluck(r, c) ?? null) !== v); return q; },
    lt(c, v) { f.push(r => pluck(r, c) < v); return q; },
    lte(c, v) { f.push(r => pluck(r, c) <= v); return q; },
    gt(c, v) { f.push(r => pluck(r, c) > v); return q; },
    update(p) { op = 'update'; patch = p; return q; },
    insert(p) { op = 'insert'; patch = p; return q; },
    upsert(p, o) { op = 'upsert'; patch = p; q.key = o.onConflict; return q; },
    delete() { op = 'delete'; return q; },
    maybeSingle() { one = true; return q; }, single() { one = true; return q; },
    then(ok, bad) { return Promise.resolve().then(exec).then(ok, bad); },
  };
  function exec() {
    if (op === 'insert') {
      if (name === 'wa_wifi_vouchers' && rows.some(r => r.booking_ref === patch.booking_ref)) return { data: null, error: { code: '23505', message: 'duplicate' } };
      const r = { id: `${name}-${rows.length + 1}`, updated_at: NOW, ...patch }; rows.push(r);
      return { data: one ? r : [r], error: null };
    }
    if (op === 'upsert') {
      const hit = rows.find(r => r[q.key] === patch[q.key]);
      if (hit) Object.assign(hit, patch); else rows.push({ id: `${name}-${rows.length + 1}`, ...patch });
      return { data: null, error: null };
    }
    const hits = rows.filter(r => f.every(t => t(r))).slice(0, max);
    if (op === 'update') hits.forEach(r => Object.assign(r, patch));
    if (op === 'delete') db[name] = rows.filter(r => !hits.includes(r));
    const data = hits.map(r => ({ ...r }));
    return { data: one ? data[0] || null : data, error: null };
  }
  return q;
}
const client = {
  from: table,
  rpc: async (fn, a) => {
    if (fn === 'wifi_get_secret') return { data: { wifi_fn_key: 'k', resend_api_key: 're', ruijie_appid: 'a', ruijie_secret: 's', ruijie_group_id: 'g', spacebring_client_id: 'i', spacebring_client_secret: 's' }[a.p_name] || null };
    if (fn === 'wa_get_secret') return { data: 'wa' };
    if (fn === 'wa_hd_norm_phone_za') return { data: a.p ? '+27' + a.p.replace(/\D/g, '').slice(-9) : null };
    if (fn === 'wa_hd_wifi_package_for') return { data: { package_name: '1Day', validity_minutes: 1440 } };
    return { data: null };
  },
};

// ---------- fake network ----------
const res = (d, status = 200) => new Response(JSON.stringify(d), { status });
async function fakeFetch(url, o = {}) {
  url = String(url);
  if (url.includes('api.spacebring.com')) {
    const p = url.split('api.spacebring.com')[1];
    if (p.startsWith('/resources/bookings/v1?')) return res({ bookings: net.bookings });
    if (p.startsWith('/resources/bookings/v1/')) { const b = net.bookings.find(x => p.endsWith(x.id)); return b ? res({ booking: b }) : res({}, 404); }
    if (p.startsWith('/billing/invoices/v1/')) return res({ invoice: net.invoices[p.split('/').pop()] || {} });
  }
  if (url.includes('access_token?token=')) return res({ code: 0, accessToken: 't' });
  if (url.includes('voucher/create')) { if (net.ruijieDown) return res({ code: 9, msg: 'down' }); net.minted++; return res({ code: 0, data: [{ codeNo: `code${net.minted}`, uuid: 'u' }] }); }
  if (url.includes('message_templates')) return res({ data: [{ name: 'vh_booking_welcome_menu', language: 'en', status: 'APPROVED' }] });
  if (url.includes('graph.facebook.com')) { if (net.waDown) return res({ error: { code: 100, message: 'Invalid parameter' } }, 400); net.wa.push(JSON.parse(o.body)); return res({ messages: [{ id: 'w' + net.wa.length }] }); }
  if (url.includes('api.resend.com')) {
    const key = o.headers['Idempotency-Key'];
    if (net.keys[key]) return net.keys[key] === o.body ? res({ id: 'same' }) : res({ name: 'invalid_idempotent_request', message: 'key reused' }, 409);
    net.keys[key] = o.body;
    net.mail.push({ key, ...JSON.parse(o.body) });
    return res({ id: 'm' + net.mail.length });
  }
  throw new Error('unexpected fetch ' + url);
}
const call = async (body) => (await handler(new Request('https://x/f', { method: 'POST', headers: { 'x-vh-key': 'k' }, body: JSON.stringify({ now: NOW, ...body }) }))).json();
const toClients = () => net.mail.filter(m => m.to[0] !== 'hello@villagehub.co.za');

// ---------- sample bookings ----------
const DESK = { id: '47b9', title: '🏕 Village Nomad (One Day Pass) - R250 / Day', type: 'hotDesk' };
function webBooking(n, over) {
  return {
    id: `bk-${n}`, createDate: '2026-12-09T20:19:26Z', startDate: '2026-12-10T04:30:00Z', endDate: '2026-12-10T19:00:00Z', status: 'confirmed',
    title: `Thandi Mokoena (HD-2026-010${n})`, metadata: { vh_reference: `HD-2026-010${n}`, vh_hold: 'false' }, resource: DESK, quantity: 1, paymentCategory: 'free',
    userOwner: { name: 'Thandi', surname: 'Mokoena', email: `p${n}@example.co.za`, phoneNumber: '0821234567' }, ...over,
  };
}
function deskRow(n, over) {
  return {
    id: `d${n}`, reference: `HD-2026-010${n}`, status: 'confirmed', mode: 'live', product: 'day', seats: 1, starts_at: '2026-12-10T04:30:00Z', ends_at: '2026-12-10T19:00:00Z',
    billing: 'company', company_name: 'Mokoena Design', first_name: 'Thandi', last_name: 'Mokoena', email: `p${n}@example.co.za`, phone: '0821234567',
    amount_incl_vat: 287.5, paid_at: '2026-12-10T01:05:00.000Z', spacebring: { booking_id: `bk-${n}`, invoice_id: 'inv-1' }, steps: { confirmed_mail: { via: 'wifi' } }, ...over,
  };
}

before(async () => {
  M = await import(pathToFileURL(path.join(FN, '_confirmation_email.js')));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wifi-fn-'));
  for (const f of ['_confirmation_email.js', '_signature.js']) fs.copyFileSync(path.join(FN, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const src = stripTypeScriptTypes(fs.readFileSync(path.join(FN, 'index.ts'), 'utf8'))
    .replace(/import \{ createClient \} from "npm:[^"]+";/, 'const createClient = () => globalThis.__client;');
  fs.writeFileSync(path.join(dir, 'index.js'), src);
  globalThis.__client = client;
  globalThis.Deno = { env: { get: () => undefined }, serve: (h) => { handler = h; } };
  globalThis.fetch = fakeFetch;
  await import(pathToFileURL(path.join(dir, 'index.js')));
});
beforeEach(() => {
  net = { bookings: [], invoices: {}, minted: 0, wa: [], mail: [], keys: {}, ruijieDown: false, waDown: false };
  db = { wa_settings: [
    { key: 'wifi_booking_config', value: { live_send: true, mint_enabled: true, email_send_enabled: true, alerts_enabled: true, go_live_at: '2026-11-23T10:46:42Z' } },
    { key: 'wifi_ssid', value: { value: 'The Village Hub Guest' } },
  ] };
});

// ---------- the edge function ----------
test('a paid website desk booking gets one email with the details and the code, and the WhatsApp still goes', async () => {
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  for (const type of ['booking.updated', 'booking.paid']) await call({ type, booking: { id: 'bk-1' } });
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.equal(net.minted, 1);
  assert.equal(net.wa.length, 1);
  assert.equal(net.wa[0].template.name, 'vh_booking_welcome_menu');
  const m = toClients()[0];
  assert.equal(m.from, 'The Village Hub <hello@villagehub.co.za>');
  assert.deepEqual(m.bcc, ['hello@villagehub.co.za']);
  assert.equal(m.subject, 'Booking confirmed: Hot desk, full day on Thursday 10 December 2026 (HD-2026-0101)');
  for (const x of ['Hot desk, full day', 'Thursday 10 December 2026', '06:30 to 21:00', 'Mokoena Design', 'R287.50 incl. VAT', M.MENU_URL]) { assert.ok(m.html.includes(x), x); assert.ok(m.text.includes(x), x); }
  assert.match(m.html, /Network: <strong>The Village Hub Guest<\/strong>/);
  assert.match(m.html, /Your code: <strong[^>]*>code1<\/strong>/);
  assert.match(m.html, /village-hub-signature-banner\.gif/);
  assert.doesNotMatch(m.html + m.text + m.subject, /by WhatsApp|—|–/);
});

test('two people on one invoice: one email and one code each, each with their own amount', async () => {
  net.bookings = [webBooking(1), webBooking(2)]; db.desk_day_bookings = [deskRow(1), deskRow(2)];
  await call({ mode: 'sweep' }); await call({ mode: 'sweep' });
  assert.deepEqual(toClients().map(m => m.to[0]).sort(), ['p1@example.co.za', 'p2@example.co.za']);
  const codes = toClients().map(m => m.text.match(/code: (\w+)/)[1]);
  assert.equal(new Set(codes).size, 2);
  for (const m of toClients()) assert.match(m.text, /Amount: R287\.50 incl\. VAT/);
});

test('a hold is left alone while unpaid, and handled on the next sweep once its invoice is paid', async () => {
  net.bookings = [webBooking(1, { title: 'HOLD unpaid: Thandi Mokoena (HD-2026-0101)', metadata: { vh_reference: 'HD-2026-0101', vh_hold: 'true' } })];
  db.desk_day_bookings = [deskRow(1, { status: 'held', paid_at: null, steps: {} })];
  net.invoices['inv-1'] = { status: 'issued', amountRemaining: 287.5 };
  await call({ mode: 'sweep' });
  assert.equal(net.mail.length + net.wa.length + net.minted, 0);
  net.invoices['inv-1'] = { status: 'paid', amountRemaining: 0 };
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.match(toClients()[0].text, /Payment received, thank you/);
});

test('a hold with no website record is never treated as paid', async () => {
  net.bookings = [webBooking(1, { title: 'HOLD unpaid: X', metadata: { vh_hold: 'true' } })];
  await call({ mode: 'sweep' });
  assert.equal(net.minted, 0);
});

test('a booking made in Spacebring gets the same combined email, from what Spacebring knows', async () => {
  net.bookings = [{
    id: 'sb-1', createDate: '2026-12-09T10:00:00Z', startDate: '2026-12-11T07:30:00Z', endDate: '2026-12-11T08:30:00Z', status: 'confirmed',
    resource: { title: 'VILLAGE CHAMBER', type: 'room' }, paymentCategory: 'invoice',
    customer: { id: 'c', company: { title: 'Nel Accounting (Pty) Ltd' } }, userOwner: { name: 'Sam', surname: 'Nel', email: 'sam@example.co.za', phoneNumber: '' },
    payments: [{ transactionType: 'charge', status: 'succeeded', type: 'invoice', method: { type: 'invoice', invoice: { invoiceRef: 'inv-9' } }, price: { type: 'money', money: { grossAmount: 402.5 } } }],
  }];
  net.invoices['inv-9'] = { status: 'paid' };
  await call({ mode: 'sweep' });
  const m = toClients()[0];
  assert.equal(m.subject, 'Booking confirmed: Village Chamber on Friday 11 December 2026');
  for (const x of ['Time: 09:30 to 10:30', 'Company: Nel Accounting (Pty) Ltd', 'Amount: R402.50 incl. VAT', 'Your code: code1']) assert.ok(m.text.includes(x), x);
  assert.doesNotMatch(m.text, /Payment received|People:|Reference:/);
  assert.equal(net.wa.length, 0); // no number
  assert.equal(db.wa_wifi_vouchers[0].status, 'sent');
});

test('when the website has already confirmed, only the code is sent and it is not called a confirmation', async () => {
  for (const cm of [{ via: 'fallback' }, { at: 'x' }]) { // fallback, or a confirmation sent before this change
    net.mail = []; net.keys = {}; db.wa_wifi_vouchers = [];
    net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1, { steps: { confirmed_mail: cm } })];
    await call({ mode: 'sweep' });
    assert.equal(toClients().length, 1);
    assert.match(toClients()[0].subject, /^Your Wi-Fi code: /);
    assert.doesNotMatch(toClients()[0].html, /confirmed/i);
  }
});

test('a photo finish with the website fallback: the shared key stops a second confirmation, the code still arrives', async () => {
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  net.keys[Handover.confirmationKey('bk-1')] = 'the website fallback';
  await call({ mode: 'sweep' });
  assert.deepEqual(toClients().map(m => m.key), ['vh-wifi-code-bk-1']);
});

test('a failed WhatsApp does not hold back the only confirmation, and retries do not repeat it', async () => {
  net.waDown = true; net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  await call({ mode: 'sweep' }); await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.equal(net.minted, 1);
});

test('an email queued by the old poller goes out as the combined email; a cancelled booking gets none', async () => {
  const v = (n, o) => ({ id: 'v' + n, booking_ref: `bk-${n}`, status: 'sent', is_test: false, voucher_code: 'old' + n, validity_minutes: 1440, contact_email: `p${n}@example.co.za`, email_status: 'pending', email_subject: 'old', email_html: 'old', booking_end: '2026-12-10T19:00:00Z', updated_at: NOW, ...o });
  net.bookings = [webBooking(1), webBooking(2, { status: 'canceled' })];
  db.desk_day_bookings = [deskRow(1), deskRow(2)]; db.wa_wifi_vouchers = [v(1), v(2)];
  await call({ mode: 'send_emails' });
  assert.equal(toClients().length, 1);
  assert.match(toClients()[0].subject, /^Booking confirmed/);
  assert.match(toClients()[0].text, /old1/);
  assert.equal(db.wa_wifi_vouchers[1].email_status, 'skipped');
});

test('a dry run writes and sends nothing', async () => {
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  const r = await call({ mode: 'sweep', dry_run: true });
  assert.equal(r.version, 'v23');
  assert.equal(net.mail.length + net.wa.length + net.minted + (db.wa_wifi_vouchers || []).length, 0);
});

// ---------- the email ----------
test('boardroom extras, member credits, self-service dates and awkward names', () => {
  const room = { resource: { title: 'Village Boardroom', type: 'room' }, startDate: '2026-12-15T07:00:00Z', endDate: '2026-12-15T09:00:00Z', userOwner: { name: '<b>x</b>' } };
  const wifi = { network: 'N', code: 'c', validity: '10 hours' };
  const web = M.confirmationEmail(M.describeBooking(room, { kind: 'boardroom', row: { status: 'confirmed', guests: 6, needs: ['screen'], catering: 'village_table', amount_incl_vat: 897, billing: 'personal', steps: {}, spacebring: {} } }), wifi);
  for (const re of [/People: 6/, /R897 incl\. VAT/, /HDMI or USB-C/, /They'll send you a quote/]) assert.match(web.text, re);
  assert.doesNotMatch(web.html, /<b>x/);
  const credit = M.describeBooking({ ...room, payments: [{ status: 'succeeded', price: { credits: { totalAmount: 2 } } }] }, null);
  assert.equal(credit.amount, '2 booking credits');
  assert.equal(M.describeBooking({ ...room, paymentCategory: 'free' }, null).amount, null);
  const xmas = M.confirmationEmail(M.describeBooking({ ...room, resource: DESK, startDate: '2026-12-22T04:30:00Z', endDate: '2026-12-22T19:00:00Z' }, null), wifi);
  assert.match(xmas.text, /self-service/); assert.doesNotMatch(xmas.text, /Front desk/);
});

test('gate codes asked for on the website show in the combined email, and only then', () => {
  const b = webBooking(1), wifi = { network: 'N', code: 'c', validity: '1 day' };
  const yes = M.confirmationEmail(M.describeBooking(b, { kind: 'desk', row: deskRow(1, { gate_codes: 3 }) }), wifi);
  assert.match(yes.text, /Gate access: 3 codes requested/); assert.match(yes.html, /contact you with your access codes before your visit/);
  for (const g of [0, null, undefined]) assert.doesNotMatch(M.confirmationEmail(M.describeBooking(b, { kind: 'desk', row: deskRow(1, { gate_codes: g }) }), wifi).text, /gate/i);
});

test('a booking over two days shows both dates, a one-day booking shows date and time', () => {
  const wifi = { network: 'N', code: 'c', validity: '2 days' };
  const room = { resource: { title: 'Village Boardroom', type: 'room' }, startDate: '2026-12-14T07:00:00Z', endDate: '2026-12-15T15:00:00Z' };
  const two = M.describeBooking(room, null), mail = M.confirmationEmail(two, wifi);
  assert.match(mail.text, /Starts: Monday 14 December 2026, 09:00\nEnds: Tuesday 15 December 2026, 17:00/);
  assert.doesNotMatch(mail.text, /^(Date|Time):/m); assert.match(mail.html, /Tuesday 15 December 2026, 17:00/);
  assert.match(M.wifiOnlyEmail(two, wifi).text, /09:00 to Tuesday 15 December 2026, 17:00/);
  // 21:30 UTC is 23:30 in South Africa: still the same day
  const one = M.confirmationEmail(M.describeBooking({ ...room, endDate: '2026-12-14T21:30:00Z' }, null), wifi).text;
  assert.match(one, /Date: Monday 14 December 2026\nTime: 09:00 to 23:30/); assert.doesNotMatch(one, /Ends:/);
});

test('the copies of website settings in the edge function match the website', () => {
  assert.deepEqual(M.LIMITED_SERVICE, Closed.LIMITED_SERVICE);
  assert.equal(M.VILLAGE_APP, Closed.VILLAGE_APP);
  assert.deepEqual(M.NEEDS, Board.NEEDS);
});

// ---------- the website's safety net ----------
function site(rows, v, mailResult) {
  const sent = [], logs = [];
  return { sent, logs, d: {
    now: () => new Date(NOW), mode: () => 'live', voucher: async () => v,
    store: { select: async () => rows, save: async (id, p) => Object.assign(rows.find(r => r.id === id), p), log: async (id, t) => logs.push(t) },
    mail: { confirmed: async (b, pr, o) => { sent.push([b.reference, o]); return mailResult || { id: 'm' }; } },
  } };
}
test('fallback: sends once when no combined email went out, never when one did', async () => {
  const price = () => ({});
  const rows = [deskRow(1)];
  const s = site(rows, { status: 'error', email_status: null });
  await Handover.run(s.d, price);
  assert.deepEqual(s.sent, [['HD-2026-0101', { member: false }]]);
  assert.equal(rows[0].steps.confirmed_mail.via, 'fallback');

  const ok = site([deskRow(1)], { status: 'sent', email_status: 'sent' });
  await Handover.run(ok.d, price);
  assert.equal(ok.sent.length, 0);

  const lost = [deskRow(1)];
  const l = site(lost, null, { error: '409' });
  await Handover.run(l.d, price);
  assert.equal(lost[0].steps.confirmed_mail.via, 'wifi'); // put back, looked at again next run
});
test('fallback: waits 20 minutes, an hour if the email is queued, and skips cancelled or finished bookings', () => {
  const at = (min) => deskRow(1, { paid_at: new Date(Date.parse(NOW) - min * 60000).toISOString() });
  const now = new Date(NOW);
  assert.equal(Handover.decide(at(10), null, now), 'wait');
  assert.equal(Handover.decide(at(25), null, now), 'fallback');
  assert.equal(Handover.decide(at(25), { status: 'sent', email_status: 'pending' }, now), 'wait');
  assert.equal(Handover.decide(at(65), { status: 'sent', email_status: 'pending' }, now), 'fallback');
  assert.equal(Handover.decide(at(25), { status: 'awaiting_payment' }, now), 'fallback'); // member with something to pay
  assert.equal(Handover.decide(at(25), { status: 'revoke_requested' }, now), 'cancelled');
  assert.equal(Handover.decide({ ...at(25), ends_at: '2026-12-10T01:00:00Z' }, null, now), 'ended');
});
test('the booking pages no longer say the code waits for the morning', () => {
  for (const p of ['hot-desk-stellenbosch.html', 'book-boardroom.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    assert.doesNotMatch(html, /paid after hours|code comes by WhatsApp/);
    assert.match(html, /comes by email and WhatsApp within minutes of paying/);
  }
});
test('no website email promises the code by WhatsApp any more', () => {
  const b = { ...deskRow(1), hold_expires_at: NOW, spacebring: {} };
  const pr = DeskFlow.priceOf(b);
  const r = { ...b, room_title: 'Village Chamber', guests: 4, needs: [], catering: 'none' };
  const rp = Board.price('chamber', 60);
  const all = [DeskMail.held(b, pr), DeskMail.received(b, pr), DeskMail.confirmed(b, pr), BoardMail.held(r, rp), BoardMail.received(r, rp), BoardMail.confirmed(r, rp)];
  for (const m of all) assert.doesNotMatch(m.html, /comes by WhatsApp|paid after hours/);
});
