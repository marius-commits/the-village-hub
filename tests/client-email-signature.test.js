const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const T = require('../netlify/functions/_emails');
const DeskMail = require('../netlify/functions/_deskday_emails');
const BoardMail = require('../netlify/functions/_boardroom_emails');
const D = require('../netlify/functions/_desk');
const DeskDay = require('../netlify/functions/_deskday');
const Board = require('../netlify/functions/_boardroom');
const { VH_SIGNATURE_HTML } = require('../netlify/functions/_signature');

const root = path.join(__dirname, '..');
const NOW = new Date('2026-11-25T08:00:00Z');

function signatureFrom(file) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  const m = src.match(/VH_SIGNATURE_HTML = (`[\s\S]*?`);/);
  assert.ok(m, file);
  return m[1].slice(1, -1);
}

function voApp(over) {
  return {
    id: 'app-1', reference: 'VO-2026-0099', type: 'virtual_office', plan: 'Village Address', status: 'approved',
    first_name: 'Test', last_name: 'Director', email: 'director@example.co.za', phone: '0600000000',
    company_name: 'Example Trading (Pty) Ltd', company_trading_name: 'Example Trading',
    cipc_registration_number: '2020/000000/07', vat_number: null, wants_registered_address: false,
    preferred_start_date: null, created_at: '2026-11-22T10:00:00Z', ...over,
  };
}

function deskApp(over) {
  return {
    id: 'app-2', reference: 'DK-2026-0041', type: 'desk', plan: 'Village Wanderer', status: 'approved',
    first_name: 'Thandi', last_name: 'Mokoena', email: 'thandi@example.co.za', phone: '082 123 4567',
    company_name: null, preferred_start_date: null, created_at: '2026-11-25T08:00:00Z', ...over,
  };
}

function deskBooking(over) {
  return {
    reference: 'HD-2026-0101', product: 'day', first_name: 'Thandi', last_name: 'Mokoena',
    email: 'thandi@example.co.za', phone: '082 123 4567', billing: 'personal',
    starts_at: '2026-12-10T06:30:00Z', ends_at: '2026-12-10T15:00:00Z',
    hold_expires_at: '2026-11-28T08:00:00Z', gate_codes: 0, ...over,
  };
}

function roomBooking(over) {
  return {
    reference: 'BR-2026-0101', room_title: 'Village Chamber', first_name: 'Thandi', last_name: 'Mokoena',
    email: 'thandi@example.co.za', phone: '082 123 4567', billing: 'personal', guests: 4,
    starts_at: '2026-12-10T07:00:00Z', ends_at: '2026-12-10T09:00:00Z',
    hold_expires_at: '2026-11-28T08:00:00Z', needs: [], catering: 'none', meeting_type: 'strategy',
    quote_reasons: [], route: 'book', gate_codes: 0, ...over,
  };
}

function clientMails() {
  const vo = voApp();
  const student = voApp({ type: 'student', plan: 'Student', reference: 'ST-2026-0001', company_name: null });
  const desk = deskApp();
  const offer = D.offer(desk.plan, NOW);
  const db = deskBooking();
  const dpr = DeskDay.price('day', 1);
  const rb = roomBooking();
  const rpr = Board.price('chamber', 120);
  return [
    ['applicantReceived VO', T.applicantReceived(vo)],
    ['applicantReceived student', T.applicantReceived(student)],
    ['infoRequested', T.infoRequested(vo, 'Please send a clearer ID copy.')],
    ['approved VO', T.approved(vo, null, { automated: true, startDate: '2026-12-01' })],
    ['approved student', T.approved(student, 'See you soon.', {})],
    ['declined', T.declined(vo, 'The documents did not match.')],
    ['activated student', T.activated(student)],
    ['activated VO', T.activated(vo, { registeredAddress: false })],
    ['deskReceived', T.deskReceived(desk, offer)],
    ['deskWelcome', T.activated(desk)],
    ['deskReminder', T.deskReminder(desk, offer)],
    ['desk held', DeskMail.held(db, dpr, { invoiceTitle: 'INV-1' })],
    ['desk received', DeskMail.received(db, dpr)],
    ['desk confirmed', DeskMail.confirmed(db, dpr)],
    ['desk reminder', DeskMail.reminder(db, dpr, {})],
    ['desk released', DeskMail.released(db, dpr, 'https://www.villagehub.co.za/hot-desk-stellenbosch')],
    ['boardroom held', BoardMail.held(rb, rpr, { invoiceTitle: 'INV-2' })],
    ['boardroom received', BoardMail.received(rb, rpr)],
    ['boardroom quote', BoardMail.quote(roomBooking({ route: 'quote', quote_reasons: ['saturday'] }))],
    ['boardroom confirmed', BoardMail.confirmed(rb, rpr)],
    ['boardroom reminder', BoardMail.reminder(rb, rpr, {})],
    ['boardroom released', BoardMail.released(rb, rpr, 'https://www.villagehub.co.za/book-boardroom')],
    ['boardroom enquiryReply', BoardMail.enquiryReply({ first_name: 'Jan' }, 'https://www.villagehub.co.za/book-boardroom')],
  ];
}

function staffMails() {
  const vo = voApp();
  const desk = deskApp();
  const offer = D.offer(desk.plan, NOW);
  const db = deskBooking();
  const dpr = DeskDay.price('day', 1);
  const rb = roomBooking();
  const rpr = Board.price('chamber', 120);
  return [
    ['staffAlert', T.staffAlert(vo, [], 'https://www.villagehub.co.za/admin')],
    ['leadAlert', T.leadAlert({ kind: 'boardroom', first_name: 'Jan', last_name: 'Botha', email: 'jan@example.co.za', site_url: 'https://www.villagehub.co.za' })],
    ['accessRequested', T.accessRequested('new@example.co.za')],
    ['accessApproved', T.accessApproved()],
    ['leadsDigest', T.leadsDigest({ openCount: 1, noResponseCount: 0, actions: [], link: 'https://www.villagehub.co.za/admin/leads' })],
    ['mailDesk', T.mailDesk(vo, { registeredAddress: false })],
    ['onboardingAttention', T.onboardingAttention(vo, 'invoice', 'Spacebring 500', 'https://www.villagehub.co.za/admin')],
    ['deskStaffAlert', T.deskStaffAlert(desk, offer, 'https://www.villagehub.co.za/admin')],
    ['deskPaid', T.deskPaid(desk, offer, 'https://www.villagehub.co.za/admin')],
    ['deskStalled', T.deskStalled(desk, offer, 'https://www.villagehub.co.za/admin', 48)],
    ['desk staffNew', DeskMail.staffNew(db, dpr, {})],
    ['desk staffPaid', DeskMail.staffPaid(db, dpr)],
    ['desk staffLapsed', DeskMail.staffLapsed(db, dpr, { released: true })],
    ['desk attention', DeskMail.attention(db, 'booking', 'x')],
    ['boardroom staffNew', BoardMail.staffNew(rb, rpr, { state: 'held' })],
    ['boardroom staffPaid', BoardMail.staffPaid(rb, rpr)],
    ['boardroom staffLapsed', BoardMail.staffLapsed(rb, rpr, { released: true })],
    ['boardroom attention', BoardMail.attention(rb, 'booking', 'x')],
    ['villageTable', BoardMail.villageTable(rb)],
  ];
}

test('website signature HTML matches the booking-confirmed signature', () => {
  const booking = signatureFrom('supabase/functions/wifi-booking-voucher-next/_signature.js');
  const gate = signatureFrom('supabase/functions/gate-code/_signature.js');
  assert.equal(VH_SIGNATURE_HTML, booking);
  assert.equal(VH_SIGNATURE_HTML, gate);
  assert.match(VH_SIGNATURE_HTML, /The Village Hub team/);
  assert.match(VH_SIGNATURE_HTML, /village-hub-signature-banner\.gif/);
});

test('every website client email carries the branded signature and drops the plain footer', () => {
  for (const [name, mail] of clientMails()) {
    assert.ok(mail.html.includes(VH_SIGNATURE_HTML), name);
    assert.match(mail.html, /village-hub-signature-banner\.gif/, name);
    assert.match(mail.html, /Coworking &nbsp;\|&nbsp; Boardrooms &nbsp;\|&nbsp; Stays/, name);
    assert.doesNotMatch(mail.html, /The Village Hub &middot; 1st Floor, The Foundry/, name);
    assert.doesNotMatch(mail.html, /Kind regards,/, name);
    assert.equal((mail.html.match(/village-hub-signature-banner\.gif/g) || []).length, 1, name);
  }
});

test('internal staff alerts, digests and the Village Table note stay on the old shell', () => {
  for (const [name, mail] of staffMails()) {
    assert.doesNotMatch(mail.html, /village-hub-signature-banner\.gif/, name);
    assert.match(mail.html, /The Village Hub &middot; 1st Floor, The Foundry/, name);
  }
  assert.match(BoardMail.villageTable(roomBooking()).html, /Kind regards,<br>The Village Hub team<br>WhatsApp 063 260 3513/);
});

test('client emails keep their closing wording above the branded signature', () => {
  assert.match(T.approved(voApp(), null, {}).html, /Welcome to the Village\./);
  assert.match(T.activated(voApp(), { registeredAddress: false }).html, /Welcome to the Village\./);
  assert.match(T.activated(deskApp()).html, /Welcome to the Village\./);
  assert.match(T.activated(voApp({ type: 'student', plan: 'Student' })).html, /See you at the Hub\./);
});
