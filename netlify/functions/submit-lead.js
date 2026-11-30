// Netlify serverless function: submit-lead
// Receives every website enquiry: validates it, saves it to Supabase leads,
// then emails the team (L.STAFF_EMAILS) and, for a boardroom enquiry, sends
// the booking-link auto-reply. Nothing here posts to an external CRM.
const L = require('./_lib');

// Map the form's plan interest onto the leads.product enum.
function productFor(plan, source) {
  const t = `${plan} ${source}`.toLowerCase();
  if (/corporate event|saturday/.test(t)) return 'event';
  if (/boardroom/.test(t)) return 'boardroom';
  if (/meeting/.test(t)) return 'meeting_room';
  if (/event/.test(t)) return 'event';
  if (/student/.test(t)) return 'student';
  if (/virtual|address/.test(t)) return 'virtual_office';
  if (/private|office/.test(t)) return 'private_office';
  if (/desk|cowork|flex|day pass|member/.test(t)) return 'hot_desk';
  if (/stay|accommodation/.test(t)) return 'village_stay';
  return 'other';
}

function json(statusCode, body) {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

const SAVE_ERROR = 'We could not save your enquiry. Please try again, or WhatsApp us on 063 260 3513.';

// The row written to public.leads. Website is kept in the message: the
// virtual-office form collects it, and it has nowhere else to live.
function leadRow(params, event, fields) {
  const g = k => L.clean(params.get(k), 300);
  const gclid = g('gclid');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(fields.preferredDate) ? fields.preferredDate : null;
  const referer = event.headers.referer || event.headers.Referer || '';
  let landing = g('landing_page');
  if (!landing && referer) { try { landing = new URL(referer).pathname; } catch (e) {} }
  return {
    source: gclid || /cpc|paid|google_ads/i.test(g('utm_medium') || '') ? 'google_ads' : 'website',
    source_detail: L.clean(fields.leadSource, 200),
    landing_page: landing,
    product: productFor(fields.planInterest, fields.leadSource),
    first_name: L.clean(fields.firstName, 100), last_name: L.clean(fields.lastName, 100),
    company: L.clean(fields.company, 200),
    email: L.clean(fields.email, 200), phone: L.clean(fields.phone, 50),
    preferred_date: date,
    message: L.clean(fields.description, 4000),
    utm_source: g('utm_source'), utm_medium: g('utm_medium'), utm_campaign: g('utm_campaign'),
    utm_term: g('utm_term'), utm_content: g('utm_content'), gclid,
  };
}

// Emails the team (L.STAFF_EMAILS: hello@ and Schalk) about every real lead.
// Never fails the visitor's submission.
async function notifyStaff(params, event, f) {
  const T = require('./_emails');
  const g = k => L.clean(params.get(k), 300);
  const referer = event.headers.referer || event.headers.Referer || '';
  let landing = g('landing_page');
  if (!landing && referer) { try { landing = new URL(referer).pathname; } catch (e) {} }
  const isCorporate = /corporate event|saturday/i.test(`${f.planInterest} ${f.leadSource}`);
  const mail = T.leadAlert({
    kind: isCorporate ? 'corporate_event' : productFor(f.planInterest, f.leadSource),
    first_name: f.firstName, last_name: f.lastName, company: f.company,
    email: f.email, phone: f.phone, plan_interest: f.planInterest,
    preferred_date: f.preferredDate, message: f.description,
    source_label: f.leadSource, landing_page: landing,
    paid: !!(g('gclid') || /cpc|paid|google_ads/i.test(g('utm_medium') || '')),
    site_url: L.SITE_URL,
  });
  try {
    await L.sendEmail({ to: L.STAFF_EMAILS, subject: mail.subject, html: mail.html, replyTo: L.validEmail(f.email) ? f.email : undefined });
  } catch (err) { console.error('submit-lead: staff notification failed:', err.message); }
}

// The first gate. A boardroom or meeting-room enquiry from a website form
// arrives without the date, the headcount or what is needed, so the person
// gets an immediate reply with the link to the booking page, which asks for
// all of it and shows live availability. Saturday corporate event enquiries
// are left alone: that form already collects what a quote needs.
// BOARDROOM_AUTOREPLY=false switches this off. Never fails the submission.
async function boardroomAutoReply(f) {
  if (String(process.env.BOARDROOM_AUTOREPLY || 'true').toLowerCase() === 'false') return false;
  if (!L.validEmail(f.email)) return false;
  if (/corporate event|saturday/i.test(`${f.planInterest} ${f.leadSource}`)) return false;
  const product = productFor(f.planInterest, f.leadSource);
  if (product !== 'boardroom' && product !== 'meeting_room') return false;
  try {
    const mail = require('./_boardroom_emails').enquiryReply({ first_name: f.firstName }, `${L.SITE_URL}/book-boardroom`);
    const r = await L.sendEmail({ to: f.email.trim(), subject: mail.subject, html: mail.html, replyTo: L.NOTIFY_EMAIL, client: true });
    return Boolean(r) && !r.error && !r.skipped;
  } catch (err) { console.error('submit-lead: boardroom auto-reply failed:', err.message); return false; }
}

function liveIo() {
  return {
    insertLead: async (row) => {
      if (!L.configured()) {
        console.warn('submit-lead: Supabase not configured, lead not tracked');
        return false;
      }
      return L.insertLead(row);
    },
    notify: notifyStaff,
    autoReply: boardroomAutoReply,
  };
}

// io is injected by tests. The visitor is told it worked only after the lead
// row is stored. Mail is sent after that and cannot turn a saved lead into
// an error, which is what made people submit the same enquiry twice.
async function run(event, io) {
  if (!event || event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }
  const deps = io || liveIo();
  try {
    const params = new URLSearchParams(event.body || '');
    const firstName     = params.get('first_name') || '';
    const lastName      = params.get('last_name') || '';
    const email         = params.get('email') || '';
    const phone         = params.get('phone') || '';
    const company       = params.get('company') || '';
    const planInterest  = params.get('plan_interest') || '';
    const preferredDate = params.get('preferred_date') || '';
    const description   = params.get('description') || '';
    const website       = params.get('website') || '';
    const leadSource    = params.get('lead_source') || 'Website - Interest Form';

    const fullDescription = [
      planInterest  ? `Plan Interest: ${planInterest}` : '',
      preferredDate ? `Preferred Visit Date: ${preferredDate}` : '',
      website ? `Website: ${website}` : '',
      description,
    ].filter(Boolean).join('\n\n');

    // Reject empty and bot submissions before anything is saved or emailed.
    // A filled honeypot looks like success and stores nothing.
    const honeypot = params.get('aG9uZXlwb3Q') || params.get('bot_field') || '';
    if (honeypot) return json(200, { success: true });
    const hasName = (firstName + lastName).trim().length > 0;
    const hasContact = L.validEmail(email) || phone.replace(/\D/g, '').length >= 9;
    if (!hasName || !hasContact) {
      return json(400, { success: false, error: 'Please give your name and a valid email or phone number.' });
    }

    const fields = { firstName, lastName, email, phone, company, planInterest, preferredDate, description: fullDescription, leadSource };
    const saved = await deps.insertLead(leadRow(params, event, fields));
    if (!saved) return json(500, { success: false, error: SAVE_ERROR });

    await Promise.all([deps.notify(params, event, fields), deps.autoReply(fields)]);
    return json(200, { success: true });
  } catch (err) {
    console.error('submit-lead error:', err);
    return json(500, { success: false, error: SAVE_ERROR });
  }
}

exports.boardroomAutoReply = boardroomAutoReply;
exports.leadRow = leadRow;
exports.productFor = productFor;
exports.run = run;
exports.handler = function (event) {
  return run(event);
};
