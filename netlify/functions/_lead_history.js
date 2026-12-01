// Read-only assembly of one lead's communication timeline.
//
// Stored rows come from public.lead_communication_history (the caller's own
// session, so a non-staff token is refused in the database). Gmail is
// consulted only when the site already has OAuth credentials for
// hello@villagehub.co.za. This module never sends mail or WhatsApp.

const HELLO = 'hello@villagehub.co.za';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GMAIL_LIMIT = 15;

const CLIENT_ID_KEYS = ['GMAIL_CLIENT_ID', 'GMAIL_OAUTH_CLIENT_ID'];
const CLIENT_SECRET_KEYS = ['GMAIL_CLIENT_SECRET', 'GMAIL_OAUTH_CLIENT_SECRET'];
const REFRESH_TOKEN_KEYS = ['GMAIL_REFRESH_TOKEN', 'GMAIL_OAUTH_REFRESH_TOKEN', 'HELLO_GMAIL_REFRESH_TOKEN'];

const MISSING = {
  clientId: 'GMAIL_CLIENT_ID — OAuth client id allowed to read Gmail for hello@villagehub.co.za',
  clientSecret: 'GMAIL_CLIENT_SECRET — OAuth client secret paired with that client id',
  refreshToken: 'GMAIL_REFRESH_TOKEN — Gmail OAuth refresh token for hello@villagehub.co.za (scope gmail.readonly)',
};

function firstSet(env, keys) {
  for (const key of keys) {
    const value = env && env[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function gmailCredentialReport(env) {
  const clientId = firstSet(env, CLIENT_ID_KEYS);
  const clientSecret = firstSet(env, CLIENT_SECRET_KEYS);
  const refreshToken = firstSet(env, REFRESH_TOKEN_KEYS);
  const missing = [];
  if (!clientId) missing.push(MISSING.clientId);
  if (!clientSecret) missing.push(MISSING.clientSecret);
  if (!refreshToken) missing.push(MISSING.refreshToken);
  return {
    configured: missing.length === 0,
    missing,
    clientId,
    clientSecret,
    refreshToken,
  };
}

function normEmail(value) {
  if (value == null) return '';
  const s = String(value).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}

// Same ZA rules as public.wa_hd_norm_phone_za. The database function is what
// matches stored rows. This copy is for tests and for any display that needs
// the same shape.
function normPhone(value) {
  const n = String(value == null ? '' : value).replace(/\D/g, '');
  if (/^27[1-9][0-9]{8}$/.test(n)) return '+' + n;
  if (/^0[1-9][0-9]{8}$/.test(n)) return '+27' + n.slice(1);
  if (/^[6-8][0-9]{8}$/.test(n)) return '+27' + n;
  return null;
}

function gmailQuery(email) {
  const e = normEmail(email);
  if (!e) return '';
  return `(from:${e} OR to:${e} OR cc:${e})`;
}

function addressesIn(header) {
  const found = String(header || '').toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g);
  return found ? found.map(a => a.toLowerCase()) : [];
}

function headerMap(payload) {
  const headers = (payload && payload.headers) || [];
  const out = {};
  for (const h of headers) {
    if (h && h.name) out[h.name.toLowerCase()] = h.value || '';
  }
  return out;
}

function decodeBase64Url(data) {
  if (!data) return '';
  const pad = String(data).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(pad, 'base64').toString('utf8');
}

function collectBodies(part, acc) {
  if (!part) return;
  const mime = part.mimeType || '';
  if (part.body && part.body.data) {
    if (mime === 'text/plain') acc.plain.push(decodeBase64Url(part.body.data));
    else if (mime === 'text/html') acc.html.push(decodeBase64Url(part.body.data));
  }
  for (const child of part.parts || []) collectBodies(child, acc);
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function clip(value, max) {
  const s = value == null ? '' : String(value);
  return s.length > max ? s.slice(0, max) : s;
}

function previewOf(text) {
  return clip(String(text || '').replace(/\s+/g, ' ').trim(), 180);
}

function messageInvolves(leadEmail, from, to, cc) {
  const lead = normEmail(leadEmail);
  if (!lead) return false;
  return from.includes(lead) || to.includes(lead) || cc.includes(lead);
}

function directionFor(leadEmail, from) {
  const lead = normEmail(leadEmail);
  if (lead && from.includes(lead)) return 'inbound';
  return 'outbound';
}

// Turns one Gmail API message into a timeline row, or null when it does not
// actually involve the lead (the search query is not trusted on its own).
function parseGmailMessage(message, leadEmail) {
  if (!message || !message.id) return null;
  const headers = headerMap(message.payload);
  const from = addressesIn(headers.from);
  const to = addressesIn(headers.to);
  const cc = addressesIn(headers.cc);
  if (!messageInvolves(leadEmail, from, to, cc)) return null;

  const bodies = { plain: [], html: [] };
  collectBodies(message.payload, bodies);
  let text = bodies.plain.map(s => s.trim()).filter(Boolean).join('\n\n');
  if (!text) text = htmlToText(bodies.html.join('\n'));
  if (!text) text = message.snippet || '';
  text = clip(text.trim(), 8000);

  const subject = (headers.subject || '').trim();
  const ms = Number(message.internalDate);
  const ts = Number.isFinite(ms) && ms > 0
    ? new Date(ms).toISOString()
    : (headers.date ? new Date(headers.date).toISOString() : null);
  if (ts && Number.isNaN(new Date(ts).getTime())) return null;

  return {
    lead_id: null,
    ts,
    channel: 'email',
    direction: directionFor(leadEmail, from),
    subject_or_preview: previewOf(subject || text),
    body: text || subject,
    status: 'in_inbox',
    source: 'gmail',
    gmail_id: message.id,
  };
}

function normSubject(row) {
  return previewOf(row && (row.subject_or_preview || row.body)).toLowerCase();
}

function isDuplicateEmail(stored, gmailRow) {
  if (!stored || stored.channel !== 'email' || !gmailRow) return false;
  const a = normSubject(stored);
  const b = normSubject(gmailRow);
  if (!a || a !== b) return false;
  const ta = new Date(stored.ts).getTime();
  const tb = new Date(gmailRow.ts).getTime();
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return false;
  return Math.abs(ta - tb) <= 3 * 60 * 1000;
}

// Newest first. A Gmail copy replaces a stored subject-only row of the same
// email so the timeline shows the body once.
function mergeHistory(storedRows, gmailRows) {
  const stored = Array.isArray(storedRows) ? storedRows : [];
  const gmail = Array.isArray(gmailRows) ? gmailRows : [];
  const kept = stored.filter(row => !gmail.some(g => isDuplicateEmail(row, g)));
  const items = kept.concat(gmail).map(row => ({
    lead_id: row.lead_id || null,
    ts: row.ts || null,
    channel: row.channel || '',
    direction: row.direction || '',
    subject_or_preview: row.subject_or_preview || '',
    body: row.body || '',
    status: row.status || '',
    source: row.source || '',
  }));
  items.sort((a, b) => {
    const ta = new Date(a.ts).getTime();
    const tb = new Date(b.ts).getTime();
    const fa = Number.isFinite(ta) ? ta : 0;
    const fb = Number.isFinite(tb) ? tb : 0;
    return fb - fa;
  });
  return items;
}

async function readJson(res) {
  const text = await res.text();
  try { return text ? JSON.parse(text) : {}; }
  catch { return { message: text.slice(0, 180) }; }
}

async function fetchStoredHistory(opts) {
  const fetchImpl = opts.fetch;
  const res = await fetchImpl(`${opts.supabaseUrl}/rest/v1/rpc/lead_communication_history`, {
    method: 'POST',
    headers: {
      apikey: opts.publishableKey,
      Authorization: `Bearer ${opts.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ p_lead_id: opts.leadId }),
  });
  const data = await readJson(res);
  if (!res.ok) {
    const message = (data && (data.message || data.error || data.hint)) || 'History request failed';
    const err = new Error(message);
    err.status = res.status;
    err.code = /42501|not authorised/i.test(message) ? 'forbidden' : 'history';
    throw err;
  }
  return Array.isArray(data) ? data : [];
}

async function gmailAccessToken(creds, fetchImpl) {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: creds.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const data = await readJson(res);
  if (!res.ok || !data.access_token) {
    const err = new Error('gmail_token');
    err.code = 'gmail_token';
    throw err;
  }
  return data.access_token;
}

async function gmailGet(url, token, fetchImpl) {
  const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
  const data = await readJson(res);
  if (!res.ok) {
    const err = new Error('gmail_read');
    err.code = 'gmail_read';
    throw err;
  }
  return data;
}

async function fetchGmailHistory(opts) {
  const creds = gmailCredentialReport(opts.env);
  const leadEmail = normEmail(opts.leadEmail);
  if (!leadEmail) {
    return {
      rows: [],
      email: {
        gmail: false,
        missing: creds.configured ? [] : creds.missing,
        note: 'This lead has no email address, so mail with hello@villagehub.co.za cannot be matched.',
      },
    };
  }
  if (!creds.configured) {
    return { rows: [], email: { gmail: false, missing: creds.missing, note: '' } };
  }

  const fetchImpl = opts.fetch;
  let token;
  try {
    token = await gmailAccessToken(creds, fetchImpl);
  } catch {
    return {
      rows: [],
      email: {
        gmail: false,
        missing: creds.missing,
        note: 'Gmail credentials are set, but Google did not issue a read token. The refresh token for hello@villagehub.co.za may be expired or missing the gmail.readonly scope.',
      },
    };
  }

  try {
    const profile = await gmailGet(`${GMAIL_API}/profile`, token, fetchImpl);
    const mailbox = normEmail(profile.emailAddress);
    if (mailbox !== HELLO) {
      return {
        rows: [],
        email: {
          gmail: false,
          missing: [],
          note: 'A Gmail refresh token is set, but it is not the hello@villagehub.co.za mailbox. Inbox history was not read. A refresh token for hello@villagehub.co.za with the gmail.readonly scope is still required.',
        },
      };
    }
    const q = gmailQuery(leadEmail);
    const list = await gmailGet(
      `${GMAIL_API}/messages?maxResults=${GMAIL_LIMIT}&q=${encodeURIComponent(q)}`,
      token,
      fetchImpl
    );
    const ids = (list.messages || []).map(m => m && m.id).filter(Boolean);
    const rows = [];
    for (const id of ids) {
      const full = await gmailGet(
        `${GMAIL_API}/messages/${encodeURIComponent(id)}?format=full`,
        token,
        fetchImpl
      );
      const row = parseGmailMessage(full, leadEmail);
      if (row) {
        row.lead_id = opts.leadId;
        rows.push(row);
      }
    }
    const truncated = Boolean(list.nextPageToken) || ids.length >= GMAIL_LIMIT;
    return {
      rows,
      email: {
        gmail: true,
        missing: [],
        note: truncated ? `Showing the newest ${rows.length} messages in the hello@ inbox for this lead.` : '',
      },
    };
  } catch {
    return {
      rows: [],
      email: {
        gmail: false,
        missing: [],
        note: 'The hello@ inbox could not be listed just now. Stored Hub messages are still shown.',
      },
    };
  }
}

async function loadLeadHistory(opts) {
  const stored = await fetchStoredHistory(opts);
  const gmail = await fetchGmailHistory(opts);
  const items = mergeHistory(stored, gmail.rows);
  return {
    lead_id: opts.leadId,
    items,
    email: {
      gmail: gmail.email.gmail === true,
      stored_email_count: stored.filter(r => r.channel === 'email').length,
      missing: gmail.email.missing || [],
      note: gmail.email.note || '',
    },
  };
}

module.exports = {
  HELLO,
  MISSING,
  gmailCredentialReport,
  normEmail,
  normPhone,
  gmailQuery,
  parseGmailMessage,
  mergeHistory,
  fetchStoredHistory,
  fetchGmailHistory,
  loadLeadHistory,
};
