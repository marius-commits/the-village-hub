// Astrid "next level": live availability, bilingual replies, handover signals,
// email formatting, the weekly report, hello@ parsing and the Gmail compose opt-in.
const test = require('node:test');
const assert = require('node:assert/strict');

const Live = require('../netlify/functions/_astrid_live.js');
const Mail = require('../netlify/functions/_hello_gmail.js');
const G = require('../netlify/functions/_gmail_oauth.js');

const NOW = new Date('2027-01-19T08:00:00Z'); // Tuesday 10:00 SAST

test('dates in English and Afrikaans resolve to SAST calendar days', () => {
  assert.equal(Live.parseDate('is a desk free tomorrow?', NOW), '2027-01-20');
  assert.equal(Live.parseDate('kan ek môre kom werk?', NOW), '2027-01-20');
  assert.equal(Live.parseDate('boardroom on the 22nd of January', NOW), '2027-01-22');
  assert.equal(Live.parseDate('boardroom on 2027-02-03', NOW), '2027-02-03');
  assert.equal(Live.parseDate('what does it cost', NOW), null);
});

test('product, language and handover signals', () => {
  assert.equal(Live.productOf('Can I book the boardroom for 8 people?'), 'boardroom');
  assert.equal(Live.productOf('I need a hot desk for the day'), 'desk');
  assert.equal(Live.language('Goeiemôre, is daar môre n lessenaar beskikbaar asseblief?'), 'af');
  assert.equal(Live.language('Hi, is there a desk available tomorrow please?'), 'en');
  const angry = Live.signals('This is unacceptable, nobody has replied to me in 3 days');
  assert.equal(angry.frustrated, true);
  assert.equal(Live.signals('Can you do a better price on the office?').negotiating, true);
  assert.equal(Live.signals('Can I speak to a real person').wants_person, true);
  assert.equal(Live.signals('Please send me an invoice').admin, true);
  assert.equal(Live.signals('please tell me about the space').admin, false, '"please" must not read as "lease"');
  assert.equal(Live.signals('How much is a day pass?').buying, false, 'a price question is not a buying signal');
  assert.equal(Live.signals('Is a desk free tomorrow?').buying, true);
});

test('free windows skip busy blocks and short gaps', () => {
  const free = Live.freeWindows([{ start_min: 540, end_min: 600 }, { start_min: 630, end_min: 720 }], 420, 1200);
  assert.deepEqual(free, [[420, 540], [720, 1200]]);
  assert.equal(Live.money(8100), 'R8,100');
  assert.equal(Live.money(287.5), 'R287.50');
});

test('live boardroom lookup lists free windows, prices and a direct booking link', async () => {
  const io = {
    boardroom: () => ({
      spacebringReady: () => true,
      now: () => NOW,
      select: async () => [],
      listBookings: async ({ resourceRef }) => [{ startDate: '2027-01-20T07:00:00Z', endDate: '2027-01-20T09:00:00Z', resourceRef }],
    }),
  };
  const r = await Live.lookup('is the boardroom free tomorrow?', NOW, io);
  assert.ok(r, 'lookup returned a block');
  assert.equal(r.product, 'boardroom');
  assert.equal(r.date, '2027-01-20');
  assert.match(r.text, /R390/);
  assert.match(r.text, /book-boardroom\?date=2027-01-20&room=/);
  assert.match(r.text, /free 07:00-09:00, 11:00-20:00/); // 09:00-11:00 SAST is booked
  assert.equal(r.actions[0].url, 'https://www.villagehub.co.za/book-boardroom?date=2027-01-20');
});

test('a failing calendar never breaks the reply', async () => {
  const io = { boardroom: () => { throw new Error('down'); } };
  const r = await Live.lookup('boardroom tomorrow', NOW, io);
  assert.equal(r.live, false);
  assert.match(r.text, /could not be read/);
  assert.equal(await Live.lookup('what is a virtual office', NOW, io), null);
});

test('Afrikaans fallback, email HTML and channel sign-offs', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  const af = core.fallbackAnswer('Hoeveel kos n dagpas?', 'af');
  assert.match(af.reply, /Astrid/);
  assert.match(af.reply, /R287[.,]50/);
  const html = core.emailHtml('Hi Sam,\n\nThe day pass is\nR287.50 incl VAT\n\nSee you soon');
  assert.match(html, /<br><br>/);
  assert.doesNotMatch(html, /<p>/);
  const mail = core.shapeReply('Hi Sam,\n\nThe day pass is R287.50 incl VAT.', { escalate: false, channel: 'email', lang: 'en' });
  assert.doesNotMatch(mail, /Astrid, the Village Hub/, 'emails carry no text sign-off: hello@ adds the signature');
  const chat = core.shapeReply('Hi Sam,\n\nThe day pass is R287.50 incl VAT.', { escalate: false, channel: 'whatsapp', lang: 'af' });
  assert.match(chat, /Vriendelike groete/);
});

test('weekly report counts mistakes, gaps and handovers', async () => {
  const R = await import('../netlify/functions/_astrid_report.mts');
  const r = R.build({
    days: 7, now: NOW,
    conversations: [
      { id: 'a', channel: 'web', escalated: false },
      { id: 'b', channel: 'whatsapp', escalated: false, escalated_at: '2027-01-18T10:00:00Z', status: 'closed', resolved_at: '2027-01-18T11:00:00Z', handover_category: 'complaint' },
    ],
    messages: [
      { conversation_id: 'a', role: 'user', body: 'Do you have parking for trucks?', created_at: '2027-01-18T09:00:00Z' },
      { conversation_id: 'a', role: 'assistant', body: 'Not sure', confidence: 0.3, reason: 'not in kb', delivery: 'sent', meta: { latency_ms: 1800 }, created_at: '2027-01-18T09:00:02Z' },
      { conversation_id: 'b', role: 'user', body: 'Not happy', created_at: '2027-01-18T10:00:00Z' },
      { conversation_id: 'b', role: 'assistant', body: 'Sorry', confidence: 0.9, delivery: 'suggested', meta: { latency_ms: 2200 }, created_at: '2027-01-18T10:00:02Z' },
    ],
    lessons: [{ id: 'l1', staff_action: 'edit', question: 'Is there parking?', answer: 'Yes, free parking at Nooitgedacht.', status: 'reviewed' }],
    leads: [{ id: 'x' }],
  });
  assert.equal(r.totals.conversations, 2);
  assert.equal(r.totals.escalated, 1, 'a resolved handover still counts as a handover');
  assert.equal(r.totals.drafts_waiting, 1);
  assert.equal(r.totals.leads_created, 1);
  assert.equal(r.wrong.length, 1);
  assert.equal(r.gaps.length, 1);
  assert.match(r.gaps[0].question, /parking/);
  assert.match(R.html(r), /What Astrid got wrong/);
});

test('hello@ parsing: quotes stripped, automated mail skipped, reply subject', () => {
  const b64 = (s) => Buffer.from(s).toString('base64url');
  const msg = {
    id: 'g1', threadId: 't1', internalDate: String(NOW.getTime()), labelIds: ['INBOX'],
    payload: {
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: '"Sam Client" <Sam@Example.com>' },
        { name: 'To', value: 'hello@villagehub.co.za' },
        { name: 'Subject', value: 'Boardroom next week' },
        { name: 'Message-ID', value: '<abc@example.com>' },
      ],
      body: { data: b64('Hi, is the boardroom free on Friday?\n\nOn Mon, someone wrote:\n> old text') },
    },
  };
  const p = Mail.parse(msg, 'hello@villagehub.co.za');
  assert.equal(p.direction, 'in');
  assert.equal(p.from_email, 'sam@example.com');
  assert.equal(p.from_name, 'Sam Client');
  assert.match(p.body_text, /boardroom free on Friday/);
  assert.doesNotMatch(p.body_text, /old text/);
  assert.equal(p.automated, false);
  const promo = Object.assign({}, msg, { labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'] });
  assert.equal(Mail.parse(promo, 'hello@villagehub.co.za').automated, true);
  assert.equal(Mail.replySubject('Boardroom next week'), 'Re: Boardroom next week');
  assert.equal(Mail.replySubject('RE: x'), 'RE: x');
});

test('email sync matches staff edits to Astrid drafts', async () => {
  const S = await import('../netlify/functions/_astrid_sync.mts');
  assert.ok(S.similarity('Hi Sam the boardroom is free on Friday', 'Hi Sam, the boardroom is free on Friday!') >= 0.8);
  assert.ok(S.similarity('Hi Sam the boardroom is free on Friday', 'Sorry, Friday is fully booked. Monday works.') < 0.8);
  assert.equal(S.syncMode({}), 'off');
  assert.equal(S.syncMode({ HELLO_MAIL_SYNC: 'manual' }), 'manual');
});

test('Gmail compose is opt-in: read-only stays the default', () => {
  assert.deepEqual(G.scopesFor({}), [G.SCOPE]);
  assert.deepEqual(G.scopesFor({ GMAIL_ASTRID_COMPOSE: 'on' }).sort(), [G.SCOPE, G.COMPOSE_SCOPE].sort());
  assert.equal(G.canCompose(G.SCOPE), false);
  assert.equal(G.canCompose(G.SCOPE + ' ' + G.COMPOSE_SCOPE), true);
  assert.equal(G.scopeAllowed(G.SCOPE + ' ' + G.COMPOSE_SCOPE, {}), false, 'compose is refused unless switched on');
});

test('Astrid introduces herself only in the first reply of a conversation', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  const later = (text, lang = 'en') => core.shapeReply(text, { escalate: false, channel: 'web', lang, introduced: true });
  const a = later("Hi, I'm Astrid, the Village Hub's AI assistant.\n\nThe day pass is R287.50 incl VAT.");
  assert.doesNotMatch(a, /AI assistant|I'm Astrid/);
  assert.match(a, /^Hi!\n\nThe day pass/);
  assert.match(a, /Kind regards,\nAstrid$/);
  const b = later("Hi Sam, it's Astrid, the Village Hub's AI assistant.\n\nBoardroom 1 is free.");
  assert.match(b, /^Hi Sam!\n\nBoardroom 1 is free\./);
  const c = later("Hallo, ek is Astrid, die Village Hub se KI-assistent.\n\nDie dagpas kos R287.50.", 'af');
  assert.doesNotMatch(c, /KI-assistent/);
  assert.match(c, /^Hallo!\n\n/);
  assert.match(c, /Vriendelike groete,\nAstrid$/);
  const d = later("Great question!\n\nI'm Astrid, the Village Hub's virtual AI assistant. The boardroom is free.");
  assert.doesNotMatch(d, /AI assistant/);
  assert.match(d, /The boardroom is free\./);
  const plain = later('Hi again!\n\nYes, desks are free tomorrow.');
  assert.match(plain, /^Hi again!\n\nYes, desks are free tomorrow\./);
  const first = core.shapeReply("Hi, I'm Astrid, the Village Hub's AI assistant.\n\nThe day pass is R287.50.", { escalate: false, channel: 'web', lang: 'en' });
  assert.match(first, /^Hi, I'm Astrid, the Village Hub's AI assistant\./);
  assert.ok(core.staticPrompt({}).includes('ONLY in your first reply'));
  assert.match(core.dynamicPrompt({ channel: 'web', lang: 'en', person: null, live: null, today: '2027-01-19', introduced: true }), /ALREADY introduced/);
  assert.match(core.dynamicPrompt({ channel: 'web', lang: 'en', person: null, live: null, today: '2027-01-19' }), /this is your first reply/);
});
