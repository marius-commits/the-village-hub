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
    if (fn === 'wifi_get_secret') return { data: { wifi_fn_key: 'k', resend_api_key: 're', ruijie_appid: 'a', ruijie_secret: 's', ruijie_group_id: 'g', spacebring_client_id: 'i', spacebring_client_secret: 's', kisi_api_key: net.kisi.key }[a.p_name] || null };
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
  if (url.includes('api.kisi.io')) {
    const p = url.split('api.kisi.io')[1];
    net.kisi.calls.push({ method: o.method, path: p, auth: o.headers.authorization, body: o.body ? JSON.parse(o.body) : null });
    if (net.kisi.down) return res({ message: 'unavailable' }, 503);
    if (o.method === 'POST' && p === '/group_links') { const n = net.kisi.calls.filter(c => c.method === 'POST').length; return res({ id: 900 + n, secret: `sEcReT${n}abcdef`, ...JSON.parse(o.body).group_link }); }
    if (o.method === 'DELETE' && p.startsWith('/group_links/')) return new Response(null, { status: 204 });
    if (o.method === 'GET' && p.startsWith('/groups/')) return res({ id: 819763, name: 'Entrance Door Access Group', locks_count: 2 });
  }
  if (url.includes('/functions/v1/gate-code')) {
    const body = JSON.parse(o.body || '{}');
    net.gate.calls.push({ body, key: o.headers['x-vh-key'] });
    if (body.mode === 'enqueue' && net.gate.failEnqueue) return res({ ok: false, error: 'down' }, 500);
    if (body.mode === 'status' && net.gate.failStatus) return res({ ok: false, error: 'down' }, 500);
    if (body.mode === 'status') return res({ ok: true, jobs: net.gate.jobs });
    if (body.mode === 'enqueue') return res({ ok: true, enqueued: [] });
    if (body.mode === 'release' || body.mode === 'mark_notified') return res({ ok: true, mode: body.mode, rows: net.gate.jobs.length });
    return res({ ok: false, error: 'unknown mode' }, 400);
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
  for (const f of ['_confirmation_email.js', '_signature.js', '_kisi.js']) fs.copyFileSync(path.join(FN, f), path.join(dir, f));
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
  net = { bookings: [], invoices: {}, minted: 0, wa: [], mail: [], keys: {}, ruijieDown: false, waDown: false, gate: { jobs: [], calls: [], failEnqueue: false, failStatus: false }, kisi: { key: 'kk', calls: [], down: false } };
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
  assert.equal(net.wa[0].template.components[0].parameters[4].text, '🔑 Code: *code1*');
  assert.doesNotMatch(JSON.stringify(net.wa[0]), /Estate gate/);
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
  assert.equal(net.gate.calls.length, 0); // made in Spacebring: no website row, no gate jobs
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
  assert.equal(r.version, 'v25');
  assert.equal(net.mail.length + net.wa.length + net.minted + (db.wa_wifi_vouchers || []).length, 0);
  assert.equal(net.gate.calls.length, 0);
});

// ---------- estate gate codes in the same email ----------
const WINDOW = 'from 00:00 on 10 December 2026 until 00:00 on 11 December 2026';
const GATE_LINE = 'Give the code or show the QR code to security at the Nooitgedacht Village main gate.';
const FOLLOW = 'Your estate gate access code will follow in a separate email and WhatsApp shortly.';
function readyJob(i, code) {
  return {
    person_index: i, first_name: 'Thandi', last_name: i === 1 ? 'Mokoena' : `Guest ${i}`, status: 'ready', code,
    window: WINDOW, pass_url: `https://example.test/pass/${i}.png`,
  };
}
const modes = (m) => net.gate.calls.filter(c => c.body.mode === m);
const ago = (min) => new Date(Date.parse(NOW) - min * 60000).toISOString();
const waCode = () => net.wa[0].template.components[0].parameters[4].text;
const WIFI_ONLY = '🔑 Code: *code1*';

test('gate section for one person: code, name, window, gate line and the pass image, then marked notified', async () => {
  net.gate.jobs = [readyJob(1, '48291')];
  net.bookings = [webBooking(1)];
  db.desk_day_bookings = [deskRow(1, { gate_codes: 1 })];
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.equal(net.wa.length, 1);
  assert.equal(net.wa[0].template.name, 'vh_booking_welcome_menu');
  assert.equal(waCode(), '🔑 Code: *code1* Estate gate code: 48291');
  assert.equal(net.wa[0].template.components[0].parameters[3].text, '📶 Wi-Fi: *The Village Hub Guest*');
  for (const p of net.wa[0].template.components[0].parameters) assert.doesNotMatch(p.text, /[\r\n\t]| {5}/);
  const enq = modes('enqueue');
  assert.equal(enq.length, 1);
  assert.equal(enq[0].key, 'k');
  assert.equal(enq[0].body.booking_ref, 'bk-1');
  assert.equal(enq[0].body.source, 'website_desk');
  assert.equal(enq[0].body.hold_for_confirmation, true);
  assert.equal(enq[0].body.start_date, '2026-12-10');
  assert.equal(enq[0].body.end_date, '2026-12-10');
  assert.deepEqual(enq[0].body.people, [{ first_name: 'Thandi', last_name: 'Mokoena', phone: '0821234567', email: 'p1@example.co.za' }]);
  const m = toClients()[0];
  for (const part of [m.html, m.text]) {
    assert.ok(part.includes('48291'), 'code');
    assert.ok(part.includes('Thandi Mokoena'), 'name');
    assert.ok(part.includes(WINDOW), 'window');
    assert.ok(part.includes(GATE_LINE), 'gate line');
    assert.ok(part.includes('code1'), 'wifi code still there');
  }
  assert.match(m.html, /font-size:28px[^>]*>48291</);
  assert.match(m.html, /src="https:\/\/example\.test\/pass\/1\.png"/);
  assert.match(m.html, /width="260"/);
  assert.match(m.html, /village-hub-signature-banner\.gif/);
  assert.doesNotMatch(m.html, /<p[\s>]/);
  assert.doesNotMatch(m.html + m.text, /will follow|contact you with your access|Kind regards|Warm regards/);
  assert.equal(modes('mark_notified').length, 1);
  assert.equal(modes('mark_notified')[0].body.via, 'confirmation');
  assert.equal(modes('release').length, 0);
  await call({ mode: 'sweep' });
  assert.equal(modes('enqueue').length, 1); // idempotent: not queued again
  assert.equal(net.wa.length, 1);
});

test('gate section for three people, one block each', async () => {
  net.gate.jobs = [readyJob(1, '48291'), readyJob(2, '48292'), readyJob(3, '48293')];
  net.bookings = [webBooking(1)];
  db.desk_day_bookings = [deskRow(1, { gate_codes: 3 })];
  await call({ mode: 'sweep' });
  const m = toClients()[0];
  for (const code of ['48291', '48292', '48293']) {
    assert.equal((m.html.match(new RegExp(code, 'g')) || []).length >= 1, true, code);
    assert.ok(m.text.includes(`Code: ${code}`), code);
  }
  assert.ok(m.text.includes('For: Thandi Guest 2'));
  assert.ok(m.text.includes('For: Thandi Guest 3'));
  assert.equal((m.html.match(/width="260"/g) || []).length, 3);
  assert.equal(modes('enqueue')[0].body.people.map(p => p.last_name).join(','), 'Mokoena,Guest 2,Guest 3');
  assert.equal(waCode(), '🔑 Code: *code1* Estate gate codes: 48291, 48292, 48293');
  assert.equal(modes('mark_notified').length, 1);
  const wifiAt = m.html.indexOf('YOUR WI-FI');
  const gateAt = m.html.indexOf('ESTATE GATE');
  const arriveAt = m.html.indexOf('WHEN YOU ARRIVE');
  assert.ok(wifiAt < gateAt && gateAt < arriveAt);
});

test('not ready and paid less than 16 minutes ago: the email and the WhatsApp both wait, then the code goes in the template', async () => {
  net.gate.jobs = [{ person_index: 1, first_name: 'Thandi', last_name: 'Mokoena', status: 'running', code: null, window: WINDOW, pass_url: null }];
  net.bookings = [webBooking(1)];
  db.desk_day_bookings = [deskRow(1, { gate_codes: 1, paid_at: ago(15) })];
  await call({ mode: 'sweep' });
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 0);
  assert.equal(net.wa.length, 0);
  assert.equal(net.minted, 1);
  assert.equal(db.wa_wifi_vouchers[0].email_status, 'pending');
  assert.equal(modes('enqueue').length, 1);
  assert.equal(modes('release').length, 0);
  assert.equal(modes('mark_notified').length, 0);
  net.gate.jobs = [readyJob(1, '48291')];
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.equal(net.wa.length, 1);
  assert.equal(net.wa[0].template.name, 'vh_booking_welcome_menu');
  assert.equal(waCode(), '🔑 Code: *code1* Estate gate code: 48291');
});

test('16 minutes and still not ready: confirmation goes without the code, then the job is released', async () => {
  net.gate.jobs = [{ person_index: 1, first_name: 'Thandi', last_name: 'Mokoena', status: 'queued', code: null, window: WINDOW, pass_url: null }];
  net.bookings = [webBooking(1)];
  db.desk_day_bookings = [deskRow(1, { gate_codes: 2, paid_at: ago(16) })];
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.equal(net.wa.length, 1);
  assert.equal(waCode(), WIFI_ONLY);
  const m = toClients()[0];
  assert.ok(m.html.includes(FOLLOW));
  assert.ok(m.text.includes(FOLLOW));
  assert.ok(m.html.includes('code1'));
  assert.doesNotMatch(m.html + m.text, /ESTATE GATE|48291|example\.test\/pass|contact you with your access/);
  assert.equal(modes('release').length, 1);
  assert.equal(modes('release')[0].body.booking_ref, 'bk-1');
  assert.equal(modes('mark_notified').length, 0);
});

test('every gate job failed: the confirmation goes, with no follow-up line, and the jobs are released', async () => {
  net.gate.jobs = [
    { person_index: 1, first_name: 'Thandi', last_name: 'Mokoena', status: 'failed', code: null, window: WINDOW, pass_url: null },
    { person_index: 2, first_name: 'Thandi', last_name: 'Guest 2', status: 'failed', code: null, window: WINDOW, pass_url: null },
  ];
  net.bookings = [webBooking(1)];
  db.desk_day_bookings = [deskRow(1, { gate_codes: 2, paid_at: ago(5) })];
  await call({ mode: 'sweep' });
  const m = toClients()[0];
  assert.doesNotMatch(m.html + m.text, /will follow|ESTATE GATE|contact you with your access/);
  assert.ok(m.text.includes('Gate access: 2 codes requested'));
  assert.equal(modes('release').length, 1);
  assert.equal(net.wa.length, 1);
  assert.equal(waCode(), WIFI_ONLY);
});

test('a failed job inside 16 minutes does not hold the confirmation, and does not print a partial code', async () => {
  net.gate.jobs = [
    { person_index: 1, first_name: 'Thandi', last_name: 'Mokoena', status: 'failed', code: null, window: WINDOW, pass_url: null },
    { person_index: 2, first_name: 'Thandi', last_name: 'Guest 2', status: 'queued', code: null, window: WINDOW, pass_url: null },
  ];
  net.bookings = [webBooking(1)];
  db.desk_day_bookings = [deskRow(1, { gate_codes: 2, paid_at: ago(5) })];
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.equal(net.wa.length, 1);
  assert.equal(waCode(), WIFI_ONLY);
  assert.ok(toClients()[0].text.includes(FOLLOW));
  assert.doesNotMatch(toClients()[0].html + toClients()[0].text, /ESTATE GATE|Code: /);
  assert.equal(modes('release').length, 1);
});

test('when the website has already confirmed, the Wi-Fi email still goes at once and the gate job is released', async () => {
  net.gate.jobs = [{ person_index: 1, first_name: 'Thandi', last_name: 'Mokoena', status: 'queued', code: null, window: WINDOW, pass_url: null }];
  net.bookings = [webBooking(1)];
  db.desk_day_bookings = [deskRow(1, { gate_codes: 1, paid_at: ago(5), steps: { confirmed_mail: { via: 'fallback' } } })];
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.match(toClients()[0].subject, /^Your Wi-Fi code: /);
  assert.doesNotMatch(toClients()[0].html + toClients()[0].text, /ESTATE GATE|will follow|Booking confirmed/i);
  assert.equal(modes('release').length, 1);
  assert.equal(modes('mark_notified').length, 0);
  assert.equal(net.wa.length, 1);
  assert.equal(waCode(), WIFI_ONLY);
});

test('a gate-code failure never blocks the Wi-Fi code or the confirmation', async () => {
  net.gate.failEnqueue = true;
  net.gate.jobs = [];
  net.bookings = [webBooking(1)];
  db.desk_day_bookings = [deskRow(1, { gate_codes: 1, paid_at: ago(1) })];
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.equal(net.wa.length, 1);
  assert.equal(waCode(), WIFI_ONLY);
  assert.equal(net.minted, 1);
  assert.ok((db.wifi_events_log || []).some(r => r.event === 'gate_enqueue_failed'));
});

function testRecipients() {
  db.wa_settings[0].value = { ...db.wa_settings[0].value, test_email: 'owner-test@example.co.za', test_whatsapp: '+27820001111' };
}
function storedTestVoucher(over) {
  return {
    id: 'vtest', booking_ref: 'TEST-100', is_test: true, status: 'queued', email_status: 'pending', email_attempts: 0,
    voucher_code: 'code1', validity_minutes: 1440, contact_email: 'guest@example.co.za', contact_phone: '0821234567',
    send_to: '0821234567', channel: 'whatsapp', member_name: 'Thandi Mokoena', resource_title: 'Village Nomad (One Day Pass)',
    resource_type: 'hotDesk', booking_start: '2026-12-10T04:30:00Z', booking_end: '2026-12-10T19:00:00Z',
    created_at: '2026-12-10T01:20:00.000Z', wa_message_id: null, updated_at: NOW,
    wa_vars: {
      first_name: 'Thandi', booking_item: 'a hot desk', booking_date: '10 December',
      wifi_line: 'line', wifi_code: 'code1',
      arrival_info: '📶 Wi-Fi: *The Village Hub Guest* · 🔑 Code: *code1*',
      arrival_info_warm: '📶 Wi-Fi: *The Village Hub Guest*  🔑 Code: *code1*',
      arrival_info_net: '📶 Wi-Fi: *The Village Hub Guest*',
      arrival_extra: '🔑 Code: *code1*',
    },
    ...over,
  };
}

test('a TEST booking is built from the stored row and sent only to the test recipients, with the gate code', async () => {
  testRecipients();
  net.bookings = [];
  net.gate.jobs = [readyJob(1, '48291')];
  db.wa_wifi_vouchers = [storedTestVoucher()];
  await call({ mode: 'send_emails' });
  assert.equal(toClients().length, 1);
  const m = toClients()[0];
  assert.deepEqual(m.to, ['owner-test@example.co.za']);
  assert.equal(m.bcc, undefined);
  assert.ok(m.html.includes('48291'));
  assert.ok(m.text.includes('48291'));
  assert.doesNotMatch(JSON.stringify(m), /guest@example\.co\.za/);
  assert.equal(net.wa.length, 1);
  assert.equal(net.wa[0].to, '27820001111');
  assert.equal(waCode(), '🔑 Code: *code1* Estate gate code: 48291');
  assert.doesNotMatch(JSON.stringify(net.wa[0]), /0821234567|27821234567/);
  assert.equal(modes('mark_notified').length, 1);
  assert.equal(modes('mark_notified')[0].body.booking_ref, 'TEST-100');
});

test('a TEST booking that is still waiting does not ask Spacebring and does not message the guest', async () => {
  testRecipients();
  net.bookings = [];
  net.gate.jobs = [{ person_index: 1, first_name: 'Thandi', last_name: 'Mokoena', status: 'running', code: null, window: WINDOW, pass_url: null }];
  db.wa_wifi_vouchers = [storedTestVoucher({ created_at: ago(5) })];
  const r = await call({ mode: 'send_emails' });
  assert.equal(r.results[0].status, 'waiting_for_gate');
  assert.equal(toClients().length, 0);
  assert.equal(net.wa.length, 0);
  assert.equal(db.wa_wifi_vouchers[0].email_status, 'pending');
  assert.equal(modes('release').length, 0);
});

test('a TEST booking with no test recipient is not sent to the guest', async () => {
  net.bookings = [];
  db.wa_wifi_vouchers = [storedTestVoucher()];
  await call({ mode: 'send_emails' });
  assert.equal(toClients().length, 0);
  assert.equal(net.wa.length, 0);
  assert.equal(db.wa_wifi_vouchers[0].email_status, 'error');
  assert.equal(db.wa_wifi_vouchers[0].email_error, 'test recipient not configured');
});

test('no gate section, and the same email as a booking that did not ask, when gate_codes is null or 0', async () => {
  const wifi = { network: 'The Village Hub Guest', code: 'code1', validity: '1 day' };
  const plain = M.confirmationEmail(M.describeBooking(webBooking(1), { kind: 'desk', row: deskRow(1) }), wifi);
  for (const g of [0, null]) {
    const row = deskRow(1, { gate_codes: g });
    const built = M.confirmationEmail(M.describeBooking(webBooking(1), { kind: 'desk', row }), wifi);
    assert.equal(built.html, plain.html);
    assert.equal(built.text, plain.text);
    assert.equal(built.subject, plain.subject);
    net.bookings = [webBooking(1)];
    net.mail = []; net.wa = []; net.minted = 0; net.keys = {}; net.gate = { jobs: [], calls: [], failEnqueue: false, failStatus: false };
    db.wa_wifi_vouchers = [];
    db.desk_day_bookings = [row];
    db.wifi_events_log = [];
    await call({ mode: 'sweep' });
    assert.equal(net.gate.calls.length, 0);
    const m = toClients()[0];
    assert.equal(m.html, plain.html);
    assert.equal(m.text, plain.text);
    assert.doesNotMatch(m.html + m.text, /ESTATE GATE|will follow|security gate/i);
    assert.equal(waCode(), WIFI_ONLY);
    assert.doesNotMatch(JSON.stringify(net.wa[0]), /Estate gate/);
  }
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

test('the WhatsApp note is a single space on the Wi-Fi code variable, and nothing when there is no code', () => {
  assert.equal(M.gateCodeNote([]), '');
  assert.equal(M.gateCodeNote([null, '', '   ']), '');
  assert.equal(M.gateCodeNote(['48291']), ' Estate gate code: 48291');
  assert.equal(M.gateCodeNote(['48291\n', '48\t292', '48293']), ' Estate gate codes: 48291, 48292, 48293');
  assert.doesNotMatch(M.gateCodeNote(['48291', '48292']), /[\r\n\t]| {5}/);
  const vars = { arrival_extra: '🔑 Code: *code1*', arrival_info_net: '📶 Wi-Fi: *N*', wifi_line: 'line' };
  assert.equal(M.withGateCode(vars, []), vars);
  const next = M.withGateCode(vars, ['48291']);
  assert.equal(next.arrival_extra, '🔑 Code: *code1* Estate gate code: 48291');
  assert.equal(next.wifi_line, 'line Estate gate code: 48291');
  assert.equal(next.arrival_info_net, '📶 Wi-Fi: *N*');
  assert.equal(vars.arrival_extra, '🔑 Code: *code1*');
});

test('the enqueue body is the booker plus Guest 2 onwards, and never more than 10', () => {
  const b = webBooking(1);
  const body = M.gateEnqueueBody(b, { kind: 'desk', row: deskRow(1, { gate_codes: 3 }) });
  assert.equal(body.source, 'website_desk');
  assert.equal(body.people.length, 3);
  assert.deepEqual(body.people.map(p => p.last_name), ['Mokoena', 'Guest 2', 'Guest 3']);
  assert.equal(body.people[2].phone, '0821234567');
  assert.equal(body.people[2].email, 'p1@example.co.za');
  assert.equal(body.start_date, '2026-12-10');
  assert.equal(body.end_date, '2026-12-10');
  const cap = M.gateEnqueueBody(b, { kind: 'desk', row: deskRow(1, { gate_codes: 12 }) });
  assert.equal(cap.people.length, 10);
  assert.equal(cap.people[9].last_name, 'Guest 10');
  const room = { ...b, startDate: '2026-12-14T07:00:00Z', endDate: '2026-12-15T15:00:00Z' };
  const board = M.gateEnqueueBody(room, { kind: 'boardroom', row: deskRow(1, { gate_codes: 1 }) });
  assert.equal(board.source, 'website_boardroom');
  assert.equal(board.start_date, '2026-12-14');
  assert.equal(board.end_date, '2026-12-15');
  assert.equal(board.people.length, 1);
  assert.equal(M.gateEnqueueBody(b, { kind: 'desk', row: deskRow(1, { gate_codes: 0 }) }), null);
  assert.equal(M.gateEnqueueBody(b, null), null);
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


// ---------- Kisi door access (v25) ----------
const KISI = { mode: 'live', group_id: 819763, buffer_minutes: 60, resource_types: ['hotDesk'] };
const kisiOn = (over) => { db.wa_settings[0].value.kisi = { ...KISI, ...over }; };
let K;
before(async () => { K = await import(pathToFileURL(path.join(FN, '_kisi.js'))); });

test('kisi: off by default, so nothing calls Kisi and the email has no door box', async () => {
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  await call({ mode: 'sweep' });
  assert.equal(net.kisi.calls.length, 0);
  assert.equal(toClients().length, 1);
  assert.doesNotMatch(toClients()[0].html, /DOOR ACCESS/);
});

test('kisi live: a paid desk booking gets one link, 1 hour before to 1 hour after, in the email and the WhatsApp', async () => {
  kisiOn();
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  await call({ type: 'booking.paid', booking: { id: 'bk-1' } });
  await call({ mode: 'sweep' }); await call({ mode: 'sweep' });
  const posts = net.kisi.calls.filter(c => c.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].auth, 'KISI-LOGIN kk');
  assert.deepEqual(posts[0].body, { group_link: { name: 'VH booking HD-2026-0101 Thandi Mokoena', group_id: 819763, valid_from: '2026-12-10T03:30:00.000Z', valid_until: '2026-12-10T20:00:00.000Z' } });
  const url = 'https://web.kisi.io/grouplinks/sEcReT1abcdef';
  const m = toClients()[0];
  assert.equal(toClients().length, 1);
  for (const x of ['DOOR ACCESS', url, 'Thursday 10 December, 05:30 to 22:00']) { assert.ok(m.html.includes(x), x); assert.ok(m.text.includes(x), x); }
  assert.match(m.text, /For door access, tap here to open the front door: https/);
  assert.match(m.text, /Your access: Thursday 10 December, 05:30 to 22:00/);
  assert.match(m.html, /Open the front door<\/a>/);
  assert.ok(m.html.includes('main light switch is straight ahead') && m.text.includes('main light switch is straight ahead'));
  assert.equal(net.wa[0].template.components[0].parameters[4].text, `🔑 Code: *code1* 🔓 For door access, tap here to open the front door: ${url} (access Thursday 10 December, 05:30 to 22:00) 💡 ${K.LIGHTS_SHORT}`);
  assert.doesNotMatch(net.wa[0].template.components[0].parameters[4].text, /[\r\n\t]| {5}/);
  const row = db.wa_wifi_vouchers.find(r => r.booking_ref === 'bk-1');
  assert.equal(row.kisi_status, 'created');
  assert.equal(row.kisi_link_id, '901');
  assert.doesNotMatch(JSON.stringify(db.wifi_events_log || []), /sEcReT/);
});

test('kisi dry run: the window is stored, Kisi is not called, and the guest sees no link', async () => {
  kisiOn({ mode: 'dry_run' });
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  await call({ mode: 'sweep' });
  assert.equal(net.kisi.calls.length, 0);
  const row = db.wa_wifi_vouchers.find(r => r.booking_ref === 'bk-1');
  assert.equal(row.kisi_status, 'dry_run');
  assert.equal(row.kisi_valid_from, '2026-12-10T03:30:00.000Z');
  assert.doesNotMatch(toClients()[0].html + JSON.stringify(net.wa), /DOOR ACCESS|grouplinks/);
});

test('kisi: a dry-run sweep reports the planned window without writing anything', async () => {
  kisiOn();
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  const r = await call({ type: 'booking.paid', booking: { id: 'bk-1' }, dry_run: true });
  assert.equal(r.decision.kisi.window, 'Thursday 10 December, 05:30 to 22:00');
  assert.equal(net.kisi.calls.length + net.mail.length + net.wa.length, 0);
});

test('kisi down: the confirmation still goes, without a door box, and the error is kept', async () => {
  kisiOn(); net.kisi.down = true;
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  await call({ mode: 'sweep' });
  assert.equal(toClients().length, 1);
  assert.doesNotMatch(toClients()[0].html, /DOOR ACCESS/);
  assert.equal(net.wa.length, 1);
  const row = db.wa_wifi_vouchers.find(r => r.booking_ref === 'bk-1');
  assert.equal(row.kisi_status, 'error');
  assert.match(row.kisi_error, /kisi 503/);
});

test('kisi: no key means no link and a logged error, never a broken email', async () => {
  kisiOn(); net.kisi.key = null;
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  await call({ mode: 'sweep' });
  assert.equal(net.kisi.calls.length, 0);
  assert.equal(toClients().length, 1);
  assert.equal(db.wa_wifi_vouchers[0].kisi_error, 'kisi_api_key not set');
});

test('kisi: a cancelled booking has its link deleted at Kisi', async () => {
  kisiOn();
  net.bookings = [webBooking(1)]; db.desk_day_bookings = [deskRow(1)];
  await call({ mode: 'sweep' });
  net.bookings[0] = { ...net.bookings[0], status: 'cancelled' };
  await call({ mode: 'sweep' });
  const del = net.kisi.calls.filter(c => c.method === 'DELETE');
  assert.deepEqual(del.map(c => c.path), ['/group_links/901']);
  assert.equal(db.wa_wifi_vouchers[0].kisi_status, 'revoked');
});

test('kisi: rooms and boardrooms get no link', async () => {
  kisiOn();
  net.bookings = [webBooking(1, { resource: { id: 'r1', title: 'Village Boardroom', type: 'room' }, metadata: {}, title: 'X' })];
  await call({ mode: 'sweep' });
  assert.equal(net.kisi.calls.length, 0);
});

test('kisi: probe reports the group without creating anything', async () => {
  kisiOn();
  const r = await call({ mode: 'kisi_probe' });
  assert.deepEqual(r.group, { ok: true, group: 'Entrance Door Access Group', locks: 2 });
  assert.equal(net.kisi.calls.filter(c => c.method !== 'GET').length, 0);
});

test('kisi helpers: settings default to off and 60 minutes, links only from clean secrets', () => {
  assert.deepEqual(K.kisiSettings({}), { mode: 'off', groupId: null, buffer: 60, types: ['hotDesk'] });
  assert.equal(K.kisiSettings({ kisi: { mode: 'live', group_id: 5, buffer_minutes: 0 } }).buffer, 0);
  assert.equal(K.kisiApplies(K.kisiSettings({ kisi: { mode: 'live' } }), 'hotDesk'), false); // no group
  assert.equal(K.linkUrl('abc'), null);
  assert.equal(K.linkUrl('a1b2c3d4e5f6g7h8'), 'https://web.kisi.io/grouplinks/a1b2c3d4e5f6g7h8');
  assert.equal(K.linkUrl('../../evil"x'), null);
  assert.equal(K.windowText('2026-12-31T21:30:00Z', '2027-01-01T01:00:00Z'), 'Thursday 31 December, 23:30 to Friday 1 January, 03:00');
  const v = { arrival_extra: 'c', arrival_info_net: 'n' };
  assert.equal(K.withDoorLink(v, null), v);
  assert.equal(K.withDoorLink(v, 'https://web.kisi.io/grouplinks/x').arrival_info_net, 'n');
});

test('kisi: over the holidays the self-service line points to the door link', () => {
  const b = { ...webBooking(1), startDate: '2026-12-22T04:30:00Z', endDate: '2026-12-22T19:00:00Z' };
  const door = { url: 'https://web.kisi.io/grouplinks/a1b2c3d4e5f6g7h8', window: 'Monday 22 December, 05:30 to 22:00' };
  const mail = M.confirmationEmail(M.describeBooking(b, null), { network: 'N', code: 'c', validity: '1 day' }, undefined, door);
  assert.match(mail.text, /self-service\. Use your door access link above/);
  assert.doesNotMatch(M.confirmationEmail(M.describeBooking(b, null), { network: 'N', code: 'c', validity: '1 day' }).text, /door access link/);
});
