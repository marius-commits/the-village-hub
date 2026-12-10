// Wires the desk booking flow (_deskday_flow.js) to the real database,
// Spacebring and email. Kept apart so the flow stays testable with fakes.

const L  = require('./_lib');
const SB = require('./_spacebring');
const D  = require('./_deskday');
const E  = require('./_deskday_emails');
const Handover = require('./_confirmation_handover');
const Gate = require('./_gate');

const TABLE = 'desk_day_bookings';

function bookUrl() { return `${L.SITE_URL}/hot-desk-stellenbosch#book`; }

async function logEvent(bookingId, eventType, actor, detail) {
  try {
    await L.insertRow('desk_day_booking_events', { booking_id: bookingId, event_type: eventType, actor: actor || 'system', detail: detail || null });
  } catch (err) { console.error('desk logEvent failed:', err.message); }
}

function toPerson(b, mail, idempotencyKey) { return L.sendEmail({ to: b.email, subject: mail.subject, html: mail.html, replyTo: L.NOTIFY_EMAIL, client: true, idempotencyKey }); }
function toStaff(b, mail, to = L.STAFF_EMAILS) { return L.sendEmail({ to, subject: mail.subject, html: mail.html, replyTo: b.email }); }

function deps() {
  return {
    sb: SB,
    now: () => new Date(),
    mode: () => D.mode(),
    autoRelease: () => D.autoRelease(),
    store: {
      save: (id, patch) => L.updateRows(TABLE, `id=eq.${id}`, patch),
      select: (query) => L.selectRows(TABLE, query),
      log: logEvent,
    },
    voucher: async (bookingId) => {
      const rows = await L.selectRows('wa_wifi_vouchers', `booking_ref=eq.${encodeURIComponent(bookingId)}&select=status,email_status&limit=1`);
      return (rows && rows[0]) || null;
    },
    mail: {
      held: (b, pr) => toPerson(b, E.held(b, pr, { invoiceTitle: b.spacebring && b.spacebring.invoice_title, invoiceUrl: b.spacebring && b.spacebring.invoice_pdf_url })),
      confirmed: (b, pr, o) => toPerson(b, E.confirmed(b, pr, o), Handover.confirmationKey(b.spacebring.booking_id)),
      staffPaid: (b, pr) => toStaff(b, E.staffPaid(b, pr), Gate.withGate(L.STAFF_EMAILS, b)),
      reminder: (b, pr, o) => toPerson(b, E.reminder(b, pr, o)),
      released: (b, pr) => toPerson(b, E.released(b, pr, bookUrl())),
      staffLapsed: (b, pr, o) => toStaff(b, E.staffLapsed(b, pr, o), Gate.withGate(L.STAFF_EMAILS, b)),
      attention: (b, step, message) => toStaff(b, E.attention(b, step, message)),
    },
  };
}

module.exports = { deps, logEvent, bookUrl, TABLE };
