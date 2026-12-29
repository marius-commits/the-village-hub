// gate-code v1 (14 Dec 2026, Hub Desk, HD-91): automatic My Estate Life visitor gate passes for Village Hub bookings.
//
// One row in public.gate_code_jobs = one visitor pass for one person. A job is run on a Revyl cloud Android
// device by the saved Revyl test "MEL gate pass" (config.revyl_test_id): set device time zone to Johannesburg
// (needed: the app stores absolute times, so a 00:00 start on the default US-time device lands at 10:00 SAST),
// log in once, Invite Visitor (name, number, start date 00:00, validity 24 Hours / 2-5 Days), read the code.
// The code and a screenshot of the pass are stored (bucket gate-passes, private) and sent to the person by
// email (Resend, hello@villagehub.co.za) and WhatsApp (Hub line), no approval step and no 08:00-19:00 window
// (Marius, 12 Dec 2026, like Wi-Fi codes) - unless the job is held for the combined booking-confirmed email
// (delivery.hold_for_confirmation=true, set by the Wi-Fi/confirmation function). While that hold is in
// force this function sends nothing: the confirmation email and its WhatsApp carry the code, once.
// A failed job alerts Christel to make the pass by hand. Only ONE Revyl run at a time (one MEL account).
// A login-looking failure pauses the whole flow (config.paused) so the MEL account can never be locked by retries.
//
// POST JSON (header x-vh-key = vault wifi_fn_key, or service-role bearer):
//   {"mode":"enqueue","booking_ref":"...","source":"website_desk","start_date":"2026-12-15","end_date":"2026-12-16",
//    "people":[{"first_name":"..","last_name":"..","phone":"..","email":".."}],"hold_for_confirmation":false,"is_test":false}
//   {"mode":"tick"}                 pg_cron every 2 min: poll the running job, start the next queued one, deliver ready ones
//   {"mode":"status","booking_ref":"..."}   codes + 30-day signed pass links for one booking (for the confirmation email)
//   {"mode":"release","booking_ref":"..."}  confirmation email went without the code: deliver standalone when ready
//   {"mode":"mark_notified","booking_ref":"...","via":"confirmation"}
//   {"mode":"test","start_date":"2026-12-15","days":1}   one pass for the TEST number/email in config, is_test=true
//   {"mode":"resume"}               clear a pause after a person has checked the MEL account
//   {"mode":"templates"}            WhatsApp template status for vh_booking_visitor_pass
// Never returns or logs a secret.
import { createClient } from "npm:@supabase/supabase-js@2";
import { VH_SIGNATURE_HTML } from "./_signature.js";
import { heldForConfirmation } from "./_hold.js";

const VERSION = "gate-code v3";
const REVYL = "https://backend.revyl.ai";
const TZ = "Africa/Johannesburg";
const HELLO = "hello@villagehub.co.za";
const PHONE_ID = "1433234323205615";
const WABA_ID = "967974709349129";
const GRAPH = "https://graph.facebook.com/v21.0";
const BUCKET = "gate-passes";
const WA_TEMPLATE = "vh_booking_visitor_pass";
const LEGACY_WA_TEMPLATE = "vh_gate_code";

const j = (d: unknown, s = 200) => new Response(JSON.stringify(d, null, 2), { status: s, headers: { "content-type": "application/json" } });
const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
const esc = (s: unknown) => clean(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function vault(c: any, fn: string, name: string): Promise<string | null> {
  const { data } = await c.rpc(fn, { p_name: name });
  return typeof data === "string" && data.trim() ? data.trim() : null;
}
async function envOr(c: any, env: string, fn: string, name: string) {
  const e = Deno.env.get(env); if (e && e.trim()) return e.trim();
  return vault(c, fn, name);
}
async function authorised(req: Request, c: any): Promise<boolean> {
  const m = (req.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  const bearer = m ? m[1].trim() : "";
  const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const eq = (a: string, b: string) => a.length === b.length && a.length > 0 && [...a].every((ch, i) => ch === b[i]);
  if (bearer && eq(bearer, srk)) return true;
  const key = req.headers.get("x-vh-key") ?? "";
  const fk = await envOr(c, "WIFI_FN_KEY", "wifi_get_secret", "wifi_fn_key");
  return !!fk && eq(key, fk);
}
async function config(c: any) {
  const { data } = await c.from("gate_code_settings").select("value").eq("key", "config").maybeSingle();
  return data?.value ?? {};
}
async function setConfig(c: any, patch: Record<string, unknown>) {
  const cur = await config(c);
  await c.from("gate_code_settings").update({ value: { ...cur, ...patch }, updated_at: new Date().toISOString() }).eq("key", "config");
}
async function log(c: any, level: string, event: string, ref: string | null, detail: Record<string, unknown> = {}) {
  try { await c.from("wifi_events_log").insert({ level, event: `gate:${event}`, booking_ref: ref, detail, fn_version: VERSION }); } catch (_e) { /* best effort */ }
}

// ---------- dates ----------
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
function longDate(iso: string) { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; }
function addDays(iso: string, n: number) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dayDiff(a: string, b: string) { return Math.round((new Date(b + "T12:00:00Z").getTime() - new Date(a + "T12:00:00Z").getTime()) / 86400000); }
function validityFor(days: number) { return days <= 1 ? "24 Hours" : `${Math.min(days, 5)} Days`; }
function windowText(start: string, days: number) {
  const end = addDays(start, days);
  return `from 00:00 on ${longDate(start)} until 00:00 on ${longDate(end)}`;
}
function cleanPhone(p: unknown): string {
  return String(p ?? "").replace(/[\p{Cf}\p{White_Space}\s]/gu, "");
}
function localPhone(p: unknown): string | null {
  let d = cleanPhone(p).replace(/[^\d+]/g, "");
  if (d.startsWith("+27")) d = "0" + d.slice(3); else if (d.startsWith("27") && d.length === 11) d = "0" + d.slice(2);
  return /^0\d{9}$/.test(d) ? d : null;
}
const waNumber = (local: string) => "27" + local.slice(1);
// v2 (16 Dec 2026): valid international E.164 numbers, the same rule as the Wi-Fi WhatsApp
// (wa_hd_norm_phone_za, else /^\+\d{10,15}$/ on the number without spaces).
function intlPhone(p: unknown): string | null {
  const d = cleanPhone(p);
  return /^\+[1-9]\d{9,14}$/.test(d) ? d : null;
}
/** Stored form: SA local 0XXXXXXXXX (as before), else international E.164, else null (invalid). */
function storePhone(p: unknown): string | null {
  return localPhone(p) ?? intlPhone(p);
}
/** WhatsApp destination digits (no +), or null when the stored number is not usable. */
function waDest(p: unknown): string | null {
  const local = localPhone(p);
  if (local) return waNumber(local);
  const i = intlPhone(p);
  return i ? i.slice(1) : null;
}

// ---------- booking references ----------
// v2 (16 Dec 2026): a manual gate job may be filed under the website reference (HD-2026-0040, BR-2026-0016)
// while the automatic job is filed under the Spacebring booking ID. Both mean the same booking.
const SITE_REF = /^(HD|BR)-\d{4}-\d{4,}(-[A-Z0-9]+)?$/;
const UUID_REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function bookingAliases(c: any, ref: string): Promise<string[]> {
  const out = new Set<string>([ref]);
  try {
    for (const table of ["desk_day_bookings", "boardroom_bookings"]) {
      if (SITE_REF.test(ref)) {
        const { data } = await c.from(table).select("reference,spacebring").eq("reference", ref);
        for (const r of data ?? []) { const id = clean(r?.spacebring?.booking_id); if (id) out.add(id); }
      } else if (UUID_REF.test(ref)) {
        const { data } = await c.from(table).select("reference,spacebring").eq("spacebring->>booking_id", ref);
        for (const r of data ?? []) { const x = clean(r?.reference); if (x) out.add(x); }
      }
    }
  } catch (_e) { /* alias lookup is best effort */ }
  return [...out];
}
const ACTIVE = ["queued", "running", "ready"];
/** Jobs (any status) under any alias of ref, newest first. */
async function jobsForAliases(c: any, refs: string[]) {
  const { data, error } = await c.from("gate_code_jobs").select("*").in("booking_ref", refs).order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}
/** Other aliases of job.booking_ref that already hold an active job for the same person. */
async function activeTwin(c: any, job: any) {
  const refs = (await bookingAliases(c, String(job.booking_ref))).filter((r) => r !== job.booking_ref);
  if (!refs.length) return null;
  const { data } = await c.from("gate_code_jobs").select("id,booking_ref,status,person_index").in("booking_ref", refs).eq("person_index", job.person_index).in("status", ACTIVE).limit(1);
  return (data ?? [])[0] ?? null;
}

// ---------- Revyl ----------
async function revyl(c: any, path: string, init: RequestInit = {}) {
  const key = await vault(c, "gate_get_secret", "revyl_api_key");
  if (!key) throw new Error("revyl_api_key missing");
  const r = await fetch(REVYL + path, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "X-Revyl-Client": "vh-gate-code", ...(init.headers ?? {}) } });
  const text = await r.text();
  let d: any = null; try { d = JSON.parse(text); } catch (_e) { d = { raw: text.slice(0, 300) }; }
  if (!r.ok) throw new Error(`revyl ${r.status} ${path.split("?")[0]}: ${JSON.stringify(d).slice(0, 300)}`);
  return d;
}
async function startRun(c: any, cfg: any, job: any) {
  const body = {
    test_id: cfg.revyl_test_id, source: "api", retries: 1,
    variable_overrides: {
      "mel-email": cfg.mel_email, "first-name": clean(job.first_name), "last-name": clean(job.last_name),
      "phone": localPhone(job.phone) ?? cfg.test_phone, "start-date": longDate(job.start_date), "validity": job.validity,
    },
    run_config: { fail_fast: true },
  };
  const d = await revyl(c, "/api/v1/execution/api/execute_test_id_async", { method: "POST", body: JSON.stringify(body) });
  return String(d.id ?? d.task_id);
}
const TERMINAL = ["completed", "complete", "success", "succeeded", "passed", "failed", "failure", "error", "cancelled", "canceled", "timeout", "timed_out"];
function deepFind(o: any, pred: (k: string, v: any) => boolean, out: any[] = [], depth = 0): any[] {
  if (!o || typeof o !== "object" || depth > 6) return out;
  for (const [k, v] of Object.entries(o)) { if (pred(k, v)) out.push(v); if (v && typeof v === "object") deepFind(v, pred, out, depth + 1); }
  return out;
}
async function readResult(c: any, taskId: string) {
  const rep = await revyl(c, `/api/v1/reports-v3/reports/by-execution/${taskId}/context?include_steps=true&include_actions=true&include_llm_calls=false`);
  const steps: any[] = rep.steps ?? [];
  const ex = steps.filter((s) => s.step_type === "extraction");
  const leaves = (o: any, out: string[] = [], depth = 0): string[] => {
    if (o === null || o === undefined || depth > 6) return out;
    if (typeof o === "string" || typeof o === "number") { out.push(String(o)); return out; }
    if (typeof o === "object") for (const [k, v] of Object.entries(o)) { if (!/(^id$|_id$|^url|_url$)/i.test(k)) leaves(v, out, depth + 1); }
    return out;
  };
  // extracted_data first (the value), then the agent's reasoning text
  const pick = (s: any) => [s?.type_data?.extracted_data?.information].filter((x) => x !== undefined && x !== null).map(String).concat(leaves(s?.type_data?.extracted_data),leaves(s?.type_data?.reasoning), [s?.status_reason, s?.validation_reasoning].filter(Boolean).map(String));
  const codeTexts = ex.length ? pick(ex[0]) : [];
  const allText = codeTexts.join(" ");
  const code = (allText.match(/(?<![\w-])\d{5}(?![\w-])/) ?? allText.match(/(?<![\w-])\d{4,6}(?![\w-])/) ?? [null])[0];
  const validity = ex[1] ? pick(ex[1])[0] ?? null : null;
  // the pass screenshot: the newest screenshot taken on/after the pass validation step
  let shot: string | null = null;
  for (const s of steps) for (const a of (s.actions ?? [])) {
    const u = a.screenshot_after_url ?? a.screenshot_before_clean_url ?? a.screenshot_before_url;
    if (u && (s.step_type === "validation" || s.step_type === "extraction")) shot = u;
  }
  return { code, validity, shot, success: rep.success ?? null, report_url: rep.report_url ?? null, error: rep.error_message ?? null,
    type_data_keys: ex.map((s) => Object.keys(s.type_data ?? {})) };
}

// ---------- storage ----------
async function storeShot(c: any, job: any, url: string) {
  const r = await fetch(url); if (!r.ok) throw new Error(`screenshot ${r.status}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  const ct = r.headers.get("content-type") ?? "image/jpeg";
  const path = `${job.is_test ? "test/" : ""}${job.booking_ref}/${job.person_index}-${job.id}.${ct.includes("png") ? "png" : "jpg"}`;
  const { error } = await c.storage.from(BUCKET).upload(path, buf, { contentType: ct, upsert: true });
  if (error) throw new Error(`upload: ${error.message}`);
  return path;
}
async function signed(c: any, path: string | null, secs = 30 * 86400) {
  if (!path) return null;
  const { data } = await c.storage.from(BUCKET).createSignedUrl(path, secs);
  return data?.signedUrl ?? null;
}

// ---------- email ----------
async function resend(c: any, msg: { to: string[]; cc?: string[]; bcc?: string[]; subject: string; html: string; text: string; attachments?: any[] }, idem: string) {
  const key = await envOr(c, "RESEND_API_KEY", "wifi_get_secret", "resend_api_key");
  if (!key) throw new Error("resend key missing");
  const r = await fetch("https://api.resend.com/emails", { method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "Idempotency-Key": idem },
    body: JSON.stringify({ from: `The Village Hub <${HELLO}>`, reply_to: HELLO, ...msg }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d?.id) throw new Error(`resend ${r.status}: ${String(d?.message ?? d?.name ?? "send failed").slice(0, 200)}`);
  return d.id as string;
}
const P = (s: string) => `<p style="margin:0;font:400 15px/1.6 Arial,Helvetica,sans-serif;color:#2A2118">${s}</p>`;
const BR = "<br><br>";
export function gateBlockHtml(job: any, imgUrl: string | null) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;background:#F7F1E3;border-left:4px solid #C9A24B;margin:0">
<tr><td style="padding:14px 18px;font:400 15px/1.6 Arial,Helvetica,sans-serif;color:#2A2118">
<strong>Estate gate access code</strong><br>
<span style="font:700 28px/1.3 Arial,Helvetica,sans-serif;letter-spacing:3px;color:#6B4423">${esc(job.code)}</span><br>
<strong>For</strong> ${esc(job.first_name)} ${esc(job.last_name)}<br>
<strong>Valid</strong> ${esc(windowText(job.start_date, job.days))}<br>
<strong>Gate</strong> Nooitgedacht Village main gate: give the code or show the QR code to security
</td></tr></table>${imgUrl ? `${BR}<img src="${imgUrl}" alt="Visitor access pass ${esc(job.code)}" width="260" style="width:260px;max-width:100%;border:0;border-radius:12px">` : ""}`;
}
function gateEmail(job: any, imgUrl: string | null) {
  const html = `<div style="font:400 15px/1.6 Arial,Helvetica,sans-serif;color:#2A2118">${P(`Hi ${esc(job.first_name)},`)}${BR}${P("Here is your access code for the Nooitgedacht Village security gate, so you can drive straight in for your Village Hub booking.")}${BR}${gateBlockHtml(job, imgUrl)}${BR}${P("The pass is also attached. Anything you need, just reply to this email or WhatsApp us on +27 63 260 3513.")}${BR}${VH_SIGNATURE_HTML}</div>`;
  const text = `Hi ${clean(job.first_name)},\n\nHere is your access code for the Nooitgedacht Village security gate.\n\nCode: ${job.code}\nFor: ${clean(job.first_name)} ${clean(job.last_name)}\nValid ${windowText(job.start_date, job.days)}\nGive the code or show the QR code to security at the main gate.\n\nThe Village Hub team\nhello@villagehub.co.za | +27 63 260 3513`;
  return { subject: `Your estate gate code for The Village Hub: ${job.code}`, html, text };
}

// ---------- WhatsApp ----------
async function waToken(c: any) { return await envOr(c, "WA_ACCESS_TOKEN", "wa_get_secret", "wa_access_token"); }
async function templateInfo(tk: string, name: string) {
  const r = await fetch(`${GRAPH}/${WABA_ID}/message_templates?name=${encodeURIComponent(name)}&fields=id,name,status,language,category,parameter_format,components,rejected_reason`, { headers: { authorization: `Bearer ${tk}` } });
  const d = await r.json().catch(() => ({})); return (d?.data ?? []).filter((t: any) => t.name === name);
}
async function sessionOpen(c: any, phone: unknown, now = new Date()) {
  const dest = waDest(storePhone(phone) ?? phone);
  if (!dest) return false;
  const e164 = `+${dest}`;
  const { data: ct } = await c.from("wa_contacts").select("id,last_inbound_at").eq("phone_e164", e164).maybeSingle();
  if (ct?.last_inbound_at && (now.getTime() - new Date(ct.last_inbound_at).getTime()) < 24 * 3600000) return true;
  if (ct?.id) {
    const { data: conv } = await c.from("wa_conversations").select("window_expires_at,last_inbound_at").eq("contact_id", ct.id).maybeSingle();
    if (conv?.window_expires_at && new Date(conv.window_expires_at) > now) return true;
    if (conv?.last_inbound_at && (now.getTime() - new Date(conv.last_inbound_at).getTime()) < 24 * 3600000) return true;
  }
  return false;
}

async function waFailure(c: any, wamid: string | null) {
  if (!wamid) return null;
  const { data } = await c.from("wa_message_statuses").select("status,error").eq("wa_message_id", wamid);
  const failed = (data ?? []).find((r: any) => String(r.status).toLowerCase() === "failed");
  if (!failed) return null;
  const err = Array.isArray(failed.error) ? failed.error[0] : failed.error;
  return { code: String(err?.code ?? "failed"), detail: String(err?.message ?? err?.title ?? "whatsapp delivery failed").slice(0, 180) };
}

async function sendWa(c: any, job: any, imgUrl: string | null) {
  const tk = await waToken(c); if (!tk) throw new Error("wa token missing");
  const to = waDest(job.phone); if (!to) return { skipped: "no valid mobile number" };
  const caption = `Hi ${clean(job.first_name)}, here is your Nooitgedacht Village gate access code for The Village Hub: *${job.code}*\n\nValid ${windowText(job.start_date, job.days)}. Give the code or show the QR code to security at the main gate.\n\nThe Village Hub`;
  const tpl = (await templateInfo(tk, WA_TEMPLATE)).find((t: any) => t.status === "APPROVED");
  const open = await sessionOpen(c, job.phone);
  let payload: any;
  let loggedBody = caption;
  if (tpl && !imgUrl && !open) {
    return { skipped: "gate pass image unavailable; WhatsApp not sent", needs_alert: true };
  } else if (tpl && imgUrl) {
    if (!(tpl.components ?? []).some((x: any) => x.type === "HEADER" && x.format === "IMAGE")) throw new Error("gate template has no image header");
    const aliases = await bookingAliases(c, clean(job.booking_ref));
    const ref = aliases.find((r) => SITE_REF.test(r)) ?? clean(job.booking_ref);
    const vals = [clean(job.first_name) || "Guest", longDate(job.start_date), ref || "existing booking", windowText(job.start_date, job.days)];
    const templateBody = (tpl.components ?? []).find((x: any) => x.type === "BODY")?.text;
    if (typeof templateBody !== "string") throw new Error("gate template body missing");
    loggedBody = templateBody.replace(/\{\{([1-4])\}\}/g, (_m: string, n: string) => vals[Number(n) - 1]);
    const comps: any[] = [
      { type: "header", parameters: [{ type: "image", image: { link: imgUrl } }] },
      { type: "body", parameters: vals.map((v) => ({ type: "text", text: v })) },
    ];
    payload = { messaging_product: "whatsapp", to, type: "template", template: { name: WA_TEMPLATE, language: { code: tpl.language ?? "en" }, components: comps } };
  } else if (!open) {
    // Free-form image/text only works inside the 24-hour window. Outside it Meta accepts, then fails with 131047.
    return { skipped: "whatsapp window closed and vh_booking_visitor_pass is not approved", window_closed: true };
  } else if (imgUrl) {
    payload = { messaging_product: "whatsapp", to, type: "image", image: { link: imgUrl, caption } };
  } else {
    payload = { messaging_product: "whatsapp", to, type: "text", text: { body: caption } };
  }
  const r = await fetch(`${GRAPH}/${PHONE_ID}/messages`, { method: "POST", headers: { authorization: `Bearer ${tk}`, "content-type": "application/json" }, body: JSON.stringify(payload) });
  const d = await r.json().catch(() => ({}));
  const wamid = d?.messages?.[0]?.id ?? null;
  try { await c.from("wa_message_log").insert({ direction: "out", channel: "whatsapp", category: "gate_code", template_name: tpl ? WA_TEMPLATE : null, body: loggedBody, wa_message_id: wamid, status: wamid ? "accepted" : "failed", counts_toward_cap: false }); } catch (_e) { /* best effort */ }
  if (!wamid) throw new Error(`whatsapp ${d?.error?.code ?? r.status}: ${String(d?.error?.message ?? "send failed").slice(0, 160)}`);
  return { wamid, via: tpl ? "template" : payload.type, accepted: true };
}

// ---------- alerts ----------
async function alertManual(c: any, cfg: any, job: any, reason: string) {
  const to = job.is_test ? [cfg.test_email] : (cfg.alert_to ?? ["christel@villagehub.co.za"]);
  const cc = job.is_test ? [] : (cfg.alert_cc ?? [HELLO]);
  const rows: [string, string][] = [["Name", `${clean(job.first_name)} ${clean(job.last_name)}`], ["Mobile", job.phone ?? "-"], ["Email", job.email ?? "-"],
    ["Booking", job.booking_ref], ["Pass needed", `${job.validity}, ${windowText(job.start_date, job.days)}`]];
  const html = `<div style="font:400 15px/1.6 Arial,Helvetica,sans-serif;color:#2A2118">${P("Hi Christel,")}${BR}${P("The automatic estate gate pass could not be made for this booking. Please create it by hand in My Estate Life (Invite Visitor) and send the code to the guest.")}${BR}${P(rows.map(([k, v]) => `<strong>${k}</strong> ${esc(v)}`).join("<br>"))}${BR}${P(`<strong>Why</strong> ${esc(reason.slice(0, 200))}`)}${BR}${P("The booking confirmation still goes to the guest as normal.")}${BR}${VH_SIGNATURE_HTML}</div>`;
  const text = `Hi Christel,\n\nThe automatic estate gate pass could not be made. Please create it by hand in My Estate Life and send the code to the guest.\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\nWhy: ${reason.slice(0, 200)}`;
  try { await resend(c, { to, cc, subject: `${job.is_test ? "[TEST] " : ""}Gate code needed by hand: ${clean(job.first_name)} ${clean(job.last_name)}, ${longDate(job.start_date)}`, html, text }, `vh-gate-alert-${job.id}`); }
  catch (e) { await log(c, "error", "alert_failed", job.booking_ref, { job: job.id, error: String(e).slice(0, 200) }); }
}

// ---------- the job loop ----------
const looksLikeLogin = (s: string) => /password|log ?in|login|sign ?in|locked|credential|welcome back/i.test(s);

async function failJob(c: any, cfg: any, job: any, reason: string) {
  await c.from("gate_code_jobs").update({ status: "failed", error: reason.slice(0, 500), finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", job.id);
  await log(c, "error", "job_failed", job.booking_ref, { job: job.id, reason: reason.slice(0, 300) });
  if (looksLikeLogin(reason)) await setConfig(c, { paused: true, pause_reason: `possible My Estate Life login problem on job ${job.id} (${new Date().toISOString()}): check the account before resuming` });
  await alertManual(c, cfg, { ...job }, reason);
}

async function pollRunning(c: any, cfg: any, now: Date) {
  const { data: running } = await c.from("gate_code_jobs").select("*").eq("status", "running").order("started_at").limit(3);
  const out: any[] = [];
  for (const job of running ?? []) {
    try {
      const st = await revyl(c, `/api/v1/tests/get_test_execution_task?task_id=${job.revyl_task_id}`);
      const status = String(st.status ?? "").toLowerCase();
      const ageMin = (now.getTime() - new Date(job.started_at).getTime()) / 60000;
      if (!TERMINAL.includes(status) && !st.completed_at) {
        if (ageMin > Number(cfg.run_timeout_minutes ?? 20)) {
          try { await revyl(c, `/api/v1/execution/tests/status/cancel/${job.revyl_task_id}`, { method: "POST" }); } catch (_e) { /* ignore */ }
          await failJob(c, cfg, job, `Revyl run timed out after ${Math.round(ageMin)} min`);
          out.push({ job: job.id, result: "timeout" });
        } else out.push({ job: job.id, result: "running", status, step: st.current_step_index ?? null, of: st.total_steps ?? null });
        continue;
      }
      const res = await readResult(c, job.revyl_task_id);
      if (st.success === false || res.success === false || !res.code) {
        await c.from("gate_code_jobs").update({ revyl_report_url: res.report_url }).eq("id", job.id);
        await failJob(c, cfg, job, `${st.error_message ?? res.error ?? "no access code read"} (status ${status})`);
        out.push({ job: job.id, result: "failed", type_data_keys: res.type_data_keys });
        continue;
      }
      let path: string | null = null;
      try { if (res.shot) path = await storeShot(c, job, res.shot); } catch (e) { await log(c, "warn", "screenshot_store_failed", job.booking_ref, { job: job.id, error: String(e).slice(0, 200) }); }
      await c.from("gate_code_jobs").update({ status: "ready", code: res.code, pass_validity: res.validity, pass_image_path: path, revyl_report_url: res.report_url,
        finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", job.id);
      await log(c, "info", "job_ready", job.booking_ref, { job: job.id, seconds: Math.round((Date.now() - new Date(job.started_at).getTime()) / 1000), has_image: !!path });
      out.push({ job: job.id, result: "ready", seconds: Math.round((Date.now() - new Date(job.started_at).getTime()) / 1000) });
    } catch (e) {
      await log(c, "warn", "poll_error", job.booking_ref, { job: job.id, error: String(e).slice(0, 300) });
      out.push({ job: job.id, result: "poll_error", error: String(e).slice(0, 200) });
    }
  }
  return out;
}

async function startNext(c: any, cfg: any) {
  if (cfg.enabled !== true) return { started: null, note: "disabled" };
  if (cfg.paused === true) return { started: null, note: `paused: ${cfg.pause_reason ?? ""}` };
  const { count } = await c.from("gate_code_jobs").select("id", { count: "exact", head: true }).eq("status", "running");
  if ((count ?? 0) > 0) return { started: null, note: "a run is in progress" };
  // v2: a queued job whose booking (under its other reference) already has a pass or a job in progress is
  // cancelled instead of run, so one booking never gets a second pass.
  for (let guard = 0; guard < 10; guard++) {
    const { data: cand } = await c.from("gate_code_jobs").select("*").eq("status", "queued").order("created_at").limit(1).maybeSingle();
    if (!cand) break;
    const twin = await activeTwin(c, cand);
    if (!twin) break;
    await c.from("gate_code_jobs").update({ status: "cancelled", error: `duplicate: booking already has gate job ${twin.id} (${twin.status}) under ${twin.booking_ref}`, finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", cand.id).eq("status", "queued");
    await log(c, "warn", "duplicate_cancelled", cand.booking_ref, { job: cand.id, twin: twin.id, twin_ref: twin.booking_ref, twin_status: twin.status });
  }
  const { data: next } = await c.from("gate_code_jobs").select("*").eq("status", "queued").order("created_at").limit(1).maybeSingle();
  if (!next) return { started: null };
  // claim
  const { data: claimed } = await c.from("gate_code_jobs").update({ status: "running", attempts: next.attempts + 1, started_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", next.id).eq("status", "queued").select("*").maybeSingle();
  if (!claimed) return { started: null, note: "lost claim" };
  try {
    const task = await startRun(c, cfg, claimed);
    await c.from("gate_code_jobs").update({ revyl_task_id: task }).eq("id", claimed.id);
    await log(c, "info", "run_started", claimed.booking_ref, { job: claimed.id, task });
    return { started: claimed.id, task };
  } catch (e) {
    await failJob(c, cfg, claimed, `could not start Revyl run: ${String(e).slice(0, 200)}`);
    return { started: null, error: String(e).slice(0, 200) };
  }
}

async function alertWaFailed(c: any, cfg: any, job: any, reason: string) {
  if (job.delivery?.wa_alerted) return;
  const to = job.is_test ? [cfg.test_email] : (cfg.alert_to ?? ["christel@villagehub.co.za"]);
  const cc = job.is_test ? [] : (cfg.alert_cc ?? [HELLO]);
  const html = `<div style="font:400 15px/1.6 Arial,Helvetica,sans-serif;color:#2A2118">${P("Hi Christel,")}${BR}${P("The estate gate pass email went out, but WhatsApp did not deliver the code. Please send the code on WhatsApp by hand if the guest still needs it.")}${BR}${P(`<strong>Name</strong> ${esc(job.first_name)} ${esc(job.last_name)}<br><strong>Mobile</strong> ${esc(job.phone ?? "-")}<br><strong>Booking</strong> ${esc(job.booking_ref)}<br><strong>Code</strong> ${esc(job.code ?? "-")}<br><strong>Why</strong> ${esc(reason.slice(0, 200))}`)}${BR}${VH_SIGNATURE_HTML}</div>`;
  const text = `Hi Christel,\n\nThe estate gate pass email went out, but WhatsApp did not deliver the code.\n\nName: ${clean(job.first_name)} ${clean(job.last_name)}\nMobile: ${job.phone ?? "-"}\nBooking: ${job.booking_ref}\nCode: ${job.code ?? "-"}\nWhy: ${reason.slice(0, 200)}`;
  try { await resend(c, { to, cc, subject: `${job.is_test ? "[TEST] " : ""}Gate WhatsApp not delivered: ${clean(job.first_name)} ${clean(job.last_name)}`, html, text }, `vh-gate-wa-${job.id}`); }
  catch (e) { await log(c, "error", "wa_alert_failed", job.booking_ref, { job: job.id, error: String(e).slice(0, 200) }); }
}

async function reconcileWa(c: any, cfg: any) {
  const { data: rows } = await c.from("gate_code_jobs").select("*").eq("status", "ready").not("delivery->>wamid", "is", null).limit(30);
  const out: any[] = [];
  for (const job of rows ?? []) {
    const d: any = { ...(job.delivery ?? {}) };
    if (!d.wamid || d.wa_failed || d.wa_status === "delivered" || d.wa_status === "read") continue;
    const fail = await waFailure(c, d.wamid);
    if (!fail) {
      const { data: ok } = await c.from("wa_message_statuses").select("status").eq("wa_message_id", d.wamid);
      const delivered = (ok ?? []).some((r: any) => ["delivered", "read"].includes(String(r.status).toLowerCase()));
      if (delivered) {
        d.wa_status = "delivered";
        await c.from("gate_code_jobs").update({ delivery: d, updated_at: new Date().toISOString() }).eq("id", job.id);
      }
      continue;
    }
    d.wa_status = "failed";
    d.wa_failed = true;
    d.wa_error = `${fail.code}: ${fail.detail}`;
    delete d.wamid;
    await c.from("gate_code_jobs").update({ delivery: d, updated_at: new Date().toISOString() }).eq("id", job.id);
    await log(c, "error", "whatsapp_delivery_failed", job.booking_ref, { job: job.id, code: fail.code, detail: fail.detail });
    await alertWaFailed(c, cfg, { ...job, delivery: d }, d.wa_error);
    d.wa_alerted = true;
    await c.from("gate_code_jobs").update({ delivery: d, updated_at: new Date().toISOString() }).eq("id", job.id);
    out.push({ job: job.id, wa_failed: true, code: fail.code });
  }
  return out;
}

async function deliverReady(c: any, cfg: any) {
  const { data: ready } = await c.from("gate_code_jobs").select("*").eq("status", "ready").is("notified_at", null).limit(10);
  const out: any[] = [];
  for (const job of ready ?? []) {
    // v2: the same booking already got (or is getting) its pass under its other reference: send nothing.
    const twin = job.notified_at ? null : await activeTwin(c, job);
    if (twin && twin.status === "ready") {
      const { data: tw } = await c.from("gate_code_jobs").select("notified_at,delivery").eq("id", twin.id).maybeSingle();
      if (tw?.notified_at || tw?.delivery?.email_id || tw?.delivery?.wamid || tw?.delivery?.via) {
        await c.from("gate_code_jobs").update({ delivery: { ...(job.delivery ?? {}), duplicate_of: twin.id }, notified_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", job.id);
        await log(c, "warn", "duplicate_not_sent", job.booking_ref, { job: job.id, twin: twin.id, twin_ref: twin.booking_ref });
        out.push({ job: job.id, duplicate: true, email: false, whatsapp: false });
        continue;
      }
    }
    // Held for the booking confirmation: send nothing. The confirmation's email and WhatsApp
    // carry the code. After a release, or 30 minutes, this function may send it itself.
    if (heldForConfirmation(job)) {
      out.push({ job: job.id, held: true, email: false, whatsapp: false });
      continue;
    }
    const img = await signed(c, job.pass_image_path);
    const d: any = { ...(job.delivery ?? {}) };
    const email = job.is_test ? cfg.test_email : job.email;
    if (email && !d.email_id) {
      try {
        const m = gateEmail(job, img);
        const attachments: any[] = [];
        if (job.pass_image_path) {
          const { data: blob } = await c.storage.from(BUCKET).download(job.pass_image_path);
          if (blob) { const b = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); attachments.push({ filename: `gate-pass-${job.code}.jpg`, content: btoa(s) }); }
        }
        d.email_id = await resend(c, { to: [email], bcc: job.is_test ? undefined : [HELLO], subject: `${job.is_test ? "[TEST] " : ""}${m.subject}`, html: m.html, text: m.text, attachments }, `vh-gate-${job.id}`);
        d.email_at = new Date().toISOString();
      } catch (e) { d.email_error = String(e).slice(0, 200); }
    }
    if (!d.wamid && !d.wa_skipped && Number(d.wa_attempts ?? 0) < 3) {
      d.wa_attempts = Number(d.wa_attempts ?? 0) + 1;
      try {
        const phone = job.is_test ? cfg.test_phone : job.phone;
        const r = await sendWa(c, { ...job, phone }, img);
        if ((r as any).wamid) {
          d.wamid = (r as any).wamid; d.wa_via = (r as any).via; d.wa_at = new Date().toISOString(); d.wa_status = "accepted"; delete d.wa_error;
          const fail = await waFailure(c, d.wamid);
          if (fail) {
            d.wa_status = "failed"; d.wa_failed = true; d.wa_error = `${fail.code}: ${fail.detail}`; delete d.wamid;
            await log(c, "error", "whatsapp_delivery_failed", job.booking_ref, { job: job.id, code: fail.code });
            await alertWaFailed(c, cfg, { ...job, delivery: d }, d.wa_error);
            d.wa_alerted = true;
          }
        } else {
          d.wa_skipped = (r as any).skipped;
          if ((r as any).window_closed || (r as any).needs_alert) {
            d.wa_error = d.wa_skipped;
            await log(c, "warn", "whatsapp_window_closed", job.booking_ref, { job: job.id });
            await alertWaFailed(c, cfg, { ...job, delivery: d }, d.wa_skipped);
            d.wa_alerted = true;
          }
        }
      } catch (e) { d.wa_error = String(e).slice(0, 200); }
    }
    const waOk = !!d.wamid && d.wa_status !== "failed";
    const done = !!d.email_id || waOk;
    await c.from("gate_code_jobs").update({ delivery: d, notified_at: done ? new Date().toISOString() : null, updated_at: new Date().toISOString() }).eq("id", job.id);
    out.push({ job: job.id, email: !!d.email_id, whatsapp: waOk, wa_via: d.wa_via ?? null, wa_error: d.wa_error ?? null, email_error: d.email_error ?? null });
  }
  return out;
}

async function enqueue(c: any, cfg: any, body: any) {
  const ref = clean(body.booking_ref); if (!ref) throw new Error("booking_ref required");
  const start = String(body.start_date ?? "").slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new Error("start_date YYYY-MM-DD required");
  const end = /^\d{4}-\d{2}-\d{2}/.test(String(body.end_date ?? "")) ? String(body.end_date).slice(0, 10) : start;
  const days = Math.max(1, Math.min(5, dayDiff(start, end) + 1));
  const people = (Array.isArray(body.people) ? body.people : []).slice(0, 10);
  if (!people.length) throw new Error("people required");
  const rows = people.map((p: any, i: number) => ({
    booking_ref: ref, source: clean(body.source) || "manual", person_index: i + 1,
    first_name: clean(p.first_name) || "Guest", last_name: clean(p.last_name) || `Village Hub ${i + 1}`,
    phone: storePhone(p.phone), email: clean(p.email) || null, start_date: start, days, validity: validityFor(days),
    is_test: body.is_test === true, delivery: body.hold_for_confirmation === true ? { hold_for_confirmation: true } : {},
  }));
  // v2: same booking under its other reference already has a pass or a job queued/running -> no second job.
  const aliases = await bookingAliases(c, ref);
  const others = aliases.filter((r) => r !== ref);
  let existing: any[] = [];
  if (others.length) {
    const { data: ex } = await c.from("gate_code_jobs").select("id,booking_ref,person_index,status").in("booking_ref", others).in("status", ACTIVE);
    existing = ex ?? [];
  }
  const dupes = rows.filter((r: any) => existing.some((e) => Number(e.person_index) === r.person_index));
  const fresh = rows.filter((r: any) => !dupes.includes(r));
  let data: any[] = [];
  if (fresh.length) {
    const res = await c.from("gate_code_jobs").upsert(fresh, { onConflict: "booking_ref,person_index", ignoreDuplicates: true }).select("id,person_index,status");
    if (res.error) throw new Error(res.error.message);
    data = res.data ?? [];
  }
  if (dupes.length) await log(c, "warn", "duplicate_skipped", ref, { aliases, skipped: dupes.map((d: any) => d.person_index), existing: existing.map((e) => ({ id: e.id, ref: e.booking_ref, status: e.status })) });
  await log(c, "info", "enqueued", ref, { count: fresh.length, days, long_booking: dayDiff(start, end) + 1 > 5 });
  return { enqueued: data, duplicates_skipped: dupes.map((d: any) => ({ person_index: d.person_index, existing: existing.filter((e) => Number(e.person_index) === d.person_index).map((e) => ({ booking_ref: e.booking_ref, status: e.status })) })), aliases, days, note: dayDiff(start, end) + 1 > 5 ? "booking longer than 5 days: pass covers the first 5 days only" : null };
}

Deno.serve(async (req) => {
  const c = sb();
  try {
    if (req.method !== "POST") return j({ ok: false, error: "POST only" }, 405);
    if (!(await authorised(req, c))) return j({ ok: false, error: "unauthorised" }, 401);
    const body = await req.json().catch(() => ({}));
    const mode = body.mode ?? "tick";
    const cfg = await config(c);
    const now = new Date();
    if (mode === "enqueue") return j({ ok: true, ...(await enqueue(c, cfg, body)) });
    if (mode === "test") {
      const start = /^\d{4}-\d{2}-\d{2}$/.test(String(body.start_date ?? "")) ? body.start_date : addDays(new Date(now.getTime() + 2 * 3600000).toISOString().slice(0, 10), 1);
      const days = Math.max(1, Math.min(5, Number(body.days ?? 1)));
      const r = await enqueue(c, cfg, { booking_ref: `TEST-${now.getTime()}`, source: "test", start_date: start, end_date: addDays(start, days - 1), is_test: true,
        people: [{ first_name: body.first_name ?? "Test", last_name: body.last_name ?? "Gatecode", phone: cfg.test_phone, email: cfg.test_email }] });
      const s = await startNext(c, await config(c));
      return j({ ok: true, mode, ...r, start: s });
    }
    if (mode === "tick") {
      const polled = await pollRunning(c, cfg, now);
      const started = await startNext(c, await config(c));
      const delivered = await deliverReady(c, cfg);
      const wa_reconcile = await reconcileWa(c, await config(c));
      return j({ ok: true, mode, polled, started, delivered, wa_reconcile });
    }
    if (mode === "status") {
      const { data: all } = await c.from("gate_code_jobs").select("id,person_index,first_name,last_name,status,code,start_date,days,validity,pass_image_path,notified_at,booking_ref,created_at").in("booking_ref", await bookingAliases(c, clean(body.booking_ref))).order("created_at");
      // v2: one job per person across both references; prefer a ready pass, then one in progress, then the rest.
      const rank = (x: any) => x.status === "ready" ? 3 : (x.status === "running" || x.status === "queued") ? 2 : 1;
      const best = new Map<number, any>();
      for (const x of all ?? []) { const k = Number(x.person_index); const cur = best.get(k); if (!cur || rank(x) > rank(cur)) best.set(k, x); }
      const data = [...best.values()].sort((a, b) => Number(a.person_index) - Number(b.person_index));
      const jobs = [];
      for (const r of data ?? []) jobs.push({ ...r, pass_url: r.status === "ready" ? await signed(c, r.pass_image_path) : null, window: windowText(r.start_date, r.days) });
      return j({ ok: true, jobs });
    }
    if (mode === "release" || mode === "mark_notified") {
      const { data } = await c.from("gate_code_jobs").select("id,delivery").in("booking_ref", await bookingAliases(c, clean(body.booking_ref)));
      for (const r of data ?? []) {
        if (mode === "release") await c.from("gate_code_jobs").update({ delivery: { ...(r.delivery ?? {}), released: true } }).eq("id", r.id);
        else await c.from("gate_code_jobs").update({ delivery: { ...(r.delivery ?? {}), via: body.via ?? "confirmation" }, notified_at: new Date().toISOString() }).eq("id", r.id).eq("status", "ready");
      }
      return j({ ok: true, mode, rows: (data ?? []).length });
    }
    if (mode === "check") {
      // v2 dry run: resolves aliases, shows which jobs exist, and says whether a WhatsApp number is usable. No writes, no sends.
      const ref = clean(body.booking_ref);
      const aliases = ref ? await bookingAliases(c, ref) : [];
      const jobs = ref ? (await jobsForAliases(c, aliases)).map((x: any) => ({ id: x.id, booking_ref: x.booking_ref, person_index: x.person_index, status: x.status, notified: !!x.notified_at })) : [];
      const phones = (Array.isArray(body.phones) ? body.phones : []).map((p: unknown, i: number) => ({ i, stored_kind: localPhone(p) ? "sa_local" : intlPhone(p) ? "international" : "invalid", wa_ok: !!waDest(storePhone(p)) }));
      return j({ ok: true, mode, version: VERSION, aliases, jobs, phones });
    }
    if (mode === "resume") { await setConfig(c, { paused: false, pause_reason: null }); return j({ ok: true, mode }); }
    if (mode === "template_submit") {
      const tk = await waToken(c); if (!tk) return j({ ok: false, error: "no token" }, 500);
      const existing = await templateInfo(tk, LEGACY_WA_TEMPLATE);
      const rejected = existing.find((t: any) => t.status === "REJECTED");
      if (existing.length && !rejected) return j({ ok: true, already: existing.map((t: any) => ({ language: t.language, status: t.status })) });
      const components = [
        { type: "BODY", text: "Hi {{first_name}}, your visitor pass for your Village Hub booking at Nooitgedacht Village is ready.\n\nPass number: {{gate_code}}\nValid {{valid_text}}.\n\nPlease show this pass number to security at the main gate when you arrive. Your booking email has the pass with its QR code.\n\nThe Village Hub",
          example: { body_text_named_params: [ { param_name: "first_name", example: "Marius" }, { param_name: "gate_code", example: "51434" }, { param_name: "valid_text", example: "from 00:00 on 15 December 2026 until 00:00 on 16 December 2026" } ] } } ];
      const payload: any = rejected ? { category: "UTILITY", components } : { name: LEGACY_WA_TEMPLATE, language: "en", category: "UTILITY", parameter_format: "NAMED", components };
      const r = await fetch(rejected ? `${GRAPH}/${rejected.id}` : `${GRAPH}/${WABA_ID}/message_templates`, { method: "POST", headers: { authorization: `Bearer ${tk}`, "content-type": "application/json" }, body: JSON.stringify(payload) });
      const d = await r.json().catch(() => ({}));
      return j({ ok: r.ok, id: d?.id ?? null, success: d?.success ?? null, status: d?.status ?? null, error: d?.error?.message ?? null });
    }
    if (mode === "templates") { const tk = await waToken(c); return j({ ok: true, templates: tk ? (await templateInfo(tk, WA_TEMPLATE)).map((t: any) => ({ language: t.language, status: t.status, category: t.category, rejected_reason: t.rejected_reason ?? null })) : "no token" }); }
    return j({ ok: false, error: "unknown mode" }, 400);
  } catch (e) {
    await log(c, "error", "exception", null, { error: String(e).slice(0, 300) });
    return j({ ok: false, error: String(e).slice(0, 300) }, 500);
  }
});
