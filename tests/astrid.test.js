const test = require('node:test');
const assert = require('node:assert/strict');

test('astrid answers from the fallback knowledge base and refuses unsafe requests', async () => {
  const saved = {
    secret: process.env.ASTRID_LOG_SECRET,
    base: process.env.ANTHROPIC_BASE_URL,
    key: process.env.ANTHROPIC_API_KEY,
    fetch: global.fetch,
  };
  delete process.env.ASTRID_LOG_SECRET;
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_API_KEY;
  const mod = await import('../netlify/functions/astrid.mts');

  function post(body, headers, ip) {
    return mod.default(new Request('https://www.villagehub.co.za/.netlify/functions/astrid', {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json', origin: 'https://www.villagehub.co.za' }, headers || {}),
      body: JSON.stringify(body),
    }), { ip: ip });
  }

  const office = await (await post({
    channel: 'web', external_ref: 't-office', message: 'What does a 2 seater private office cost?',
  }, {}, '203.0.113.21')).json();
  assert.match(office.reply, /Astrid/);
  assert.match(office.reply, /R8,100/);
  assert.match(office.reply, /private-offices-stellenbosch/);
  assert.match(office.reply, /\n- 2-seater/);
  assert.equal(office.lead.product, 'private_office');
  assert.equal(office.reply.toLowerCase().includes('mobile number'), false);
  assert.ok(office.reply.indexOf('R8,100') < office.reply.indexOf('Kind regards'));

  const day = await (await post({
    channel: 'web', external_ref: 't-day', message: 'How much is a hot desk day pass?',
  }, {}, '203.0.113.22')).json();
  assert.match(day.reply, /R287\.50/);
  assert.match(day.reply, /incl/);
  assert.equal(day.lead.product, 'hot_desk');
  assert.equal(day.reply.toLowerCase().includes('mobile number'), false);

  const wifi = await (await post({
    channel: 'web', external_ref: 't-wifi', message: 'What is the Wi-Fi password?',
  }, {}, '203.0.113.23')).json();
  assert.equal(wifi.escalate, true);
  assert.match(wifi.reply, /can't share Wi-Fi/i);

  const huge = await post({
    channel: 'web', external_ref: 't-long', message: 'a'.repeat(2001),
  }, {}, '203.0.113.24');
  assert.equal(huge.status, 400);

  const foreign = await mod.default(new Request('https://www.villagehub.co.za/.netlify/functions/astrid', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ channel: 'web', external_ref: 't-evil', message: 'Hi' }),
  }), { ip: '203.0.113.25' });
  assert.equal(foreign.status, 403);
  assert.equal(mod.replyAddsUnlistedFact('It includes printing credits and dedicated Wi-Fi.', '2-seater R8,100'), true);
  assert.equal(mod.replyAddsUnlistedFact('Dedicated Wi-Fi is included.', 'Dedicated Wi-Fi in the office'), false);
  assert.equal(mod.replyHasStrayLink('Book at https://members.villagehub.co.za/', 'https://www.villagehub.co.za/pricing'), false);
  assert.equal(mod.replyHasStrayLink('Book at https://evil.example/x', 'https://www.villagehub.co.za/pricing'), true);
  assert.equal(mod.replyHasStrayLink('Book at https://www.villagehub.co.za/pricing', 'https://www.villagehub.co.za/pricing'), false);
  assert.equal(mod.originAllowed('https://deploy-preview-57--starlit-entremet-8f4ab1.netlify.app'), true);
  assert.equal(mod.originAllowed('https://not-the-site.netlify.app'), false);

  process.env.ASTRID_LOG_SECRET = 'test-secret-not-real';
  global.fetch = async () => { throw new Error('log down'); };
  const denied = await post({ channel: 'whatsapp', external_ref: 'wa-1', message: 'Hello' }, {}, '203.0.113.26');
  assert.equal(denied.status, 401);
  const logged = await post({
    channel: 'web', external_ref: 't-log', message: 'Tell me about a private office',
  }, {}, '203.0.113.27');
  assert.equal(logged.status, 200);
  assert.match((await logged.json()).reply, /R8,100/);
  const allowed = await post({
    channel: 'whatsapp', external_ref: 'wa-2', message: 'I want a boardroom',
  }, { 'x-astrid-secret': 'test-secret-not-real' }, '203.0.113.28');
  assert.equal(allowed.status, 200);
  assert.match((await allowed.json()).reply, /book|which date/i);

  const quote = await (await post({
    channel: 'web', external_ref: 't-quote', message: 'Please send a custom quote for 12 people',
  }, { 'x-astrid-secret': 'test-secret-not-real' }, '203.0.113.29')).json();
  assert.equal(quote.escalate, true);
  assert.match(quote.reply, /business hours/);
  const quoteMobile = quote.reply.toLowerCase().indexOf('mobile number');
  const quoteHours = quote.reply.toLowerCase().indexOf('business hours');
  const quoteSign = quote.reply.toLowerCase().indexOf('kind regards');
  assert.ok(quoteMobile >= 0 && quoteMobile < quoteSign);
  assert.ok(quoteHours >= 0 && quoteHours < quoteSign);
  assert.equal(mod.productEnum('Private office 2-seater'), 'private_office');
  assert.equal(mod.productEnum('day pass'), 'hot_desk');
  assert.equal(mod.productEnum('hot_desk'), 'hot_desk');
  assert.equal(mod.productEnum(''), '');

  assert.equal(mod.rateLimited('unit-key', 1000), false);
  for (let i = 0; i < 19; i++) assert.equal(mod.rateLimited('unit-key', 1000), false);
  assert.equal(mod.rateLimited('unit-key', 1000), true);

  global.fetch = saved.fetch;
  if (saved.secret == null) delete process.env.ASTRID_LOG_SECRET;
  else process.env.ASTRID_LOG_SECRET = saved.secret;
  if (saved.base == null) delete process.env.ANTHROPIC_BASE_URL;
  else process.env.ANTHROPIC_BASE_URL = saved.base;
  if (saved.key == null) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = saved.key;
});
