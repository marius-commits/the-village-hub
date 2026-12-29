// wifi-booking-voucher v25 (17 Dec 2026, Claude for Marius): Kisi door access link for paid desk bookings (_kisi.js).
//   One Kisi group link per booking, valid from 1 hour before to 1 hour after, in the confirmation email (DOOR ACCESS box)
//   and appended to the Wi-Fi WhatsApp variable. Gated by wifi_booking_config.kisi.mode (off | dry_run | live); off by default.
//   Cancelled booking: the link is deleted at Kisi. A Kisi failure never holds the confirmation (the Village app still opens the door).
//   Key: Vault kisi_api_key. {"mode":"kisi_probe"} checks the key and group without creating anything.
// wifi-booking-voucher v24 (14 Dec 2026, HD-91): estate gate codes in the "Booking confirmed" email, and in the existing Wi-Fi WhatsApp (appended to the code variable) when a pass is ready.
// TEST- rows are not in Spacebring: the confirmation is built from the stored voucher and sent only to the configured test recipients.
// wifi-booking-voucher v23 (10 Dec 2026, Claude): ONE customer email per booking.
//   The Wi-Fi email is now the "Booking confirmed" email: full booking details + Wi-Fi code + menu link
//   (_confirmation_email.js). The website no longer sends its own confirmation for paid bookings.
//   - Email is composed at send time from the live Spacebring booking and, for website bookings, the
//     desk_day_bookings / boardroom_bookings row. Rows queued by the legacy v20 poller get the new email too.
//   - Dedupe: wa_wifi_vouchers claim (pending -> sending) + Resend Idempotency-Key vh-confirm-<booking id>,
//     which the website's fallback shares. If the website already confirmed, only the Wi-Fi code is sent.
//   - A website hold whose invoice is paid is processed on the next sweep (5 min), not only after the
//     website retitles it (15 min).
//   - Every customer email is BCC'd to hello@ (Marius, 10 Dec 2026).
//   - A failed WhatsApp no longer blocks the email. A cancelled booking no longer gets a queued email.
// v22 (9 Dec 2026, Hub Desk: Wi-Fi email View menu link -> MENU_URL) / v21 (9 Dec 2026, Claude): 24/7 server-side pipeline.
//   Mode "sweep" (pg_cron every 5 min, 24/7): REST poll of recent Spacebring bookings (location, last 48h, paged)
//     + re-check of awaiting_payment rows by booking id (invoice-billed bookings: Spacebring has no invoice.paid webhook)
//     + held WhatsApp dispatch + queued Wi-Fi emails SENT via Resend from hello@villagehub.co.za (gated: email_send_enabled)
//     + watchdog: email hello@ when a paid/free booking has no delivered code after 15 min (gated: alerts_enabled)
//     + error/summary log in public.wifi_events_log.
//   Webhook: payload is a trigger only; the booking is re-fetched from the Spacebring REST API (source of truth) before
//     processing, so a thin payload can never create a wrong "skipped" row.
//   FIX: dry_run is now read-only end to end (v20 left awaiting_payment rows stuck in "minting" after a dry run).
//   Retry: stale "minting" rows (>10 min, attempts < 3) are retried; WhatsApp dedupe on client_ref and Resend
//     Idempotency-Key stop double sends.
// v20 (9 Dec 2026: Wi-Fi email: Village Table + View menu link, no "Kind regards,"/"Warm regards, Christel" sign-off, <br><br> spacing) / v16 (7 Dec: same-day retroactive ended bookings are flagged needs_manual for the team instead of a silent skip; already-skipped past rows stay skipped and are not resent; Village Drifter / hot-desk bookings use the 1Day desk package, not Boardroom) / v15 (1 Dec: invoice-method codes only when Spacebring invoice is actually paid / amount due 0; unpaid stays awaiting_payment and is re-checked on poll; no invoice_counts_as_paid bypass) / v11 (28 Nov: skip website HOLD unpaid bookings) / v9 (27 Nov: PAID-ONLY, Svix-signed Spacebring webhook, WhatsApp+email both, Wi-Fi codes exempt from send window, resource-name cache) / v7 (12:50 GO-LIVE: single-call poll mode with posted Spacebring bookings, go_live_at cutoff, claim-row idempotency, dispatch of held WhatsApps) / v6 / v5 / v4 / v3 / v2 — Hub Desk, 23 Nov 2026.

// Every Spacebring booking (rooms, boardroom, chamber, desks, day passes) -> one Ruijie Wi-Fi voucher
// (idempotent on booking id, table public.wa_wifi_vouchers) -> WhatsApp from +27 63 260 3513 (approved
// template) if there is a phone, plus email from hello@villagehub.co.za when the booker has one.
//
// Gates (public.wa_settings key wifi_booking_config):
//   mint_enabled=false -> no Ruijie code is created for a real booking (row is planned as dry_run)
//   live_send=false    -> nothing is sent to a client; message text is stored only
//   email_send_enabled -> v21: this function sends queued emails via Resend (else they stay pending for an outside sender)
//   alerts_enabled     -> v21: watchdog emails hello@ about stuck paid bookings
// Secrets: Supabase Vault via public.wifi_get_secret (ruijie_appid, ruijie_secret, ruijie_group_id, wifi_fn_key,
// resend_api_key, spacebring_webhook_secret); env wins if set. Spacebring API creds: env SPACEBRING_CLIENT_ID/SECRET
// (project secret) or vault. WhatsApp token via wa_get_secret. Never returns or logs a secret.
//
// Input (POST JSON; header x-vh-key or ?key= must equal the vault wifi_fn_key, or service-role bearer, or Svix-signed):
//   {"mode":"sweep"}                         v21 ROUTINE ENTRY POINT (pg_cron every 5 min, 24/7)
//   Spacebring webhook body {type:"booking.*", ...}   (direct Svix, or forwarded by vh-spacebring-webhook with x-vh-key)
//   {"mode":"poll","bookings":[...]}          legacy: bookings posted by an outside poller
//   {"mode":"dispatch"} / {"mode":"send_emails"} / {"mode":"watchdog"}
//   {"mode":"test","booking":{...},"mint":true}  end-to-end test to the test recipients only
//   {"mode":"template_status"}
//   any mode + "dry_run":true                 never mints, never sends, writes nothing
import { createClient } from "npm:@supabase/supabase-js@2";
import { alreadyConfirmed, confirmationEmail, describeBooking, gateEnqueueBody, validityText, websiteReference, wifiOnlyEmail, withGateCode } from "./_confirmation_email.js";
import { accessWindow, createLink, deleteLink, kisiApplies, kisiSettings, linkName, probe as kisiProbe, windowText, withDoorLink } from "./_kisi.js";
import { bookingDates, isFirstBooking, isStaffEmail, lookupPreference, parseGateReply, preferenceEnqueueBody, savePreference, shouldAskGate, shouldAutoGate, upcomingPaidBookings, websiteAsked, websiteWantsGate, withGateAsk } from "./_gate_pref.js";

const VERSION = "v26";
const GATE_FN_URL = "https://lcrjcdlydlfrohtppmky.supabase.co/functions/v1/gate-code";
const GATE_WAIT_MS = 16 * 60 * 1000;
const GATE_BAD = new Set(["failed", "cancelled", "manual"]);
const TZ = "Africa/Johannesburg";
const PHONE_ID = "1433234323205615";
const WABA_ID = "967974709349129";
const GRAPH = "https://graph.facebook.com/v21.0";
const RJ_FIXED = "d63dss0a81e4415a889ac5b78fsc904a";
const SKIP_TYPES = ["equipment", "parkingLot"];
const LOCATION_REF = "e54f9f0c-df10-4943-aadc-fd378c74bd11";
const HELLO = "hello@villagehub.co.za";
const DEFAULT_SSID = "The Village Hub Guest";
const DONE_STATUSES = ["sent", "skipped", "needs_manual", "cancelled", "revoked", "revoke_requested", "awaiting_payment"];
const CANCELLED = ["cancelled", "canceled", "declined", "rejected"];

type U = { name?: string; surname?: string; email?: string; phoneNumber?: string };
type Booking = {
  id: string; createDate?: string; startDate: string; endDate: string; status?: string; title?: string;
  metadata?: Record<string, unknown>; quantity?: number; seats?: number;
  resource?: { title?: string; type?: string };
  customer?: { id?: string; user?: U; title?: string; company?: { title?: string } };
  userOwner?: U; attendees?: Array<{ user?: U }>;
  resourceRef?: string; resourceType?: string; paymentCategory?: string; paymentType?: string;
  payments?: Array<any>; payment?: any; price?: any;
};
type Site = { kind: "desk" | "boardroom"; row: any } | null;

/** Payment state from either a Spacebring API booking (payments[], paymentCategory) or a webhook booking (payment{}). */
function paymentState(b: Booking): { state: "paid" | "free" | "invoice" | "awaiting"; detail: string } {
  const cat = String(b.paymentCategory ?? "").toLowerCase();
  const pt = String(b.paymentType ?? "").toUpperCase();
  const list: any[] = Array.isArray(b.payments) ? b.payments : (b.payment ? [b.payment] : []);
  const charges = list.filter((x) => (x?.transactionType ?? "charge") === "charge");
  const typeOf = (x: any) => String(x?.method?.type ?? x?.type ?? "").toLowerCase();
  const ok = charges.find((x) => String(x?.status ?? "").toLowerCase() === "succeeded");
  if (ok) {
    const t = typeOf(ok);
    if (t === "invoice") return { state: "invoice", detail: "billed to invoice (marked succeeded)" };
    return { state: "paid", detail: `paid: ${t || cat || "?"}` };
  }
  if (cat === "free" || pt === "PAYMENT_TYPE_FREE") return { state: "free", detail: "free booking" };
  const amt = (x: any) => Number(x?.amount ?? x?.price?.money?.grossAmount ?? NaN);
  if (charges.length === 0 && !b.price && !cat && !pt && !b.payment) return { state: "free", detail: "no payment on booking (free)" };
  if (charges.length > 0 && charges.every((x) => amt(x) === 0)) return { state: "free", detail: "zero amount" };
  const last = charges[charges.length - 1];
  if (cat === "invoice" || typeOf(last) === "invoice") return { state: "invoice", detail: "billed to invoice (not yet paid)" };
  return { state: "awaiting", detail: `awaiting payment: ${typeOf(last) || cat || "?"} ${last?.status ?? "none"}` };
}

const SB_API = "https://api.spacebring.com";

async function spacebringAuth(c: any): Promise<string | null> {
  const id = (Deno.env.get("SPACEBRING_CLIENT_ID") || "").trim() || (await secret(c, "SPACEBRING_CLIENT_ID", "spacebring_client_id")) || "";
  const sec = (Deno.env.get("SPACEBRING_CLIENT_SECRET") || "").trim() || (await secret(c, "SPACEBRING_CLIENT_SECRET", "spacebring_client_secret")) || "";
  if (!id || !sec) return null;
  return `Basic ${btoa(`${id}:${sec}`)}`;
}

const RETRY_MS = [500, 1500, 3500];
async function spacebringFetch(c: any, path: string): Promise<{ ok: boolean; status: number; data: any }> {
  const auth = await spacebringAuth(c);
  if (!auth) return { ok: false, status: 0, data: null };
  let last = { ok: false, status: 0, data: null as any };
  for (let i = 0; i <= RETRY_MS.length; i++) {
    try {
      const r = await fetch(`${SB_API}${path}`, { headers: { authorization: auth, accept: "application/json" } });
      const d = await r.json().catch(() => null);
      last = { ok: r.ok, status: r.status, data: d };
      if (r.ok || !(r.status === 429 || r.status >= 500)) return last;
    } catch (_e) { last = { ok: false, status: 0, data: null }; }
    if (i < RETRY_MS.length) await new Promise((res) => setTimeout(res, RETRY_MS[i]));
  }
  return last;
}
async function spacebringGet(c: any, path: string): Promise<any | null> {
  const r = await spacebringFetch(c, path);
  return r.ok ? r.data : null;
}

/** v21: the full booking from Spacebring (source of truth for webhooks and awaiting re-checks). */
async function fetchBooking(c: any, id: string): Promise<Booking | null> {
  const d = await spacebringGet(c, `/resources/bookings/v1/${encodeURIComponent(id)}`);
  const b = d?.booking ?? d;
  return b && b.id ? b as Booking : null;
}

/** v23: the website's own record of this booking, by Spacebring booking id, else by the reference on the booking
 *  (the website saves the id a moment after Spacebring fires the webhook). null = made in Spacebring. */
async function websiteBooking(c: any, b: { id: string; title?: string; metadata?: Record<string, unknown> }): Promise<Site> {
  const tables = [["desk", "desk_day_bookings"], ["boardroom", "boardroom_bookings"]] as const;
  for (const [kind, table] of tables) {
    const { data, error } = await c.from(table).select("*").eq("spacebring->>booking_id", b.id).limit(1);
    if (error) throw new Error(`${table} lookup: ${error.message}`);
    if (data?.[0]) return { kind, row: data[0] };
  }
  const ref = websiteReference(b);
  if (!ref) return null;
  const [kind, table] = ref.startsWith("BR-") ? tables[1] : tables[0];
  const { data, error } = await c.from(table).select("*").eq("reference", ref).limit(1);
  if (error) throw new Error(`${table} lookup: ${error.message}`);
  const row = data?.[0];
  const other = row?.spacebring?.booking_id;
  return row && (!other || other === b.id) ? { kind, row } : null;
}

/** v23: true when a website hold's own invoice is paid. Spacebring does not link that invoice to the booking. */
async function websiteHoldPaid(c: any, b: Booking): Promise<boolean> {
  const site = await websiteBooking(c, b);
  const inv = site?.row?.spacebring?.invoice_id;
  if (!site || !inv || !["held", "confirmed"].includes(site.row.status)) return false;
  const d = await spacebringGet(c, `/billing/invoices/v1/${inv}`);
  return invoiceIsPaid(d?.invoice || d);
}

function invoiceRefsOf(b: Booking): string[] {
  const list: any[] = Array.isArray(b.payments) ? b.payments : (b.payment ? [b.payment] : []);
  const ids: string[] = [];
  for (const x of list) {
    const ref = x?.method?.invoice?.invoiceRef ?? x?.invoiceRef ?? x?.invoice?.id ?? null;
    if (ref && !ids.includes(String(ref))) ids.push(String(ref));
  }
  return ids;
}

function invoiceIsPaid(inv: any): boolean {
  if (!inv) return false;
  const status = String(inv.status || "").toLowerCase();
  if (status === "paid") return true;
  if (status === "voided" || status === "draft" || status === "uncollectible") return false;
  const remaining = Number(inv.amountRemaining ?? inv.amountDue ?? NaN);
  return Number.isFinite(remaining) && remaining <= 0;
}

/** Invoice-method bookings are paid only when the Spacebring invoice is actually paid. No blanket invoice exception. */
async function resolvePayment(c: any, b: Booking): Promise<{ state: "paid" | "free" | "invoice" | "awaiting"; detail: string }> {
  const base = paymentState(b);
  if (base.state !== "invoice") return base;
  const refs = invoiceRefsOf(b);
  if (refs.length === 0) return { state: "invoice", detail: "billed to invoice (no invoice id; not yet paid)" };
  if (!(await spacebringAuth(c))) return { state: "invoice", detail: "billed to invoice (invoice status unavailable; treating as unpaid)" };
  let sawUnpaid = false, sawPaid = false, sawOpen = false;
  for (const id of refs) {
    const d = await spacebringGet(c, `/billing/invoices/v1/${id}`);
    const inv = d?.invoice || d;
    if (!inv || !inv.status) { sawUnpaid = true; sawOpen = true; continue; }
    const status = String(inv.status || "").toLowerCase();
    if (status === "voided") continue;
    sawOpen = true;
    if (invoiceIsPaid(inv)) sawPaid = true; else sawUnpaid = true;
  }
  if (sawUnpaid) return { state: "invoice", detail: "billed to invoice (not yet paid)" };
  if (sawPaid) return { state: "paid", detail: "invoice paid" };
  return { state: "invoice", detail: sawOpen ? "billed to invoice (not yet paid)" : "billed to invoice (linked invoice voided; not yet paid)" };
}

const j = (d: unknown, s = 200) => new Response(JSON.stringify(d, null, 2), { status: s, headers: { "content-type": "application/json" } });
const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

function sast(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).filter((x) => x.type !== "literal").map((x) => [x.type, Number(x.value)]));
  return p as { year: number; month: number; day: number; hour: number; minute: number };
}
const at = (y: number, m: number, d: number, hh: number, mm = 0) => new Date(Date.UTC(y, m - 1, d, hh - 2, mm)); // SAST = UTC+2, no DST
const dayText = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(d);
const sastStamp = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

/** WhatsApp window 08:00–19:00 SAST. Returns the next allowed instant >= t. */
function nextWaSlot(t: Date, startH: number, endH: number): Date {
  const p = sast(t);
  if (p.hour >= startH && p.hour < endH) return t;
  if (p.hour < startH) return at(p.year, p.month, p.day, startH);
  const n = new Date(at(p.year, p.month, p.day, 12).getTime() + 86400000); const q = sast(n);
  return at(q.year, q.month, q.day, startH);
}

function spaceName(b: Booking): string {
  const t = b.resource?.title ?? "";
  if (/chamber/i.test(t)) return "the Village Chamber";
  if (/boardroom/i.test(t)) return "the Village Boardroom";
  if (b.resource?.type === "hotDesk") return "a hot desk";
  return t.replace(/\s*-\s*R[\d,]+.*$/, "").replace(/[^\p{L}\p{N} ()&-]/gu, "").replace(/\s+/g, " ").trim() || "your space";
}

function cleanPhone(p: unknown): string {
  return String(p ?? "").replace(/[\p{Cf}\p{White_Space}\s]/gu, "");
}
async function normaliseWifiPhone(c: any, raw: unknown): Promise<string | null> {
  const p = cleanPhone(raw);
  if (!p) return null;
  const { data } = await c.rpc("wa_hd_norm_phone_za", { p });
  return data ?? (/^\+\d{10,15}$/.test(p) ? p : null);
}
function person(b: Booking): U { return b.userOwner ?? b.customer?.user ?? b.attendees?.[0]?.user ?? {}; }

async function secret(c: any, envName: string, vaultName: string): Promise<string | null> {
  const e = Deno.env.get(envName); if (e && e.trim()) return e.trim();
  const { data } = await c.rpc("wifi_get_secret", { p_name: vaultName });
  return typeof data === "string" && data.trim() ? data.trim() : null;
}

async function ssid(c: any): Promise<string> {
  const { data } = await c.from("wa_settings").select("value").eq("key", "wifi_ssid").maybeSingle();
  return data?.value?.value ?? DEFAULT_SSID;
}

async function authorised(req: Request, c: any): Promise<boolean> {
  const m = (req.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  const bearer = m ? m[1].trim() : "";
  const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const eq = (a: string, b: string) => a.length === b.length && a.length > 0 && [...a].every((ch, i) => ch === b[i]);
  if (bearer && eq(bearer, srk)) return true;
  const key = req.headers.get("x-vh-key") ?? new URL(req.url).searchParams.get("key") ?? "";
  const fk = await secret(c, "WIFI_FN_KEY", "wifi_fn_key");
  return !!fk && eq(key, fk);
}

/** v21: error + summary log. Never throws, never stores secrets or message bodies. */
async function logEvent(c: any, level: "info" | "warn" | "error", event: string, booking_ref: string | null, detail: Record<string, unknown> = {}, dryRun = false) {
  if (dryRun) return;
  try { await c.from("wifi_events_log").insert({ level, event, booking_ref, detail, fn_version: VERSION }); } catch (_e) { /* best effort */ }
}

// ---------- Ruijie ----------
async function ruijieToken(c: any, base: string) {
  const appid = await secret(c, "RUIJIE_APPID", "ruijie_appid");
  const sec = await secret(c, "RUIJIE_SECRET", "ruijie_secret");
  const gid = await secret(c, "RUIJIE_GROUP_ID", "ruijie_group_id");
  if (!appid || !sec || !gid) throw new Error("ruijie secrets missing");
  const r = await fetch(`${base}/service/api/oauth20/client/access_token?token=${RJ_FIXED}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ appid, secret: sec }) });
  const d = await r.json();
  if (d.code !== 0 || !d.accessToken) throw new Error(`ruijie auth code ${d.code} ${d.msg ?? ""}`);
  return { token: d.accessToken as string, gid };
}

async function mintVoucher(c: any, base: string, pkg: any, comment: string) {
  const { token, gid } = await ruijieToken(c, base);
  const r = await fetch(`${base}/service/api/open/auth/voucher/create/${gid}?access_token=${token}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ quantity: 1, profile: pkg.ruijie_profile_id, userGroupId: pkg.ruijie_user_group_id, comment }),
  });
  const d = await r.json().catch(() => ({}));
  if (d.code !== 0) throw new Error(`ruijie create code ${d.code} ${d.msg ?? ""}`);
  const pick = (o: any): any => Array.isArray(o) ? o[0] : (o?.list ? o.list[0] : (o?.voucherData ? pick(o.voucherData) : o));
  const item = pick(d.data ?? d.list ?? d.voucherData ?? d);
  let code = item?.codeNo ?? item?.voucherCode ?? item?.code ?? null;
  let uuid = item?.uuid ?? null;
  if (!code) { // fall back: find by comment in the newest vouchers
    const l = await fetch(`${base}/service/api/open/auth/voucher/getList/${gid}?pageIndex=0&pageSize=50&access_token=${token}`).then((x) => x.json()).catch(() => ({}));
    const hit = (l?.voucherData?.list ?? []).find((v: any) => v.comment === comment);
    code = hit?.voucherCode ?? null; uuid = hit?.uuid ?? null;
  }
  if (!code) throw new Error("ruijie create returned no code");
  return { code: String(code), uuid };
}

// ---------- messages ----------
function esc(x: string) { return x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
/** WhatsApp variables and preview text. The email is built in _confirmation_email.js. */
function renderWa(row: any, net: string) {
  const wifiLine = `📶 Wi-Fi network: *${net}* 🔑 Your code: *${row.voucher_code}* Connect to ${net}, then enter your code on the login page that pops up. It starts when you first log in.`;
  const vars: Record<string, string> = { first_name: row._first, booking_item: row._space, booking_date: row._date, wifi_line: wifiLine, wifi_code: String(row.voucher_code),
    arrival_info: `📶 Wi-Fi: *${net}* · 🔑 Code: *${row.voucher_code}* · 🗺️ Directions: https://maps.app.goo.gl/im2Y2uyJzdBsV9gh7`,
    arrival_info_warm: `📶 Wi-Fi: *${net}*  🔑 Code: *${row.voucher_code}*`,
    arrival_info_net: `📶 Wi-Fi: *${net}*`, arrival_extra: `🔑 Code: *${row.voucher_code}*` };
  const wa = `Hi ${vars.first_name}, welcome to The Village Hub! 🌿 We're glad you booked ${vars.booking_item} on ${vars.booking_date}. We're on the 1st Floor of The Foundry, Nooitgedacht Village, with free parking right outside and coffee, drinks and food downstairs at The Village Table. ${wifiLine} Anything you need, just reply here.`;
  return { vars, wa };
}

async function waToken(c: any) {
  const e = Deno.env.get("WA_ACCESS_TOKEN"); if (e && e.trim()) return e.trim();
  const { data } = await c.rpc("wa_get_secret", { p_name: "wa_access_token" });
  return typeof data === "string" && data.trim() ? data.trim() : null;
}

async function templateInfo(tk: string, name: string) {
  const r = await fetch(`${GRAPH}/${WABA_ID}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,language,category,parameter_format`, { headers: { authorization: `Bearer ${tk}` } });
  const d = await r.json().catch(() => ({}));
  return (d.data ?? []).filter((t: any) => t.name === name);
}

async function sendWhatsApp(c: any, to: string, vars: Record<string, string>, preview: string, clientRef: string, category: string) {
  const tk = await waToken(c); if (!tk) throw new Error("no_wa_token");
  const tMenu = (await templateInfo(tk, "vh_booking_welcome_menu")).find((t: any) => t.language === "en" && t.status === "APPROVED");
  const tW2Only = tMenu ? null : (await templateInfo(tk, "vh_booking_welcome_warm2")).find((t: any) => t.language === "en" && t.status === "APPROVED");
  const tW2 = tMenu ?? tW2Only;
  const tWarm = tW2 ?? (await templateInfo(tk, "vh_booking_welcome_warm")).find((t: any) => t.language === "en" && t.status === "APPROVED");
  const tw = tWarm ? null : (await templateInfo(tk, "vh_booking_welcome")).find((t: any) => t.language === "en" && t.status === "APPROVED");
  const tplName = tMenu ? "vh_booking_welcome_menu" : tW2Only ? "vh_booking_welcome_warm2" : tWarm ? "vh_booking_welcome_warm" : tw ? "vh_booking_welcome" : "vh_welcome_first_booking";
  const tpl = tMenu ?? tWarm ?? tw ?? (await templateInfo(tk, "vh_welcome_first_booking")).find((t: any) => t.language === "en");
  if (!tpl || tpl.status !== "APPROVED") throw new Error(`no approved Wi-Fi template (${tpl?.status ?? "missing"})`);
  if (tW2) vars = { ...vars, arrival_info: vars.arrival_info_net };
  else if (tWarm) vars = { ...vars, arrival_info: vars.arrival_info_warm };
  const order = tW2 ? ["first_name", "booking_item", "booking_date", "arrival_info", "arrival_extra"] : (tWarm || tw) ? ["first_name", "booking_item", "booking_date", "arrival_info"] : ["first_name", "booking_item", "booking_date", "wifi_line"];
  const named = String(tpl.parameter_format ?? "").toUpperCase() === "NAMED";
  if (tMenu) preview = `Hi ${clean(vars.first_name)}, welcome to The Village Hub! 🌿\n\nWe're so glad you booked ${clean(vars.booking_item)} on ${clean(vars.booking_date)}.\n\n${clean(vars.arrival_info)}\n${clean(vars.arrival_extra)}\n\n🗺️ Directions: https://maps.app.goo.gl/im2Y2uyJzdBsV9gh7\n\n📍 1st Floor, The Foundry, Nooitgedacht Village, Stellenbosch\n🚗 Free parking right outside\n☕ Coffee, drinks and food downstairs at The Village Table\n\nAnything you need, just reply here. See you soon!\n\nChristel, The Village Hub`;
  else if (tW2) preview = `Hi ${clean(vars.first_name)}, welcome to The Village Hub! 🌿\n\nWe're so glad you booked ${clean(vars.booking_item)} on ${clean(vars.booking_date)}.\n\n${clean(vars.arrival_info)}\n${clean(vars.arrival_extra)}\n\n🗺️ Directions: https://maps.app.goo.gl/im2Y2uyJzdBsV9gh7\n\n📍 1st Floor, The Foundry, Nooitgedacht Village, Stellenbosch\n🚗 Free parking right outside\n☕ Coffee is on us\n\nAnything you need, just reply here. See you soon!\n\nChristel, The Village Hub`;
  else if (tWarm) preview = `Hi ${clean(vars.first_name)}, welcome to The Village Hub! 🌿\n\nWe're so glad you booked ${clean(vars.booking_item)} on ${clean(vars.booking_date)}.\n\n${clean(vars.arrival_info)}\n\n🗺️ Directions: https://maps.app.goo.gl/im2Y2uyJzdBsV9gh7\n\n📍 1st Floor, The Foundry, Nooitgedacht Village, Stellenbosch\n🚗 Free parking right outside\n☕ Coffee is on us\n\nAnything you need, just reply here. See you soon!\n\nChristel, The Village Hub`;
  else if (tw) preview = `Hi ${clean(vars.first_name)}, welcome to The Village Hub! 🌿\n\nYour booking: ${clean(vars.booking_item)} on ${clean(vars.booking_date)}\n\n${clean(vars.arrival_info)}\n\n📍 1st Floor, The Foundry, Nooitgedacht Village, Stellenbosch\n\nAnything you need, just reply here.\n\nChristel, The Village Hub`;
  const params = order.map((k) => named ? { type: "text", parameter_name: k, text: clean(vars[k]) } : { type: "text", text: clean(vars[k]) });
  const waTo = to.replace(/^\+/, "");
  const { data: ct } = await c.from("wa_contacts").select("id").eq("phone_e164", to).maybeSingle();
  let conv: any = null;
  if (ct) ({ data: conv } = await c.from("wa_conversations").select("id").eq("contact_id", ct.id).maybeSingle());
  const { data: prior } = await c.from("wa_messages").select("id,status,wa_message_id").eq("client_ref", clientRef).limit(1).maybeSingle();
  if (prior) return { duplicate: true, wamid: prior.wa_message_id };
  let rowId: string | null = null;
  if (conv) {
    const ins = await c.from("wa_messages").insert({ conversation_id: conv.id, contact_id: ct.id, direction: "out", msg_type: "template", body: preview, status: "sending",
      sent_by_email: HELLO, send_kind: "template", template_name: tplName, template_lang: "en", client_ref: clientRef }).select("id").single();
    rowId = ins.data?.id ?? null;
  }
  const payload = { messaging_product: "whatsapp", recipient_type: "individual", to: waTo, type: "template",
    template: { name: tplName, language: { code: "en" }, components: [{ type: "body", parameters: params }] } };
  const r = await fetch(`${GRAPH}/${PHONE_ID}/messages`, { method: "POST", headers: { authorization: `Bearer ${tk}`, "content-type": "application/json" }, body: JSON.stringify(payload) });
  const d = await r.json().catch(() => ({}));
  const wamid = d?.messages?.[0]?.id ?? null;
  const now = new Date().toISOString();
  if (rowId) await c.from("wa_messages").update(wamid ? { status: "accepted", status_at: now, wa_message_id: wamid, wa_timestamp: now } : { status: "failed", status_at: now, error_code: String(d?.error?.code ?? r.status), error_detail: String(d?.error?.message ?? "send failed") }).eq("id", rowId);
  await c.from("wa_message_log").insert({ direction: "out", contact_id: ct?.id ?? null, channel: "whatsapp", category, template_name: tplName, body: preview, wa_message_id: wamid, status: wamid ? "accepted" : "failed", counts_toward_cap: false });
  if (!wamid) throw new Error(`whatsapp ${d?.error?.code ?? r.status}: ${d?.error?.message ?? "send failed"}`);
  return { wamid, template: tplName, parameter_format: named ? "NAMED" : "POSITIONAL", preview };
}

/** WhatsApp held for a gate code. codes empty: the approved template text is unchanged. */
async function sendHeldWhatsApp(c: any, r: any, codes: string[]) {
  if (!r.send_to || !r.wa_vars || r.wa_message_id) return;
  const vars = withGateCode(r.wa_vars, codes);
  try {
    const s = await sendWhatsApp(c, r.send_to, vars, r.message_text, `vhwifi|${r.booking_ref}|${r.send_to}`, "utility");
    const upd: any = { status: "sent", sent_at: new Date().toISOString(), wa_message_id: s.wamid ?? null, error: null };
    if ((s as any).preview) upd.message_text = (s as any).preview;
    if (codes.length) upd.wa_vars = vars;
    await c.from("wa_wifi_vouchers").update(upd).eq("id", r.id);
  } catch (e) {
    await c.from("wa_wifi_vouchers").update({ status: "error", error: String(e).slice(0, 300) }).eq("id", r.id);
    await logEvent(c, "error", "whatsapp_send_failed", r.booking_ref, { error: String(e).slice(0, 300) });
  }
}

// ---------- email (v21: Resend, from hello@villagehub.co.za) ----------
class ResendError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(`resend ${status}: ${message}`); this.status = status; this.code = code; }
}
async function resendSend(c: any, msg: { to: string[]; bcc?: string[]; subject: string; html: string; text: string }, idemKey: string): Promise<{ id: string }> {
  const key = await secret(c, "RESEND_API_KEY", "resend_api_key");
  if (!key) throw new Error("resend_api_key not set");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "Idempotency-Key": idemKey },
    body: JSON.stringify({ from: `The Village Hub <${HELLO}>`, to: msg.to, ...(msg.bcc?.length ? { bcc: msg.bcc } : {}), reply_to: HELLO, subject: msg.subject, html: msg.html, text: msg.text }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d?.id) throw new ResendError(r.status, String(d?.name ?? ""), String(d?.message ?? d?.name ?? "send failed").slice(0, 200));
  return { id: d.id };
}

/** v23: the email for one booking. Full confirmation, or the code alone when a confirmation has already gone out.
 *  v24: gate is set only for the combined email, and only when this booking asked for estate gate codes. */
function composeEmail(b: Booking, site: Site, v: { code: string; minutes: unknown; net: string; door?: { url: string; window: string } | null }, codeOnly = false, gate?: { jobs?: any[]; follow?: boolean; silent?: boolean }, askGate = false) {
  const d = describeBooking(b, site);
  const wifi = { network: v.net, code: String(v.code), validity: validityText(v.minutes) };
  const only = codeOnly || alreadyConfirmed(site);
  const door = v.door ?? null;
  return { ...(only ? wifiOnlyEmail(d, wifi, door) : confirmationEmail(d, wifi, gate, door, askGate ? { gate: true } : undefined)), codeOnly: only };
}

// ---------- Kisi door access (v25) ----------
/** The door link stored on a voucher row, ready for the email. null unless a live link was created. */
function doorOf(r: any): { url: string; window: string } | null {
  if (r?.kisi_status !== "created" || !r?.kisi_link_url || !r?.kisi_valid_from || !r?.kisi_valid_until) return null;
  return { url: r.kisi_link_url, window: windowText(r.kisi_valid_from, r.kisi_valid_until) };
}

/** Sets row.kisi_* for a paid booking. Reuses an existing link. Never throws: on failure the confirmation still goes. */
async function ensureDoorLink(c: any, cfg: any, b: Booking, row: any, existing: any, member: string | null, modeOverride?: string) {
  const s = kisiSettings(cfg);
  if (modeOverride) s.mode = modeOverride === "live" || modeOverride === "dry_run" ? modeOverride : "off";
  if (!kisiApplies(s, row.resource_type)) return;
  if (existing?.kisi_status === "created" && existing?.kisi_link_url) {
    for (const k of ["kisi_status", "kisi_link_id", "kisi_link_url", "kisi_valid_from", "kisi_valid_until"]) row[k] = existing[k];
    return;
  }
  const w = accessWindow(b.startDate, b.endDate, s.buffer);
  row.kisi_valid_from = w.from; row.kisi_valid_until = w.until; row.kisi_error = null;
  if (s.mode === "dry_run") { row.kisi_status = "dry_run"; return; }
  const key = await secret(c, "KISI_API_KEY", "kisi_api_key");
  if (!key) { row.kisi_status = "error"; row.kisi_error = "kisi_api_key not set"; await logEvent(c, "error", "kisi_link_failed", b.id, { error: "kisi_api_key not set" }); return; }
  try {
    const l = await createLink(key, s, { name: linkName(b.id, member, websiteReference(b)), from: w.from, until: w.until });
    row.kisi_status = "created"; row.kisi_link_id = l.id; row.kisi_link_url = l.url; row.kisi_created_at = new Date().toISOString();
  } catch (e) {
    row.kisi_status = "error"; row.kisi_error = String(e).slice(0, 300);
    await logEvent(c, "error", "kisi_link_failed", b.id, { error: String(e).slice(0, 300) });
  }
}

/** Booking cancelled: take the link away at Kisi. */
async function revokeDoorLink(c: any, r: any) {
  if (r?.kisi_status !== "created" || !r?.kisi_link_id) return;
  const key = await secret(c, "KISI_API_KEY", "kisi_api_key");
  try {
    if (!key) throw new Error("kisi_api_key not set");
    await deleteLink(key, r.kisi_link_id);
    await c.from("wa_wifi_vouchers").update({ kisi_status: "revoked", kisi_error: null }).eq("id", r.id);
  } catch (e) {
    await c.from("wa_wifi_vouchers").update({ kisi_error: `revoke failed: ${String(e).slice(0, 250)}` }).eq("id", r.id);
    await logEvent(c, "error", "kisi_revoke_failed", r.booking_ref, { error: String(e).slice(0, 300) });
  }
}

async function gateCall(c: any, body: Record<string, unknown>) {
  const key = await secret(c, "WIFI_FN_KEY", "wifi_fn_key");
  if (!key) throw new Error("wifi_fn_key missing");
  const r = await fetch(GATE_FN_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vh-key": key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d?.ok === false) throw new Error(`gate-code ${body.mode} ${r.status}: ${String(d?.error ?? "failed").slice(0, 180)}`);
  return d;
}

function isTestRef(r: { is_test?: boolean; booking_ref?: string }) {
  return r.is_test === true || String(r.booking_ref ?? "").startsWith("TEST-");
}

/** A TEST- booking has no Spacebring record. The stored voucher is enough to write the confirmation. */
function bookingFromStored(r: any): Booking {
  const name = clean(r.member_name);
  const parts = name.split(" ").filter(Boolean);
  return {
    id: String(r.booking_ref),
    startDate: r.booking_start,
    endDate: r.booking_end,
    status: "confirmed",
    createDate: r.created_at || r.minted_at,
    resource: { title: clean(r.resource_title) || "Your space", type: r.resource_type || "" },
    userOwner: { name: parts[0] || "there", surname: parts.slice(1).join(" "), email: r.contact_email, phoneNumber: r.contact_phone },
  };
}

function paidAgeMs(site: Site, now: Date, fallback?: string | null) {
  const t = site?.row?.paid_at || fallback;
  if (!t) return Number.POSITIVE_INFINITY;
  const ms = now.getTime() - new Date(t).getTime();
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

type GatePlan = { action: "none" | "wait" | "mark" | "release"; gate?: { jobs?: any[]; follow?: boolean; silent?: boolean } };

function decideGate(jobs: any[], site: Site, now: Date, paidAt?: string | null): GatePlan {
  const st = (job: any) => String(job?.status ?? "").toLowerCase();
  if (!jobs.length) return { action: "none" };
  if (jobs.every((job) => st(job) === "ready" && clean(job.code))) return { action: "mark", gate: { jobs } };
  const giveUp = jobs.some((job) => GATE_BAD.has(st(job))) || paidAgeMs(site, now, paidAt) >= GATE_WAIT_MS;
  if (!giveUp) return { action: "wait" };
  // Every pass failed, was cancelled, or needs a hand-made code: Christel is already on it, so do not promise a follow-up.
  if (jobs.every((job) => GATE_BAD.has(st(job)))) return { action: "release", gate: { silent: true } };
  return { action: "release", gate: { follow: true } };
}

/** What to do with estate gate codes on the combined email. Never throws. */
async function gatePlan(c: any, b: Booking, site: Site, now: Date, paidAt?: string | null): Promise<GatePlan> {
  try {
    const d = await gateCall(c, { mode: "status", booking_ref: b.id });
    return decideGate(Array.isArray(d?.jobs) ? d.jobs : [], site, now, paidAt);
  } catch (e) {
    await logEvent(c, "warn", "gate_status_failed", b.id, { error: String(e).slice(0, 300) });
    // Cannot see the jobs: do not hold the confirmation. Ask gate-code to send the code on its own.
    return { action: "release", gate: { follow: true } };
  }
}

/** Sends every queued booking email. Each row is claimed (pending -> sending) first so overlapping runs cannot double send;
 *  the Resend Idempotency-Key also dedupes for 24h, and is shared with the website's fallback confirmation.
 *  3 attempts, then email_status=error (watchdog alerts). */
async function sendPendingEmails(c: any, cfg: any, now: Date, dryRun: boolean) {
  const { data: rows } = await c.from("wa_wifi_vouchers").select("*")
    .eq("email_status", "pending").not("voucher_code", "is", null).limit(25);
  const due = rows ?? [];
  const keyPresent = !!(await secret(c, "RESEND_API_KEY", "resend_api_key"));
  if (dryRun || cfg.email_send_enabled !== true) {
    return { enabled: cfg.email_send_enabled === true, resend_key_present: keyPresent, pending: due.length, note: dryRun ? "dry_run: nothing sent" : "email_send_enabled=false: left for the outside sender", would_send: due.map((r: any) => ({ booking: r.booking_ref, to_masked: String(r.contact_email ?? "").replace(/^(.).*(@.*)$/, "$1•••$2"), subject: r.email_subject })) };
  }
  const res: any[] = [];
  const net = due.length ? await ssid(c) : DEFAULT_SSID;
  for (const r of due) {
    const testRow = isTestRef(r);
    if (testRow && !clean(cfg.test_email)) {
      await c.from("wa_wifi_vouchers").update({ email_status: "error", email_error: "test recipient not configured" }).eq("id", r.id);
      res.push({ booking: r.booking_ref, status: "error", error: "test recipient not configured" });
      continue;
    }
    if (!testRow && !r.contact_email) { await c.from("wa_wifi_vouchers").update({ email_status: "error", email_error: "missing address" }).eq("id", r.id); res.push({ booking: r.booking_ref, status: "error" }); continue; }
    const { data: claim, error: claimError } = await c.from("wa_wifi_vouchers").update({ email_status: "sending", updated_at: now.toISOString() }).eq("id", r.id).eq("email_status", "pending").select("id,email_attempts");
    if (claimError) {
      await logEvent(c, "error", "email_claim_failed", r.booking_ref, { error: String(claimError.message ?? claimError).slice(0, 300) });
      res.push({ booking: r.booking_ref, status: "claim_failed", error: String(claimError.message ?? claimError).slice(0, 200) });
      continue;
    }
    if (!claim || claim.length === 0) continue;
    const attempts = Number(claim[0].email_attempts ?? 0) + 1;
    try {
      // Composed now, from the live booking: also covers rows queued by the legacy poller with the old email.
      // A TEST- booking is not in Spacebring. Use the voucher row, and never the guest's own address.
      const testRow = isTestRef(r);
      const b = testRow ? bookingFromStored(r) : await fetchBooking(c, r.booking_ref);
      if (!b) throw new Error("could not fetch booking from Spacebring");
      if (CANCELLED.includes(String(b.status ?? "").toLowerCase()) || ["cancelled", "revoked", "revoke_requested"].includes(r.status)) {
        await c.from("wa_wifi_vouchers").update({ email_status: "skipped", email_error: "booking cancelled before the email went out" }).eq("id", r.id);
        res.push({ booking: r.booking_ref, status: "skipped_cancelled" });
        continue;
      }
      const site = testRow ? null : await websiteBooking(c, b);
      const v = { code: r.voucher_code, minutes: r.validity_minutes, net, door: doorOf(r) };
      const askGate = r.gate_ask === true;
      let mail = composeEmail(b, site, v, false, undefined, askGate);
      const asked = r.gate_needed === true || Number(site?.row?.gate_codes) > 0;
      const toEmail = testRow ? clean(cfg.test_email) : r.contact_email;
      const waTo = testRow ? clean(cfg.test_whatsapp) : r.send_to;
      let gateAction: "mark" | "release" | null = null;
      let plan: GatePlan | null = null;
      const gateSite: Site = testRow
        ? { kind: "desk", row: { gate_codes: 1, paid_at: r.created_at || r.minted_at || null, status: "confirmed", steps: {} } }
        : site;
      if (testRow) {
        // A failed lookup must not invent a gate section or email the guest. No jobs: an ordinary confirmation.
        try {
          const d = await gateCall(c, { mode: "status", booking_ref: b.id });
          plan = decideGate(Array.isArray(d?.jobs) ? d.jobs : [], gateSite, now, r.minted_at || r.created_at);
        } catch (e) {
          await logEvent(c, "warn", "gate_status_failed", b.id, { error: String(e).slice(0, 300) });
          plan = { action: "none" };
        }
      } else if (asked) {
        plan = await gatePlan(c, b, site, now, r.minted_at || r.created_at || site?.row?.paid_at);
      }
      if (plan && plan.action !== "none") {
        if (!mail.codeOnly && plan.action === "wait") {
          // Put the claim back. The 5-minute sweep tries again. This is not a failed attempt.
          // The Wi-Fi WhatsApp waits with the email, so the gate code can go in the same template.
          await c.from("wa_wifi_vouchers").update({ email_status: "pending", updated_at: now.toISOString() }).eq("id", r.id).eq("email_status", "sending");
          await logEvent(c, "info", "gate_wait", r.booking_ref, { age_min: Math.round(paidAgeMs(gateSite, now, r.minted_at || r.created_at) / 60000) });
          res.push({ booking: r.booking_ref, status: "waiting_for_gate" });
          continue;
        }
        if (!mail.codeOnly && plan.gate) mail = composeEmail(b, site, v, false, plan.gate, askGate);
        if (mail.codeOnly) gateAction = "release"; // the website fallback already confirmed
        else if (plan.action === "mark" || plan.action === "release") gateAction = plan.action;
      }
      const send = () => resendSend(c, { to: [toEmail], bcc: testRow || String(toEmail).toLowerCase() === HELLO ? [] : [HELLO], subject: mail.subject, html: mail.html, text: mail.text }, `${mail.codeOnly ? "vh-wifi-code" : "vh-confirm"}-${r.booking_ref}`);
      let s: { id: string | null };
      try { s = await send(); }
      catch (e) {
        // Same key, different content: a confirmation for this booking has already been accepted by Resend.
        if (!(e instanceof ResendError && e.status === 409 && e.code === "invalid_idempotent_request")) throw e;
        await logEvent(c, "warn", "confirmation_already_sent", r.booking_ref, { code_only: mail.codeOnly });
        if (mail.codeOnly || attempts > 1) s = { id: null }; // our own earlier attempt got through
        else {
          mail = composeEmail(b, site, v, true); // the website's fallback got there first
          if (asked || (testRow && plan && plan.action !== "none" && plan.action !== "wait")) gateAction = "release";
          s = await send();
        }
      }
      const upd: any = { email_status: "sent", email_sent_at: new Date().toISOString(), email_provider_id: s.id, email_attempts: attempts, email_error: null, email_subject: mail.subject, email_html: mail.html, email_text: mail.text };
      if (r.status === "email_pending") { upd.status = "sent"; upd.sent_at = upd.email_sent_at; }
      await c.from("wa_wifi_vouchers").update(upd).eq("id", r.id);
      if (gateAction === "mark") {
        try { await gateCall(c, { mode: "mark_notified", booking_ref: b.id, via: "confirmation" }); }
        catch (e) { await logEvent(c, "error", "gate_mark_failed", b.id, { error: String(e).slice(0, 300) }); }
      } else if (gateAction === "release") {
        try { await gateCall(c, { mode: "release", booking_ref: b.id }); }
        catch (e) { await logEvent(c, "error", "gate_release_failed", b.id, { error: String(e).slice(0, 300) }); }
      }
      if ((testRow || asked) && r.channel === "whatsapp" && !r.wa_message_id && waTo) {
        const codes = plan?.action === "mark"
          ? [...(plan.gate?.jobs ?? [])].sort((a, b2) => Number(a.person_index) - Number(b2.person_index)).map((j) => clean(j.code)).filter(Boolean)
          : [];
        await sendHeldWhatsApp(c, { ...r, send_to: waTo }, codes);
      }
      res.push({ booking: r.booking_ref, status: "sent", kind: mail.codeOnly ? "wifi_code_only" : "booking_confirmed" });
    } catch (e) {
      const final = attempts >= 3;
      await c.from("wa_wifi_vouchers").update({ email_status: final ? "error" : "pending", email_attempts: attempts, email_error: String(e).slice(0, 300) }).eq("id", r.id);
      await logEvent(c, final ? "error" : "warn", "email_send_failed", r.booking_ref, { attempts, error: String(e).slice(0, 300) });
      res.push({ booking: r.booking_ref, status: final ? "error" : "retry", error: String(e).slice(0, 200) });
    }
  }
  return { enabled: true, pending: due.length, results: res };
}

// ---------- watchdog (v21) ----------
/** Paid or free bookings with no delivered code 15+ minutes later, plus email failures. One alert per booking. */
async function watchdog(c: any, cfg: any, now: Date, dryRun: boolean) {
  const cutoff = new Date(now.getTime() - 15 * 60000).toISOString();
  const { data: rows } = await c.from("wa_wifi_vouchers").select("*").eq("is_test", false).lt("updated_at", cutoff).gt("booking_end", new Date(now.getTime() - 6 * 3600000).toISOString()).limit(200);
  const stuck = (rows ?? []).filter((r: any) => {
    if (r.alerted_at) return false;
    if (r.status === "error") return true;
    const paid = r.payment_state === "paid" || r.payment_state === "free";
    if (paid && !DONE_STATUSES.includes(r.status)) return true; // minting / queued / pending_send / email_pending / dry_run
    if (["error", "sending"].includes(String(r.email_status ?? "")) || (r.email_status === "pending" && cfg.email_send_enabled === true)) return true;
    return false;
  });
  const items = stuck.map((r: any) => {
    const emailStuck = ["pending", "failed", "error", "sending"].includes(String(r.email_status ?? ""));
    const waOk = r.status === "sent";
    let problem = clean(r.error ?? r.email_error ?? r.skip_reason ?? r.status).slice(0, 160);
    if (emailStuck && (waOk || !r.error)) {
      const reason = clean(r.email_error || (r.email_status === "pending" ? "still queued, not sent" : r.email_status)).slice(0, 120);
      problem = `email not sent: ${reason}`;
    }
    return { booking: r.booking_ref, member: r.member_name, resource: r.resource_title, start: r.booking_start ? sastStamp(new Date(r.booking_start)) : null, status: r.status, email_status: r.email_status, problem };
  });
  if (dryRun || cfg.alerts_enabled !== true || items.length === 0) return { enabled: cfg.alerts_enabled === true, stuck: items.length, items, note: dryRun ? "dry_run: no alert sent" : items.length ? "alerts_enabled=false: not sent" : "nothing stuck" };
  const rowsHtml = items.map((i: any) => `<tr><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(i.member ?? "?")}</td><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(i.resource ?? "")}</td><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(i.start ?? "")}</td><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(i.status ?? "")}${i.email_status ? " / email " + esc(i.email_status) : ""}</td><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(i.problem ?? "")}</td></tr>`).join("");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222"><p><strong>${items.length} paid booking${items.length > 1 ? "s have" : " has"} no Wi-Fi code delivered after 15 minutes.</strong></p><p>Please check and send the code by hand if needed (Supabase table wa_wifi_vouchers, or Ruijie).</p><table style="border-collapse:collapse;font-size:13px"><tr style="background:#F8F1E5"><th align="left" style="padding:4px 8px">Member</th><th align="left" style="padding:4px 8px">Space</th><th align="left" style="padding:4px 8px">Start</th><th align="left" style="padding:4px 8px">Status</th><th align="left" style="padding:4px 8px">Problem</th></tr>${rowsHtml}</table><p style="color:#777;font-size:12px">wifi-booking-voucher ${VERSION} watchdog, ${sastStamp(now)} SAST. Each booking is alerted once.</p></div>`;
  const text = items.map((i: any) => `${i.member ?? "?"} | ${i.resource ?? ""} | ${i.start ?? ""} | ${i.status}${i.email_status ? " / email " + i.email_status : ""} | ${i.problem}`).join("\n");
  let sent = false, err: string | null = null;
  try { await resendSend(c, { to: [HELLO], subject: `⚠️ Wi-Fi code not delivered: ${items.length} booking${items.length > 1 ? "s" : ""}`, html, text }, `vhwifi-alert-${items.map((i: any) => i.booking).sort().join(",").slice(0, 200)}`); sent = true; }
  catch (e) {
    err = String(e);
    await c.from("wa_tasks").insert({ owner: "christel", kind: "wifi_voucher_alert", priority: "high", detail: `Wi-Fi code not delivered after 15 min (alert email failed: ${err.slice(0, 120)}):\n${text}`.slice(0, 2000), due_at: now.toISOString() });
  }
  await c.from("wa_wifi_vouchers").update({ alerted_at: now.toISOString() }).in("id", stuck.map((r: any) => r.id));
  await logEvent(c, "error", "watchdog_alert", null, { count: items.length, bookings: items.map((i: any) => i.booking), email_sent: sent, error: err });
  return { enabled: true, stuck: items.length, alert_email_sent: sent, error: err, items };
}

// ---------- core ----------
async function processBooking(c: any, cfg: any, b: Booking, opts: { dryRun: boolean; test: boolean; mint: boolean; resend?: boolean; source: string; now: Date; holdPaid?: boolean; kisiMode?: string }) {
  const out: any = { booking: b.id };
  const status = (b.status ?? "confirmed").toLowerCase();
  const { data: existing } = await c.from("wa_wifi_vouchers").select("*").eq("booking_ref", b.id).maybeSingle();
  if (CANCELLED.includes(status)) {
    if (!opts.dryRun && existing) {
      await revokeDoorLink(c, existing);
      if (existing.voucher_code) await c.rpc("wa_hd_wifi_booking_cancelled", { p_booking_ref: b.id });
      else await c.from("wa_wifi_vouchers").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", existing.id);
    }
    return { ...out, action: "cancelled" };
  }
  const rtype = b.resource?.type ?? "";
  const { data: polRow } = await c.from("wa_settings").select("value").eq("key", "wifi_policy").maybeSingle();
  const excl: string[] = [...SKIP_TYPES, ...((polRow?.value?.exclude_resource_types ?? []) as string[])];
  const { data: namedRow } = await c.from("wa_settings").select("value").eq("key", "wifi_named_package_customers").maybeSingle();
  const namedIds: string[] = namedRow?.value?.customer_ids ?? [];
  const u = person(b);
  const start = new Date(b.startDate), end = new Date(b.endDate), created = new Date(b.createDate ?? opts.now.toISOString());
  const first = clean(u.name).split(" ")[0] || "there";
  const member = clean([u.name, u.surname].filter(Boolean).join(" ")) || null;

  const createdSast = sast(created), nowSast = sast(opts.now);
  const sameDayCapture = createdSast.year === nowSast.year && createdSast.month === nowSast.month && createdSast.day === nowSast.day;
  const alreadySkippedEnded = !!(existing && existing.status === "skipped" && existing.skip_reason === "booking_already_ended");

  let skip: string | null = null;
  let manual: string | null = null;
  if (excl.includes(rtype)) skip = `excluded_resource_type:${rtype}`;
  else if (end <= opts.now) {
    if (sameDayCapture && !alreadySkippedEnded) manual = "retroactive_same_day: booking was captured after it ended; flag the team, do not auto-mint or send a code";
    else skip = "booking_already_ended";
  }
  else if (b.customer?.id && namedIds.includes(b.customer.id)) manual = "member_has_named_wifi_package: give access by hand (no per-booking code)";
  if (existing && ["sent", "revoked", "revoke_requested"].includes(existing.status) && !(opts.test && opts.resend)) return { ...out, action: "already_done", status: existing.status };

  const minutes = Math.ceil((end.getTime() - start.getTime()) / 60000);
  const { data: pkg } = await c.rpc("wa_hd_wifi_package_for", { p_start: start.toISOString(), p_end: end.toISOString() });
  let pk = pkg && pkg.package_name ? pkg : null;
  const isDesk = rtype === "hotDesk" || /drifter|nomad|day\s*pass|hot\s*desk/i.test(String(b.resource?.title ?? ""));
  if (isDesk && pk?.package_name === "Boardroom") {
    const { data: deskPkg } = await c.from("wa_wifi_packages").select("*").eq("package_name", "1Day").eq("active", true).maybeSingle();
    if (deskPkg) pk = deskPkg;
  }

  const phone = u.phoneNumber ? await normaliseWifiPhone(c, u.phoneNumber) : null;
  const email = clean(u.email) || null;
  const win = cfg.wa_window ?? { start: "08:00", end: "19:00" };
  const sH = Number(String(win.start).slice(0, 2)), eH = Number(String(win.end).slice(0, 2));
  const base = new Date(Math.max(opts.now.getTime(), created.getTime()));
  let channel: "whatsapp" | "email" | "none" = phone ? "whatsapp" : email ? "email" : "none";
  let sendAfter = base;
  let note = "";
  const exempt = cfg.wifi_send_window_exempt !== false;
  if (channel === "whatsapp" && !exempt) {
    const slot = nextWaSlot(base, sH, eH);
    if (slot.getTime() > base.getTime()) {
      if (slot >= start) { if (email) { channel = "email"; note = "outside 08:00-19:00 and booking starts before 08:00: email now"; } else { sendAfter = slot; note = "no email; WhatsApp at 08:00 (after start)"; } }
      else { sendAfter = slot; note = "queued to 08:00 SAST"; }
    }
  }
  const row: any = {
    booking_ref: b.id, spacebring_customer_id: b.customer?.id ?? null, resource_title: b.resource?.title ?? null, resource_type: rtype || null,
    booking_start: start.toISOString(), booking_end: end.toISOString(), member_name: member, contact_phone: phone, contact_email: email,
    package_name: pk?.package_name ?? null, validity_minutes: pk?.validity_minutes ?? null, channel, send_after: sendAfter.toISOString(),
    send_to: channel === "whatsapp" ? phone : channel === "email" ? email : null,
    valid_from: start.toISOString(), valid_until: end.toISOString(), source: opts.source, mode: opts.test ? "test" : (cfg.live_send ? "live" : "staged"),
    is_test: opts.test, notes: note || null, updated_at: new Date().toISOString(),
  };
  const view = { _first: first, _space: spaceName(b), _date: dayText(start) };

  if (skip) { row.status = "skipped"; row.skip_reason = skip; }
  else if (manual) { row.status = "needs_manual"; row.skip_reason = manual; }
  else if (channel === "none") { row.status = "skipped"; row.skip_reason = "no_phone_or_email"; }
  else if (!pk) { row.status = "needs_manual"; row.skip_reason = `booking ${minutes} min is longer than the longest generic package (2Day); Ruijie package slots are 20/20`; }
  const pay = opts.holdPaid ? { state: "paid" as const, detail: "website invoice paid" } : await resolvePayment(c, b);
  const payOk = opts.test || pay.state === "paid" || pay.state === "free";
  out.decision = { payment: pay.detail, status: row.status ?? (payOk ? "to_mint" : "awaiting_payment"), channel, send_after: row.send_after, package: row.package_name, note, skip: row.skip_reason ?? null, payment_state: pay.state, email_too: !!email };
  {
    const ks = kisiSettings(cfg); if (opts.kisiMode) ks.mode = opts.kisiMode;
    if (kisiApplies(ks, rtype)) { const w = accessWindow(b.startDate, b.endDate, ks.buffer); out.decision.kisi = { mode: ks.mode, group_id: ks.groupId, window: windowText(w.from, w.until), existing: existing?.kisi_status ?? null }; }
  }
  if (opts.dryRun) return { ...out, dry_run: true, member, payment_state: pay.state, reason: pay.detail, status: row.status ?? (payOk ? "to_mint" : "awaiting_payment") };

  if (row.status) { // skipped / needs_manual
    await c.from("wa_wifi_vouchers").upsert(row, { onConflict: "booking_ref" });
    if (row.status === "needs_manual" && (!existing || existing.status === "minting")) {
      const detail = (manual && manual.startsWith("retroactive_same_day"))
        ? `Same-day retroactive booking ${b.id} (${member ?? "?"}, ${b.resource?.title ?? ""}): captured after the slot ended. Do not auto-send a code; check if the guest still needs Wi-Fi and issue a desk voucher by hand if so.`
        : manual
        ? `Booking ${b.id} (${member ?? "?"}, ${b.resource?.title ?? ""}): member has a named Wi-Fi package, no per-booking code sent; check their access by hand.`
        : `Multi-day booking ${b.id} (${member ?? "?"}, ${b.resource?.title ?? ""}): give a Wi-Fi code by hand (no generic package longer than 2 days).`;
      await c.from("wa_tasks").insert({ owner: "christel", kind: "wifi_voucher_manual", priority: "low", detail, due_at: start.toISOString() });
    }
    return { ...out, status: row.status, reason: row.skip_reason ?? null, member };
  }

  // PAID-ONLY gate (not in test mode)
  row.payment_state = pay.state;
  if (!opts.test && !payOk) {
    if (existing?.voucher_code) { /* code already issued earlier: leave it */ }
    else {
      row.status = "awaiting_payment"; row.skip_reason = pay.detail;
      await c.from("wa_wifi_vouchers").upsert(row, { onConflict: "booking_ref" });
      return { ...out, status: "awaiting_payment", reason: pay.detail, member };
    }
  }

  // mint (idempotent: reuse an existing code for this booking)
  let code = existing?.voucher_code ?? null; let uuid = existing?.ruijie_uuid ?? null;
  const mintAllowed = opts.test ? opts.mint : cfg.mint_enabled === true;
  if (!code && mintAllowed) {
    const comment = `${opts.test ? "TEST " : ""}VH:${b.id} ${member ?? ""}`.trim().slice(0, 120);
    await c.from("wa_wifi_vouchers").upsert({ ...row, status: "minting", ruijie_comment: comment, attempts: (existing?.attempts ?? 0) + 1 }, { onConflict: "booking_ref" });
    try { ({ code, uuid } = await mintVoucher(c, cfg.ruijie_base_url ?? "https://cloud-eu.ruijienetworks.com", pk, comment)); }
    catch (e) { await c.from("wa_wifi_vouchers").update({ status: "error", error: String(e) }).eq("booking_ref", b.id); await logEvent(c, "error", "mint_failed", b.id, { error: String(e).slice(0, 300) }); return { ...out, error: String(e) }; }
    row.minted_at = new Date().toISOString(); row.ruijie_comment = comment;
  }
  if (!code) { row.status = "dry_run"; row.notes = clean(`${note} mint disabled (wifi_booking_config.mint_enabled=false)`); await c.from("wa_wifi_vouchers").upsert(row, { onConflict: "booking_ref" }); return { ...out, staged: "no_code_minted" }; }
  row.voucher_code = code; row.ruijie_uuid = uuid;
  await ensureDoorLink(c, cfg, b, row, existing, member, opts.kisiMode);
  const door = doorOf(row);
  const net = await ssid(c);
  const msg = renderWa({ ...row, ...view }, net);
  if (door) msg.vars = withDoorLink(msg.vars, door.url, door.window);
  // Stored for the record; the email is composed again from the live booking when it is sent.
  const site = await websiteBooking(c, b).catch(() => null);
  const ident = { customerId: b.customer?.id ?? site?.row?.spacebring?.membership_ref ?? null, phone: phone || site?.row?.phone, email: email || site?.row?.email };
  const staff = isStaffEmail(email) || isStaffEmail(site?.row?.email);
  let pref = null;
  try { pref = await lookupPreference(c, ident); } catch (e) { await logEvent(c, "warn", "gate_pref_lookup_failed", b.id, { error: String(e).slice(0, 300) }); }
  if (!opts.test && !staff && websiteAsked(site)) {
    try { pref = await savePreference(c, ident, websiteWantsGate(site), site?.kind === "boardroom" ? "website_boardroom" : "website_desk"); }
    catch (e) { await logEvent(c, "warn", "gate_pref_save_failed", b.id, { error: String(e).slice(0, 300) }); }
  }
  let firstBooking = false;
  try { firstBooking = await isFirstBooking(c, ident, b.id, site?.row?.reference ?? websiteReference(b)); } catch (_e) { firstBooking = false; }
  const askGate = shouldAskGate({ pref, site, firstBooking, staff, test: opts.test });
  const autoGate = shouldAutoGate({ pref, site, staff, test: opts.test });
  if (askGate && channel === "whatsapp") msg.vars = withGateAsk(msg.vars);
  row.gate_ask = askGate;
  row.gate_needed = autoGate;
  const mail = composeEmail(b, site, { code, minutes: row.validity_minutes, net, door }, false, undefined, askGate);
  row.message_text = channel === "whatsapp" ? msg.wa : mail.text; row.wa_vars = channel === "whatsapp" ? msg.vars : null; row.email_text = mail.text; row.email_html = mail.html; row.email_subject = mail.subject;

  const liveOk = cfg.live_send === true && !opts.test;
  if (opts.test) { row.send_to = channel === "whatsapp" ? cfg.test_whatsapp : cfg.test_email; }
  const due = new Date(row.send_after) <= opts.now;
  // The gate code is not ready yet (about 10 minutes). Hold this WhatsApp until the confirmation
  // email decides, then append the code to the existing Wi-Fi variable. No code: send the usual text.
  const testBooking = opts.test || String(b.id).startsWith("TEST-");
  const holdWaForGate = (liveOk || opts.test) && due && channel === "whatsapp" && autoGate;
  // A test send is finished by sendPendingEmails, which can add the gate code and uses the test number only.
  const holdWaForTest = (liveOk || opts.test) && due && channel === "whatsapp" && testBooking;
  if (holdWaForGate || holdWaForTest) {
    row.status = "queued";
  } else if ((liveOk || opts.test) && due && channel === "whatsapp") {
    try {
      const r = await sendWhatsApp(c, row.send_to, msg.vars, msg.wa, opts.test && opts.resend ? `vhwifi|${b.id}|${row.send_to}|r${Date.now()}` : `vhwifi|${b.id}|${row.send_to}`, opts.test ? "internal" : "utility");
      row.status = "sent"; row.sent_at = new Date().toISOString(); row.wa_message_id = r.wamid ?? null; if ((r as any).preview) row.message_text = (r as any).preview; out.whatsapp = { wamid: r.wamid, template: (r as any).template };
    } catch (e) { row.status = "error"; row.error = String(e); await logEvent(c, "error", "whatsapp_send_failed", b.id, { error: String(e).slice(0, 300) }); }
  } else if (channel === "email") {
    row.status = "email_pending";
  } else {
    row.status = "pending_send";
  }
  // v23: queued even when the WhatsApp failed, because this email is the only confirmation. Never re-queued once queued.
  if (email && (liveOk || opts.test)) {
    if (existing?.email_status) row.email_status = existing.email_status;
    else {
      row.email_status = "pending";
      if (opts.test) row.contact_email = cfg.test_email;
      else {
        // First time this confirmation is queued. Idempotent on the gate-code side; a failure must not stop the Wi-Fi code.
        const gateBody = gateEnqueueBody(b, site) || (autoGate ? preferenceEnqueueBody(b, { first_name: first, last_name: clean(u.surname) || clean(site?.row?.last_name) || "Guest", phone: phone || site?.row?.phone, email: email || site?.row?.email }, { ...bookingDates(b), source: websiteWantsGate(site) ? (site?.kind === "boardroom" ? "website_boardroom" : "website_desk") : "preference", hold: true }) : null);
        if (gateBody) {
          try { await gateCall(c, gateBody); }
          catch (e) { await logEvent(c, "error", "gate_enqueue_failed", b.id, { error: String(e).slice(0, 300) }); }
        }
      }
    }
  }
  await c.from("wa_wifi_vouchers").upsert(row, { onConflict: "booking_ref" });
  return { ...out, status: row.status, channel, email_status: row.email_status ?? null, send_to_masked: String(row.send_to ?? "").replace(/.(?=.{4})/g, "•"), voucher_minted: !!row.minted_at, email_subject: row.email_subject ?? null, message_text: row.message_text, email_text: opts.test ? row.email_text : undefined, email_html: opts.test ? row.email_html : undefined, error: row.error ?? null };
}

/** v21: recent bookings for this location, created in the last 48h, paged. */
async function pollSpacebring(c: any, now: Date): Promise<Booking[] | { skipped: string }> {
  if (!(await spacebringAuth(c))) return { skipped: "SPACEBRING_CLIENT_ID/SECRET not set" };
  const since = new Date(now.getTime() - 48 * 3600000).toISOString();
  const out: Booking[] = [];
  let next = "";
  for (let i = 0; i < 4; i++) {
    const qs = new URLSearchParams({ limit: "50", status: "confirmed,tentative", locationRef: LOCATION_REF, order: "createDate:desc", "createDate[gte]": since });
    if (next) qs.set("nextPageToken", next);
    const r = await spacebringFetch(c, `/resources/bookings/v1?${qs}`);
    if (!r.ok) throw new Error(`spacebring bookings ${r.status}`);
    const rows = r.data?.bookings ?? [];
    out.push(...rows);
    next = String(r.data?.nextPageToken ?? "");
    if (!next || rows.length === 0) break;
  }
  return out;
}

// ---------- Spacebring webhook (Svix) ----------
async function svixVerify(c: any, req: Request, raw: string): Promise<string | null> {
  const id = req.headers.get("svix-id"), ts = req.headers.get("svix-timestamp"), sig = req.headers.get("svix-signature");
  if (!id || !ts || !sig) return "missing svix headers";
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return "timestamp outside 5 min";
  const sec = await secret(c, "SPACEBRING_WEBHOOK_SECRET", "spacebring_webhook_secret");
  if (!sec) return "signing secret not set";
  const keyBytes = Uint8Array.from(atob(sec.startsWith("whsec_") ? sec.slice(6) : sec), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${raw}`)));
  const expected = btoa(String.fromCharCode(...mac));
  const ok = sig.split(" ").some((p) => { const v = p.split(",")[1] ?? ""; return v.length === expected.length && [...v].every((ch, i) => ch === expected[i]); });
  return ok ? null : "bad signature";
}

async function resourceCache(c: any, bookings: Booking[], dryRun: boolean) {
  const add: Record<string, any> = {};
  for (const b of bookings) { const r: any = b?.resource; if (r?.id && r?.title) add[r.id] = { title: r.title, type: r.type ?? null }; }
  const { data } = await c.from("wa_settings").select("value").eq("key", "spacebring_resource_titles").maybeSingle();
  const cur = data?.value ?? {};
  if (!dryRun && Object.keys(add).some((k) => cur[k]?.title !== add[k].title)) await c.from("wa_settings").upsert({ key: "spacebring_resource_titles", value: { ...cur, ...add }, label: "Spacebring resource id -> title (filled by wifi-booking-voucher poll)", updated_at: new Date().toISOString() }, { onConflict: "key" });
  return { ...cur, ...add };
}

// One booking from poll, sweep or webhook: cutoff, dedupe/claim, then processBooking (paid-only, mint, send).
async function handleBooking(c: any, cfg: any, b: Booking, now: Date, dryRun: boolean, source: string) {
  const goLive = cfg.go_live_at ? new Date(cfg.go_live_at) : null;
  if (String(b.id).startsWith("TEST-")) return { booking: b.id, action: "skipped_test" };
  if (!b.startDate || !b.endDate) return { booking: b.id, error: "missing startDate/endDate" };
  if (!b.createDate) return { booking: b.id, action: "skipped_no_create_date" };
  if (goLive && new Date(b.createDate) < goLive) return { booking: b.id, action: "skipped_before_go_live" };
  const isCancel = CANCELLED.includes(String(b.status ?? "").toLowerCase());
  const { data: ex } = await c.from("wa_wifi_vouchers").select("id,status,attempts,updated_at").eq("booking_ref", b.id).maybeSingle();
  const staleMinting = ex && ex.status === "minting" && (ex.attempts ?? 0) < 3 && (now.getTime() - new Date(ex.updated_at).getTime()) > 10 * 60000;
  const retry = ex && (ex.status === "awaiting_payment" || (ex.status === "error" && (ex.attempts ?? 0) < 3) || staleMinting);
  if (ex && !isCancel && !retry) return { booking: b.id, action: "already_known", status: ex.status };
  if (ex && isCancel && ["cancelled", "revoked", "revoke_requested"].includes(ex.status)) return { booking: b.id, action: "already_known", status: ex.status };
  if (!ex && isCancel) return { booking: b.id, action: "cancelled_unknown" };
  const bm: any = (b as any).metadata ?? {};
  const isHold = String((b as any).title ?? "").trim().toUpperCase().startsWith("HOLD UNPAID:") || String(bm?.vh_hold ?? "").toLowerCase() === "true";
  // v23: a hold is skipped only while its website invoice is unpaid.
  let holdPaid = false;
  if (!isCancel && isHold) {
    try { holdPaid = await websiteHoldPaid(c, b); }
    catch (e) { await logEvent(c, "warn", "hold_check_failed", b.id, { error: String(e).slice(0, 300) }, dryRun); }
    if (!holdPaid) return { booking: b.id, action: "skipped_hold_unpaid" };
  }
  // v21 FIX: a dry run never inserts, claims or deletes anything.
  if (dryRun) {
    try { const r = await processBooking(c, cfg, b, { dryRun: true, test: false, mint: false, source, now, holdPaid }); return { ...r, retry_of: ex?.status ?? null }; }
    catch (e) { return { booking: b.id, error: String(e) }; }
  }
  if (!ex) {
    const ins = await c.from("wa_wifi_vouchers").insert({ booking_ref: b.id, status: "minting", source, is_test: false, attempts: 0 });
    if (ins.error) return String(ins.error.code) === "23505" ? { booking: b.id, action: "already_known" } : { booking: b.id, error: `claim failed: ${ins.error.message}` };
  } else if (retry && !isCancel) {
    const { data: cl } = await c.from("wa_wifi_vouchers").update({ status: "minting", updated_at: new Date().toISOString() }).eq("id", ex.id).eq("status", ex.status).select("id");
    if (!cl || cl.length === 0) return { booking: b.id, action: "already_known" };
  }
  try { return await processBooking(c, cfg, b, { dryRun: false, test: false, mint: false, source, now, holdPaid }); }
  catch (e) {
    await c.from("wa_wifi_vouchers").update({ status: "error", error: String(e) }).eq("booking_ref", b.id).eq("status", "minting");
    await logEvent(c, "error", "process_failed", b.id, { source, error: String(e).slice(0, 300) });
    return { booking: b.id, error: String(e) };
  }
}

async function dispatchDue(c: any, cfg: any, now: Date, dryRun: boolean) {
  const { data: due } = await c.from("wa_wifi_vouchers").select("*").eq("status", "pending_send").eq("channel", "whatsapp").eq("is_test", false).lte("send_after", now.toISOString()).limit(50);
  const h = sast(now).hour; const w = cfg.wa_window ?? { start: "08:00", end: "19:00" };
  if (cfg.wifi_send_window_exempt === false && (h < Number(String(w.start).slice(0, 2)) || h >= Number(String(w.end).slice(0, 2)))) return { ok: true, due: (due ?? []).length, note: "outside WhatsApp window", results: [] };
  if (cfg.live_send !== true || dryRun) return { ok: true, live_send: cfg.live_send === true, due: (due ?? []).length, note: "live_send=false or dry_run: nothing sent", results: [] };
  const res: any[] = [];
  for (const r of due ?? []) {
    if (new Date(r.booking_end) <= now) { await c.from("wa_wifi_vouchers").update({ status: "skipped", skip_reason: "booking_ended_before_send" }).eq("id", r.id).eq("status", "pending_send"); res.push({ booking: r.booking_ref, status: "skipped_ended" }); continue; }
    const { data: claim } = await c.from("wa_wifi_vouchers").update({ status: "queued", updated_at: new Date().toISOString() }).eq("id", r.id).eq("status", "pending_send").select("id");
    if (!claim || claim.length === 0) continue;
    try {
      const s = await sendWhatsApp(c, r.send_to, r.wa_vars, r.message_text, `vhwifi|${r.booking_ref}|${r.send_to}`, "utility");
      await c.from("wa_wifi_vouchers").update({ status: "sent", sent_at: new Date().toISOString(), wa_message_id: s.wamid ?? null, message_text: (s as any).preview ?? r.message_text }).eq("id", r.id);
      res.push({ booking: r.booking_ref, status: "sent", template: (s as any).template ?? null, wamid: s.wamid ?? null });
    } catch (e) {
      await c.from("wa_wifi_vouchers").update({ status: "error", error: String(e) }).eq("id", r.id);
      await logEvent(c, "error", "whatsapp_dispatch_failed", r.booking_ref, { error: String(e).slice(0, 300) });
      res.push({ booking: r.booking_ref, status: "error", error: String(e) });
    }
  }
  return { ok: true, due: (due ?? []).length, results: res };
}

/** Collect results of a batch of handleBooking calls into a readable summary. */
function summarise(results: any[]) {
  const s: any = { processed: 0, already_known: 0, skipped_hold_unpaid: 0, skipped_before_go_live: 0, other_skips: 0, errors: [] as any[], outcomes: [] as any[] };
  for (const r of results) {
    if (r.action === "already_known" || r.action === "cancelled_unknown") { s.already_known++; continue; }
    if (r.action === "skipped_hold_unpaid") { s.skipped_hold_unpaid++; continue; }
    if (r.action === "skipped_before_go_live") { s.skipped_before_go_live++; continue; }
    if (r.action && String(r.action).startsWith("skipped")) { s.other_skips++; continue; }
    s.processed++;
    if (r.error || r.status === "error") s.errors.push({ booking: r.booking, error: r.error ?? "error" });
    s.outcomes.push({ booking: r.booking, member: r.member ?? null, result: r.dry_run ? `would: ${r.status}` : (r.status ?? r.action ?? r.staged ?? null), payment: r.reason ?? r.decision?.payment ?? null, channel: r.decision?.channel ?? r.channel ?? null, email_too: r.decision?.email_too ?? null, retry_of: r.retry_of ?? null });
  }
  return s;
}

/** v21 ROUTINE: everything the Wi-Fi pipeline needs, every 5 minutes, 24/7. */
async function sweep(c: any, cfg: any, now: Date, dryRun: boolean) {
  const t0 = Date.now();
  const out: any = { ok: true, mode: "sweep", version: VERSION, dry_run: dryRun, at_sast: sastStamp(now), live_send: cfg.live_send === true, mint_enabled: cfg.mint_enabled === true, email_send_enabled: cfg.email_send_enabled === true, alerts_enabled: cfg.alerts_enabled === true };
  const seen = new Set<string>();
  const results: any[] = [];
  // 1. recent bookings from Spacebring REST (catches anything a webhook missed)
  try {
    const r = await pollSpacebring(c, now);
    if (!Array.isArray(r)) { out.poll = { skipped: (r as any).skipped }; }
    else {
      out.poll = { received: r.length };
      await resourceCache(c, r, dryRun).catch(() => null);
      for (const b of r) { if (!b?.id || seen.has(b.id)) continue; seen.add(b.id); results.push(await handleBooking(c, cfg, b, now, dryRun, "sweep")); }
    }
  } catch (e) { out.ok = false; out.poll = { error: String(e) }; await logEvent(c, "error", "poll_failed", null, { error: String(e).slice(0, 300) }, dryRun); }
  // 2. awaiting_payment / error / stale-minting rows older than the poll window: re-fetch each booking by id
  const { data: open } = await c.from("wa_wifi_vouchers").select("booking_ref,status,booking_end").eq("is_test", false).in("status", ["awaiting_payment", "error", "minting"]).gt("booking_end", now.toISOString()).limit(50);
  const recheck: any[] = [];
  for (const o of open ?? []) {
    if (seen.has(o.booking_ref)) continue; seen.add(o.booking_ref);
    const b = await fetchBooking(c, o.booking_ref);
    if (!b) { recheck.push({ booking: o.booking_ref, error: "could not fetch booking from Spacebring" }); continue; }
    const r = await handleBooking(c, cfg, b, now, dryRun, "sweep:recheck");
    recheck.push(r); results.push(r);
  }
  out.recheck_count = (open ?? []).length;
  out.recheck_fetch_errors = recheck.filter((r: any) => r.error === "could not fetch booking from Spacebring").map((r: any) => r.booking);
  out.bookings = summarise(results);
  // 3. held WhatsApps, 4. queued emails, 5. watchdog
  out.whatsapp_dispatch = await dispatchDue(c, cfg, now, dryRun);
  out.emails = await sendPendingEmails(c, cfg, now, dryRun);
  out.watchdog = await watchdog(c, cfg, now, dryRun);
  out.ms = Date.now() - t0;
  if (out.bookings.errors.length) out.ok = false;
  const noteworthy = out.bookings.processed > 0 || !out.ok || (out.emails?.results?.length ?? 0) > 0 || (out.watchdog?.stuck ?? 0) > 0;
  if (noteworthy) await logEvent(c, out.ok ? "info" : "error", "sweep", null, { processed: out.bookings.processed, errors: out.bookings.errors, emails: out.emails?.results ?? [], stuck: out.watchdog?.stuck ?? 0, ms: out.ms }, dryRun);
  if (!dryRun) {
    await c.from("wa_settings").upsert({ key: "wifi_sweep_last", value: { at: now.toISOString(), ok: out.ok, processed: out.bookings.processed, ms: out.ms, version: VERSION }, label: "Last wifi-booking-voucher sweep (pg_cron)", updated_at: now.toISOString() }, { onConflict: "key" });
    await c.from("wifi_events_log").delete().lt("at", new Date(now.getTime() - 60 * 86400000).toISOString());
  }
  return out;
}

/** One-time delivery of the missing Wi-Fi WhatsApp for Ottavio Crotti. Never sends email or touches gate passes. */
async function sendMissingOttavioWhatsApp(c: any, cfg: any, body: any, dryRun: boolean) {
  const ref = "c2a95cde-efed-44e4-a3e4-3827105acd1d";
  if (body.booking_ref !== ref) return j({ ok: false, error: "booking not allowed" }, 400);
  const { data: r, error } = await c.from("wa_wifi_vouchers").select("*").eq("booking_ref", ref).maybeSingle();
  if (error || !r) return j({ ok: false, error: "voucher not found" }, 404);
  if (r.wa_message_id) return j({ ok: true, duplicate: true, wamid: r.wa_message_id });
  if (r.status !== "sent" || r.channel !== "email" || r.contact_phone !== null || r.is_test !== false || r.mode !== "live" ||
      r.email_status !== "sent" || r.payment_state !== "paid" || !r.voucher_code || new Date(r.booking_end) <= new Date())
    return j({ ok: false, error: "voucher not eligible for missing WhatsApp" }, 409);
  if (cfg.live_send !== true) return j({ ok: false, error: "live sending disabled" }, 409);
  const b = await fetchBooking(c, ref);
  if (!b) return j({ ok: false, error: "could not fetch booking" }, 502);
  if (CANCELLED.includes(String(b.status ?? "").toLowerCase()) || (b as any).deleteDate)
    return j({ ok: false, error: "booking cancelled" }, 409);
  const pay = await resolvePayment(c, b);
  if (pay.state !== "paid") return j({ ok: false, error: "booking not paid" }, 409);
  const u = person(b);
  const to = await normaliseWifiPhone(c, u.phoneNumber);
  if (!to || to !== "+393923625681") return j({ ok: false, error: "recipient does not match expected number" }, 409);

  const prefix = "vhwifi|" + ref + "|";
  const clientRef = prefix + to;
  const prior = await c.from("wa_messages").select("id,wa_message_id,status").like("client_ref", prefix + "%").limit(1);
  if (prior.error) return j({ ok: false, error: "could not check previous messages" }, 500);
  if (prior.data?.length) return j({ ok: false, duplicate: true, wamid: prior.data[0].wa_message_id, status: prior.data[0].status }, 409);
  const contacts = await c.from("wa_contacts").select("id,muted,is_internal").or("phone_e164.eq." + to + ",spacebring_customer_id.eq.e4ee7622-f6ed-49f4-8f6a-1cd57e7ffc41");
  if (contacts.error) return j({ ok: false, error: "could not check contact" }, 500);
  for (const ct of contacts.data ?? []) {
    const consent = await c.from("wa_consent").select("whatsapp_opt_out").eq("contact_id", ct.id);
    if (consent.error) return j({ ok: false, error: "could not check consent" }, 500);
    if (ct.muted || (consent.data ?? []).some((x: any) => x.whatsapp_opt_out)) return j({ ok: false, error: "contact opted out or muted" }, 409);
  }

  const resourceBook = { ...b, resource: b.resource ?? { title: r.resource_title, type: r.resource_type } } as Booking;
  const first = clean(u.name).split(" ")[0] || "there";
  const msg = renderWa({ ...r, _first: first, _space: spaceName(resourceBook), _date: dayText(new Date(r.booking_start)) }, await ssid(c));
  const door = doorOf(r);
  if (door) msg.vars = withDoorLink(msg.vars, door.url, door.window);
  if (dryRun) return j({ ok: true, dry_run: true, booking: ref, recipient: to, door_link_included: !!door, email: "unchanged" });

  // Atomic claim without changing the sent status, so the sweep cannot reprocess this booking.
  const claim = await c.from("wa_wifi_vouchers").update({ contact_phone: to }).eq("id", r.id)
    .eq("status", "sent").eq("channel", "email").is("contact_phone", null).is("wa_message_id", null).select("id");
  if (claim.error || !claim.data?.length) return j({ ok: false, error: "already claimed or claim failed" }, 409);
  try {
    const s = await sendWhatsApp(c, to, msg.vars, msg.wa, clientRef, "utility");
    const sentAt = new Date().toISOString();
    const upd = await c.from("wa_wifi_vouchers").update({
      wa_message_id: s.wamid ?? null, channel: "whatsapp", send_to: to, wa_vars: msg.vars,
      message_text: (s as any).preview ?? msg.wa, updated_at: sentAt,
    }).eq("id", r.id);
    await logEvent(c, upd.error ? "error" : "info", "missing_whatsapp_sent", ref, {
      wamid: s.wamid ?? null, template: (s as any).template ?? null, record_update_failed: !!upd.error,
    });
    return j({ ok: !!s.wamid && !upd.error, wamid: s.wamid ?? null, template: (s as any).template ?? null, sent_at: sentAt, record_update_failed: !!upd.error });
  } catch (e) {
    // Keep the claim and original sent status: do not automatically retry an uncertain send.
    await logEvent(c, "error", "missing_whatsapp_failed", ref, { error: String(e).slice(0, 300) });
    return j({ ok: false, error: String(e).slice(0, 300) }, 502);
  }
}

async function handleGateReply(c: any, body: any, now: Date, dryRun: boolean) {
  const text = String(body.text ?? body.message ?? "");
  const parsed = parseGateReply(text);
  const phone = await normaliseWifiPhone(c, body.phone);
  const email = clean(body.email).toLowerCase() || null;
  const customerId = clean(body.customer_id) || null;
  if (parsed === "ambiguous") return { ok: true, handled: false, ambiguous: true, reply: parsed };
  if (!phone && !email && !customerId) return { ok: false, error: "phone, email or customer_id required" };
  const ident = { customerId, phone, email };
  if (dryRun) return { ok: true, dry_run: true, reply: parsed, ident };
  const pref = await savePreference(c, ident, parsed === "yes", body.source || "whatsapp");
  const jobs: any[] = [];
  if (parsed === "yes") {
    const upcoming = await upcomingPaidBookings(c, ident, now);
    for (const r of upcoming) {
      const hold = r.email_status !== "sent";
      const start = r.booking_start ? new Date(new Date(r.booking_start).getTime() + 2 * 3600000).toISOString().slice(0, 10) : null;
      const end = r.booking_end ? new Date(new Date(r.booking_end).getTime() + 2 * 3600000).toISOString().slice(0, 10) : start;
      if (!start) continue;
      const name = clean(r.member_name).split(" ");
      try {
        const d = await gateCall(c, preferenceEnqueueBody({ id: r.booking_ref }, {
          first_name: name[0] || "Guest", last_name: name.slice(1).join(" ") || "Guest",
          phone: r.contact_phone, email: r.contact_email,
        }, { start_date: start, end_date: end || start, source: "whatsapp_yes", hold }));
        jobs.push({ booking: r.booking_ref, result: d });
        await c.from("wa_wifi_vouchers").update({ gate_needed: true, gate_ask: false, updated_at: now.toISOString() }).eq("booking_ref", r.booking_ref);
      } catch (e) {
        await logEvent(c, "error", "gate_reply_enqueue_failed", r.booking_ref, { error: String(e).slice(0, 300) });
        jobs.push({ booking: r.booking_ref, error: String(e).slice(0, 200) });
      }
    }
  }
  await logEvent(c, "info", "gate_reply", null, { reply: parsed, jobs: jobs.length, phone: phone ? "set" : null });
  return { ok: true, handled: true, reply: parsed, preference: { needs_gate_access: pref.needs_gate_access, source: pref.source }, jobs };
}

Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return j({ ok: false, error: "POST only" }, 405);
    const c = sb();
    const raw = await req.text();
    const isSvix = !!req.headers.get("svix-id");
    if (isSvix) { const bad = await svixVerify(c, req, raw); if (bad) return j({ ok: false, error: `webhook rejected: ${bad}` }, bad === "signing secret not set" ? 503 : 401); }
    else if (!(await authorised(req, c))) return j({ ok: false, error: "unauthorised" }, 401);
    let body: any = {}; try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
    const { data: cfgRow } = await c.from("wa_settings").select("value").eq("key", "wifi_booking_config").maybeSingle();
    const cfg = { ...(cfgRow?.value ?? {}), ...(body.cfg_override && body.dry_run === true ? body.cfg_override : {}) };
    const now = body.now ? new Date(body.now) : new Date();
    const dryRun = body.dry_run === true;
    const mode = body.mode ?? (body.type ? "webhook" : "ingest");

    if (mode === "send_missing_ottavio_whatsapp") {
      if (isSvix) return j({ ok: false, error: "internal request required" }, 403);
      return await sendMissingOttavioWhatsApp(c, cfg, body, dryRun);
    }
    if (mode === "gate_reply") {
      if (isSvix) return j({ ok: false, error: "internal request required" }, 403);
      return j(await handleGateReply(c, body, now, dryRun));
    }
    if (mode === "sweep") return j(await sweep(c, cfg, now, dryRun));
    if (mode === "send_emails") return j(await sendPendingEmails(c, cfg, now, dryRun));
    if (mode === "watchdog") return j(await watchdog(c, cfg, now, dryRun));
    if (mode === "template_status") {
      const tk = await waToken(c); if (!tk) return j({ ok: false, error: "no_wa_token" }, 503);
      const names = ["vh_welcome_first_booking", "vh_welcome_back_wifi", "vh_welcome_first_booking_wifi", "vh_booking_wifi_code", "vh_booking_welcome", "vh_booking_welcome_warm", "vh_booking_welcome_warm2"];
      const out: any = {}; for (const n of names) out[n] = (await templateInfo(tk, n)).map((t: any) => ({ language: t.language, status: t.status, category: t.category, parameter_format: t.parameter_format }));
      return j({ ok: true, templates: out });
    }
    if (mode === "dispatch") return j(await dispatchDue(c, cfg, now, dryRun));
    if (mode === "kisi_probe") {
      const ks = kisiSettings(cfg);
      const key = await secret(c, "KISI_API_KEY", "kisi_api_key");
      if (!key) return j({ ok: false, key_present: false, settings: ks });
      const gid = Number(body.group_id) > 0 ? Number(body.group_id) : ks.groupId;
      return j({ ok: true, key_present: true, settings: ks, group_id: gid, group: gid ? await kisiProbe(key, gid) : null });
    }
    let bookings: Booking[] = [];
    let source = mode;
    if (mode === "webhook") {
      const t = String(body.type ?? "?");
      const pb: any = body.booking ?? body.data?.booking ?? body.data ?? null;
      if (!t.startsWith("booking.")) return j({ ok: true, ignored: t });
      if (!pb?.id) { if (!dryRun) await c.from("wa_settings").upsert({ key: "spacebring_webhook_last", value: { at: now.toISOString(), type: t, note: "no booking id" }, updated_at: now.toISOString() }, { onConflict: "key" }); return j({ ok: true, ignored: t, note: "no booking id" }); }
      const isDelete = /deleted|cancel/i.test(t) || pb.deleteDate;
      let b: any = isDelete ? null : await fetchBooking(c, pb.id);
      const fetched = !!b;
      if (!b) {
        b = pb;
        if (isDelete) b.status = "cancelled";
        if (!b.resource) {
          const { data: rc } = await c.from("wa_settings").select("value").eq("key", "spacebring_resource_titles").maybeSingle();
          const hit = b.resourceRef ? rc?.value?.[b.resourceRef] : null;
          b.resource = { id: b.resourceRef ?? null, title: hit?.title ?? null, type: b.resourceType ?? hit?.type ?? "" };
        }
        if (!b.customer && b.membershipRefOwner) b.customer = { id: undefined };
        if (!isDelete && !person(b).phoneNumber && !person(b).email) { await logEvent(c, "warn", "webhook_thin_payload", pb.id, { type: t }, dryRun); return j({ ok: true, type: t, booking: pb.id, result: "deferred_to_sweep" }); }
      }
      const r: any = await handleBooking(c, cfg, b as Booking, now, dryRun, `webhook:${t}`);
      if (!dryRun) await c.from("wa_settings").upsert({ key: "spacebring_webhook_last", value: { at: now.toISOString(), type: t, booking: pb.id, svix_id: req.headers.get("svix-id") ?? body._svix_id ?? null, refetched: fetched, result: r.status ?? r.action ?? (r.error ? "error" : null) }, label: "Last Spacebring webhook delivery (wifi-booking-voucher)", updated_at: now.toISOString() }, { onConflict: "key" });
      const emails = (!dryRun && r.email_status === "pending") ? await sendPendingEmails(c, cfg, now, false) : null;
      return j({ ok: !r.error, type: t, booking: pb.id, refetched: fetched, dry_run: dryRun, result: r.dry_run ? `would: ${r.status}` : (r.status ?? r.action ?? null), payment: r.reason ?? r.decision?.payment ?? null, decision: dryRun ? r.decision ?? null : undefined, emails, error: r.error ?? null });
    } else if (mode === "ingest") { bookings = Array.isArray(body.bookings) ? body.bookings : []; source = body.source ?? "ingest"; }
    else if (mode === "poll") {
      if (!Array.isArray(body.bookings)) return j(await sweep(c, cfg, now, dryRun));
      const results: any[] = []; const seen = new Set<string>();
      await resourceCache(c, body.bookings, dryRun).catch(() => null);
      for (const b of body.bookings) { if (!b?.id || seen.has(b.id)) continue; seen.add(b.id); results.push(await handleBooking(c, cfg, b, now, dryRun, "poll")); }
      const dispatch = await dispatchDue(c, cfg, now, dryRun);
      const emails = await sendPendingEmails(c, cfg, now, dryRun);
      return j({ ok: true, mode, dry_run: dryRun, bookings: summarise(results), whatsapp_dispatch: dispatch, emails });
    }
    else if (mode === "test") {
      if (!body.booking?.id || !String(body.booking.id).startsWith("TEST-")) return j({ ok: false, error: "test booking id must start with TEST-" }, 400);
      bookings = [body.booking]; source = "test";
    } else return j({ ok: false, error: "unknown mode" }, 400);

    const results = [];
    for (const b of bookings) {
      if (!b?.id || !b.startDate || !b.endDate) { results.push({ booking: b?.id ?? null, error: "missing id/startDate/endDate" }); continue; }
      results.push(await processBooking(c, cfg, b, { dryRun, test: mode === "test", mint: body.mint === true, resend: body.resend === true, source, now, kisiMode: mode === "test" && typeof body.kisi_mode === "string" ? body.kisi_mode : undefined }));
    }
    const emails = mode === "test" && !dryRun ? await sendPendingEmails(c, cfg, now, false) : null;
    return j({ ok: true, mode, dry_run: dryRun, live_send: cfg.live_send === true, mint_enabled: cfg.mint_enabled === true, results, ...(emails ? { emails } : {}) });
  } catch (e) {
    return j({ ok: false, error: String(e) }, 500);
  }
});
