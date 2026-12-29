// A gate job held for the booking confirmation must not send its own email or WhatsApp.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { stripTypeScriptTypes } = require('node:module');

const FN = path.join(__dirname, '../supabase/functions/gate-code');
let handler, db, fetches;

const pluck = (row, col) => row[col];
function table(name) {
  const rows = (db[name] = db[name] || []);
  const f = []; let op = 'select', max = Infinity, one = false;
  const q = {
    select() { return q; }, order() { return q; }, limit() { return q; },
    eq(c, v) { f.push((r) => pluck(r, c) === v); return q; },
    is(c, v) { f.push((r) => (pluck(r, c) ?? null) === v); return q; },
    not(c, _o, v) { f.push((r) => (pluck(r, c) ?? null) !== v); return q; },
    maybeSingle() { one = true; return q; },
    then(ok, bad) { return Promise.resolve().then(exec).then(ok, bad); },
  };
  function exec() {
    const hits = rows.filter((r) => f.every((t) => t(r))).slice(0, max);
    const data = hits.map((r) => ({ ...r }));
    return { data: one ? data[0] || null : data, error: null, count: hits.length };
  }
  return q;
}

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-fn-'));
  for (const f of ['_signature.js', '_hold.js']) fs.copyFileSync(path.join(FN, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const src = stripTypeScriptTypes(fs.readFileSync(path.join(FN, 'index.ts'), 'utf8'))
    .replace(/import \{ createClient \} from "npm:[^"]+";/, 'const createClient = () => globalThis.__gateClient;');
  fs.writeFileSync(path.join(dir, 'index.js'), src);
  globalThis.__gateClient = { from: table, rpc: async () => ({ data: null }) };
  globalThis.Deno = { env: { get: (k) => (k === 'WIFI_FN_KEY' ? 'k' : undefined) }, serve: (h) => { handler = h; } };
  globalThis.fetch = async (url) => { fetches.push(String(url)); throw new Error('no outbound call expected: ' + url); };
  await import(pathToFileURL(path.join(dir, 'index.js')));
});

function heldJob(over) {
  return {
    id: 'j1', status: 'ready', notified_at: null, code: '48291', phone: '0820001111', email: 'guest@example.co.za',
    first_name: 'Thandi', last_name: 'Mokoena', booking_ref: 'bk-1', start_date: '2026-12-15', days: 1, is_test: false,
    finished_at: new Date().toISOString(), delivery: { hold_for_confirmation: true }, ...over,
  };
}

test('a held pass sends no email and no WhatsApp', async () => {
  fetches = [];
  db = {
    gate_code_settings: [{ key: 'config', value: { enabled: false } }],
    gate_code_jobs: [heldJob()],
  };
  const res = await handler(new Request('https://x/gate-code', { method: 'POST', headers: { 'x-vh-key': 'k' }, body: JSON.stringify({ mode: 'tick' }) }));
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.delivered, [{ job: 'j1', held: true, email: false, whatsapp: false }]);
  assert.deepEqual(fetches, []);
  assert.equal(db.gate_code_jobs[0].notified_at, null);
  assert.equal(db.gate_code_jobs[0].delivery.wamid, undefined);
});

test('the hold ends once the confirmation releases it, or after 30 minutes', async () => {
  const { heldForConfirmation } = await import(pathToFileURL(path.join(FN, '_hold.js')));
  const now = Date.parse('2026-12-14T10:14:00Z');
  const fresh = heldJob({ finished_at: '2026-12-14T10:00:00Z' });
  assert.equal(heldForConfirmation(fresh, now), true);
  assert.equal(heldForConfirmation({ ...fresh, delivery: { hold_for_confirmation: true, released: true } }, now), false);
  assert.equal(heldForConfirmation({ ...fresh, finished_at: '2026-12-14T09:40:00Z' }, now), false);
  assert.equal(heldForConfirmation({ ...fresh, delivery: {} }, now), false);
});
