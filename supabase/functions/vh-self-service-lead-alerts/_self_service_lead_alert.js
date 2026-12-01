// Staff-only copy for the instant lead alert.
// Website, Google Ads and Spacebring self-service leads share this template.
// The subject may carry the client's name. Phone and email stay out of it.
// There is no Spacebring admin customer URL in this codebase, so the email
// does not invent one.

const ADMIN_LEADS = 'https://www.villagehub.co.za/admin/leads';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fullName(row) {
  const name = [row && row.first_name, row && row.last_name]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return name || 'Unknown';
}

function offering(row) {
  const value = row && (row.product || row.source_detail);
  const text = String(value || '').trim();
  return text || 'unspecified offering';
}

function campaignOf(row) {
  return [row && row.utm_source, row && row.utm_medium, row && row.utm_campaign]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .join(' / ') || 'none';
}

function money(row) {
  if (!row || row.won_value_zar == null || row.won_value_zar === '') return 'no value recorded';
  const n = Number(row.won_value_zar);
  if (!Number.isFinite(n)) return 'no value recorded';
  const negative = n < 0;
  const rounded = Math.round(Math.abs(n) * 100) / 100;
  const [whole, frac] = rounded.toFixed(2).split('.');
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const shown = frac === '00' ? withCommas : `${withCommas}.${frac}`;
  return `R${negative ? '-' : ''}${shown}`;
}

function trackerUrl(row) {
  const id = row && row.id ? String(row.id) : '';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return `${ADMIN_LEADS}#L${id}`;
  }
  return ADMIN_LEADS;
}

function alertKind(row) {
  if (row && row.source === 'google_ads') return 'Google Ads lead';
  if (row && row.source === 'website') return 'website enquiry';
  return 'self-service lead';
}

function alertSubject(row) {
  return `New ${alertKind(row)}: ${offering(row)} — ${fullName(row)}`;
}

function detailOf(row) {
  const text = String((row && (row.source_detail || row.external_ref)) || '').trim();
  return text || 'n/a';
}

function alertRows(row) {
  const items = [['Name', fullName(row)]];
  const company = String((row && row.company) || '').trim();
  if (company) items.push(['Company', company]);
  const email = String((row && row.email) || '').trim();
  if (email) items.push(['Email', email]);
  const phone = String((row && row.phone) || '').trim();
  if (phone) items.push(['Phone', phone]);
  items.push(
    ['Type', String((row && row.source) || '')],
    ['Source / campaign', campaignOf(row)],
    ['Offering', offering(row)],
    ['Value', money(row)],
    ['Detail', detailOf(row)],
  );
  return items;
}

function buildStaffLeadAlert(row) {
  const lead = row || {};
  const items = alertRows(lead);
  const link = trackerUrl(lead);
  const text = [
    'A new Village Hub lead was just recorded.',
    '',
    ...items.map(([k, v]) => `${k}: ${v}`),
    '',
    `Open the lead tracker: ${link}`,
  ].join('\n');
  const htmlItems = items.map(([k, v]) => {
    if (k === 'Email') return `<li>Email: <a href="mailto:${esc(v)}">${esc(v)}</a></li>`;
    return `<li>${esc(k)}: ${esc(v)}</li>`;
  }).join('\n');
  const html = `<p>A new Village Hub lead was just recorded.</p>
<ul>
${htmlItems}
</ul>
<p><a href="${esc(link)}">Open the lead tracker</a></p>`;
  return { subject: alertSubject(lead), text, html, link };
}

// True when the lead row has no name, or no email and no phone.
// A present name plus one contact method is enough; company may be absent.
function needsContactLookup(row) {
  const name = [row && row.first_name, row && row.last_name].some(v => String(v || '').trim());
  const email = String((row && row.email) || '').trim();
  const phone = String((row && row.phone) || '').trim();
  return !name || (!email && !phone);
}

function mergeContact(row, extra) {
  const base = row && typeof row === 'object' ? row : {};
  const add = extra && typeof extra === 'object' ? extra : {};
  const pick = (current, ...fallbacks) => {
    const first = String(current || '').trim();
    if (first) return first;
    for (const value of fallbacks) {
      const next = String(value || '').trim();
      if (next) return next;
    }
    return '';
  };
  return {
    ...base,
    first_name: pick(base.first_name, add.first_name, add.first),
    last_name: pick(base.last_name, add.last_name, add.last),
    email: pick(base.email, add.email),
    phone: pick(base.phone, add.phone),
    company: pick(base.company, add.company),
  };
}

function unwrapSpacebringEntity(data) {
  let value = data;
  for (let i = 0; i < 3; i++) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value || null;
    const key = ['subscription', 'booking', 'order', 'membership'].find(k => value[k] && typeof value[k] === 'object');
    if (!key) return value;
    value = value[key];
  }
  return value;
}

function contactFromSpacebring(obj) {
  const empty = { email: '', first_name: '', last_name: '', phone: '', company: '' };
  try {
    const entity = unwrapSpacebringEntity(obj) || {};
    const user = entity.userOwner
      || (entity.customer && entity.customer.user)
      || entity.user
      || entity.userCreator
      || {};
    const company = entity.customer && entity.customer.type === 'company'
      ? entity.customer.title
      : (entity.company && entity.company.title);
    return {
      email: String(user.email || entity.email || '').trim(),
      first_name: String(user.name || entity.firstName || '').trim(),
      last_name: String(user.surname || entity.lastName || '').trim(),
      phone: String(user.phoneNumber || entity.phone || '').trim(),
      company: String(company || '').trim(),
    };
  } catch {
    return empty;
  }
}

function spacebringLookupPath(externalRef) {
  const match = String(externalRef || '').match(/^(sb_subscription|sb_booking|sb_order):([0-9a-f-]{36})$/i);
  if (!match) return null;
  const id = match[2];
  const kind = match[1].toLowerCase();
  if (kind === 'sb_subscription') return `/subscriptions/v1/${id}`;
  if (kind === 'sb_booking') return `/resources/bookings/v1/${id}`;
  return `/shop/orders/v1/${id}`;
}

export {
  ADMIN_LEADS,
  esc,
  fullName,
  offering,
  campaignOf,
  money,
  trackerUrl,
  alertSubject,
  buildStaffLeadAlert,
  needsContactLookup,
  mergeContact,
  unwrapSpacebringEntity,
  contactFromSpacebring,
  spacebringLookupPath,
};
