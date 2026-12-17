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

const VAT_RATE = 0.15;

function round2(n) {
  if (n == null || n === '') return null;
  const x = Number(n);
  if (!Number.isFinite(x)) return null;
  return Math.round(x * 100) / 100;
}

function formatRand(n) {
  const x = round2(n);
  if (x == null) return '';
  const negative = x < 0;
  const [whole, frac] = Math.abs(x).toFixed(2).split('.');
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `R${negative ? '-' : ''}${withCommas}.${frac}`;
}

// excl is the figure already stored on the lead (net). incl is the invoiced
// total when Spacebring or the booking row has one. Otherwise incl is excl
// plus 15% VAT.
function amountPair(excl, incl) {
  let ex = round2(excl);
  let inc = round2(incl);
  if (ex == null && inc == null) return null;
  if (inc == null && ex != null) inc = round2(ex * (1 + VAT_RATE));
  if (ex == null && inc != null) ex = round2(inc / (1 + VAT_RATE));
  return { excl: ex, incl: inc };
}

function amountPhrase(pair) {
  if (!pair) return 'no value recorded';
  return `${formatRand(pair.incl)} incl VAT (${formatRand(pair.excl)} excl)`;
}

function priced(row) {
  const booking = row && row.booking;
  const excl = booking && booking.excl != null && booking.excl !== ''
    ? booking.excl
    : (row && row.won_value_zar);
  const incl = booking && booking.incl != null && booking.incl !== '' ? booking.incl : null;
  return amountPair(excl, incl);
}

function money(row) {
  const pair = priced(row);
  if (!pair) return 'no value recorded';
  return `${formatRand(pair.incl)} incl VAT`;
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
  if (row && row.source === 'whatsapp') return 'WhatsApp enquiry';
  return 'self-service lead';
}

function alertSubject(row) {
  return `New ${alertKind(row)}: ${offering(row)} — ${fullName(row)}`;
}

function detailOf(row) {
  const text = String((row && (row.source_detail || row.external_ref)) || '').trim();
  return text || 'n/a';
}

function cleanTitle(s) {
  return String(s || '')
    .replace(/[\u{1F300}-\u{1FAFF}]/gu, '')
    .replace(/\s*-\s*R[\d,]+.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function titledFromDetail(row) {
  const detail = String((row && row.source_detail) || '');
  const match = detail.match(/^Spacebring (?:subscription|booking|order):\s*(.+)$/i);
  return cleanTitle(match ? match[1] : '');
}

function layoutFor(row) {
  const booking = row && row.booking;
  if (booking && booking.layout) return booking.layout;
  const ref = String((row && row.external_ref) || '');
  const product = String((row && row.product) || '');
  const detail = String((row && row.source_detail) || '');
  if (/^sb_subscription:/.test(ref) || /^desk_day:/.test(ref) || /subscription/i.test(detail) || product === 'hot_desk' || product === 'student') return 'plan';
  if (/^sb_booking:/.test(ref) || /^sb_order:/.test(ref) || /^boardroom:/.test(ref) || /booking/i.test(detail) || ['boardroom', 'meeting_room', 'event', 'private_office'].includes(product)) return 'booking';
  return '';
}

function sastDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Johannesburg',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(d);
}

function sastTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Johannesburg',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
}

function sastDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function durationText(start, end) {
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const mins = Math.round(ms / 60000);
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  const parts = [];
  if (hours) parts.push(hours === 1 ? '1 hour' : `${hours} hours`);
  if (rest) parts.push(rest === 1 ? '1 minute' : `${rest} minutes`);
  return parts.join(' ');
}

function periodText(booking) {
  const start = booking && booking.start;
  const end = booking && booking.end;
  const label = String((booking && booking.period) || '').trim();
  if (start && end) {
    if (sastDay(start) && sastDay(start) === sastDay(end)) {
      return `${sastDate(start)}, ${sastTime(start)}–${sastTime(end)} SAST`;
    }
    return `${sastDate(start)} ${sastTime(start)} – ${sastDate(end)} ${sastTime(end)} SAST`;
  }
  if (start) return `From ${sastDate(start)}${label ? `, ${label}` : ''}`;
  return label;
}

function pushLine(items, label, value) {
  const text = String(value == null ? '' : value).trim();
  if (text) items.push([label, text]);
}

function bookingLines(row) {
  const booking = (row && row.booking) || {};
  const layout = layoutFor(row);
  const items = [];
  if (layout === 'booking') {
    pushLine(items, 'Room', booking.room || titledFromDetail(row));
    if (booking.start) {
      pushLine(items, 'Date', sastDate(booking.start));
      pushLine(items, 'Start', sastTime(booking.start) ? `${sastTime(booking.start)} SAST` : '');
      if (booking.end && sastDay(booking.end) && sastDay(booking.end) !== sastDay(booking.start)) {
        pushLine(items, 'End', `${sastDate(booking.end)}, ${sastTime(booking.end)} SAST`);
      } else if (booking.end) {
        pushLine(items, 'End', sastTime(booking.end) ? `${sastTime(booking.end)} SAST` : '');
      }
      pushLine(items, 'Duration', durationText(booking.start, booking.end));
    }
    pushLine(items, 'People', booking.people);
    pushLine(items, 'Company', booking.company);
    pushLine(items, 'VAT number', booking.vatNumber);
    pushLine(items, 'Catering / notes', booking.notes);
    pushLine(items, 'Booking status', booking.status);
    pushLine(items, 'Invoice', booking.invoiceNumber);
  } else if (layout === 'plan') {
    pushLine(items, 'Plan', booking.plan || titledFromDetail(row));
    pushLine(items, 'Period', periodText(booking));
    pushLine(items, 'Status', booking.status);
  }
  return items;
}

function alertRows(row) {
  const lead = row || {};
  const booking = lead.booking || {};
  const company = String(lead.company || booking.company || '').trim();
  const items = [['Name', fullName(lead)]];
  if (company) items.push(['Company', company]);
  const email = String(lead.email || '').trim();
  if (email) items.push(['Email', email]);
  const phone = String(lead.phone || '').trim();
  if (phone) items.push(['Phone', phone]);
  items.push(
    ['Type', String(lead.source || '')],
    ['Source / campaign', campaignOf(lead)],
    ['Offering', offering(lead)],
    ['Amount invoiced', amountPhrase(priced(lead))],
    ['Detail', detailOf(lead)],
  );
  return items.concat(bookingLines(lead));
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

function localRef(externalRef) {
  const match = String(externalRef || '').match(/^(boardroom|desk_day):([A-Za-z0-9:_-]{1,80})$/);
  return match ? { kind: match[1], key: match[2] } : null;
}

function invoicePath(id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ''))) return null;
  return `/billing/invoices/v1/${id}`;
}

function paymentTotals(entity) {
  const monies = [];
  const payments = entity && Array.isArray(entity.payments) ? entity.payments : [];
  if (payments.length) {
    for (const payment of payments) {
      if (payment && payment.price && payment.price.money) monies.push(payment.price.money);
    }
  } else if (entity && entity.price && entity.price.money) {
    monies.push(entity.price.money);
  }
  let gross = 0;
  let net = 0;
  let sawGross = false;
  let sawNet = false;
  for (const money of monies) {
    if (money.grossAmount != null && Number.isFinite(Number(money.grossAmount))) {
      gross += Number(money.grossAmount);
      sawGross = true;
    }
    const netAmount = money.netAmount != null ? money.netAmount : money.net;
    if (netAmount != null && Number.isFinite(Number(netAmount))) {
      net += Number(netAmount);
      sawNet = true;
    }
  }
  return {
    incl: sawGross ? round2(gross) : null,
    excl: sawNet ? round2(net) : null,
  };
}

function peopleOf(entity) {
  const raw = entity && (entity.seats ?? entity.guests ?? entity.quantity ?? entity.attendees);
  if (raw == null || raw === '') return '';
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? String(n) : '';
}

function notesOf(entity) {
  return [entity && entity.catering, entity && entity.cateringNotes, entity && entity.catering_notes, entity && entity.memo, entity && entity.notes, entity && entity.internalNote]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .filter((v, i, all) => all.indexOf(v) === i)
    .join(' · ');
}

function vatOf(entity) {
  const customer = entity && entity.customer && entity.customer.type === 'company' ? entity.customer : null;
  const company = customer || (entity && entity.company) || {};
  return String(company.taxId || company.vatNumber || company.vat || (entity && (entity.company_vat || entity.companyVat)) || '').trim();
}

function invoiceBits(entity) {
  const nested = entity && (entity.invoice || (Array.isArray(entity.invoices) && entity.invoices[0]));
  if (nested && typeof nested === 'object') {
    return {
      number: String(nested.title || nested.number || nested.name || '').trim(),
      id: String(nested.id || '').trim(),
      incl: nested.totalAmount != null ? round2(nested.totalAmount) : null,
    };
  }
  const id = String((entity && (entity.invoiceRef || entity.invoiceId || entity.invoice_id)) || '').trim();
  const number = String((entity && (entity.invoiceTitle || entity.invoice_title)) || '').trim();
  return { number, id, incl: null };
}

function periodWord(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^month$/i.test(raw)) return 'monthly';
  if (/^threeMonths$/i.test(raw)) return 'every three months';
  if (/^year$/i.test(raw)) return 'yearly';
  return raw;
}

function detailsFromSpacebring(payload, lead) {
  try {
    const entity = unwrapSpacebringEntity(payload) || {};
    const product = String((lead && lead.product) || '');
    const ref = String((lead && lead.external_ref) || '');
    const resourceType = String((entity.resource && entity.resource.type) || '');
    const planLike = /^sb_subscription:/.test(ref) || product === 'hot_desk' || product === 'student' || resourceType === 'hotDesk' || resourceType === 'dedicatedDesk';
    const totals = paymentTotals(entity);
    const invoice = invoiceBits(entity);
    const contact = contactFromSpacebring(payload);
    const titles = (entity.items || []).map(item => cleanTitle(item && (item.title || (item.plan && item.plan.title) || item.name))).filter(Boolean);
    const plan = titles.join(', ') || cleanTitle((entity.resource && entity.resource.title) || entity.title || titledFromDetail(lead));
    const room = cleanTitle((entity.resource && entity.resource.title) || entity.title || titledFromDetail(lead));
    const numericPrice = entity.price != null && typeof entity.price !== 'object' ? round2(entity.price) : null;
    return {
      layout: planLike ? 'plan' : 'booking',
      room,
      plan,
      start: entity.startDate || entity.startsAt || '',
      end: entity.endDate || entity.endsAt || '',
      period: periodWord(entity.period),
      people: peopleOf(entity),
      company: contact.company,
      vatNumber: vatOf(entity),
      notes: notesOf(entity),
      status: String(entity.status || '').trim(),
      invoiceNumber: invoice.number,
      invoiceId: invoice.id,
      excl: totals.excl != null ? totals.excl : numericPrice,
      incl: invoice.incl != null ? invoice.incl : totals.incl,
    };
  } catch {
    return null;
  }
}

function joinedNotes(parts) {
  return parts.map(v => String(v || '').trim()).filter(Boolean).filter((v, i, all) => all.indexOf(v) === i).join(' · ');
}

function detailsFromBoardroom(row) {
  if (!row || typeof row !== 'object') return null;
  const spacebring = row.spacebring && typeof row.spacebring === 'object' ? row.spacebring : {};
  return {
    layout: 'booking',
    room: cleanTitle(row.room_title || row.room_key),
    plan: '',
    start: row.starts_at || '',
    end: row.ends_at || '',
    period: '',
    people: peopleOf({ guests: row.guests }),
    company: String(row.company_name || '').trim(),
    vatNumber: String(row.company_vat || '').trim(),
    notes: joinedNotes([row.catering, row.catering_notes, row.notes]),
    status: String(row.status || '').trim(),
    invoiceNumber: String(spacebring.invoice_title || '').trim(),
    invoiceId: String(spacebring.invoice_id || '').trim(),
    excl: round2(row.amount_ex_vat),
    incl: round2(row.amount_incl_vat),
  };
}

function detailsFromDeskDay(row) {
  if (!row || typeof row !== 'object') return null;
  const spacebring = row.spacebring && typeof row.spacebring === 'object' ? row.spacebring : {};
  return {
    layout: 'plan',
    room: '',
    plan: cleanTitle(row.product_title || row.product),
    start: row.starts_at || '',
    end: row.ends_at || '',
    period: '',
    people: '',
    company: String(row.company_name || '').trim(),
    vatNumber: String(row.company_vat || '').trim(),
    notes: joinedNotes([row.notes]),
    status: String(row.status || '').trim(),
    invoiceNumber: String(spacebring.invoice_title || '').trim(),
    invoiceId: String(spacebring.invoice_id || '').trim(),
    excl: round2(row.amount_ex_vat),
    incl: round2(row.amount_incl_vat),
  };
}

function applyInvoice(detail, payload) {
  const base = detail && typeof detail === 'object' ? { ...detail } : {};
  try {
    let invoice = unwrapSpacebringEntity(payload) || {};
    if (invoice.invoice && typeof invoice.invoice === 'object') invoice = invoice.invoice;
    const number = String(invoice.title || invoice.number || invoice.name || '').trim();
    if (number) base.invoiceNumber = number;
    if (invoice.totalAmount != null && round2(invoice.totalAmount) != null) base.incl = round2(invoice.totalAmount);
    return base;
  } catch {
    return base;
  }
}

export {
  ADMIN_LEADS,
  esc,
  fullName,
  offering,
  campaignOf,
  money,
  amountPhrase,
  priced,
  trackerUrl,
  alertSubject,
  buildStaffLeadAlert,
  needsContactLookup,
  mergeContact,
  unwrapSpacebringEntity,
  contactFromSpacebring,
  spacebringLookupPath,
  localRef,
  invoicePath,
  detailsFromSpacebring,
  detailsFromBoardroom,
  detailsFromDeskDay,
  applyInvoice,
};
