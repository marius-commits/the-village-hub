const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('../netlify/functions/_lead_history');
const { run } = require('../netlify/functions/staff-lead-history');
const Timeline = require('../assets/vh-lead-timeline');

const LEAD = '11111111-1111-4111-8111-111111111111';

function b64url(text) {
  return Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function gmailFixture(over) {
  const o = over || {};
  return {
    id: o.id || 'g1',
    internalDate: String(o.internalDate || Date.parse('2026-06-15T10:00:00Z')),
    snippet: o.snippet || 'snippet only',
    payload: {
      headers: [
        { name: 'Subject', value: o.subject || 'Visit rating 5/5' },
        { name: 'From', value: o.from || 'Guest <guest@example.co.za>' },
        { name: 'To', value: o.to || 'The Village Hub <hello@villagehub.co.za>' },
        { name: 'Cc', value: o.cc || '' },
      ],
      mimeType: 'text/plain',
      body: { data: b64url(o.body || 'Thanks for the visit.') },
    },
  };
}

test('South African numbers normalise to E.164 and other numbers do not', () => {
  assert.equal(H.normPhone('082 123 4567'), '+27821234567');
  assert.equal(H.normPhone('+27 82 123 4567'), '+27821234567');
  assert.equal(H.normPhone('27821234567'), '+27821234567');
  assert.equal(H.normPhone('821234567'), '+27821234567');
  assert.equal(H.normPhone('021 123 4567'), '+27211234567');
  assert.equal(H.normPhone(''), null);
  assert.equal(H.normPhone('+1 202 555 0143'), null);
  assert.equal(H.normEmail('  Guest@Example.co.za '), 'guest@example.co.za');
  assert.equal(H.normEmail('not-an-email'), '');
});

test('gmail query is scoped to the lead address', () => {
  assert.equal(H.gmailQuery('Guest@Example.co.za'), '(from:guest@example.co.za OR to:guest@example.co.za OR cc:guest@example.co.za)');
  assert.equal(H.gmailQuery(''), '');
});

test('a missing Gmail credential is named and the secret value is never reported', () => {
  const report = H.gmailCredentialReport({
    GMAIL_CLIENT_ID: 'id-value',
    GMAIL_CLIENT_SECRET: '',
    GMAIL_REFRESH_TOKEN: '   ',
    GADS_REFRESH_TOKEN: 'ads-token-must-not-count',
  });
  assert.equal(report.configured, false);
  assert.equal(report.clientSource, 'missing');
  assert.equal(report.missing.some(line => /GMAIL_CLIENT_SECRET/.test(line)), true);
  assert.equal(report.missing.some(line => /GMAIL_REFRESH_TOKEN/.test(line)), true);
  assert.equal(JSON.stringify(report.missing).includes('id-value'), false);
  assert.equal(JSON.stringify(report.missing).includes('ads-token'), false);
  assert.equal(report.refreshToken, '');
  const ready = H.gmailCredentialReport({
    GADS_CLIENT_ID: 'ads-client',
    GADS_CLIENT_SECRET: 'ads-secret',
    GADS_REFRESH_TOKEN: 'ads-token-must-not-count',
  }, 'stored-gmail-refresh');
  assert.equal(ready.configured, true);
  assert.equal(ready.clientSource, 'GADS_CLIENT_ID');
  assert.equal(ready.refreshToken, 'stored-gmail-refresh');
  assert.equal(JSON.stringify(ready.missing).includes('ads-token'), false);
  assert.equal(JSON.stringify(ready.missing).includes('stored-gmail'), false);
});

test('gmail parsing keeps direction, drops unrelated mail, and reads the body', () => {
  const inbound = H.parseGmailMessage(gmailFixture(), 'guest@example.co.za');
  assert.equal(inbound.direction, 'inbound');
  assert.equal(inbound.channel, 'email');
  assert.equal(inbound.source, 'gmail');
  assert.equal(inbound.body, 'Thanks for the visit.');
  assert.equal(inbound.subject_or_preview, 'Visit rating 5/5');
  assert.equal(inbound.status, 'in_inbox');

  const outbound = H.parseGmailMessage(gmailFixture({
    from: 'The Village Hub <hello@villagehub.co.za>',
    to: 'Guest <guest@example.co.za>',
    subject: 'Thank you for your feedback',
    body: 'We will call you.',
  }), 'guest@example.co.za');
  assert.equal(outbound.direction, 'outbound');

  const stranger = H.parseGmailMessage(gmailFixture({
    from: 'Other <other@example.co.za>',
    to: 'hello@villagehub.co.za',
  }), 'guest@example.co.za');
  assert.equal(stranger, null);
});

test('merge puts the newest item first and keeps one copy of the same email', () => {
  const stored = [
    {
      lead_id: LEAD, ts: '2026-06-15T10:00:30Z', channel: 'email', direction: 'outbound',
      subject_or_preview: 'Thank you for your feedback', body: 'Thank you for your feedback',
      status: 'sent', source: 'wa_message_log',
    },
    {
      lead_id: LEAD, ts: '2026-06-14T08:00:00Z', channel: 'whatsapp', direction: 'inbound',
      subject_or_preview: 'Hello', body: 'Hello from WhatsApp', status: 'received', source: 'wa_message_log',
    },
  ];
  const gmail = [H.parseGmailMessage(gmailFixture({
    internalDate: Date.parse('2026-06-15T10:01:00Z'),
    from: 'The Village Hub <hello@villagehub.co.za>',
    to: 'Guest <guest@example.co.za>',
    subject: 'Thank you for your feedback',
    body: 'The full thank-you letter.',
  }), 'guest@example.co.za')];
  const items = H.mergeHistory(stored, gmail);
  assert.equal(items.length, 2);
  assert.equal(items[0].source, 'gmail');
  assert.equal(items[0].body, 'The full thank-you letter.');
  assert.equal(items[1].channel, 'whatsapp');
  assert.equal(items.some(row => row.source === 'wa_message_log' && row.channel === 'email'), false);
});

test('history handler is read-only, refuses strangers, and does not call Gmail without credentials', async () => {
  const calls = [];
  const lib = {
    SUPABASE_URL: 'https://example.supabase.co',
    PUBLISHABLE_KEY: 'publishable',
    bad: (msg, code, errorCode) => ({ statusCode: code || 400, body: JSON.stringify({ error: msg, code: errorCode }) }),
    configured: () => true,
    clean: (v) => (v == null ? null : String(v).trim()),
    bearerToken: () => 'staff-token',
    guard: async () => ({ staff: { email: 'staff@villagehub.co.za' } }),
    selectRows: async (table, query) => {
      calls.push('select:' + table + ':' + query);
      return [{ id: LEAD, email: 'guest@example.co.za' }];
    },
  };
  const denied = await run({ httpMethod: 'GET', queryStringParameters: { id: LEAD } }, {
    lib: Object.assign({}, lib, { guard: async () => ({ response: { statusCode: 401, body: '{"error":"Not authorised"}' } }) }),
    history: H,
    env: {},
    fetch: async () => { throw new Error('network should not be used'); },
  });
  assert.equal(denied.statusCode, 401);

  const posted = await run({ httpMethod: 'POST', body: '{}' }, { lib, history: H, env: {}, fetch: async () => { throw new Error('no'); } });
  assert.equal(posted.statusCode, 405);

  const history = {
    loadLeadHistory: async (opts) => {
      calls.push('load');
      assert.equal(opts.leadEmail, 'guest@example.co.za');
      assert.equal(opts.env.GMAIL_CLIENT_ID, undefined);
      const report = H.gmailCredentialReport(opts.env);
      assert.equal(report.configured, false);
      return {
        lead_id: opts.leadId,
        items: [{
          lead_id: opts.leadId, ts: '2026-06-14T08:00:00Z', channel: 'whatsapp', direction: 'inbound',
          subject_or_preview: 'Hello', body: 'Hello from WhatsApp', status: 'received', source: 'wa_message_log',
        }],
        email: { gmail: false, stored_email_count: 0, missing: report.missing, note: '' },
      };
    },
  };
  const ok = await run({
    httpMethod: 'GET',
    queryStringParameters: { id: LEAD },
    headers: { authorization: 'Bearer staff-token' },
  }, { lib, history, env: { GADS_REFRESH_TOKEN: 'do-not-use' }, fetch: async (url) => {
    calls.push(String(url));
    throw new Error('Gmail must not be called');
  } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers['Cache-Control'], 'no-store');
  const body = JSON.parse(ok.body);
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].channel, 'whatsapp');
  assert.equal(body.email.gmail, false);
  assert.equal(body.email.missing.some(line => /GMAIL_REFRESH_TOKEN/.test(line)), true);
  assert.equal(JSON.stringify(body).includes('do-not-use'), false);
  assert.equal(calls.includes('load'), true);
  assert.equal(calls.some(c => String(c).includes('gmail.googleapis.com')), false);
  assert.equal(calls.some(c => String(c).includes('resend.com')), false);
});

test('configured Gmail reads the hello inbox and never posts a send', async () => {
  const urls = [];
  const fetchImpl = async (url, options) => {
    const href = String(url);
    urls.push({ href, method: (options && options.method) || 'GET' });
    if (href.includes('oauth2.googleapis.com/token')) {
      return { ok: true, text: async () => JSON.stringify({ access_token: 'ya29.test' }) };
    }
    if (href.endsWith('/profile')) {
      return { ok: true, text: async () => JSON.stringify({ emailAddress: 'hello@villagehub.co.za' }) };
    }
    if (href.includes('/messages?')) {
      return { ok: true, text: async () => JSON.stringify({ messages: [{ id: 'g1' }] }) };
    }
    if (href.includes('/messages/g1')) {
      return { ok: true, text: async () => JSON.stringify(gmailFixture()) };
    }
    throw new Error('unexpected ' + href);
  };
  const out = await H.fetchGmailHistory({
    env: { GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'secret', GMAIL_REFRESH_TOKEN: 'refresh' },
    leadEmail: 'guest@example.co.za',
    leadId: LEAD,
    fetch: fetchImpl,
  });
  assert.equal(out.email.gmail, true);
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].direction, 'inbound');
  assert.equal(urls.every(u => u.method !== 'POST' || u.href.includes('oauth2.googleapis.com/token')), true);
  assert.equal(urls.some(u => /gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\/send/.test(u.href)), false);
  assert.equal(urls.some(u => u.href.includes('resend.com')), false);
});

test('a refresh token for a different mailbox is not used to list mail', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    const href = String(url);
    urls.push(href);
    if (href.includes('oauth2.googleapis.com/token')) {
      return { ok: true, text: async () => JSON.stringify({ access_token: 'ya29.test' }) };
    }
    if (href.endsWith('/profile')) {
      return { ok: true, text: async () => JSON.stringify({ emailAddress: 'someoneelse@example.com' }) };
    }
    throw new Error('should not list ' + href);
  };
  const out = await H.fetchGmailHistory({
    env: { GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'secret', GMAIL_REFRESH_TOKEN: 'refresh' },
    leadEmail: 'guest@example.co.za',
    leadId: LEAD,
    fetch: fetchImpl,
  });
  assert.equal(out.email.gmail, false);
  assert.equal(out.rows.length, 0);
  assert.match(out.email.note, /not the hello@villagehub.co.za mailbox/);
  assert.equal(urls.some(u => u.includes('/messages')), false);
  assert.equal(out.email.note.includes('someoneelse@'), false);
});

test('the timeline is newest first, in SAST, expandable, and has no send control', () => {
  const html = Timeline.render({
    email: {
      gmail: false,
      missing: ['GMAIL_REFRESH_TOKEN — Gmail OAuth refresh token for hello@villagehub.co.za (scope gmail.readonly)'],
      note: '',
    },
    items: [
      {
        ts: '2026-06-15T10:00:00Z', channel: 'whatsapp', direction: 'inbound',
        subject_or_preview: 'Older hello', body: 'Older hello', status: 'received', source: 'wa_message_log',
      },
      {
        ts: '2026-06-15T12:30:00Z', channel: 'email', direction: 'outbound',
        subject_or_preview: 'Short subject', body: 'Short subject\n\nThe longer letter.', status: 'sent', source: 'wa_message_log',
      },
    ],
  });
  const emailAt = html.indexOf('Short subject');
  const whatsappAt = html.indexOf('Older hello');
  assert.ok(emailAt > 0 && emailAt < whatsappAt);
  assert.match(html, /<time[^>]*>[^<]*14:30/);
  assert.match(html, /<time[^>]*>[^<]*15 Jun 2026/);
  assert.doesNotMatch(html, /<time[^>]*>[^<]*12:30/);
  assert.match(html, /<details class="tl-expand">/);
  assert.match(html, /The longer letter\./);
  assert.match(html, /WhatsApp/);
  assert.match(html, /Email/);
  assert.match(html, />In</);
  assert.match(html, />Out</);
  assert.match(html, /Read only/);
  assert.match(html, /GMAIL_REFRESH_TOKEN/);
  assert.doesNotMatch(html, /<button/i);
  assert.doesNotMatch(html, /mailto:/i);
  assert.doesNotMatch(html, /wa\.me/i);
  assert.doesNotMatch(html, />\s*Send\s*</i);
  assert.doesNotMatch(html, />\s*Reply\s*</i);
});

test('the admin leads page asks for history and does not add a public route', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'admin', 'leads.html'), 'utf8');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261201081000_lead_communication_history.sql'), 'utf8');
  assert.match(html, /staff-lead-history\?id=/);
  assert.match(html, /vh-lead-timeline\.js/);
  assert.match(html, /data-history=/);
  assert.match(sql, /security definer/i);
  assert.match(sql, /is_approved_staff\(\)/);
  assert.match(sql, /wa_message_log/);
  assert.match(sql, /application_events/);
  assert.match(sql, /revoke all on function public\.lead_communication_history\(uuid\) from anon/);
  assert.doesNotMatch(sql, /grant execute on function public\.lead_communication_history\(uuid\) to anon/i);
  assert.doesNotMatch(sql, /\binsert\s+into\b/i);
  assert.doesNotMatch(sql, /\bdelete\s+from\b/i);
  assert.doesNotMatch(sql, /\bupdate\s+public\./i);
});
