const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const L = require('../netlify/functions/_lib');
const { leadRow } = require('../netlify/functions/submit-lead');
const { applicationLeadRow } = require('../netlify/functions/complete-application');
const { deskLeadRow } = require('../netlify/functions/submit-desk');
const Boardroom = require('../netlify/functions/submit-boardroom');
const DeskDay = require('../netlify/functions/submit-desk-day');

const root = path.join(__dirname, '..');
const NOW = new Date('2026-11-27T08:00:00Z');

function fields() {
  return {
    firstName: 'Jane', lastName: 'Doe', email: 'jane@example.co.za', phone: '0821234567',
    company: '', planInterest: 'Boardroom', preferredDate: '', description: 'Hello',
    leadSource: 'Website - Boardroom',
  };
}

test('gbraid and wbraid are paid clicks, the same as gclid', () => {
  assert.equal(L.adsClick({ gclid: 'g1' }).source, 'google_ads');
  assert.equal(L.adsClick({ gbraid: 'gb1' }).source, 'google_ads');
  assert.equal(L.adsClick({ wbraid: 'wb1' }).source, 'google_ads');
  assert.equal(L.adsClick({ utm_medium: 'cpc' }).source, 'google_ads');
  assert.equal(L.adsClick({}).source, 'website');
  assert.equal(L.adsClick({ gbraid: '   ' }).gbraid, null);
  assert.equal(L.adsClick({ gbraid: '   ' }).paid, false);
  const both = L.adsClick({ gclid: 'g1', gbraid: 'gb1', wbraid: 'wb1' });
  assert.deepEqual(
    { gclid: both.gclid, gbraid: both.gbraid, wbraid: both.wbraid },
    { gclid: 'g1', gbraid: 'gb1', wbraid: 'wb1' },
  );
});


test('attachAdsToSelfServiceLead patches the existing lead and never inserts', async () => {
  const inserted = [];
  const lead = { id: 'L1', external_ref: 'desk_day:HD-1', source: 'spacebring_self_service' };
  const id = await L.attachAdsToSelfServiceLead({
    insertLead: async (row) => inserted.push(row),
    findLead: async (ref) => ref === 'desk_day:HD-1' ? lead : null,
    updateLead: async (id, patch) => Object.assign(lead, patch),
  }, 'desk_day:HD-1', { gclid: 'abc', utm_source: 'google' });
  assert.equal(id, 'L1');
  assert.equal(inserted.length, 0);
  assert.equal(lead.gclid, 'abc');
  assert.equal(lead.source, 'google_ads');
  assert.equal(lead.utm_source, 'google');
  const none = await L.attachAdsToSelfServiceLead({
    findLead: async () => lead,
    updateLead: async () => { throw new Error('should not update'); },
  }, 'desk_day:HD-1', {});
  assert.equal(none, null);
  const missing = await L.attachAdsToSelfServiceLead({
    findLead: async () => null,
    updateLead: async () => { throw new Error('should not update'); },
  }, 'desk_day:HD-1', { gclid: 'abc' });
  assert.equal(missing, null);
});

test('an enquiry stores gbraid or wbraid and marks the lead as Google Ads', () => {
  const event = { headers: { referer: 'https://www.villagehub.co.za/book-boardroom' } };
  const gbraid = leadRow(new URLSearchParams('gbraid=app-click'), event, fields());
  assert.equal(gbraid.source, 'google_ads');
  assert.equal(gbraid.gbraid, 'app-click');
  assert.equal(gbraid.gclid, null);
  assert.equal(gbraid.wbraid, null);

  const wbraid = leadRow(new URLSearchParams('wbraid=ios-web'), event, fields());
  assert.equal(wbraid.source, 'google_ads');
  assert.equal(wbraid.wbraid, 'ios-web');
  assert.equal(wbraid.gclid, null);

  const plain = leadRow(new URLSearchParams('utm_source=newsletter'), event, fields());
  assert.equal(plain.source, 'website');
  assert.equal(plain.gbraid, null);
  assert.equal(plain.wbraid, null);
});

test('desk, boardroom and application lead copies keep the click id', async () => {
  const desk = deskLeadRow({
    reference: 'DK-2026-0008', plan: 'Village Local', email: 'a@b.co',
    first_name: 'A', last_name: 'B', source_page: '/hot-desk-stellenbosch',
    utm: { gbraid: 'gb-desk', utm_source: 'google' },
  }, null);
  assert.equal(desk.source, 'google_ads');
  assert.equal(desk.gbraid, 'gb-desk');
  assert.equal(desk.gclid, null);
  assert.equal(desk.product, 'hot_desk');

  const app = applicationLeadRow({
    type: 'virtual_office', reference: 'VO-2026-0009', plan: 'Village Virtual',
    first_name: 'A', last_name: 'B', email: 'a@b.co',
    utm: { wbraid: 'wb-app' },
  });
  assert.equal(app.source, 'google_ads');
  assert.equal(app.wbraid, 'wb-app');
  assert.equal(app.gclid, null);

  const leads = [];
  const roomLead = { id: 'lead-br', external_ref: 'boardroom:BR-2026-0099', source: 'spacebring_self_service' };
  const io = {
    leads,
    now: () => NOW, wait: async () => {},
    mode: () => 'off', spacebringReady: () => false,
    select: async () => [],
    insert: async (row) => ({ id: 'b1', reference: 'BR-2026-0099', created_at: NOW.toISOString(), spacebring: {}, steps: {}, ...row }),
    update: async () => {}, log: async () => {},
    busy: async () => ({ rooms: { boardroom: [], chamber: [] }, live: true }),
    provision: async () => ({ state: 'received' }),
    send: async () => ({ id: 'm' }),
    insertLead: async (row) => { leads.push(row); },
    findLead: async (ref) => ref === roomLead.external_ref ? roomLead : null,
    updateLead: async (id, patch) => { if (id === roomLead.id) Object.assign(roomLead, patch); },
    staffEmails: ['hello@villagehub.co.za'],
    notifyEmail: 'hello@villagehub.co.za',
    villageTableEmails: [],
  };
  const booked = await Boardroom.run({
    date: '2026-12-03', start: '09:00', duration_minutes: 120, guests: 8, room: 'either',
    meeting_type: 'strategy', needs: ['screen'], catering: 'none', billing: 'personal',
    first_name: 'Thandi', last_name: 'Mokoena', email: 'thandi@example.co.za', phone: '082 123 4567',
    terms_accepted: true, popia_consent: true,
    utm: { wbraid: 'wb-room', utm_campaign: 'boardroom' },
  }, io);
  assert.equal(booked.status, 200);
  assert.equal(leads.length, 0);
  assert.equal(roomLead.source, 'google_ads');
  assert.equal(roomLead.wbraid, 'wb-room');
  assert.equal(roomLead.gclid, undefined);
  assert.equal(roomLead.utm_campaign, 'boardroom');

  const dayLeads = [];
  const deskLead = { id: 'lead-hd', external_ref: 'desk_day:HD-2026-0077', source: 'spacebring_self_service' };
  const day = await DeskDay.run({
    product: 'hour', date: '2026-11-30', start: '09:00', duration_minutes: 120,
    first_name: 'Thandi', last_name: 'Mokoena', email: 'thandi@example.co.za', phone: '082 123 4567',
    terms_accepted: true, popia_consent: true,
    utm: { gbraid: 'gb-hour' },
  }, {
    now: () => NOW, wait: async () => {},
    mode: () => 'off', spacebringReady: () => false,
    select: async () => [],
    insert: async (row) => ({ id: 'd1', reference: 'HD-2026-0077', created_at: NOW.toISOString(), spacebring: {}, steps: {}, ...row }),
    update: async () => {}, log: async () => {},
    busy: async () => ({ products: { hour: [], half: [], day: [] }, floor: [], live: true }),
    provision: async () => ({ state: 'received' }),
    send: async () => ({ id: 'm' }),
    insertLead: async (row) => { dayLeads.push(row); },
    findLead: async (ref) => ref === deskLead.external_ref ? deskLead : null,
    updateLead: async (id, patch) => { if (id === deskLead.id) Object.assign(deskLead, patch); },
    staffEmails: ['hello@villagehub.co.za'],
    notifyEmail: 'hello@villagehub.co.za',
  });
  assert.equal(day.status, 200);
  assert.equal(dayLeads.length, 0);
  assert.equal(deskLead.source, 'google_ads');
  assert.equal(deskLead.gbraid, 'gb-hour');
  assert.equal(deskLead.wbraid, undefined);
});

function attributionSource() {
  const js = fs.readFileSync(path.join(root, 'assets', 'vh.js'), 'utf8');
  const start = js.indexOf('/* Lead attribution:');
  const end = js.indexOf("(function () {\n  'use strict';");
  const open = js.lastIndexOf('(function () {', start);
  assert.ok(open >= 0 && end > open, 'attribution block missing');
  return js.slice(open, end);
}

function boot(search, pathname, mem) {
  const storage = mem || {};
  const sandbox = {
    URLSearchParams, console, Date, JSON, Object, String, Number, Array,
    isFinite, decodeURIComponent, Promise,
  };
  sandbox.window = sandbox;
  sandbox.location = { search, pathname };
  sandbox.localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },
    setItem(k, v) { storage[k] = String(v); },
  };
  sandbox.document = {
    readyState: 'complete',
    querySelectorAll() { return []; },
    addEventListener() {},
    createElement() { return {}; },
  };
  const calls = [];
  sandbox._calls = calls;
  sandbox.fetch = function (url, opts) {
    calls.push({ url: String(url), body: opts && opts.body });
    return Promise.resolve({ ok: true });
  };
  const events = [];
  sandbox.gtag = function () { events.push(Array.prototype.slice.call(arguments)); };
  sandbox.gtag.events = events;
  vm.createContext(sandbox);
  vm.runInContext(attributionSource(), sandbox, { filename: 'vh.js' });
  sandbox.storage = storage;
  return sandbox;
}

function pageUtm(file) {
  const html = fs.readFileSync(path.join(root, file), 'utf8');
  const m = html.match(/function utm\(\)\{[\s\S]*?\n  \}/);
  assert.ok(m, `${file} has no utm()`);
  return new Function('window', 'location', `${m[0]}\nreturn utm();`);
}

test('a click id survives the move from the desk page to the boardroom payload', () => {
  const landed = boot('?gclid=TEST&gbraid=GB1&utm_source=google', '/hot-desk-stellenbosch');
  const stored = JSON.parse(landed.storage.vh_attr);
  assert.equal(stored.gclid, 'TEST');
  assert.equal(stored.gbraid, 'GB1');
  assert.equal(stored.landing_page, '/hot-desk-stellenbosch');

  const later = boot('', '/book-boardroom', landed.storage);
  assert.equal(later.VHAttribution().gclid, 'TEST');
  assert.equal(later.VHAttribution().gbraid, 'GB1');

  for (const file of ['book-boardroom.html', 'hot-desk-stellenbosch.html']) {
    const utm = pageUtm(file);
    later.location.search = '';
    const carried = utm(later, later.location);
    assert.equal(carried.gclid, 'TEST', file);
    assert.equal(carried.gbraid, 'GB1', file);
    assert.equal(carried.utm_source, 'google', file);
    assert.equal(carried.landing_page, undefined, file);

    later.location.search = '?gclid=CURRENT&fbclid=FB';
    const fresh = utm(later, later.location);
    assert.equal(fresh.gclid, 'CURRENT', file);
    assert.equal(fresh.gbraid, 'GB1', file);
    assert.equal(fresh.fbclid, 'FB', file);
    assert.equal(fresh.utm_source, 'google', file);
  }
});

test('the booking page still merges stored clicks when the shared helper has not loaded', () => {
  const utm = pageUtm('book-boardroom.html');
  const window = {
    VHAttribution() {
      return { gclid: 'STORED', wbraid: 'WB', utm_medium: 'cpc', landing_page: '/hot-desk-stellenbosch' };
    },
  };
  const out = utm(window, { search: '?utm_campaign=spring' });
  assert.equal(out.gclid, 'STORED');
  assert.equal(out.wbraid, 'WB');
  assert.equal(out.utm_medium, 'cpc');
  assert.equal(out.utm_campaign, 'spring');
  assert.equal(out.landing_page, undefined);
});

test('a booking conversion sends the reference as transaction_id, and omits it when there is none', () => {
  const page = boot('', '/book-boardroom');
  page.VHBookingConversion(2500, 'BR-2026-0042');
  page.VHBookingConversion(0);
  page.VHBookingConversion('nope', '');
  const conversions = page.gtag.events
    .filter(e => e[0] === 'event' && e[1] === 'conversion')
    .map(e => JSON.parse(JSON.stringify(e[2])));
  assert.equal(conversions.length, 3);
  assert.deepEqual(conversions[0], {
    send_to: 'AW-18265049370/bJFsCKy-2cIdEJqSuoVE',
    value: 2500,
    currency: 'ZAR',
    transaction_id: 'BR-2026-0042',
  });
  assert.equal(Object.prototype.hasOwnProperty.call(conversions[1], 'transaction_id'), false);
  assert.equal(conversions[1].value, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(conversions[2], 'transaction_id'), false);
  assert.equal(conversions[2].value, 1);

  const board = fs.readFileSync(path.join(root, 'book-boardroom.html'), 'utf8');
  const desk = fs.readFileSync(path.join(root, 'hot-desk-stellenbosch.html'), 'utf8');
  assert.match(board, /VHBookingConversion\(v, data\.reference\)/);
  assert.match(desk, /VHBookingConversion\(value, data\.reference\)/);
});

test('submit-lead keeps a stored gbraid when the form body does not already have one', async () => {
  const page = boot('?gbraid=GBSTORE&gclid=GSTORE', '/pricing');
  await page.fetch('/.netlify/functions/submit-lead', {
    method: 'POST',
    body: 'first_name=A&gclid=ONPAGE',
  });
  const body = new URLSearchParams(page._calls[0].body);
  assert.equal(body.get('gclid'), 'ONPAGE');
  assert.equal(body.get('gbraid'), 'GBSTORE');
});

test('every page loads the new vh.js, and no page still asks for v=7', () => {
  const html = fs.readdirSync(root).filter(name => name.endsWith('.html'));
  const loaders = html.filter(name => fs.readFileSync(path.join(root, name), 'utf8').includes('/assets/vh.js'));
  assert.ok(loaders.length >= 37);
  for (const name of loaders) {
    const text = fs.readFileSync(path.join(root, name), 'utf8');
    assert.match(text, /\/assets\/vh\.js\?v=9/, name);
    assert.equal(text.includes('/assets/vh.js?v=7'), false, name);
  }
  assert.equal(fs.readFileSync(path.join(root, 'assets', 'vh.js'), 'utf8').includes("var KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'gbraid', 'wbraid']"), true);
});
