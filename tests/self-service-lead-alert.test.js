const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let alert;
before(async () => {
  alert = await import('../supabase/functions/vh-self-service-lead-alerts/_self_service_lead_alert.js');
});

const LEAD_ID = '728d787d-4b22-4a29-bdfa-40491504f7a4';

function sample(overrides) {
  return Object.assign({
    id: LEAD_ID,
    source: 'spacebring_self_service',
    product: 'hot_desk',
    source_detail: 'Spacebring subscription: Village Visitor (10 Days a Month)',
    external_ref: 'sb_subscription:9df17805-556f-457d-b6a0-72948ef608fc',
    won_value_zar: 1600,
    first_name: 'Alex',
    last_name: 'Example',
    email: 'alex@example.co.za',
    phone: '0820000000',
    company: '',
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
  }, overrides);
}

test('the self-service alert names the client and keeps contact details in the body', () => {
  const mail = alert.buildStaffLeadAlert(sample());
  assert.equal(mail.subject, 'New self-service lead: hot_desk — Alex Example');
  assert.doesNotMatch(mail.subject, /alex@example|0820000000/i);
  assert.match(mail.text, /^A new Village Hub lead was just recorded\.\n\nName: Alex Example\nEmail: alex@example\.co\.za\nPhone: 0820000000\nType: spacebring_self_service\nSource \/ campaign: none\nOffering: hot_desk\nValue: R1,600\nDetail: Spacebring subscription: Village Visitor \(10 Days a Month\)/);
  assert.equal(mail.text.includes('Company:'), false);
  assert.equal(mail.link, `https://www.villagehub.co.za/admin/leads#L${LEAD_ID}`);
  assert.match(mail.html, new RegExp(`href="https://www.villagehub.co.za/admin/leads#L${LEAD_ID}"`));
  assert.match(mail.html, /<li>Name: Alex Example<\/li>/);
  assert.match(mail.html, /mailto:alex@example\.co\.za/);
  const nameAt = mail.html.indexOf('Name:');
  const typeAt = mail.html.indexOf('Type:');
  assert.ok(nameAt >= 0 && nameAt < typeAt);
});

test('company is included only when the lead has one', () => {
  const mail = alert.buildStaffLeadAlert(sample({ company: 'Example & Co' }));
  assert.match(mail.text, /Name: Alex Example\nCompany: Example & Co\nEmail:/);
  assert.match(mail.html, /Company: Example &amp; Co/);
  assert.equal(mail.subject, 'New self-service lead: hot_desk — Alex Example');
});

test('a missing name becomes Unknown and a failed lookup does not invent contact lines', () => {
  const merged = alert.mergeContact({ id: LEAD_ID, source: 'spacebring_self_service', product: 'hot_desk' }, null);
  const mail = alert.buildStaffLeadAlert(merged);
  assert.equal(mail.subject, 'New self-service lead: hot_desk — Unknown');
  assert.match(mail.text, /Name: Unknown\nType: spacebring_self_service/);
  assert.equal(mail.text.includes('Email:'), false);
  assert.equal(mail.text.includes('Phone:'), false);
  assert.equal(mail.text.includes('Company:'), false);
});

test('a Spacebring payload fills only the blank contact fields', () => {
  const extra = alert.contactFromSpacebring({
    subscription: {
      customer: { type: 'company', title: 'North Wind' },
      userOwner: { name: 'Sam', surname: 'Ndlovu', email: 'sam@northwind.co.za', phoneNumber: '+27820000000' },
    },
  });
  const merged = alert.mergeContact({
    first_name: 'Sam',
    last_name: '',
    email: 'kept@example.co.za',
    phone: '',
    company: '',
  }, extra);
  assert.equal(merged.first_name, 'Sam');
  assert.equal(merged.last_name, 'Ndlovu');
  assert.equal(merged.email, 'kept@example.co.za');
  assert.equal(merged.phone, '+27820000000');
  assert.equal(merged.company, 'North Wind');
  assert.equal(alert.needsContactLookup({ first_name: 'Sam', email: 'kept@example.co.za' }), false);
  assert.equal(alert.needsContactLookup({ first_name: '', email: '', phone: '' }), true);
  assert.equal(alert.needsContactLookup({ first_name: 'Sam', email: '', phone: '' }), true);
});

test('a broken Spacebring payload falls back without throwing', () => {
  assert.deepEqual(alert.contactFromSpacebring(null), {
    email: '', first_name: '', last_name: '', phone: '', company: '',
  });
  const circular = {};
  circular.subscription = circular;
  const contact = alert.contactFromSpacebring(circular);
  assert.equal(contact.first_name, '');
  assert.equal(alert.spacebringLookupPath('sb_subscription:9df17805-556f-457d-b6a0-72948ef608fc'), '/subscriptions/v1/9df17805-556f-457d-b6a0-72948ef608fc');
  assert.equal(alert.spacebringLookupPath('sb_booking:a3a1e7f7-bdda-4ef3-8ae4-188d70b3068f'), '/resources/bookings/v1/a3a1e7f7-bdda-4ef3-8ae4-188d70b3068f');
  assert.equal(alert.spacebringLookupPath('not-an-id'), null);
});

test('website and Google Ads alerts share the same who-fields and subject shape', () => {
  const web = alert.buildStaffLeadAlert(sample({
    source: 'website',
    product: 'boardroom',
    company: 'Example Co',
    utm_source: 'google',
    utm_campaign: 'rooms',
    won_value_zar: null,
    source_detail: 'Website enquiry',
  }));
  assert.equal(web.subject, 'New website enquiry: boardroom — Alex Example');
  assert.match(web.text, /Company: Example Co/);
  assert.match(web.text, /Source \/ campaign: google \/ rooms/);
  assert.match(web.text, /Value: no value recorded/);

  const ads = alert.buildStaffLeadAlert(sample({ source: 'google_ads', product: 'virtual_office' }));
  assert.equal(ads.subject, 'New Google Ads lead: virtual_office — Alex Example');
  assert.match(ads.text, /Name: Alex Example/);
  assert.doesNotMatch(ads.subject, /@|082/);
});

test('the alert function reads contact fields and still sends when lookup fails', () => {
  const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/vh-self-service-lead-alerts/index.ts'), 'utf8');
  assert.match(source, /first_name, last_name, company, email, phone/);
  assert.match(source, /leadForAlert/);
  assert.match(source, /buildStaffLeadAlert/);
  assert.match(source, /catch \{\s*return null;\s*\}/);
  const page = fs.readFileSync(path.join(__dirname, '../admin/leads.html'), 'utf8');
  assert.match(page, /id="L\$\{l\.id\}"/);
  assert.match(page, /revealHashedLead/);
});

test('names are escaped and a lead without an id still links to the tracker', () => {
  const mail = alert.buildStaffLeadAlert(sample({
    id: 'not-a-uuid',
    first_name: '<script>',
    last_name: 'Doe',
    email: 'a"b@example.co.za',
  }));
  assert.match(mail.subject, /<script> Doe/);
  assert.match(mail.html, /Name: &lt;script&gt; Doe/);
  assert.doesNotMatch(mail.html, /<script>/);
  assert.equal(mail.link, 'https://www.villagehub.co.za/admin/leads');
  assert.match(mail.html, /mailto:a&quot;b@example\.co\.za/);
});
