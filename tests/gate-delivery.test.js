// Gate WhatsApp must not treat a Meta accept as delivered, and must not send
// a free-form image when the 24-hour window is closed and vh_gate_code is missing.
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { stripTypeScriptTypes } = require('node:module');

const FN = path.join(__dirname, '../supabase/functions/gate-code');
let handler, db, net;

const pluck = (row, col) => {
  const m = String(col).match(/^(\w+)->>(\w+)$/);
  return m ? (row[m[1]] || {})[m[2]] : row[col];
};
function table(name) {
  const rows = (db[name] = db[name] || []);
  const f = []; let op = 'select', patch, max = Infinity, one = false;
  const q = {
    select() { return q; }, order() { return q; },
    limit(n) { max = n; return q; },
    eq(c, v) { f.push((r) => pluck(r, c) === v); return q; },
    is(c, v) { f.push((r) => (pluck(r, c) ?? null) === v); return q; },
    not(c, _op, v) { f.push((r) => (pluck(r, c) ?? null) !== v); return q; },
    in(c, v) { f.push((r) => v.includes(pluck(r, c))); return q; },
    update(p) { op = 'update'; patch = p; return q; },
    insert(p) { op = 'insert'; patch = p; return q; },
    maybeSingle() { one = true; return q; },
    then(ok, bad) { return Promise.resolve().then(exec).then(ok, bad); },
  };
  function exec() {
    if (op === 'insert') {
      const r = { id: `${name}-${rows.length + 1}`, ...patch };
      rows.push(r);
      return { data: one ? r : [r], error: null };
    }
    const hits = rows.filter((r) => f.every((t) => t(r))).slice(0, max);
    if (op === 'update') hits.forEach((r) => Object.assign(r, patch));
    const data = hits.map((r) => ({ ...r, delivery: r.delivery ? { ...r.delivery } : r.delivery }));
    return { data: one ? data[0] || null : data, error: null, count: hits.length };
  }
  return q;
}

const res = (d, status = 200) => new Response(JSON.stringify(d), { status });
async function fakeFetch(url, o = {}) {
  url = String(url);
  net.fetches.push(url);
  if (url.includes('message_templates')) return res({ data: net.template ? [{ name: 'vh_gate_code', status: 'APPROVED', language: 'en', parameter_format: 'NAMED', components: [] }] : [] });
  if (url.includes('graph.facebook.com')) {
    net.wa.push(JSON.parse(o.body));
    return res({ messages: [{ id: 'wamid-gate-1' }] });
  }
  if (url.includes('api.resend.com')) { net.mail.push(JSON.parse(o.body)); return res({ id: 'mail-' + net.mail.length }); }
  if (url.includes('/storage/v1/')) return res({ signedUrl: 'https://example.test/pass.jpg' });
  throw new Error('unexpected fetch ' + url);
}

function readyJob(over) {
  return {
    id: 'j1', status: 'ready', notified_at: null, code: '48291', phone: '+393923625681', email: 'guest@example.co.za',
    first_name: 'Ottavio', last_name: 'Crotti', booking_ref: 'MANUAL-1', person_index: 1, start_date: '2026-12-29', days: 1,
    is_test: false, finished_at: new Date().toISOString(), delivery: {}, pass_image_path: null, ...over,
  };
}

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-del-'));
  for (const f of ['_signature.js', '_hold.js']) fs.copyFileSync(path.join(FN, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const src = stripTypeScriptTypes(fs.readFileSync(path.join(FN, 'index.ts'), 'utf8'))
    .replace(/import \{ createClient \} from "npm:[^"]+";/, 'const createClient = () => globalThis.__gateClient;');
  fs.writeFileSync(path.join(dir, 'index.js'), src);
  globalThis.__gateClient = {
    from: table,
    rpc: async (_fn, a) => ({ data: a?.p_name === 'revyl_api_key' ? null : 'token' }),
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: null } }), download: async () => ({ data: null }) }) },
  };
  globalThis.Deno = { env: { get: (k) => (k === 'WIFI_FN_KEY' || k === 'WA_ACCESS_TOKEN' || k === 'RESEND_API_KEY' ? 'k' : undefined) }, serve: (h) => { handler = h; } };
  globalThis.fetch = fakeFetch;
  await import(pathToFileURL(path.join(dir, 'index.js')));
});
beforeEach(() => {
  net = { fetches: [], wa: [], mail: [], template: false };
  db = { gate_code_settings: [{ key: 'config', value: { enabled: false, alert_to: ['christel@villagehub.co.za'], alert_cc: ['hello@villagehub.co.za'] } }] };
});

const tick = async () => (await handler(new Request('https://x/gate-code', { method: 'POST', headers: { 'x-vh-key': 'k' }, body: JSON.stringify({ mode: 'tick' }) }))).json();

test('outside the 24-hour window, a missing gate template does not send a free-form image', async () => {
  db.gate_code_jobs = [readyJob()];
  db.wa_contacts = [];
  const body = await tick();
  assert.equal(net.wa.length, 0);
  assert.equal(net.mail.length, 2); // guest email, then staff alert
  assert.equal(db.gate_code_jobs[0].delivery.wamid, undefined);
  assert.match(db.gate_code_jobs[0].delivery.wa_error, /window closed/);
  assert.equal(body.delivered[0].whatsapp, false);
  assert.equal(body.delivered[0].email, true);
});

test('after a YES reply the window is open, so a free-form WhatsApp may go', async () => {
  db.gate_code_jobs = [readyJob({ source: 'whatsapp_yes' })];
  db.wa_contacts = [{ id: 'c1', phone_e164: '+393923625681', last_inbound_at: new Date().toISOString() }];
  await tick();
  assert.equal(net.wa.length, 1);
  assert.equal(net.wa[0].type, 'text');
  assert.equal(db.gate_code_jobs[0].delivery.wa_status, 'accepted');
  assert.equal(db.gate_code_jobs[0].delivery.wamid, 'wamid-gate-1');
});

test('a 131047 status is not treated as sent, and staff are alerted', async () => {
  db.gate_code_jobs = [readyJob({
    notified_at: '2026-12-29T03:54:06Z',
    delivery: { wamid: 'wamid-gate-1', wa_via: 'image', email_id: 'mail-1', wa_status: 'accepted' },
  })];
  db.wa_message_statuses = [{
    wa_message_id: 'wamid-gate-1', status: 'failed',
    error: [{ code: 131047, message: 'Re-engagement message' }],
  }];
  const body = await tick();
  assert.equal(db.gate_code_jobs[0].delivery.wamid, undefined);
  assert.equal(db.gate_code_jobs[0].delivery.wa_failed, true);
  assert.match(db.gate_code_jobs[0].delivery.wa_error, /131047/);
  assert.equal(body.wa_reconcile[0].code, '131047');
  assert.equal(net.mail.length, 1);
  assert.match(net.mail[0].subject, /Gate WhatsApp not delivered/);
});

test('an approved gate template is used even when the window is closed', async () => {
  net.template = true;
  db.gate_code_jobs = [readyJob()];
  db.wa_contacts = [];
  await tick();
  assert.equal(net.wa.length, 1);
  assert.equal(net.wa[0].type, 'template');
  assert.equal(net.wa[0].template.name, 'vh_gate_code');
});
