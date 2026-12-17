// hello@villagehub.co.za through the Gmail API, for Astrid and the CRM.
//
// Uses the refresh token saved by the Gmail connect flow (_gmail_oauth.js), decrypted with the
// service key. Reading works with gmail.readonly. Drafts and sending need gmail.compose, which is
// only granted when GMAIL_ASTRID_COMPOSE=on and hello@ has been reconnected.
//
// Gmail adds the branded signature in its own UI only, never to mail made through the API, so
// drafts and sends here append hello@'s own signature (read from sendAs) themselves.
// Nothing here sends on its own: send() is called only after a person approves a reply.

const G = require('./_gmail_oauth');

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

let cached = { token: '', until: 0, scope: '' };

async function readJson(res) {
  const text = await res.text();
  try { return text ? JSON.parse(text) : {}; } catch { return {}; }
}

function gmailError(code, status) {
  const err = new Error(code);
  err.code = code;
  err.status = status;
  return err;
}

async function accessToken(deps) {
  if (cached.token && Date.now() < cached.until) return cached;
  const row = await deps.db.readMailbox();
  if (!row || !row.refresh_token) throw gmailError('gmail_not_connected', 409);
  const refresh = G.decryptToken(row.refresh_token, deps.serviceSecret);
  if (!refresh) throw gmailError('gmail_token_unreadable', 500);
  const client = G.oauthClient(deps.env || {});
  if (!client) throw gmailError('gmail_client_missing', 503);
  const res = await deps.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, refresh_token: refresh, grant_type: 'refresh_token' }),
  });
  const data = await readJson(res);
  if (!res.ok || !data.access_token) throw gmailError('gmail_refresh_failed', 502);
  cached = { token: data.access_token, until: Date.now() + Math.max(60, (Number(data.expires_in) || 3600) - 300) * 1000, scope: row.scope || '' };
  return cached;
}

async function api(deps, path, init) {
  const { token } = await accessToken(deps);
  const res = await deps.fetch(API + path, {
    ...(init || {}),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...((init && init.headers) || {}) },
  });
  const data = await readJson(res);
  if (!res.ok) throw gmailError('gmail_' + res.status, res.status);
  return data;
}

function b64urlDecode(s) {
  return Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}
function b64url(s) {
  return Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function header(msg, name) {
  const h = ((msg.payload && msg.payload.headers) || []).find(x => String(x.name).toLowerCase() === name.toLowerCase());
  return h ? String(h.value || '') : '';
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function bodyText(payload) {
  let plain = '', html = '';
  (function walk(p) {
    if (!p) return;
    const type = String(p.mimeType || '').toLowerCase();
    if (type === 'text/plain' && p.body && p.body.data && !plain) plain = b64urlDecode(p.body.data);
    else if (type === 'text/html' && p.body && p.body.data && !html) html = b64urlDecode(p.body.data);
    (p.parts || []).forEach(walk);
  })(payload);
  return plain || htmlToText(html);
}

// Keep only what the person wrote this time: drop the quoted thread below.
function stripQuoted(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) break;
    if (/^\s*On .{5,200} wrote:\s*$/i.test(line) || /^\s*Op .{5,200} het .{1,120} geskryf:\s*$/i.test(line)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line) || /^\s*From: .+@/i.test(line) && out.length > 2) break;
    if (/^__________/.test(line)) break;
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function parseAddress(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
  return { name: '', email: s.toLowerCase() };
}
function addressList(raw) {
  return String(raw || '').split(',').map(x => parseAddress(x).email).filter(e => /@/.test(e));
}

function automated(msg, from) {
  const labels = msg.labelIds || [];
  if (labels.some(l => ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS', 'SPAM'].includes(l))) return true;
  if (header(msg, 'List-Unsubscribe') || header(msg, 'List-Id')) return true;
  if (/^(bulk|list|junk)$/i.test(header(msg, 'Precedence'))) return true;
  const auto = header(msg, 'Auto-Submitted');
  if (auto && !/^no$/i.test(auto)) return true;
  if (/(^|[.+_-])(no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|notifications?|alerts?|bounce|billing|invoice|receipts?)@/i.test(from.email)) return true;
  return false;
}

function parse(msg, mailbox) {
  const from = parseAddress(header(msg, 'From'));
  const labels = msg.labelIds || [];
  const sent = labels.includes('SENT') || from.email === mailbox;
  const full = bodyText(msg.payload);
  return {
    gmail_id: msg.id,
    thread_id: msg.threadId,
    rfc_message_id: header(msg, 'Message-ID') || header(msg, 'Message-Id'),
    references: header(msg, 'References'),
    at: new Date(Number(msg.internalDate) || Date.now()).toISOString(),
    direction: sent ? 'out' : 'in',
    from_email: from.email,
    from_name: from.name,
    to_emails: addressList(header(msg, 'To')).concat(addressList(header(msg, 'Cc'))),
    reply_to: parseAddress(header(msg, 'Reply-To')).email,
    subject: header(msg, 'Subject').slice(0, 300),
    body_text: stripQuoted(full).slice(0, 6000),
    automated: !sent && automated(msg, from),
  };
}

function encodeSubject(s) {
  return /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
}

function mime({ to, subject, html, inReplyTo, references, from }) {
  const lines = [
    'From: ' + (from || 'The Village Hub <' + G.HELLO + '>'),
    'To: ' + to,
    'Subject: ' + encodeSubject(subject),
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ];
  if (inReplyTo) lines.push('In-Reply-To: ' + inReplyTo);
  if (inReplyTo || references) lines.push('References: ' + [references, inReplyTo].filter(Boolean).join(' ').trim());
  return lines.join('\r\n') + '\r\n\r\n' + Buffer.from(html, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
}

function replySubject(subject) {
  const s = String(subject || '').trim();
  return /^re:/i.test(s) ? s : 'Re: ' + (s || 'your message to The Village Hub');
}

function client(deps) {
  return {
    async profile() { return api(deps, '/profile'); },
    async canCompose() {
      const { scope } = await accessToken(deps);
      return G.canCompose(scope);
    },
    async listSince(afterSec) {
      const q = `after:${Math.floor(afterSec)} -in:chats -in:spam -in:trash -in:drafts`;
      const data = await api(deps, '/messages?maxResults=50&q=' + encodeURIComponent(q));
      return (data.messages || []).map(m => m.id);
    },
    async get(id) {
      const msg = await api(deps, '/messages/' + encodeURIComponent(id) + '?format=full');
      return parse(msg, G.HELLO);
    },
    async signature() {
      try {
        const data = await api(deps, '/settings/sendAs/' + encodeURIComponent(G.HELLO));
        return String(data.signature || '');
      } catch { return ''; }
    },
    // A reply in the same thread, as a draft (Astrid) or sent (after a person approves).
    async reply({ threadId, to, subject, html, inReplyTo, references, send }) {
      const sig = await this.signature();
      const body = html + (sig ? '<br><br>' + sig : '');
      const raw = b64url(mime({ to, subject: replySubject(subject), html: body, inReplyTo, references }));
      if (send) return api(deps, '/messages/send', { method: 'POST', body: JSON.stringify({ raw, threadId }) });
      return api(deps, '/drafts', { method: 'POST', body: JSON.stringify({ message: { raw, threadId } }) });
    },
    async deleteDraft(id) {
      try { await api(deps, '/drafts/' + encodeURIComponent(id), { method: 'DELETE' }); } catch { /* already gone */ }
    },
  };
}

function resetCache() { cached = { token: '', until: 0, scope: '' }; }

module.exports = { client, parse, stripQuoted, automated, bodyText, mime, replySubject, parseAddress, resetCache };
