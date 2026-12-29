// Per-member estate gate preference, first-booking detection, and reply parsing.
// Pure helpers plus small database lookups. Used by the Wi-Fi confirmation
// function, the Hub-line WhatsApp webhook, website booking functions, and tests.

export const GATE_ASK =
  "🚗 Driving in from outside Nooitgedacht Village? Reply YES and we'll send you an estate gate pass.";

export const STAFF_EMAILS = [
  "hello@villagehub.co.za",
  "christel@villagehub.co.za",
  "schalk@villagehub.co.za",
  "marius@villagehub.co.za",
  "marius@brick-field.co.za",
  "francois@brick-field.co.za",
];

const YES_EXACT = new Set([
  "yes", "yes please", "yes pls", "yes thanks", "yes thank you",
  "ja", "ja asseblief", "ja dankie", "ja graag",
  "yebo", "yebo please",
  "please", "please do",
  "i need one", "i need a code", "i need a pass", "i need gate access",
  "need one", "need a code", "need a pass",
  "ek het een nodig", "ek het n kode nodig", "ek het 'n kode nodig",
]);
const NO_EXACT = new Set([
  "no", "no thanks", "no thank you", "nope",
  "nee", "nee dankie", "nee asseblief",
]);

export function cleanPhone(p) {
  return String(p ?? "").replace(/[\p{Cf}\p{White_Space}\s]/gu, "");
}

/** Same ZA rules as public.wa_hd_norm_phone_za, then a plain E.164 fallback. */
export function normalisePhone(raw) {
  const p = cleanPhone(raw);
  if (!p) return null;
  const n = p.replace(/\D/g, "");
  if (/^27[1-9][0-9]{8}$/.test(n)) return `+${n}`;
  if (/^0[1-9][0-9]{8}$/.test(n)) return `+27${n.slice(1)}`;
  if (/^[6-8][0-9]{8}$/.test(n)) return `+27${n}`;
  if (/^\+\d{10,15}$/.test(p)) return p;
  if (/^[1-9]\d{9,14}$/.test(n) && p.startsWith("+")) return `+${n}`;
  return null;
}

export function cleanEmail(raw) {
  const e = String(raw ?? "").trim().toLowerCase();
  return e.includes("@") ? e : null;
}

export function isStaffEmail(email) {
  const e = cleanEmail(email);
  return !!e && STAFF_EMAILS.includes(e);
}

export function websiteAsked(site) {
  const g = site?.row?.gate_codes;
  return g !== null && g !== undefined && g !== "";
}

export function websiteWantsGate(site) {
  return Number(site?.row?.gate_codes) > 0;
}

function replyKey(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/[\p{Cf}]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** yes | no | ambiguous. Ambiguous must not change a preference. */
export function parseGateReply(text) {
  const key = replyKey(text);
  if (!key) return "ambiguous";
  const yes = YES_EXACT.has(key) || (/^(yes|ja|yebo)\b/.test(key) && key.split(" ").length <= 4);
  const no = NO_EXACT.has(key) || (/^(no|nee|nope)\b/.test(key) && key.split(" ").length <= 4);
  if ((yes && no) || (/\b(yes|ja|yebo)\b/.test(key) && /\b(no|nee|nope)\b/.test(key))) return "ambiguous";
  if (yes) return "yes";
  if (no) return "no";
  return "ambiguous";
}

export function identityOf({ customerId, phone, email } = {}) {
  return {
    customerId: customerId ? String(customerId) : null,
    phone: normalisePhone(phone),
    email: cleanEmail(email),
  };
}

export function rowMatches(row, id) {
  if (!row || !id) return false;
  if (id.customerId && row.spacebring_customer_id && row.spacebring_customer_id === id.customerId) return true;
  if (id.phone && row.phone_e164 && row.phone_e164 === id.phone) return true;
  if (id.email && row.email && String(row.email).toLowerCase() === id.email) return true;
  return false;
}

export function shouldAskGate({ pref, site, firstBooking, staff, test }) {
  if (test || staff) return false;
  if (pref && (pref.needs_gate_access === true || pref.needs_gate_access === false)) return false;
  if (websiteAsked(site)) return false;
  return firstBooking === true;
}

export function shouldAutoGate({ pref, site, staff, test }) {
  if (test || staff) return false;
  if (websiteWantsGate(site)) return true;
  return pref?.needs_gate_access === true;
}

export function withGateAsk(vars) {
  if (!vars || typeof vars !== "object") return vars;
  const extra = String(vars.arrival_extra ?? "");
  if (extra.includes("Reply YES")) return vars;
  return { ...vars, arrival_extra: `${extra} ${GATE_ASK}`.replace(/\s+/g, " ").trim() };
}

export function preferenceEnqueueBody(b, person, opts = {}) {
  if (!b?.id) return null;
  const first = String(person?.first_name || person?.name || "Guest").trim().split(" ")[0] || "Guest";
  const last = String(person?.last_name || person?.surname || "Guest").trim() || "Guest";
  return {
    mode: "enqueue",
    booking_ref: String(b.id),
    source: opts.source || "preference",
    start_date: opts.start_date,
    end_date: opts.end_date,
    people: [{
      first_name: first,
      last_name: last,
      phone: person?.phone || person?.phoneNumber || "",
      email: person?.email || "",
    }],
    hold_for_confirmation: opts.hold !== false,
    is_test: opts.is_test === true,
  };
}

function dateKey(d) {
  return new Date(new Date(d).getTime() + 2 * 3600000).toISOString().slice(0, 10);
}

export function bookingDates(b) {
  return { start_date: dateKey(b.startDate), end_date: dateKey(b.endDate) };
}

async function prefRows(c) {
  const { data, error } = await c.from("member_gate_preferences").select("*");
  if (error) throw new Error(`member_gate_preferences: ${error.message}`);
  return data ?? [];
}

export async function lookupPreference(c, ident) {
  const id = identityOf(ident);
  if (!id.customerId && !id.phone && !id.email) return null;
  const rows = await prefRows(c);
  const hits = rows.filter((r) => rowMatches(r, id));
  if (!hits.length) return null;
  hits.sort((a, b) => String(b.updated_at || b.answered_at || "").localeCompare(String(a.updated_at || a.answered_at || "")));
  return hits[0];
}

export async function savePreference(c, ident, needs, source) {
  const id = identityOf(ident);
  if (!id.customerId && !id.phone && !id.email) throw new Error("preference needs a member id, phone or email");
  const now = new Date().toISOString();
  const existing = await lookupPreference(c, id);
  const patch = {
    needs_gate_access: needs === true,
    source: source || "unknown",
    answered_at: now,
    updated_at: now,
    spacebring_customer_id: id.customerId || existing?.spacebring_customer_id || null,
    phone_e164: id.phone || existing?.phone_e164 || null,
    email: id.email || existing?.email || null,
  };
  if (existing?.id) {
    const { error } = await c.from("member_gate_preferences").update(patch).eq("id", existing.id);
    if (error) throw new Error(error.message);
    return { ...existing, ...patch };
  }
  const { data, error } = await c.from("member_gate_preferences").insert(patch).select("*").maybeSingle();
  if (error) throw new Error(error.message);
  return data ?? patch;
}

function voucherMatches(row, id, bookingRef) {
  if (!row || row.is_test === true) return false;
  if (String(row.booking_ref || "").startsWith("TEST-")) return false;
  if (bookingRef && row.booking_ref === bookingRef) return false;
  if (["cancelled", "canceled"].includes(String(row.status || "").toLowerCase())) return false;
  if (id.customerId && row.spacebring_customer_id === id.customerId) return true;
  if (id.phone && normalisePhone(row.contact_phone) === id.phone) return true;
  if (id.email && cleanEmail(row.contact_email) === id.email) return true;
  return false;
}

export async function isFirstBooking(c, ident, bookingRef, websiteRef) {
  const id = identityOf(ident);
  const { data } = await c.from("wa_wifi_vouchers").select("booking_ref,spacebring_customer_id,contact_phone,contact_email,status,is_test");
  const prior = (data ?? []).some((r) => voucherMatches(r, id, bookingRef));
  if (prior) return false;
  for (const table of ["desk_day_bookings", "boardroom_bookings"]) {
    const { data: rows } = await c.from(table).select("email,phone,spacebring,status,reference");
    for (const r of rows ?? []) {
      const otherId = r?.spacebring?.booking_id;
      if (bookingRef && otherId === bookingRef) continue;
      if (websiteRef && r.reference === websiteRef) continue;
      if (["cancelled", "released", "clash"].includes(String(r.status || ""))) continue;
      if (id.email && cleanEmail(r.email) === id.email) return false;
      if (id.phone && normalisePhone(r.phone) === id.phone) return false;
    }
  }
  return true;
}

export async function upcomingPaidBookings(c, ident, now = new Date()) {
  const id = identityOf(ident);
  const { data } = await c.from("wa_wifi_vouchers").select("*");
  return (data ?? []).filter((r) => {
    if (r.is_test === true || String(r.booking_ref || "").startsWith("TEST-")) return false;
    if (!voucherMatches(r, id, null) && !(
      (id.customerId && r.spacebring_customer_id === id.customerId) ||
      (id.phone && normalisePhone(r.contact_phone) === id.phone) ||
      (id.email && cleanEmail(r.contact_email) === id.email)
    )) return false;
    if (!["paid", "free"].includes(String(r.payment_state || ""))) return false;
    if (["cancelled", "canceled", "revoked", "revoke_requested", "skipped"].includes(String(r.status || ""))) return false;
    if (r.booking_end && new Date(r.booking_end) <= now) return false;
    return true;
  });
}
