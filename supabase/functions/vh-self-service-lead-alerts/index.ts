// vh-self-service-lead-alerts
// Staff-only email alerts for new website, Google Ads and self-service leads.
// Instant alert on every new website / google_ads / spacebring_self_service lead.
// Repeat bookings stay on the 18:00 SAST digest only.
// Phase 0 (17 Dec 2026): WhatsApp leads get the instant alert and count in the
// digest; mode "watchdog" emails when WhatsApp or the Spacebring ingest goes quiet.
// Recipients come from one wa_settings key: self_service_lead_alert_emails.
// Auth: x-vh-key must equal wifi_fn_key. Never messages a client number.
// The subject carries the client's name. Phone and email stay out of the subject.
// A Spacebring lookup runs only when the lead row has no name, or no email and
// no phone. Lookup failure becomes "Unknown" and still sends the alert.

import { createClient } from "npm:@supabase/supabase-js@2";
import {
  applyInvoice,
  buildStaffLeadAlert,
  contactFromSpacebring,
  detailsFromBoardroom,
  detailsFromDeskDay,
  detailsFromSpacebring,
  fullName,
  invoicePath,
  localRef,
  mergeContact,
  money,
  offering,
  spacebringLookupPath,
} from "./_self_service_lead_alert.js";

const FROM = "The Village Hub <hello@villagehub.co.za>";
const SETTING_KEY = "self_service_lead_alert_emails";
const SB_BASE = "https://api.spacebring.com";
const ADMIN_LEADS = "https://www.villagehub.co.za/admin/leads";

const j = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });

function sastNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Johannesburg",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

function sbc() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function esc(s: string) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function recipientsFrom(value: unknown): string[] {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const raw = v.emails ?? v.to ?? v.value ?? value;
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,;]+/) : [];
  const emails = list.map((x) => String(x || "").trim().toLowerCase()).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
  return emails.length ? [...new Set(emails)] : ["hello@villagehub.co.za"];
}

async function sendResend(opts: { to: string[]; subject: string; text: string; html: string }) {
  const key = (Deno.env.get("RESEND_API_KEY") || "").trim();
  if (!key) return { ok: false as const, error: "missing_resend_key" };
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to: opts.to, subject: opts.subject, text: opts.text, html: opts.html }),
  });
  const rj = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false as const, error: String((rj as any)?.message || (rj as any)?.error || res.status).slice(0, 400) };
  }
  return { ok: true as const, id: String((rj as any)?.id || "") };
}

function lineFor(row: any) {
  return `${fullName(row)} · ${offering(row)} · ${row.source} · ${money(row)} · ${row.external_ref || row.source_detail || ""}`.trim();
}

function sbAuthHeader(): string | null {
  const id = (Deno.env.get("SPACEBRING_CLIENT_ID") || "").trim();
  const sec = (Deno.env.get("SPACEBRING_CLIENT_SECRET") || "").trim();
  if (!id || !sec) return null;
  return `Basic ${btoa(`${id}:${sec}`)}`;
}

// Best-effort. Never throws. Returns null when the record cannot be read.
async function sbGet(path: string | null) {
  try {
    const auth = sbAuthHeader();
    if (!path || !auth) return null;
    const res = await fetch(`${SB_BASE}${path}`, {
      headers: { authorization: auth, accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

async function localBooking(sb: any, lead: any) {
  const ref = localRef(lead && lead.external_ref);
  if (!ref) return null;
  const table = ref.kind === "boardroom" ? "boardroom_bookings" : "desk_day_bookings";
  const cols = ref.kind === "boardroom"
    ? "room_title, room_key, starts_at, ends_at, guests, company_name, company_vat, catering, catering_notes, notes, status, amount_ex_vat, amount_incl_vat, spacebring"
    : "product_title, product, starts_at, ends_at, company_name, company_vat, notes, status, amount_ex_vat, amount_incl_vat, spacebring";
  const query = sb.from(table).select(cols);
  const { data, error } = /^[0-9a-f-]{36}$/i.test(ref.key)
    ? await query.or(`id.eq.${ref.key},reference.eq.${ref.key}`).limit(1)
    : await query.eq("reference", ref.key).limit(1);
  if (error || !data || !data[0]) return null;
  return ref.kind === "boardroom" ? detailsFromBoardroom(data[0]) : detailsFromDeskDay(data[0]);
}

// Reads the booking or plan for the email only. A failure leaves the lead
// as it was stored. Nothing here writes a booking or sends mail.
async function leadForAlert(sb: any, lead: any) {
  try {
    let booking = await localBooking(sb, lead);
    let contact = null;
    if (!booking) {
      const raw = await sbGet(spacebringLookupPath(lead && lead.external_ref));
      if (raw) {
        contact = contactFromSpacebring(raw);
        booking = detailsFromSpacebring(raw, lead);
      }
    }
    if (booking && booking.invoiceId && !booking.invoiceNumber) {
      const invoice = await sbGet(invoicePath(booking.invoiceId));
      if (invoice) booking = applyInvoice(booking, invoice);
    }
    const merged = contact ? mergeContact(lead, contact) : lead;
    return { ...merged, booking: booking || null };
  } catch {
    return lead;
  }
}

const MIRROR_SOURCES = ["spacebring_self_service", "repeat_booking"];
const SOURCE_LABELS: Record<string, string> = {
  whatsapp: "WhatsApp",
  website: "Website",
  google_ads: "Google Ads",
  gbp: "Google Business Profile",
  email: "Email",
  referral: "Referral",
  walk_in: "Walk-in",
  spacebring: "Spacebring",
  zoho: "Zoho",
  other: "Other",
  spacebring_self_service: "Self-service",
  repeat_booking: "Repeat booking",
};

function isInternal(r: any) {
  const email = String(r?.email || "").toLowerCase();
  const name = `${r?.first_name || ""} ${r?.last_name || ""}`;
  return /@(brick-field|villagehub)\.co\.za$/.test(email) || /\btest\b/i.test(name);
}

function ageText(iso: string) {
  const h = (Date.now() - new Date(iso).getTime()) / 36e5;
  if (!Number.isFinite(h) || h < 0) return "just now";
  if (h < 48) return `${Math.max(1, Math.round(h))} h`;
  return `${Math.round(h / 24)} days`;
}

// Silence watchdog. WhatsApp: no webhook event for longer than the allowed
// gap (24 h; 66 h on a Monday so a quiet weekend does not alarm). Spacebring:
// the 15-minute ingest has not run cleanly for over 2 hours. One email per
// problem per 24 hours, to wa_settings.lead_watchdog_emails.
async function watchdog(sb: any, dry: boolean) {
  const now = new Date();
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Johannesburg", weekday: "short" }).format(now);
  const waLimitH = weekday === "Mon" ? 66 : 24;
  const problems: string[] = [];
  const keys: string[] = [];

  const { data: wa } = await sb.from("wa_webhook_events").select("received_at").order("received_at", { ascending: false }).limit(1);
  const waLast = wa && wa[0] ? new Date(wa[0].received_at) : null;
  const waGapH = waLast ? (now.getTime() - waLast.getTime()) / 36e5 : Infinity;
  if (waGapH > waLimitH) {
    problems.push(`WhatsApp: nothing has reached the system for ${Number.isFinite(waGapH) ? Math.round(waGapH) + " hours" : "ever"} (last event ${waLast ? waLast.toISOString() : "none"}). Send a test message to 063 260 3513; if no row appears in /admin/leads, check the Meta webhook subscription.`);
    keys.push("wa");
  }

  const { data: cur } = await sb.from("wa_settings").select("value").eq("key", "spacebring_lead_ingest_cursor").maybeSingle();
  const c = cur?.value || {};
  const lastRun = c.last_run_at ? new Date(c.last_run_at) : null;
  const sbGapH = lastRun ? (now.getTime() - lastRun.getTime()) / 36e5 : Infinity;
  if (sbGapH > 2 || (c.last_status && c.last_status !== "ok")) {
    problems.push(`Spacebring: the booking ingest last ran ${lastRun ? lastRun.toISOString() : "never"} with status "${c.last_status || "unknown"}". New bookings are not reaching the lead tracker.`);
    keys.push("sb");
  }

  const { data: stRow } = await sb.from("wa_settings").select("value").eq("key", "lead_watchdog_state").maybeSingle();
  const state = stRow?.value || {};
  const key = keys.join("+");
  const recently = state.last_key === key && state.last_at && (now.getTime() - new Date(state.last_at).getTime()) < 24 * 36e5;

  if (!problems.length) {
    if (!dry && state.last_key) {
      await sb.from("wa_settings").upsert({ key: "lead_watchdog_state", value: { last_key: "", last_at: null, cleared_at: now.toISOString() } });
    }
    return { ok: true, mode: "watchdog", healthy: true, wa_gap_h: Math.round(waGapH * 10) / 10, sb_gap_h: Math.round(sbGapH * 10) / 10 };
  }
  if (dry || recently) {
    return { ok: true, mode: "watchdog", healthy: false, problems, sent: false, reason: dry ? "dry" : "already alerted in the last 24 h" };
  }
  const { data: toRow } = await sb.from("wa_settings").select("value").eq("key", "lead_watchdog_emails").maybeSingle();
  const to = toRow ? recipientsFrom(toRow.value) : ["marius@brick-field.co.za", "hello@villagehub.co.za"];
  const subject = `Lead capture check: ${keys.map((k) => (k === "wa" ? "WhatsApp quiet" : "Spacebring ingest stalled")).join(", ")}`;
  const text = `The lead watchdog found a possible capture gap.\n\n${problems.map((p) => `• ${p}`).join("\n")}\n\n${ADMIN_LEADS}`;
  const html = `<p>The lead watchdog found a possible capture gap.</p><ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul><p><a href="${ADMIN_LEADS}">Open the lead tracker</a></p>`;
  const sent = await sendResend({ to, subject, text, html });
  if (sent.ok) {
    await sb.from("wa_settings").upsert({ key: "lead_watchdog_state", value: { last_key: key, last_at: now.toISOString() } });
  }
  return { ok: sent.ok, mode: "watchdog", healthy: false, problems, sent: sent.ok, error: sent.ok ? undefined : sent.error };
}

Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return j({ ok: false, error: "POST only" }, 405);
    const sb = sbc();
    const { data: fk } = await sb.rpc("wifi_get_secret", { p_name: "wifi_fn_key" });
    const key = req.headers.get("x-vh-key") ?? "";
    if (!fk || key.length !== String(fk).length || key !== fk) return j({ ok: false, error: "unauthorised" }, 401);

    const b = await req.json().catch(() => ({}));
    const mode = String(b.mode || "");
    if (!["alert", "digest", "dry_run", "test", "backfill", "watchdog"].includes(mode)) {
      return j({ ok: false, error: "mode must be alert, digest, dry_run, test, backfill or watchdog" }, 400);
    }

    const { data: settingRow } = await sb.from("wa_settings").select("value").eq("key", SETTING_KEY).maybeSingle();
    const to = recipientsFrom(settingRow?.value);
    const sast = sastNow();

    if (mode === "backfill") {
      const { data, error } = await sb.rpc("backfill_self_service_leads");
      if (error) return j({ ok: false, error: error.message }, 500);
      return j({ ok: true, mode, result: data });
    }

    if (mode === "watchdog") {
      return j(await watchdog(sb, b.dry === true));
    }

    if (mode === "alert") {
      const id = String(b.lead_id || "");
      if (!id) return j({ ok: false, error: "lead_id required" }, 400);
      const { data: stored, error } = await sb.from("leads").select("id, first_name, last_name, company, email, phone, product, source, source_detail, external_ref, won_value_zar, created_at, utm_source, utm_medium, utm_campaign, landing_page").eq("id", id).maybeSingle();
      if (error) return j({ ok: false, error: error.message }, 500);
      if (!stored) return j({ ok: false, error: "lead not found" }, 404);
      const lead = await leadForAlert(sb, stored);
      let mail;
      try {
        mail = buildStaffLeadAlert(lead);
      } catch {
        mail = buildStaffLeadAlert(stored);
      }
      if (b.dry === true) {
        return j({ ok: true, mode, dry: true, subject: mail.subject, text: mail.text, to_count: to.length });
      }
      const sent = await sendResend({ to, subject: mail.subject, text: mail.text, html: mail.html });
      return j({ ok: sent.ok, mode, resend_id: sent.ok ? sent.id : null, error: sent.ok ? undefined : sent.error, to_count: to.length, subject: mail.subject });
    }

    const start = `${sast.date}T00:00:00+02:00`;
    const end = `${sast.date}T23:59:59.999+02:00`;
    const { data: rows, error } = await sb
      .from("leads")
      .select("id, first_name, last_name, product, source, source_detail, external_ref, won_value_zar, created_at, utm_source, utm_medium, utm_campaign, email")
      .gte("created_at", start)
      .lte("created_at", end)
      .order("created_at", { ascending: true });
    if (error) return j({ ok: false, error: error.message }, 500);
    const list = (rows || []).filter((r) => !isInternal(r));
    const neu = list.filter((r) => r.source === "spacebring_self_service");
    const rep = list.filter((r) => r.source === "repeat_booking");
    const enq = list.filter((r) => !MIRROR_SOURCES.includes(r.source));
    const bySource: Record<string, number> = {};
    for (const r of enq) bySource[r.source] = (bySource[r.source] || 0) + 1;
    const sourceText = Object.keys(bySource).length
      ? Object.entries(bySource).map(([k, v]) => `${SOURCE_LABELS[k] || k} ${v}`).join(", ")
      : "none";

    const { data: openRows } = await sb
      .from("leads")
      .select("id, first_name, last_name, product, source, created_at, first_response_at, email")
      .in("status", ["new", "contacted", "viewing_booked", "quoted"])
      .not("source", "in", `(${MIRROR_SOURCES.join(",")})`)
      .limit(500);
    const open = (openRows || []).filter((r) => !isInternal(r));
    const unanswered = open.filter((r) => !r.first_response_at)
      .sort((a, b2) => new Date(a.created_at).getTime() - new Date(b2.created_at).getTime());
    const oldest = unanswered[0];
    const oldestText = oldest ? `${fullName(oldest)} (${SOURCE_LABELS[oldest.source] || oldest.source}, ${ageText(oldest.created_at)})` : "none";

    const subject = `Lead digest ${sast.date}: ${enq.length} new enquiries, ${neu.length} self-service, ${rep.length} repeat`;
    const lines = list.length ? list.map((r) => `• ${lineFor(r)}`).join("\n") : "No leads of any kind were recorded today (WhatsApp, website, Google Ads or Spacebring).";
    const summary = [
      `New enquiries: ${enq.length} (${sourceText})`,
      `New self-service bookings: ${neu.length}`,
      `Repeat bookings: ${rep.length}`,
      `Open enquiries: ${open.length}. Never answered: ${unanswered.length}. Oldest unanswered: ${oldestText}.`,
    ];
    const text = `Village Hub lead digest for ${sast.date} (Africa/Johannesburg).\n\n${summary.join("\n")}\n\n${lines}\n\n${ADMIN_LEADS}`;
    const html = `<p>Village Hub lead digest for <strong>${esc(sast.date)}</strong> (Africa/Johannesburg).</p><p>${summary.map(esc).join("<br>")}</p><pre style="font-family:inherit;white-space:pre-wrap">${esc(lines)}</pre><p><a href="${ADMIN_LEADS}">Open the lead tracker</a></p>`;
    const web = enq;

    if (mode === "dry_run") {
      return j({ ok: true, mode, date: sast.date, new_count: neu.length, new_enquiries_count: web.length, repeat_count: rep.length, to_count: to.length, subject });
    }

    const sent = await sendResend({
      to,
      subject: mode === "test" ? `[TEST] ${subject}` : subject,
      text,
      html,
    });
    return j({
      ok: sent.ok,
      mode,
      date: sast.date,
      new_count: neu.length,
      new_enquiries_count: web.length,
      repeat_count: rep.length,
      to_count: to.length,
      resend_id: sent.ok ? sent.id : null,
      error: sent.ok ? undefined : sent.error,
    });
  } catch (err) {
    return j({ ok: false, error: String((err as Error).message || err).slice(0, 400) }, 500);
  }
});
