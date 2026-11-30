// POST /.netlify/functions/complete-application
//
// Phase 2. Called once the browser has finished uploading every document.
// Confirms the files actually landed in storage, copies the enquiry into
// public.leads, then sends the applicant confirmation and the internal alert.
//
// Verifying against storage rather than trusting the browser matters: a
// half-uploaded application that emails "we have your documents" is worse
// than no email at all.

const L = require('./_lib');
const T = require('./_emails');

// Lists the objects actually present under this application's folder.
// The list endpoint is used rather than object/info because it is stable
// across Storage versions and costs one call for all documents.
async function storedPaths(applicationId) {
  const prefix = `applications/${applicationId}`;
  const items = await L.sb(`/storage/v1/object/list/${L.BUCKET}`, {
    method: 'POST',
    body: JSON.stringify({ prefix, limit: 100, offset: 0 }),
  });
  return new Set((items || []).map(i => `${prefix}/${i.name}`));
}

function leadDate(value) {
  if (!value) return null;
  const s = value instanceof Date ? value.toISOString() : String(value);
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
}

// One leads row per finished application. external_ref is the application
// reference, so finishing twice (a retry after a dropped response) does not
// open a second lead. Desk sign-ups are copied from submit-desk instead.
function applicationLeadRow(app) {
  const utm = app.utm && typeof app.utm === 'object' ? app.utm : {};
  const paid = Boolean(utm.gclid || /cpc|paid|google_ads/i.test(utm.utm_medium || ''));
  const product = app.type === 'student' ? 'student'
    : app.type === 'virtual_office' ? 'virtual_office'
    : app.type === 'desk' ? 'hot_desk'
    : 'other';
  return {
    source: paid ? 'google_ads' : 'website',
    source_detail: 'Website - Application Form',
    landing_page: app.source_page || null,
    product,
    first_name: app.first_name || null,
    last_name: app.last_name || null,
    company: app.company_name || app.institution || null,
    email: app.email || null,
    phone: app.phone || null,
    preferred_date: leadDate(app.preferred_start_date),
    message: [
      `Application ${app.reference}`,
      `Plan: ${app.plan}`,
      app.preferred_start_date ? `Preferred start: ${leadDate(app.preferred_start_date) || app.preferred_start_date}` : '',
      'Submitted through the application form. Documents are stored with the application.',
    ].filter(Boolean).join('\n'),
    utm_source: utm.utm_source || null,
    utm_medium: utm.utm_medium || null,
    utm_campaign: utm.utm_campaign || null,
    utm_term: utm.utm_term || null,
    utm_content: utm.utm_content || null,
    gclid: utm.gclid || null,
    external_ref: app.reference || null,
  };
}

async function saveApplicationLead(app, insert) {
  try {
    return await insert(applicationLeadRow(app));
  } catch (err) {
    console.error('complete-application lead copy failed:', err.message);
    return false;
  }
}

exports.applicationLeadRow = applicationLeadRow;
exports.saveApplicationLead = saveApplicationLead;
exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') return L.bad('Method Not Allowed', 405);
  if (!L.configured()) return L.bad('Applications are temporarily unavailable.', 503);

  let payload;
  try { payload = JSON.parse(event.body || '{}'); }
  catch { return L.bad('Invalid request body'); }

  const applicationId = L.clean(payload.application_id, 60);
  if (!applicationId) return L.bad('Missing application reference');

  try {
    const rows = await L.selectRows('applications', `id=eq.${applicationId}&select=*`);
    if (!rows || !rows.length) return L.bad('Application not found', 404);
    const app = rows[0];

    const docs = await L.selectRows(
      'application_documents',
      `application_id=eq.${applicationId}&select=*`
    );

    // Confirm each declared document is really in the bucket.
    const present = await storedPaths(applicationId);
    const landed = (docs || []).filter(d => present.has(d.storage_path));
    const absent = (docs || []).filter(d => !present.has(d.storage_path)).map(d => d.doc_type);

    // Mirrors the conditional rule in submit-application: an unregistered
    // business has no CIPC certificate to upload.
    const base = L.REQUIRED_DOCS[app.type] || [];
    const required = app.company_type === 'not_registered'
      ? base.filter(d => d !== 'cipc_certificate')
      : base;
    const missing = required.filter(r => !landed.some(d => d.doc_type === r));

    if (missing.length) {
      await L.logEvent(app.id, 'upload_incomplete', 'system', { missing, absent });
      return L.bad(`These documents did not upload: ${missing.join(', ')}. Please try again.`, 422);
    }

    // The lead tracker is the record the team works from. Record it before
    // the emails, and again on a retry, so a dropped response can finish
    // without a second lead. The visitor is not told this succeeded until
    // that row is stored.
    const recorded = await saveApplicationLead(app, (row) => L.insertLead(row));
    if (!recorded) {
      return L.bad('We have your documents, but we could not record the enquiry. Please try again, or email hello@villagehub.co.za.', 500);
    }

    // Only email once. If the browser retries, do not spam the applicant.
    if (app.notified_at) {
      return L.ok({ reference: app.reference, already_complete: true });
    }

    const reviewUrl = `${L.SITE_URL}/admin/applications?ref=${encodeURIComponent(app.reference)}`;

    const toApplicant = T.applicantReceived(app);
    const toStaff     = T.staffAlert(app, landed, reviewUrl);

    await Promise.all([
      L.sendEmail({ to: app.email,     subject: toApplicant.subject, html: toApplicant.html, replyTo: L.NOTIFY_EMAIL, client: true }),
      L.sendEmail({ to: L.STAFF_EMAILS, subject: toStaff.subject,     html: toStaff.html,     replyTo: app.email }),
    ]);

    await L.updateRows('applications', `id=eq.${app.id}`, { notified_at: new Date().toISOString() });
    await L.logEvent(app.id, 'documents_received', 'system', { documents: landed.map(d => d.doc_type) });
    await L.logEvent(app.id, 'emails_sent', 'system', { applicant: app.email, staff: L.STAFF_EMAILS });

    return L.ok({ reference: app.reference, documents: landed.length });
  } catch (err) {
    console.error('complete-application failed:', err.message);
    return L.bad('Your documents uploaded but we could not finish. Please email hello@villagehub.co.za with your reference.', 500);
  }
};
