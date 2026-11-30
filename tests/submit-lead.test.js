const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { run, leadRow, productFor } = require('../netlify/functions/submit-lead');
const { applicationLeadRow, saveApplicationLead } = require('../netlify/functions/complete-application');
const T = require('../netlify/functions/_emails');
const L = require('../netlify/functions/_lib');

function post(body, headers) {
  return { httpMethod: 'POST', body, headers: headers || {} };
}

function io(opts) {
  const o = opts || {};
  const leads = [];
  const calls = [];
  return {
    leads, calls,
    api: {
      async insertLead(row) {
        calls.push('insert');
        if (o.insertThrows) throw new Error('db down');
        if (o.insertFails) return false;
        leads.push(row);
        return true;
      },
      async notify() { calls.push('notify'); },
      async autoReply() { calls.push('reply'); },
    },
  };
}

test('a filled honeypot is success with nothing saved and nothing sent', async () => {
  const f = io();
  const res = await run(post('first_name=Bot&last_name=Net&email=bot@spam.test&phone=0821234567&aG9uZXlwb3Q=http://spam.test'), f.api);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).success, true);
  assert.deepEqual(f.calls, []);
  const other = io();
  const res2 = await run(post('first_name=Bot&email=bot@spam.test&phone=0821234567&bot_field=filled'), other.api);
  assert.equal(res2.statusCode, 200);
  assert.deepEqual(other.calls, []);
});

test('a nameless or unreachable enquiry is refused before it is saved', async () => {
  const f = io();
  const res = await run(post('email=a@b.co.za&phone=0821234567'), f.api);
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).success, false);
  const res2 = await run(post('first_name=A&email=not-an-email&phone=123'), f.api);
  assert.equal(res2.statusCode, 400);
  assert.deepEqual(f.calls, []);
});

test('the visitor is told it worked only after the lead is saved, and mail follows', async () => {
  const f = io();
  const res = await run(post(
    'first_name=Jane&last_name=Doe&email=jane@example.co.za&phone=0821234567&company=Acme' +
    '&plan_interest=Boardroom&lead_source=Website%20-%20Boardroom&description=Tuesday&website=https://acme.example' +
    '&gclid=abc123&skip_zoho=1'
  ), f.api);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).success, true);
  assert.deepEqual(f.calls, ['insert', 'notify', 'reply']);
  assert.equal(f.leads.length, 1);
  assert.equal(f.leads[0].product, 'boardroom');
  assert.equal(f.leads[0].source, 'google_ads');
  assert.equal(f.leads[0].gclid, 'abc123');
  assert.equal(f.leads[0].email, 'jane@example.co.za');
  assert.match(f.leads[0].message, /Website: https:\/\/acme.example/);
  assert.match(f.leads[0].message, /Tuesday/);
});

test('a failed save is an error and does not email anyone', async () => {
  for (const over of [{ insertFails: true }, { insertThrows: true }]) {
    const f = io(over);
    const res = await run(post('first_name=Jane&last_name=Doe&email=jane@example.co.za&phone=0821234567'), f.api);
    assert.equal(res.statusCode, 500);
    assert.equal(JSON.parse(res.body).success, false);
    assert.deepEqual(f.calls, ['insert']);
    assert.equal(f.leads.length, 0);
  }
});

test('product mapping matches the forms the site actually posts', () => {
  assert.equal(productFor('Corporate Event - Saturday', 'Website - Corporate Event'), 'event');
  assert.equal(productFor('Boardroom', 'Website - Boardroom'), 'boardroom');
  assert.equal(productFor('Virtual Office - Village Virtual', 'Website - Virtual Office'), 'virtual_office');
  assert.equal(productFor('Student - Exam Pass', 'Website - Students'), 'student');
  assert.equal(productFor('Hot Desk', 'Website - Hot Desk Page'), 'hot_desk');
  const row = leadRow(new URLSearchParams('utm_medium=cpc'), { headers: { referer: 'https://www.villagehub.co.za/pricing' } }, {
    firstName: 'A', lastName: 'B', email: 'a@b.co', phone: '082', company: '', planInterest: 'Tour',
    preferredDate: 'not-a-date', description: 'Hello', leadSource: 'Website - Pricing Page',
  });
  assert.equal(row.source, 'google_ads');
  assert.equal(row.landing_page, '/pricing');
  assert.equal(row.preferred_date, null);
  assert.equal(row.product, 'other');
});

test('a finished virtual office or student application becomes one lead', async () => {
  const vo = applicationLeadRow({
    type: 'virtual_office', reference: 'VO-2026-0004', plan: 'Village Virtual',
    first_name: 'A', last_name: 'B', email: 'a@b.co', phone: '0821234567',
    company_name: 'Acme', preferred_start_date: '2026-12-01',
    source_page: '/apply-virtual-office', utm: { gclid: 'g1', utm_source: 'google' },
  });
  assert.equal(vo.product, 'virtual_office');
  assert.equal(vo.source, 'google_ads');
  assert.equal(vo.external_ref, 'VO-2026-0004');
  assert.equal(vo.company, 'Acme');
  assert.equal(vo.preferred_date, '2026-12-01');
  assert.equal(vo.gclid, 'g1');

  const student = applicationLeadRow({
    type: 'student', reference: 'ST-2026-0002', plan: 'Exam Pass 2026 (Student)',
    first_name: 'Lee', last_name: 'Naidoo', email: 'lee@sun.ac.za', phone: '0820000000',
    institution: 'Stellenbosch University', source_page: '/apply-student', utm: null,
  });
  assert.equal(student.product, 'student');
  assert.equal(student.source, 'website');
  assert.equal(student.company, 'Stellenbosch University');
  assert.equal(student.external_ref, 'ST-2026-0002');

  const saved = [];
  assert.equal(await saveApplicationLead(student, async (row) => { saved.push(row); return true; }), true);
  assert.equal(saved.length, 1);
  assert.equal(await saveApplicationLead(student, async () => false), false);
  assert.equal(await saveApplicationLead(student, async () => { throw new Error('db down'); }), false);
});

test('a duplicate lead is the same enquiry, not a failure', () => {
  assert.equal(L.duplicateLead(new Error('Supabase 409: {"code":"23505","message":"duplicate key value violates unique constraint \\"leads_external_uniq\\""}')), true);
  assert.equal(L.duplicateLead(new Error('Supabase 500: timeout')), false);
});

test('the staff alert no longer says the enquiry was saved in Zoho', () => {
  const mail = T.leadAlert({ kind: 'boardroom', first_name: 'Jane', site_url: 'https://www.villagehub.co.za' });
  assert.match(mail.html, /lead tracker/);
  assert.equal(/zoho/i.test(mail.html + mail.subject), false);
});

test('no page or function posts an enquiry to Zoho', () => {
  const root = path.join(__dirname, '..');
  const files = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      if (name === 'node_modules' || name === '.git' || name === 'tests') continue;
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (/\.(html|js)$/.test(name)) files.push(p);
    }
  })(root);
  const banned = ['crm.zoho.com', 'WebToLeadForm', 'xnQsjsdp', 'skip_zoho', 'dmUlCOyuh8UcEJqSuoVE'];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const needle of banned) {
      assert.equal(text.includes(needle), false, `${path.relative(root, file)} still contains ${needle}`);
    }
  }
});
