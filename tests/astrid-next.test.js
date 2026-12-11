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
  assert.match(af.reply, /R287[.,]50/);
  assert.match(af.reply, /hot-desk-stellenbosch/);
  assert.equal(af.escalate, false);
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
  const first = core.shapeReply("Hi, I'm Astrid, the Village Hub's virtual AI assistant.\n\nThe day pass is R287.50.", { escalate: false, channel: 'web', lang: 'en' });
  assert.match(first, /^Hi, I'm Astrid, the Village Hub's virtual AI assistant\./);
  assert.match(first, /Kind regards,\nAstrid, the Village Hub's virtual AI assistant$/);
  assert.ok(core.staticPrompt({}).includes('ONLY in your first reply'));
  assert.match(core.dynamicPrompt({ channel: 'web', lang: 'en', person: null, live: null, today: '2027-01-19', introduced: true }), /ALREADY introduced/);
  assert.match(core.dynamicPrompt({ channel: 'web', lang: 'en', person: null, live: null, today: '2027-01-19' }), /this is your first reply/);
});

// ---------- Round 2: greetings, no /pricing, live availability, handover as a last resort ----------

// Runs one website turn with no AI model and no log service, so the deterministic paths are tested.
async function webTurn(core, message, extra = {}) {
  const saved = { secret: process.env.ASTRID_LOG_SECRET, base: process.env.ANTHROPIC_BASE_URL, key: process.env.ANTHROPIC_API_KEY };
  delete process.env.ASTRID_LOG_SECRET; delete process.env.ANTHROPIC_BASE_URL; delete process.env.ANTHROPIC_API_KEY;
  try {
    const r = await core.runTurn({ channel: 'web', externalRef: 't-' + Math.random(), message, contact: { name: '', email: '', phone: '' }, isTest: true, now: NOW, ...extra });
    return r.turn;
  } finally {
    for (const [k, env] of [['secret', 'ASTRID_LOG_SECRET'], ['base', 'ANTHROPIC_BASE_URL'], ['key', 'ANTHROPIC_API_KEY']]) {
      if (saved[k] == null) delete process.env[env]; else process.env[env] = saved[k];
    }
  }
}
function noFallbackSmell(reply) {
  assert.doesNotMatch(reply, /\/pricing/, 'never links /pricing');
  assert.doesNotMatch(reply, /don't want to guess|wil nie .* raai nie/i);
  assert.doesNotMatch(reply, /mobile number|email address|selfoonnommer|your name|jou naam/i, 'no contact ask up front');
  assert.doesNotMatch(reply, /business hours|kantoorure/i, 'no handover');
}
const deskIo = (bookings = []) => ({
  desk: () => ({ spacebringReady: () => true, now: () => NOW, select: async () => [], getResource: async () => ({}), listBookings: async () => bookings }),
  boardroom: () => ({ spacebringReady: () => true, now: () => NOW, select: async () => [], listBookings: async () => [] }),
});

test('a greeting gets a warm reply that asks what they need, with no handover', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(false);
  for (const hi of ['Hi', 'hello', 'Hey there!', 'Good morning']) {
    const turn = await webTurn(core, hi);
    assert.equal(turn.escalate, false, hi);
    assert.match(turn.reply, /^Hi, I'm Astrid, the Village Hub's virtual AI assistant\.\n\n/, hi);
    assert.match(turn.reply, /What can I help you with today\?/, hi);
    assert.match(turn.reply, /- A hot desk or day pass\n- The boardroom or a meeting room\n- A private office\n- A virtual office\n- Something else/, hi);
    noFallbackSmell(turn.reply);
  }
  // Later in the conversation she doesn't introduce herself again.
  const again = await webTurn(core, 'Hi', { introShown: true });
  assert.match(again.reply, /^Hi!\n\n/);
  assert.doesNotMatch(again.reply, /AI assistant/);
});

test('"can you help?" is small talk, not a fallback', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(false);
  for (const ask of ['Can you help?', 'hi, can you help me please', 'I need help']) {
    const turn = await webTurn(core, ask, { introShown: true });
    assert.equal(turn.escalate, false, ask);
    assert.match(turn.reply, /that's what I'm here for/, ask);
    assert.match(turn.reply, /Something else/, ask);
    noFallbackSmell(turn.reply);
  }
  assert.equal(core.smallTalk('Can I speak to a real person?'), null, 'asking for a person is not small talk');
  assert.equal(core.smallTalk('hi, is a desk free tomorrow?'), null, 'a real question is not small talk');
});

test('an Afrikaans greeting gets an Afrikaans reply', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(false);
  for (const hi of ['Môre', 'Goeiemôre!', 'Hallo, kan jy help?']) {
    const turn = await webTurn(core, hi);
    assert.equal(turn.escalate, false, hi);
    assert.equal(turn.language, 'af', hi);
    assert.match(turn.reply, /^Hallo, ek is Astrid, die Village Hub se virtuele KI-assistent\.\n\n/, hi);
    assert.match(turn.reply, /Iets anders/, hi);
    assert.match(turn.reply, /Vriendelike groete/, hi);
    noFallbackSmell(turn.reply);
  }
});

test('"Do you have desks tomorrow?" reads the live desk calendar', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  assert.equal(Live.productOf('Do you have desks tomorrow?'), 'desk');
  core.setLiveIo(deskIo());
  const turn = await webTurn(core, 'Do you have desks tomorrow?');
  assert.equal(turn.escalate, false);
  assert.match(turn.reply, /booking calendar/);
  assert.match(turn.reply, /Wednesday|2027-01-20|20 Jan/);
  assert.match(turn.reply, /Seats still free for the full day: \d+ of \d+/);
  assert.match(turn.reply, /R287\.50 incl VAT/);
  assert.match(turn.reply, /hot-desk-stellenbosch\?plan=day&date=2027-01-20#book/);
  assert.equal(turn.actions[0].url, 'https://www.villagehub.co.za/hot-desk-stellenbosch?plan=day&date=2027-01-20#book');
  noFallbackSmell(turn.reply);

  // On a Friday, "tomorrow" is Saturday: closed, so she offers Monday.
  const fri = new Date('2027-01-22T08:00:00Z');
  const block = await Live.lookup('any desks tomorrow?', fri, { desk: () => ({ ...deskIo().desk(), now: () => fri }) });
  assert.match(block.text, /closed/);
  assert.match(block.text, /Next open day instead/);
  assert.equal(block.date, '2027-01-25');
  core.setLiveIo(false);
});

test('"is the boardroom free Friday 10-12?" answers FREE or TAKEN from the calendar', async () => {
  assert.deepEqual(Live.parseTimeRange('is the boardroom free Friday 10-12?'), { start_min: 600, end_min: 720 });
  assert.deepEqual(Live.parseTimeRange('from 09:00 till 13:00'), { start_min: 540, end_min: 780 });
  assert.deepEqual(Live.parseTimeRange('2pm to 4pm'), { start_min: 840, end_min: 960 });
  assert.deepEqual(Live.parseTimeRange('tussen 9 en 11'), { start_min: 540, end_min: 660 });
  assert.equal(Live.parseTimeRange('a room for 10-12 people'), null);
  // Friday 22 Jan 10:00-11:00 SAST is booked in one room.
  let call = 0;
  const io = { boardroom: () => ({ spacebringReady: () => true, now: () => NOW, select: async () => [],
    listBookings: async ({ resourceRef }) => (call++ === 0 ? [{ startDate: '2027-01-22T08:00:00Z', endDate: '2027-01-22T09:00:00Z', resourceRef }] : []) }) };
  const r = await Live.lookup('is the boardroom free Friday 10-12?', NOW, io);
  assert.equal(r.date, '2027-01-22');
  assert.match(r.text, /Requested 10:00-12:00: TAKEN/);
  assert.match(r.text, /Requested 10:00-12:00: FREE/);
  assert.match(r.text, /R390 excl VAT \(R448\.50 incl VAT\)/);
  assert.equal(r.actions[0].url, 'https://www.villagehub.co.za/book-boardroom?date=2027-01-22');

  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(io);
  call = 0;
  const turn = await webTurn(core, 'Is the boardroom free Friday 10-12?');
  assert.equal(turn.escalate, false);
  assert.match(turn.reply, /TAKEN/);
  assert.match(turn.reply, /book-boardroom\?date=2027-01-22/);
  noFallbackSmell(turn.reply);
  core.setLiveIo(false);
});

test('a private office question links the private offices page, never /pricing', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(false);
  const turn = await webTurn(core, 'Do you have private offices for a team of 4?');
  assert.equal(turn.escalate, false);
  assert.equal(turn.lead.product, 'private_office');
  assert.match(turn.reply, /4-seater: R15,070 excl VAT \(R17,330\.50 incl VAT\)/);
  assert.match(turn.reply, /https:\/\/www\.villagehub\.co\.za\/private-offices-stellenbosch/);
  noFallbackSmell(turn.reply);
  // Model output or KB text that points at /pricing is rewritten to the product page.
  assert.equal(core.fixPricingLinks('See https://www.villagehub.co.za/pricing#offices'), 'See https://www.villagehub.co.za/private-offices-stellenbosch');
  assert.equal(core.fixPricingLinks('Rates: /pricing#desks'), 'Rates: https://www.villagehub.co.za/hot-desk-stellenbosch');
  assert.equal(core.fixPricingLinks('Book: https://www.villagehub.co.za/pricing', 'boardroom tomorrow'), 'Book: https://www.villagehub.co.za/book-boardroom');
  assert.doesNotMatch(core.fixPricingLinks('Full price list:\nhttps://www.villagehub.co.za/pricing\n\nThanks'), /pricing/);
  assert.equal(core.guardReply('It costs R999.', 'How much is a private office?', 'R8,100').escalate, false, 'an unknown price is not a handover');
});

test('handover is a last resort: clarify first, hand over when asked for a person', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(false);
  const unclear = await webTurn(core, 'Tell me about parking for my car', { introShown: true });
  assert.equal(unclear.escalate, false);
  assert.match(unclear.reply, /which of these is it about\?/);
  const person = await webTurn(core, 'Can I speak to a real person please?', { introShown: true });
  assert.equal(person.escalate, true);
  assert.match(person.reply, /passed your message on to the team/);
  assert.match(person.reply, /business hours/);
  // A reply without the structured marker is no longer a handover.
  assert.equal(core.parseModelText('Hi!\n\nThe boardroom is free.').escalate, false);
  assert.equal(core.parseModelText('Hi!\n\n---ASTRID---\n{"confidence":0.3}').escalate, false, 'low confidence alone is not a handover');
});

// ---------- Round 3: full replies, Afrikaans greeting, matching buttons, closed days ----------

async function streamTurn(message, ip) {
  const mod = await import('../netlify/functions/astrid.mts');
  const res = await mod.default(new Request('https://www.villagehub.co.za/.netlify/functions/astrid', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://www.villagehub.co.za', accept: 'text/event-stream' },
    body: JSON.stringify({ channel: 'web', external_ref: 'stream-' + ip, message, stream: true, intro_shown: true }),
  }), { ip });
  const raw = await res.text();
  const events = raw.split('\n\n').map((block) => {
    const ev = (block.match(/^event: (.+)$/m) || [])[1];
    const data = (block.match(/^data: (.+)$/m) || [])[1];
    return ev && data ? { ev, data: JSON.parse(data) } : null;
  }).filter(Boolean);
  return { deltas: events.filter((e) => e.ev === 'delta').map((e) => e.data.text).join(''), done: events.find((e) => e.ev === 'done').data };
}
function scripted(text, stop = 'end_turn', chunk = 7) {
  return async (_s, _h, _m, onDelta) => {
    for (let i = 0; i < text.length; i += chunk) if (onDelta) onDelta(text.slice(i, i + chunk));
    return { text, model: 'scripted', stop };
  };
}

test('a full streamed reply survives post-processing, word for word', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(false);
  const saved = process.env.ASTRID_LOG_SECRET; delete process.env.ASTRID_LOG_SECRET;
  const paragraphs = [
    'Goeie môre! Ek help graag.',
    'Vir drie mense is ons 4-sitplek privaat kantoor die beste pas, want daar is nie \'n 3-sitplek nie:',
    '- 4-sitplek: R15,070 per maand uitgesluit BTW (R17,330.50 ingesluit BTW)',
    ...Array.from({ length: 14 }, (_, i) => `Punt ${i + 1}: die kantoor is gemeubileer, met lessenaars, stoele en toegang tot die kombuis, die raadsaal-besprekings en die tuin, sodat julle span van dag een af kan werk.`),
    'Bespreek gerus self \'n toer:\nhttps://www.villagehub.co.za/private-offices-stellenbosch',
    'Wanneer wil julle intrek?',
  ];
  const body = paragraphs.join('\n\n');
  assert.ok(body.length > 1800, 'longer than the old 1800-character cap');
  core.setModelForTests(scripted(body + '\n---ASTRID---\n{"confidence":0.9,"escalate":false,"language":"af","lead":{"product":"private_office"}}'));
  try {
    const { deltas, done } = await streamTurn('Ek soek n privaat kantoor vir 3 mense', '198.51.100.61');
    assert.equal(deltas.trim(), body, 'every streamed word arrives, and the metadata never does');
    assert.doesNotMatch(deltas, /---ASTRID---|confidence/);
    for (const p of paragraphs) assert.ok(done.reply.includes(p), 'final reply keeps: ' + p.slice(0, 40));
    assert.match(done.reply, /Wanneer wil julle intrek\?\n\nVriendelike groete,\nAstrid$/);
    assert.equal(done.escalate, false);
  } finally {
    core.setModelForTests(null);
    if (saved != null) process.env.ASTRID_LOG_SECRET = saved;
  }
});

test('a reply that runs out of tokens is replaced by a complete answer', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(false);
  const saved = process.env.ASTRID_LOG_SECRET; delete process.env.ASTRID_LOG_SECRET;
  core.setModelForTests(scripted('Hi there! A private office for three is', 'max_tokens'));
  try {
    const { done } = await streamTurn("I'm looking for a private office for 3 people", '198.51.100.62');
    assert.doesNotMatch(done.reply, /for three is\s*\n/);
    assert.match(done.reply, /4-seater: R15,070/);
    assert.match(done.reply, /private-offices-stellenbosch/);
    assert.equal(done.escalate, false);
  } finally {
    core.setModelForTests(null);
    if (saved != null) process.env.ASTRID_LOG_SECRET = saved;
  }
  assert.equal(core.replyLooksComplete('Goeie môre! Ek help gra'), false);
  assert.equal(core.replyLooksComplete('Book here:\nhttps://www.villagehub.co.za/book-boardroom'), true);
  assert.equal(core.replyLooksComplete('Which day suits you?'), true);
  assert.ok(core.MAX_REPLY_TOKENS >= 2000);
  const src = require('fs').readFileSync(require('path').join(__dirname, '../netlify/functions/_astrid_core.mts'), 'utf8');
  assert.match(src, /thinking: \{ type: "disabled" \}/, 'hidden thinking no longer eats the reply budget');
});

test('"Goeie môre, kan jy help?" is the instant Afrikaans greeting with no buttons', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(deskIo());
  assert.equal(Live.parseDate('Goeie môre, kan jy help?', NOW), null, '"goeie môre" is a greeting, not tomorrow');
  assert.equal(Live.parseDate('Môre!', NOW), null);
  assert.equal(Live.parseDate('kan ek môre kom werk?', NOW), '2027-01-20', '"môre" in a sentence is still tomorrow');
  for (const hi of ['Goeie môre, kan jy help?', 'Goeiemiddag! Kan jy my help?', 'Good morning, can you help me?']) {
    const turn = await webTurn(core, hi);
    assert.equal(turn.model, 'small-talk', hi);
    assert.deepEqual(turn.actions, [], hi + ': no buttons for small talk');
    assert.equal(turn.escalate, false, hi);
  }
  const af = await webTurn(core, 'Goeie môre, kan jy help?');
  assert.equal(af.language, 'af');
  assert.match(af.reply, /Beslis, daarvoor is ek hier!/);
  assert.match(af.reply, /Iets anders/);
  core.setLiveIo(false);
});

test('buttons match the question', async () => {
  const core = await import('../netlify/functions/_astrid_core.mts');
  core.setLiveIo(deskIo());
  const desk = await webTurn(core, 'Do you have desks tomorrow?');
  assert.ok(desk.actions.length > 0);
  assert.ok(desk.actions.every((a) => /hot-desk-stellenbosch/.test(a.url)), 'desk question: desk buttons only');
  const room = await webTurn(core, 'Is the boardroom free tomorrow?');
  assert.ok(room.actions.length > 0);
  assert.ok(room.actions.every((a) => /book-boardroom/.test(a.url)), 'boardroom question: boardroom buttons only');
  const office = await webTurn(core, 'Do you have private offices?');
  assert.ok(office.actions.every((a) => /private-offices-stellenbosch/.test(a.url)));
  core.setLiveIo(false);
});

test('desks on a Saturday: closed, and Monday is read live without reading Saturday', async () => {
  const fri = new Date('2027-01-22T08:00:00Z'); // Friday 10:00 SAST
  const asked = [];
  const io = { desk: () => ({ spacebringReady: () => true, now: () => fri, select: async () => [], getResource: async () => ({}),
    listBookings: async ({ from }) => { asked.push(from.slice(0, 10)); return []; } }) };
  const r = await Live.lookup('Do you have desks tomorrow?', fri, io);
  assert.match(r.text, /Saturday.*closed/);
  assert.match(r.text, /Next open day instead/);
  assert.match(r.text, /Hot desks on Monday/);
  assert.match(r.text, /Seats still free for the full day: \d+ of \d+/);
  assert.equal(r.live, true);
  assert.equal(r.date, '2027-01-25');
  assert.equal(r.actions[0].url, 'https://www.villagehub.co.za/hot-desk-stellenbosch?plan=day&date=2027-01-25#book');
  assert.ok(asked.length > 0 && asked.every((d) => d >= '2027-01-24'), 'only Monday is read from Spacebring (SAST midnight is 22:00 UTC the day before)');

  // A slow calendar on a weekend still says "closed" and links Monday.
  const slow = { desk: () => ({ spacebringReady: () => true, now: () => fri, select: async () => [], getResource: async () => ({}), listBookings: () => new Promise(() => {}) }) };
  const late = await Live.lookup('Do you have desks tomorrow?', fri, slow, { timeoutMs: 50 });
  assert.match(late.text, /closed/);
  assert.equal(late.date, '2027-01-25');
  assert.match(late.actions[0].url, /date=2027-01-25/);
});
