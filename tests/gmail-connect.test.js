const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const G = require('../netlify/functions/_gmail_oauth');
const { run: runConnect } = require('../netlify/functions/staff-gmail-connect');
const { run: runCallback } = require('../netlify/functions/staff-gmail-callback');
const H = require('../netlify/functions/_lead_history');

const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const SECRET = 'test-service-secret';

function lib(over) {
  return Object.assign({
    bad: (msg, code, errorCode) => ({ statusCode: code || 400, body: JSON.stringify({ error: msg, code: errorCode }) }),
    configured: () => true,
    guard: async () => ({ staff: { email: 'staff@villagehub.co.za' } }),
  }, over || {});
}

function gmailFetch(opts) {
  const calls = [];
  const o = opts || {};
  const fetchImpl = async (url, options) => {
    const href = String(url);
    calls.push({ href, method: (options && options.method) || 'GET', body: options && options.body && String(options.body) });
    if (href.includes('oauth2.googleapis.com/token')) {
      if (o.tokenFails) return { ok: false, text: async () => '{"error":"invalid_grant"}' };
      return {
        ok: true,
        text: async () => JSON.stringify({
          access_token: 'ya29.access',
          refresh_token: o.refresh || '1//refresh-gmail',
          scope: o.scope === undefined ? SCOPE : o.scope,
        }),
      };
    }
    if (href.endsWith('/profile')) {
      return { ok: true, text: async () => JSON.stringify({ emailAddress: o.mailbox || 'hello@villagehub.co.za' }) };
    }
    if (href.includes('/revoke')) return { ok: true, text: async () => '' };
    throw new Error('unexpected ' + href);
  };
  return { fetchImpl, calls };
}

test('the consent URL is read-only, offline, and does not carry the client secret', () => {
  const url = new URL(G.buildAuthUrl({ clientId: 'client-id.apps.googleusercontent.com', state: 'abc', redirectUri: G.REDIRECT_URI }));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('scope'), SCOPE);
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
  assert.equal(url.searchParams.get('include_granted_scopes'), 'false');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('login_hint'), 'hello@villagehub.co.za');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://www.villagehub.co.za/.netlify/functions/staff-gmail-callback');
  assert.equal(url.searchParams.get('state'), 'abc');
  assert.equal(url.searchParams.has('client_secret'), false);
  assert.equal(String(url).includes('gmail.send'), false);
  assert.equal(String(url).includes('gmail.compose'), false);
});

test('the Ads OAuth client is reused and the Ads refresh token is not', () => {
  const client = G.oauthClient({
    GADS_CLIENT_ID: 'ads-client',
    GADS_CLIENT_SECRET: 'ads-secret',
    GADS_REFRESH_TOKEN: 'ads-refresh',
  });
  assert.equal(client.source, 'GADS_CLIENT_ID');
  assert.equal(client.clientSecret, 'ads-secret');
  const named = G.oauthClient({
    GMAIL_CLIENT_ID: 'gmail-client',
    GMAIL_CLIENT_SECRET: 'gmail-secret',
    GADS_CLIENT_ID: 'ads-client',
    GADS_CLIENT_SECRET: 'ads-secret',
  });
  assert.equal(named.source, 'GMAIL_CLIENT_ID');
  assert.equal(G.oauthClient({ GADS_REFRESH_TOKEN: 'ads-refresh' }), null);
});

test('ciphertext round-trips and a different secret cannot read it', () => {
  const cipher = G.encryptToken('1//refresh-gmail', SECRET);
  assert.equal(cipher.includes('1//refresh-gmail'), false);
  assert.equal(G.decryptToken(cipher, SECRET), '1//refresh-gmail');
  assert.equal(G.decryptToken(cipher, 'other-secret'), '');
});

test('connect is staff-only and the start URL is the read-only consent screen', async () => {
  const saved = [];
  const db = {
    async hasMailbox() { return false; },
    async insertState(row) { saved.push(row); },
  };
  const denied = await runConnect({ httpMethod: 'GET' }, {
    lib: lib({ guard: async () => ({ response: { statusCode: 401, body: '{"error":"Not authorised"}' } }) }),
    env: { GADS_CLIENT_ID: 'ads-client', GADS_CLIENT_SECRET: 'ads-secret' },
    db,
  });
  assert.equal(denied.statusCode, 401);

  const started = await runConnect({ httpMethod: 'POST', body: '{}' }, {
    lib: lib(),
    env: { GADS_CLIENT_ID: 'ads-client', GADS_CLIENT_SECRET: 'ads-secret', GADS_REFRESH_TOKEN: 'do-not-use' },
    db,
  });
  assert.equal(started.statusCode, 200);
  const body = JSON.parse(started.body);
  const url = new URL(body.url);
  assert.equal(url.searchParams.get('scope'), SCOPE);
  assert.equal(url.searchParams.get('client_id'), 'ads-client');
  assert.equal(url.searchParams.has('client_secret'), false);
  assert.equal(String(started.body).includes('ads-secret'), false);
  assert.equal(String(started.body).includes('do-not-use'), false);
  assert.match(started.headers['Set-Cookie'], /vh_gmail_oauth=/);
  assert.match(started.headers['Set-Cookie'], /HttpOnly/);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].staffEmail, 'staff@villagehub.co.za');
  assert.equal(saved[0].state, url.searchParams.get('state'));
});

test('callback stores hello@ only, rejects another account, and never echoes the token', async () => {
  const state = 'a'.repeat(64);
  const cookie = 'vh_gmail_oauth=' + state;
  const stored = [];
  const db = {
    async consumeState() { return { staffEmail: 'staff@villagehub.co.za' }; },
    async staffApproved() { return true; },
    async saveMailbox(row) { stored.push(row); },
  };
  const good = gmailFetch();
  const ok = await runCallback({
    httpMethod: 'GET',
    headers: { cookie },
    queryStringParameters: { code: 'auth-code', state },
  }, {
    env: { GADS_CLIENT_ID: 'ads-client', GADS_CLIENT_SECRET: 'ads-secret' },
    db,
    fetch: good.fetchImpl,
    serviceSecret: SECRET,
  });
  assert.equal(ok.statusCode, 302);
  assert.equal(ok.headers.Location, 'https://www.villagehub.co.za/admin/leads?gmail=connected');
  assert.equal(ok.body, '');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].scope, SCOPE);
  assert.equal(stored[0].ciphertext.includes('1//refresh-gmail'), false);
  assert.equal(G.decryptToken(stored[0].ciphertext, SECRET), '1//refresh-gmail');
  assert.equal(JSON.stringify(ok).includes('1//refresh-gmail'), false);
  assert.equal(JSON.stringify(ok).includes('auth-code'), false);
  assert.equal(good.calls.some(c => c.href.includes('/revoke')), false);
  assert.equal(good.calls.some(c => c.href.includes('gmail.googleapis.com') && c.href.includes('/send')), false);

  const badBox = gmailFetch({ mailbox: 'someoneelse@example.com', refresh: '1//other-refresh' });
  const savedBefore = stored.length;
  const wrong = await runCallback({
    httpMethod: 'GET',
    headers: { cookie },
    queryStringParameters: { code: 'auth-code', state },
  }, {
    env: { GADS_CLIENT_ID: 'ads-client', GADS_CLIENT_SECRET: 'ads-secret' },
    db,
    fetch: badBox.fetchImpl,
    serviceSecret: SECRET,
  });
  assert.equal(wrong.headers.Location, 'https://www.villagehub.co.za/admin/leads?gmail=wrong_account');
  assert.equal(stored.length, savedBefore);
  assert.equal(badBox.calls.some(c => c.href.includes('/revoke')), true);
  assert.equal(JSON.stringify(wrong).includes('someoneelse@'), false);
  assert.equal(JSON.stringify(wrong).includes('1//other-refresh'), false);
});

test('a mismatched state is refused before any token request', async () => {
  let called = false;
  const res = await runCallback({
    httpMethod: 'GET',
    headers: { cookie: 'vh_gmail_oauth=expected' },
    queryStringParameters: { code: 'auth-code', state: 'different' },
  }, {
    env: { GADS_CLIENT_ID: 'id', GADS_CLIENT_SECRET: 'secret' },
    db: { async consumeState() { throw new Error('should not consume'); } },
    fetch: async () => { called = true; throw new Error('network'); },
    serviceSecret: SECRET,
  });
  assert.equal(res.headers.Location, 'https://www.villagehub.co.za/admin/leads?gmail=state');
  assert.equal(called, false);
});

test('a wider Gmail scope is revoked and not stored', async () => {
  const state = 'b'.repeat(64);
  const stored = [];
  const io = gmailFetch({ scope: SCOPE + ' https://www.googleapis.com/auth/gmail.send' });
  const res = await runCallback({
    httpMethod: 'GET',
    headers: { cookie: 'vh_gmail_oauth=' + state },
    queryStringParameters: { code: 'auth-code', state },
  }, {
    env: { GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'secret' },
    db: {
      async consumeState() { return { staffEmail: 'staff@villagehub.co.za' }; },
      async staffApproved() { return true; },
      async saveMailbox(row) { stored.push(row); },
    },
    fetch: io.fetchImpl,
    serviceSecret: SECRET,
  });
  assert.equal(res.headers.Location, 'https://www.villagehub.co.za/admin/leads?gmail=google');
  assert.equal(stored.length, 0);
  assert.equal(io.calls.some(c => c.href.includes('/revoke')), true);
});

test('a fresh cache serves inbox rows without calling Gmail again', async () => {
  const calls = [];
  const cached = [{
    lead_id: '11111111-1111-4111-8111-111111111111',
    ts: '2026-11-12T07:55:00Z',
    channel: 'email',
    direction: 'inbound',
    subject_or_preview: 'Hello',
    body: 'Hello',
    status: 'in_inbox',
    source: 'gmail',
  }];
  const out = await H.fetchGmailHistory({
    env: { GADS_CLIENT_ID: 'id', GADS_CLIENT_SECRET: 'secret' },
    refreshToken: 'stored',
    leadEmail: 'guest@example.co.za',
    leadId: cached[0].lead_id,
    now: new Date('2026-12-01T06:00:00Z'),
    cache: {
      async get() {
        return { fetched_at: '2026-12-01T05:58:00Z', items: cached, note: '' };
      },
      async set() { throw new Error('cache should not be written'); },
    },
    fetch: async (url) => { calls.push(String(url)); throw new Error('Gmail should not be called'); },
  });
  assert.equal(out.email.cached, true);
  assert.equal(out.rows.length, 1);
  assert.equal(calls.length, 0);
  assert.equal(H.GMAIL_LIMIT, 50);
  assert.equal(H.cacheFresh('2026-12-01T05:50:00Z', new Date('2026-12-01T06:00:00Z')), false);
});

test('the mailbox tables are service-role only', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261201084500_gmail_readonly_mailbox.sql'), 'utf8');
  const page = fs.readFileSync(path.join(__dirname, '..', 'admin', 'leads.html'), 'utf8');
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on table public\.gmail_mailbox from public, anon, authenticated/);
  assert.match(sql, /grant select, insert, update, delete on table public\.gmail_mailbox to service_role/);
  assert.doesNotMatch(sql, /grant .+ to anon/i);
  assert.doesNotMatch(sql, /create policy/i);
  assert.match(page, /Connect hello@ Gmail \(read-only\)/);
  assert.match(page, /staff-gmail-connect/);
  assert.doesNotMatch(page, /gmail\.send/);
});
