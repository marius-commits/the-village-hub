// GET /.netlify/functions/staff-lead-history?id=<lead uuid>
//
// Read-only. Approved staff see one lead's WhatsApp and email timeline.
// There is no send path in this function.

const L = require('./_lib');
const H = require('./_lead_history');
const G = require('./_gmail_oauth');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify(body),
  };
}

async function run(event, deps) {
  const lib = deps.lib;
  const history = deps.history;
  if (!event || event.httpMethod !== 'GET') return lib.bad('Method Not Allowed', 405);
  if (!lib.configured()) return lib.bad('Not configured', 503);

  const gate = await lib.guard(event);
  if (gate.response) return gate.response;

  const id = lib.clean((event.queryStringParameters || {}).id, 60);
  if (!id || !UUID.test(id)) return lib.bad('Missing lead id');

  const token = lib.bearerToken(event);
  if (!token) return lib.bad('Not authorised', 401, 'auth');

  try {
    const leads = await lib.selectRows('leads', `id=eq.${id}&select=id,email`);
    const lead = leads && leads[0];
    if (!lead) return lib.bad('Not found', 404);

    const db = deps.db;
    let refreshToken = '';
    let cache = null;
    if (db && deps.serviceSecret) {
      try {
        const cipher = await db.readCiphertext();
        refreshToken = G.decryptToken(cipher, deps.serviceSecret);
      } catch {
        refreshToken = '';
      }
      cache = {
        get: (email) => db.readCache(email),
        set: (email, payload) => db.writeCache(email, payload),
      };
    }
    const payload = await history.loadLeadHistory({
      leadId: lead.id,
      leadEmail: lead.email,
      token,
      env: deps.env,
      fetch: deps.fetch,
      supabaseUrl: lib.SUPABASE_URL,
      publishableKey: lib.PUBLISHABLE_KEY,
      refreshToken,
      cache,
    });
    return json(200, payload);
  } catch (err) {
    if (err && err.code === 'forbidden') return lib.bad('Not authorised', 403, 'forbidden');
    if (err && err.status === 404) {
      return lib.bad('Communication history is not available yet.', 503, 'migration');
    }
    console.error('staff-lead-history failed:', err && err.code ? err.code : (err && err.message ? err.message.slice(0, 180) : 'error'));
    return lib.bad('Could not load communication history', 500);
  }
}

exports.run = run;

exports.handler = function (event) {
  return run(event, {
    lib: L,
    history: H,
    env: process.env,
    fetch: global.fetch,
    db: G.supabaseDb(L),
    serviceSecret: process.env.SUPABASE_SERVICE_ROLE_KEY,
  });
};
