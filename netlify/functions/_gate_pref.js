// Website copy of the gate-preference helpers. Keep in step with
// supabase/functions/_shared/gate_pref.js.

const GATE_ASK =
  "🚗 Driving in from outside Nooitgedacht Village? Reply YES and we'll send you an estate gate pass.";

const STAFF_EMAILS = [
  'hello@villagehub.co.za',
  'christel@villagehub.co.za',
  'schalk@villagehub.co.za',
  'marius@villagehub.co.za',
  'marius@brick-field.co.za',
  'francois@brick-field.co.za',
];

function cleanPhone(p) {
  return String(p ?? '').replace(/[\p{Cf}\p{White_Space}\s]/gu, '');
}

function normalisePhone(raw) {
  const p = cleanPhone(raw);
  if (!p) return null;
  const n = p.replace(/\D/g, '');
  if (/^27[1-9][0-9]{8}$/.test(n)) return `+${n}`;
  if (/^0[1-9][0-9]{8}$/.test(n)) return `+27${n.slice(1)}`;
  if (/^[6-8][0-9]{8}$/.test(n)) return `+27${n}`;
  if (/^\+\d{10,15}$/.test(p)) return p;
  if (/^[1-9]\d{9,14}$/.test(n) && p.startsWith('+')) return `+${n}`;
  return null;
}

function cleanEmail(raw) {
  const e = String(raw ?? '').trim().toLowerCase();
  return e.includes('@') ? e : null;
}

function isStaffEmail(email) {
  const e = cleanEmail(email);
  return !!e && STAFF_EMAILS.includes(e);
}

function websiteAnswered(gateCodes) {
  return gateCodes !== null && gateCodes !== undefined && gateCodes !== '';
}

function identityOf({ customerId, phone, email } = {}) {
  return {
    customerId: customerId ? String(customerId) : null,
    phone: normalisePhone(phone),
    email: cleanEmail(email),
  };
}

function rowMatches(row, id) {
  if (!row || !id) return false;
  if (id.customerId && row.spacebring_customer_id && row.spacebring_customer_id === id.customerId) return true;
  if (id.phone && row.phone_e164 && row.phone_e164 === id.phone) return true;
  if (id.email && row.email && String(row.email).toLowerCase() === id.email) return true;
  return false;
}

async function lookupPreference(store, ident) {
  if (!store || !store.selectPref) return null;
  const id = identityOf(ident);
  if (!id.customerId && !id.phone && !id.email) return null;
  const rows = await store.selectPref();
  const hits = (rows || []).filter((r) => rowMatches(r, id));
  if (!hits.length) return null;
  hits.sort((a, b) => String(b.updated_at || b.answered_at || '').localeCompare(String(a.updated_at || a.answered_at || '')));
  return hits[0];
}

async function savePreference(store, ident, needs, source) {
  if (!store || !store.savePref) return null;
  const id = identityOf(ident);
  if (!id.customerId && !id.phone && !id.email) return null;
  return store.savePref({
    customerId: id.customerId,
    phone: id.phone,
    email: id.email,
    needs: needs === true,
    source: source || 'website',
  });
}

/** Apply a stored YES when this booking did not ask, or record a form answer. */
async function applyWebsitePreference(store, booking, source) {
  const ident = {
    customerId: booking?.spacebring?.membership_ref || booking?.spacebring?.customer_id || null,
    phone: booking.phone,
    email: booking.email,
  };
  if (isStaffEmail(booking.email)) return { booking, pref: null, applied: false };
  const answered = websiteAnswered(booking.gate_codes);
  if (answered) {
    const pref = await savePreference(store, ident, Number(booking.gate_codes) > 0, source);
    return { booking, pref, applied: false };
  }
  const pref = await lookupPreference(store, ident);
  if (pref && pref.needs_gate_access === true) {
    booking.gate_codes = Math.max(1, Number(booking.gate_codes) || 1);
    return { booking, pref, applied: true };
  }
  if (pref && pref.needs_gate_access === false) {
    booking.gate_codes = 0;
    return { booking, pref, applied: true };
  }
  return { booking, pref: null, applied: false };
}

module.exports = {
  GATE_ASK, STAFF_EMAILS, cleanPhone, normalisePhone, cleanEmail, isStaffEmail,
  websiteAnswered, identityOf, rowMatches, lookupPreference, savePreference, applyWebsitePreference,
};
