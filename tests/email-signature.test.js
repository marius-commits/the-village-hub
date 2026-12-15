const test = require('node:test');
const assert = require('node:assert/strict');

const T = require('../netlify/functions/_emails');
const Board = require('../netlify/functions/_boardroom_emails');
const Day = require('../netlify/functions/_deskday_emails');
const DayRules = require('../netlify/functions/_deskday');

const BANNER = 'https://lcrjcdlydlfrohtppmky.supabase.co/storage/v1/object/public/email-assets/village-hub-signature-banner.gif';
const ALT = 'The Village Hub - Coworking, Boardrooms, Stays, Stellenbosch';

function count(html, re) {
  return (html.match(re) || []).length;
}

function letter(html) {
  return html.split('data-vh-signature')[0];
}

function assertSignature(html, label) {
  assert.ok(html.includes('data-vh-signature'), label);
  assert.ok(html.includes(`src="${BANNER}"`), label);
  assert.ok(html.includes(`alt="${ALT}"`), label);
  assert.ok(html.includes(`href="https://www.villagehub.co.za"`), label);
  assert.equal(count(html, /href="https:\/\/www\.villagehub\.co\.za\/hot-desk-stellenbosch"/g), 1, label);
  assert.equal(count(html, /href="https:\/\/www\.villagehub\.co\.za\/boardroom-hire-stellenbosch"/g), 1, label);
  assert.equal(count(html, /href="https:\/\/www\.villagehub\.co\.za\/accommodation"/g), 1, label);
  assert.equal(count(html, /href="https:\/\/wa\.me\/27632603513"/g), 1, label);
  assert.match(html, /THE VILLAGE HUB TEAM/, label);
  assert.match(html, /Georgia,'Times New Roman',serif/, label);
  assert.match(html, /#6B4423/, label);
  assert.match(html, /#C9A24B/, label);
  assert.match(html, /COWORKING&nbsp;&nbsp;\|&nbsp;&nbsp;BOARDROOMS&nbsp;&nbsp;\|&nbsp;&nbsp;STAYS/, label);
  assert.match(html, /NOOITGEDACHT VILLAGE&nbsp;&nbsp;\|&nbsp;&nbsp;STELLENBOSCH/, label);
  assert.match(html, /hello@villagehub\.co\.za/, label);
  assert.match(html, /\+27 63 260 3513/, label);
  assert.match(html, /WhatsApp &amp; calls/, label);
  assert.match(html, /1st Floor, The Foundry, Sauvignon Street, Nooitgedacht Village, Stellenbosch 7600/, label);
  assert.equal(count(html, /Kind regards/gi), 1, label);
  assert.doesNotMatch(html.split('data-vh-signature')[1], /—|&mdash;|write a review|leave a review|g\.page/i, label);
  assert.doesNotMatch(letter(html), /Kind regards/i, label);
}

const app = {
  reference: 'VO-2026-0001', type: 'virtual_office', plan: 'Village Address',
  first_name: 'Amina', last_name: 'Dlamini', email: 'amina@example.co.za', phone: '0820000000',
  company_name: 'Example Trading (Pty) Ltd', preferred_start_date: null,
};

test('an application email keeps its greeting and paragraphs, and signs off once', () => {
  const mail = T.applicantReceived(app);
  assert.match(letter(mail.html), /<p style="margin:0 0 14px;">Hi Amina,/);
  assert.ok(count(letter(mail.html), /<p style="margin:0 0 14px;">/g) >= 3);
  assertSignature(mail.html, 'application received');
});

test('a boardroom confirmation and a desk welcome use the same signature', () => {
  const room = Board.confirmed({
    reference: 'BR-2026-0042', first_name: 'Thandi', last_name: 'Mokoena',
    email: 'thandi@example.co.za', phone: '082 123 4567', room_title: 'Village Chamber',
    guests: 8, starts_at: '2026-12-03T07:00:00.000Z', ends_at: '2026-12-03T09:00:00.000Z',
    catering: 'none', billing: 'personal', needs: [],
  }, { exVat: 700, inclVat: 805, hours: 2, rate: 350 });
  assert.match(letter(room.html), /Hi Thandi,/);
  assert.match(letter(room.html), /Your booking is confirmed/);
  assertSignature(room.html, 'boardroom confirmed');

  const desk = T.activated({
    type: 'desk', plan: 'Village Visitor', first_name: 'Amina', last_name: 'Dlamini',
    reference: 'DK-2026-0004', email: 'amina@example.co.za', phone: '0820000000',
    created_at: '2026-11-27T08:00:00Z',
  });
  assert.match(letter(desk.html), /Hi Amina,/);
  assert.match(letter(desk.html), /Welcome to the Village\./);
  assertSignature(desk.html, 'desk welcome');
});

test('a hot-desk hold keeps short paragraphs and does not repeat the old team line', () => {
  const mail = Day.held({
    reference: 'HD-2026-0007', first_name: 'Lerato', last_name: 'Ndlovu',
    email: 'lerato@example.co.za', phone: '082 000 0000', product: 'hour',
    starts_at: '2026-12-03T07:00:00.000Z', ends_at: '2026-12-03T09:00:00.000Z',
    hold_expires_at: '2026-12-02T07:00:00.000Z', billing: 'personal',
  }, DayRules.price('hour', 120), {});
  assert.match(letter(mail.html), /Hi Lerato,/);
  assert.match(letter(mail.html), /Your desk is held/);
  assert.doesNotMatch(letter(mail.html), /The Village Hub team/);
  assertSignature(mail.html, 'desk hold');
});

test('a letter that already says Kind regards does not get a second one', () => {
  const mail = T.infoRequested(app, 'Please send a clearer copy of the director ID. Kind regards');
  assert.equal(count(mail.html, /Kind regards/gi), 1);
  assert.match(letter(mail.html), /Kind regards/);
  assert.doesNotMatch(mail.html.split('data-vh-signature')[1], /Kind regards/i);
  assert.ok(mail.html.includes(BANNER));
});

test('internal mail uses the same footer, with no review link added', () => {
  const mail = T.staffAlert({
    ...app, type: 'student', plan: 'Student 5-Day', institution: 'Stellenbosch University',
    student_number: '123', is_nooitgedacht_resident: false,
  }, [], 'https://www.villagehub.co.za/admin');
  assertSignature(mail.html, 'staff alert');
  assert.match(mail.html, /Review this application/);
  assert.doesNotMatch(mail.html, /google\.com\/maps|g\.page|write a review/i);
});
