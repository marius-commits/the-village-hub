// Gmail connect for hello@villagehub.co.za.
//
// Staff start the flow. Google redirects back with a code. This module
// accepts only hello@, stores the refresh token as ciphertext, and never
// sends mail. The Ads refresh token is not a Gmail token and is not read.
//
// Read-only by default. With GMAIL_ASTRID_COMPOSE=on the flow also asks for
// gmail.compose, so Astrid can leave reply drafts in hello@ and staff can send
// an approved reply from the command centre. Any other scope is still revoked.

const crypto = require('crypto');

const HELLO = 'hello@villagehub.co.za';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';

function composeOn(env) {
  return String((env && env.GMAIL_ASTRID_COMPOSE) || '').trim().toLowerCase() === 'on';
}
function scopesFor(env) {
  return composeOn(env) ? [SCOPE, COMPOSE_SCOPE] : [SCOPE];
}
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const PROFILE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
const REDIRECT_URI = 'https://www.villagehub.co.za/.netlify/functions/staff-gmail-callback';
const RETURN_TO = 'https://www.villagehub.co.za/admin/leads';
const STATE_COOKIE = 'vh_gmail_oauth';
const STATE_TTL_MS = 10 * 60 * 1000;
const REASONS = new Set(['connected', 'wrong_account', 'denied', 'state', 'not_configured', 'google']);

const CLIENT_PAIRS = [
  ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_CLIENT_ID'],
  ['GMAIL_OAUTH_CLIENT_ID', 'GMAIL_OAUTH_CLIENT_SECRET', 'GMAIL_OAUTH_CLIENT_ID'],
  ['GADS_CLIENT_ID', 'GADS_CLIENT_SECRET', 'GADS_CLIENT_ID'],
];

function trimmed(env, key) {
  const value = env && env[key];
  return typeof value === 'string' ? value.trim() : '';
}

function oauthClient(env) {
  for (const [idKey, secretKey, source] of CLIENT_PAIRS) {
    const clientId = trimmed(env, idKey);
    const clientSecret = trimmed(env, secretKey);
    if (clientId && clientSecret) return { clientId, clientSecret, source };
  }
  return null;
}

function newState() {
  return crypto.randomBytes(32).toString('hex');
}

function buildAuthUrl(opts) {
  const redirectUri = opts.redirectUri || REDIRECT_URI;
  const url = new URL(AUTH_URL);
  url.searchParams.set('client_id', opts.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', (opts.scopes || [SCOPE]).join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'false');
  url.searchParams.set('login_hint', HELLO);
  url.searchParams.set('state', opts.state);
  return url.toString();
}

function returnTo(reason) {
  const code = REASONS.has(reason) ? reason : 'google';
  return RETURN_TO + '?gmail=' + code;
}

function redirect(reason) {
  return {
    statusCode: 302,
    headers: {
      Location: returnTo(reason),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Set-Cookie': STATE_COOKIE + '=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0',
    },
    body: '',
  };
}

function json(statusCode, body, extraHeaders) {
  return {
    statusCode,
    headers: Object.assign({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    }, extraHeaders || {}),
    body: JSON.stringify(body),
  };
}

function stateCookie(state) {
  return STATE_COOKIE + '=' + state + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600';
}

function readCookie(header, name) {
  const parts = String(header || '').split(';');
  for (const part of parts) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function sameText(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length || left.length === 0) return false;
  return crypto.timingSafeEqual(left, right);
}

function keyFor(secret) {
  return crypto.createHash('sha256').update('vh-gmail-readonly-v1:' + String(secret)).digest();
}

function encryptToken(plain, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(secret), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([1]), iv, tag, enc]).toString('base64');
}

function decryptToken(payload, secret) {
  try {
    const buf = Buffer.from(String(payload || ''), 'base64');
    if (buf.length < 1 + 12 + 16 + 1 || buf[0] !== 1) return '';
    const iv = buf.subarray(1, 13);
    const tag = buf.subarray(13, 29);
    const enc = buf.subarray(29);
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyFor(secret), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function cookieHeader(event) {
  const headers = (event && event.headers) || {};
  return headers.cookie || headers.Cookie || '';
}

function queryOf(event) {
  return (event && event.queryStringParameters) || {};
}

async function readJson(res) {
  const text = await res.text();
  try { return text ? JSON.parse(text) : {}; }
  catch { return {}; }
}

async function runConnect(event, deps) {
  const lib = deps.lib;
  if (!event || !['GET', 'POST'].includes(event.httpMethod)) return lib.bad('Method Not Allowed', 405);
  if (!lib.configured()) return lib.bad('Not configured', 503);
  const gate = await lib.guard(event);
  if (gate.response) return gate.response;

  const db = deps.db;
  const client = oauthClient(deps.env || {});
  if (event.httpMethod === 'GET') {
    let connected = false;
    try {
      connected = await db.hasMailbox();
    } catch {
      connected = false;
    }
    return json(200, {
      connected,
      mailbox: connected ? HELLO : null,
      client: client ? client.source : 'missing',
    });
  }

  if (!client) {
    return json(200, {
      connected: false,
      client: 'missing',
      url: null,
      error: 'The Google OAuth client is not set on the server yet.',
    });
  }

  const state = newState();
  const expiresAt = new Date(Date.now() + STATE_TTL_MS).toISOString();
  await db.insertState({ state, staffEmail: gate.staff.email, expiresAt });
  return json(200, { url: buildAuthUrl({ clientId: client.clientId, state, redirectUri: deps.redirectUri, scopes: scopesFor(deps.env) }) }, {
    'Set-Cookie': stateCookie(state),
  });
}

async function exchangeCode(opts) {
  const res = await opts.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: opts.code,
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      redirect_uri: opts.redirectUri || REDIRECT_URI,
      grant_type: 'authorization_code',
    }),
  });
  const data = await readJson(res);
  if (!res.ok || !data.access_token) {
    const err = new Error('gmail_token');
    err.code = 'gmail_token';
    throw err;
  }
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : '',
    scope: typeof data.scope === 'string' ? data.scope : '',
  };
}

async function mailboxOf(accessToken, fetchImpl) {
  const res = await fetchImpl(PROFILE_URL, {
    headers: { Authorization: 'Bearer ' + accessToken },
  });
  const data = await readJson(res);
  if (!res.ok) {
    const err = new Error('gmail_profile');
    err.code = 'gmail_profile';
    throw err;
  }
  return String(data.emailAddress || '').trim().toLowerCase();
}

async function revokeToken(token, fetchImpl) {
  if (!token) return;
  try {
    await fetchImpl(REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
  } catch {
    // A failed revoke must not keep the token, and must not be logged.
  }
}

function scopeIsReadonly(scope) {
  const parts = String(scope || '').split(/\s+/).filter(Boolean);
  return parts.length === 1 && parts[0] === SCOPE;
}

// Exactly the scopes asked for: read-only, or read-only plus compose when that is switched on.
function scopeAllowed(scope, env) {
  const parts = [...new Set(String(scope || '').split(/\s+/).filter(Boolean))].sort();
  const want = scopesFor(env).slice().sort();
  if (scopeIsReadonly(scope)) return true;
  return parts.length === want.length && parts.every((p, i) => p === want[i]);
}

function canCompose(scope) {
  return String(scope || '').split(/\s+/).includes(COMPOSE_SCOPE);
}

async function runCallback(event, deps) {
  if (!event || event.httpMethod !== 'GET') {
    return { statusCode: 405, headers: { 'Cache-Control': 'no-store' }, body: '' };
  }
  const q = queryOf(event);
  if (q.error === 'access_denied') return redirect('denied');

  const state = typeof q.state === 'string' ? q.state : '';
  const cookie = readCookie(cookieHeader(event), STATE_COOKIE);
  if (!state || !sameText(state, cookie)) return redirect('state');

  const client = oauthClient(deps.env || {});
  if (!client) return redirect('not_configured');

  let consumed;
  try {
    consumed = await deps.db.consumeState(state);
  } catch {
    return redirect('state');
  }
  if (!consumed || !consumed.staffEmail) return redirect('state');

  let approved = false;
  try {
    approved = await deps.db.staffApproved(consumed.staffEmail);
  } catch {
    approved = false;
  }
  if (!approved) return redirect('state');

  const code = typeof q.code === 'string' ? q.code : '';
  if (!code) return redirect('google');

  let tokens;
  try {
    tokens = await exchangeCode({
      fetch: deps.fetch,
      code,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      redirectUri: deps.redirectUri,
    });
  } catch {
    return redirect('google');
  }

  if (!tokens.refreshToken || !scopeAllowed(tokens.scope, deps.env)) {
    await revokeToken(tokens.refreshToken || tokens.accessToken, deps.fetch);
    return redirect('google');
  }

  let mailbox = '';
  try {
    mailbox = await mailboxOf(tokens.accessToken, deps.fetch);
  } catch {
    await revokeToken(tokens.refreshToken, deps.fetch);
    return redirect('google');
  }

  if (mailbox !== HELLO) {
    await revokeToken(tokens.refreshToken, deps.fetch);
    return redirect('wrong_account');
  }

  const secret = deps.serviceSecret;
  if (!secret) return redirect('not_configured');
  try {
    await deps.db.saveMailbox({
      ciphertext: encryptToken(tokens.refreshToken, secret),
      scope: scopeIsReadonly(tokens.scope) ? SCOPE : scopesFor(deps.env).join(' '),
      staffEmail: consumed.staffEmail,
    });
  } catch {
    await revokeToken(tokens.refreshToken, deps.fetch);
    return redirect('google');
  }
  return redirect('connected');
}

function supabaseDb(lib) {
  const mailbox = encodeURIComponent(HELLO);
  return {
    async hasMailbox() {
      const rows = await lib.selectRows('gmail_mailbox', 'mailbox=eq.' + mailbox + '&select=mailbox');
      return Boolean(rows && rows.length);
    },
    async readCiphertext() {
      const rows = await lib.selectRows('gmail_mailbox', 'mailbox=eq.' + mailbox + '&select=refresh_token');
      return rows && rows[0] ? rows[0].refresh_token : '';
    },
    async readMailbox() {
      const rows = await lib.selectRows('gmail_mailbox', 'mailbox=eq.' + mailbox + '&select=refresh_token,scope');
      return rows && rows[0] ? rows[0] : null;
    },
    async saveMailbox(row) {
      await lib.sb('/rest/v1/gmail_mailbox?on_conflict=mailbox', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          mailbox: HELLO,
          refresh_token: row.ciphertext,
          scope: row.scope,
          connected_at: new Date().toISOString(),
          connected_by: row.staffEmail,
        }),
      });
    },
    async insertState(row) {
      await lib.sb('/rest/v1/gmail_oauth_states', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          state: row.state,
          staff_email: row.staffEmail,
          expires_at: row.expiresAt,
        }),
      });
    },
    async consumeState(state) {
      const now = new Date().toISOString();
      const rows = await lib.sb(
        '/rest/v1/gmail_oauth_states?state=eq.' + encodeURIComponent(state) + '&used_at=is.null&expires_at=gt.' + encodeURIComponent(now),
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ used_at: now }),
        }
      );
      const row = Array.isArray(rows) ? rows[0] : null;
      return row ? { staffEmail: row.staff_email } : null;
    },
    async staffApproved(email) {
      const rows = await lib.selectRows(
        'staff_access',
        'email=eq.' + encodeURIComponent(email) + '&select=email,status,active'
      );
      const row = rows && rows[0];
      return Boolean(row && row.active === true && row.status === 'approved');
    },
    async readCache(email) {
      const rows = await lib.selectRows(
        'gmail_timeline_cache',
        'lead_email=eq.' + encodeURIComponent(email) + '&select=fetched_at,items,note'
      );
      return rows && rows[0] ? rows[0] : null;
    },
    async writeCache(email, payload) {
      await lib.sb('/rest/v1/gmail_timeline_cache?on_conflict=lead_email', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          lead_email: email,
          fetched_at: payload.fetchedAt,
          items: payload.items,
          note: payload.note || '',
        }),
      });
    },
  };
}

module.exports = {
  HELLO,
  SCOPE,
  COMPOSE_SCOPE,
  REDIRECT_URI,
  RETURN_TO,
  STATE_COOKIE,
  oauthClient,
  newState,
  buildAuthUrl,
  returnTo,
  encryptToken,
  decryptToken,
  readCookie,
  sameText,
  scopeIsReadonly,
  scopeAllowed,
  scopesFor,
  canCompose,
  runConnect,
  runCallback,
  supabaseDb,
};
