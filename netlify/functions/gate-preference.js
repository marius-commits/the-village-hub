// GET /.netlify/functions/gate-preference?email=&phone=
// Returns whether this email AND phone already have a stored gate preference.
// Both must match the same row, so a casual lookup cannot probe someone else.

const L = require('./_lib');
const Pref = require('./_gate_pref');

exports.handler = async function (event) {
  if (event.httpMethod !== 'GET') return L.bad('Method Not Allowed', 405);
  if (!L.configured()) return L.ok({ known: false });
  const q = event.queryStringParameters || {};
  const email = Pref.cleanEmail(q.email);
  const phone = Pref.normalisePhone(q.phone);
  if (!email || !phone) return L.ok({ known: false });
  try {
    const rows = await L.selectRows(
      'member_gate_preferences',
      `email=eq.${encodeURIComponent(email)}&phone_e164=eq.${encodeURIComponent(phone)}&select=needs_gate_access&limit=1`,
    );
    if (!rows || !rows.length) return L.ok({ known: false });
    return L.ok({ known: true, needs_gate_access: rows[0].needs_gate_access === true });
  } catch (err) {
    console.error('gate-preference lookup failed:', err.message);
    return L.ok({ known: false });
  }
};
