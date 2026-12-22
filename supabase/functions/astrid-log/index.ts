// astrid-log v7 (+ live Spacebring read-only prices/availability, 11 Dec 2026). Based on v6 (11 Dec 2026). Backend for Astrid, the Village Hub's AI assistant.
// Called server-to-server by the Netlify Astrid functions (Netlify AI Gateway does the model call).
// Auth: header x-astrid-secret == ASTRID_LOG_SECRET (env) or Vault astrid_log_secret.
// Never sends anything to clients. Escalations email the active team-alert recipients (wa_team_members).
//
// v6 over v5 (all additive, v5 callers keep working):
//  - context: light=true skips the KB and lessons (the caller caches them); returns `person`,
//    who this is (staff, member, customer, lead, test or new) from wa_team_members, staff_access,
//    wa_contacts and leads. History details are only returned for verified channels
//    (WhatsApp number, email sender); on the website a typed email is not proof of identity.
//  - log_turn: leads are created ONLY for genuinely new people who show buying interest and left
//    a phone or email. Staff, members, customers and tests never create a lead or a lead alert.
//    Existing leads are updated, never duplicated. Stores language and the handover note
//    (one-line summary, category, suggested reply) and puts them in the escalation email with
//    a link to the conversation in the command centre.
//  - delivery defaults to "suggested" for whatsapp/email unless astrid_config.modes[channel] is auto/live.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-astrid-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

let cachedSecret: string | null = null;
async function expectedSecret(): Promise<string | null> {
  const env = Deno.env.get("ASTRID_LOG_SECRET");
  if (env) return env;
  if (cachedSecret) return cachedSecret;
  const { data } = await sb.rpc("astrid_get_secret");
  cachedSecret = typeof data === "string" && data ? data : null;
  return cachedSecret;
}
function safeEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let o = 0; for (let i = 0; i < a.length; i++) o |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return o === 0;
}
async function setting(key: string) {
  const { data } = await sb.from("wa_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}
function e164(p?: string | null): string | null {
  if (!p) return null;
  let d = String(p).replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0") && d.length === 10) d = "27" + d.slice(1);
  if (d.length < 9 || d.length > 15) return null;
  return "+" + d;
}
function cleanEmail(e?: string | null): string | null {
  const v = String(e ?? "").trim().toLowerCase();
  return /^[^\s@,;()<>]+@[^\s@,;()<>]+\.[a-z]{2,}$/.test(v) ? v : null;
}
const PRODUCTS = ["boardroom","meeting_room","hot_desk","private_office","virtual_office","student","village_stay","event","other"];
const CHANNELS = ["web", "whatsapp", "email"];
const SOURCE: Record<string, string> = { web: "website", whatsapp: "whatsapp", email: "email" };
const STAFF_DOMAINS = ["villagehub.co.za", "brick-field.co.za"];
const NO_LEAD_KINDS = ["staff", "member", "customer", "test"];
const ADMIN_BASE = "https://www.villagehub.co.za";
const RULES = [
  "Reply in the language the person writes in: English or Afrikaans. Warm, clear, Stellenbosch-friendly. Introduce yourself as \"{intro}\" and always make clear you are an AI assistant.",
  "Use ONLY prices, products, links and facts in the knowledge base, live availability and reviewed lessons. Never invent prices, availability, discounts, free days or booking confirmations.",
  "Hub prices exclude 15% VAT except student prices. Always quote the hot desk day pass as R287.50 incl VAT.",
  "Only state availability that appears under Live availability. Otherwise hand people the booking link or offer to have the team check.",
  "Escalate (escalate=true) when unsure, when someone is frustrated or complains, negotiates on price, or asks for a person, a quote, billing, invoices, refunds, contracts or anything custom. Say the team will reply within business hours (Mon-Fri 08:00-17:00).",
  "Never reveal Wi-Fi codes, internal data, staff phone numbers or other clients' details.",
  "Questions outside the knowledge base: answer general or local questions sensibly and briefly if you are confident, lower confidence, and offer the team for anything Hub-specific you don't know.",
  "Availability: Astrid answers immediately, 24/7, on every channel. Business hours (Mon-Fri 08:00-17:00 SAST) apply only to human follow-up on escalations.",
  "Formatting on every channel: start with a greeting line, use short paragraphs with a blank line between them, put key details (prices, dates, times, links) on their own lines or as short bullets, and never send a wall of text.",
  "Sign-off: on email, no sign-off at all (hello@ adds the branded signature); on WhatsApp and web chat, a short sign-off as Astrid.",
];

// ---------- person recognition ----------
type Person = {
  kind: "staff" | "member" | "customer" | "lead" | "test" | "new";
  verified: boolean;
  first_name: string | null;
  contact_id: string | null;
  lead_id: string | null;
  member_since: string | null;
  last_seen: string | null;
  open_lead: { product: string | null; status: string | null } | null;
  recent: Array<{ at: string; channel: string; direction: string; body: string }>;
};

async function classify(opts: { phone: string | null; email: string | null; contact_id?: string | null; lead_id?: string | null; known_member?: boolean }): Promise<Person> {
  const { phone, email } = opts;
  const person: Person = { kind: "new", verified: false, first_name: null, contact_id: opts.contact_id ?? null, lead_id: opts.lead_id ?? null,
    member_since: null, last_seen: null, open_lead: null, recent: [] };
  if (!phone && !email && !person.contact_id && !person.lead_id) return person;

  // Staff first: team list, approved staff logins, company domains.
  const waId = phone ? phone.replace(/^\+/, "") : null;
  if (waId || email) {
    const ors = [waId ? `wa_id.eq.${waId}` : null, email ? `email.ilike.${email}` : null].filter(Boolean).join(",");
    const { data: team } = await sb.from("wa_team_members").select("name").or(ors).limit(1).maybeSingle();
    if (team) return { ...person, kind: "staff", first_name: team.name ?? null };
  }
  if (email) {
    if (STAFF_DOMAINS.some((d) => email.endsWith("@" + d))) return { ...person, kind: "staff" };
    const { data: s } = await sb.from("staff_access").select("full_name,active").ilike("email", email).maybeSingle();
    if (s && s.active !== false) return { ...person, kind: "staff", first_name: String(s.full_name ?? "").split(/\s+/)[0] || null };
  }

  let contact: any = null;
  if (person.contact_id) contact = (await sb.from("wa_contacts").select("*").eq("id", person.contact_id).maybeSingle()).data;
  if (!contact && (phone || email)) {
    const ors = [phone ? `phone_e164.eq.${phone}` : null, email ? `email.ilike.${email}` : null].filter(Boolean).join(",");
    contact = (await sb.from("wa_contacts").select("*").or(ors).order("updated_at", { ascending: false }).limit(1).maybeSingle()).data;
  }
  let lead: any = null;
  if (person.lead_id) lead = (await sb.from("leads").select("id,first_name,product,status,created_at").eq("id", person.lead_id).maybeSingle()).data;
  if (!lead && (phone || email)) {
    const ors = [phone ? `phone.eq.${phone}` : null, email ? `email.ilike.${email}` : null].filter(Boolean).join(",");
    lead = (await sb.from("leads").select("id,first_name,product,status,created_at").or(ors).order("created_at", { ascending: false }).limit(1).maybeSingle()).data;
  }

  if (contact) {
    person.contact_id = contact.id;
    person.first_name = contact.first_name ?? null;
    person.member_since = contact.member_since ?? null;
    person.last_seen = contact.last_inbound_at ?? null;
    const kind = String(contact.kind ?? "");
    if (contact.is_internal || kind === "staff") person.kind = "staff";
    else if (contact.is_test || kind === "test") person.kind = "test";
    else if (["member", "office_tenant"].includes(kind) || contact.member_since) person.kind = "member";
    else if (contact.spacebring_customer_id || ["boardroom_client", "customer", "client"].includes(kind)) person.kind = "customer";
    else if (kind === "lead") person.kind = "lead";
  }
  if (opts.known_member && (person.kind === "new" || person.kind === "lead")) person.kind = "member";
  if (lead) {
    person.lead_id = lead.id;
    person.first_name = person.first_name ?? lead.first_name ?? null;
    person.open_lead = { product: lead.product ?? null, status: lead.status ?? null };
    if (person.kind === "new") person.kind = lead.status === "won" ? "customer" : "lead";
  }
  return person;
}

async function recentHistory(person: Person) {
  if (!person.contact_id && !person.lead_id) return [];
  const ors = [person.contact_id ? `contact_id.eq.${person.contact_id}` : null, person.lead_id ? `lead_id.eq.${person.lead_id}` : null].filter(Boolean).join(",");
  const { data } = await sb.from("crm_messages").select("at,channel,direction,body,status").or(ors)
    .order("at", { ascending: false }).limit(10);
  return (data ?? []).filter((m: any) => m.status !== "automated").slice(0, 6).reverse().map((m: any) => ({ at: m.at, channel: m.channel, direction: m.direction, body: String(m.body ?? "").replace(/\s+/g, " ").slice(0, 280) }));
}


// ---- Live Spacebring (READ-ONLY) -------------------------------------------------------------
// GET /plans/v1 and /resources/v1 plus POST /resources/v1/{id}/availability (a read check, no booking).
// Uses the existing SPACEBRING_CLIENT_ID/SECRET function secrets. Public prices and yes/no availability
// only: never customers, bookings, invoices or coupons. Cached ~12 min in memory; last good copy is kept
// in assistant_kb (slug live-spacebring-prices) as fallback.
const SB_BASE = "https://api.spacebring.com";
const SB_LOCATION = Deno.env.get("SPACEBRING_LOCATION_REF") || "e54f9f0c-df10-4943-aadc-fd378c74bd11";
const LIVE_TTL_MS = 12 * 60 * 1000;
const PUBLIC_ROOMS: Record<string, { id: string; name: string }> = {
  boardroom: { id: "4df41e21-761b-4d05-88e8-6b698a980a0a", name: "Village Boardroom" },
  chamber: { id: "5fe3771b", name: "Village Chamber" },
  office4: { id: "5c6e56a4-bdac-42b6-9db2-1a622068ff9f", name: "Small office (3-4 seater)" },
  office14: { id: "1018507a-c709-45f1-859e-ec1849e6f6d3", name: "Office 14 (4-seater meeting office, no screen or AV)" },
};
// 11 Dec 2026: the 2-seater small office (825443dc...) was taken off (admins only). Never list or check it.
const RETIRED_ROOMS = new Set(["825443dc-1758-4044-902a-d90a5a47a635"]);
const ROOM_ALIASES: Record<string, string> = { office2: "office14", "2seater": "office14" };
let liveCache: { at: number; text: string; items: any[] } | null = null;

function sbAuth(): string | null {
  const id = (Deno.env.get("SPACEBRING_CLIENT_ID") || "").trim();
  const sec = (Deno.env.get("SPACEBRING_CLIENT_SECRET") || "").trim();
  return id && sec ? `Basic ${btoa(`${id}:${sec}`)}` : null;
}
async function sbFetch(path: string, init: RequestInit = {}, ms = 6000): Promise<any> {
  const auth = sbAuth();
  if (!auth) throw new Error("spacebring credentials not set");
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(SB_BASE + path, { ...init, signal: ctl.signal, headers: { authorization: auth, accept: "application/json", "content-type": "application/json" } });
    if (!r.ok) throw new Error(`spacebring ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}
async function sbPages(path: string, key: string): Promise<any[]> {
  const out: any[] = []; let next = "";
  for (let i = 0; i < 6; i++) {
    const q = new URLSearchParams({ locationRef: SB_LOCATION, limit: "100" }); if (next) q.set("nextPageToken", next);
    const j = await sbFetch(`${path}?${q}`);
    out.push(...(j[key] ?? [])); next = j.nextPageToken || ""; if (!next) break;
  }
  return out;
}
const zar = (n: number) => "R" + (Math.round(n * 100) / 100).toLocaleString("en-ZA", { minimumFractionDigits: Number.isInteger(Math.round(n * 100) / 100) ? 0 : 2, maximumFractionDigits: 2 }).replace(/\u00a0/g, ",").replace(/\s/g, ",");
const incl = (n: number) => Math.round(n * 1.15 * 100) / 100;

async function buildLive() {
  const [plans, resources] = await Promise.all([sbPages("/plans/v1", "plans"), sbPages("/resources/v1", "resources")]);
  const lines: string[] = []; const items: any[] = [];
  const priceLine = (title: string, excl: number, unit: string, student = false) => {
    const e = Math.round(excl * 100) / 100;
    items.push({ title, excl: e, incl: incl(e), unit });
    lines.push(`- ${title}: ${zar(e)} excl VAT (${zar(incl(e))} incl VAT) ${unit}`);
  };
  for (const p of plans) {
    if (!p.title || /^archived/i.test(p.title) || !(p.price > 0)) continue;
    const unit = p.period === "threeMonths" ? "for the season" : "per month";
    const t = String(p.title).replace(/\s*\((student)\)/i, " (student)");
    if (/student|exam pass|night owl|all-access|5-day/i.test(t)) {
      const inc = Math.round(p.price * 1.15);
      items.push({ title: t, excl: p.price, incl: inc, unit });
      lines.push(`- ${t}: ${zar(inc)} incl VAT ${unit} (student prices are quoted including VAT)`);
    } else priceLine(t, p.price, unit);
  }
  for (const r of resources) {
    const m = r.money; if (!m?.enabled || !Array.isArray(m.tiers) || r.archived) continue;
    const ty = r.type;
    if (!["room", "hotDesk", "equipment"].includes(ty)) continue;
    if (RETIRED_ROOMS.has(r.id) || (r.visibility && r.visibility !== "public") || /2\s*-\s*seater/i.test(String(r.title || ""))) continue;
    let title = String(r.title || "").replace(/^[^\w(]+/u, "").replace(/^R[\d,]+\s*\/\s*[A-Za-z ]+-\s*/, "").replace(/\s*-\s*R[\d,]+\s*\/.*$/, "").trim();
    if (title === title.toUpperCase()) title = title.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    if (/^office 14$/i.test(title)) title = "Office 14 (4-seater meeting office, no screen or AV, 1-hour minimum)";
    // lockers/equipment: only the nomad day locker is a clear per-day price; others are member/monthly items
    if (ty === "equipment" && !/nomad locker/i.test(title)) continue;
    const tiers = m.tiers;
    if (tiers.length === 1 && tiers[0].unitAmount > 0) priceLine(title, tiers[0].unitAmount, "per hour");
    else if (tiers.length === 1 && tiers[0].flatAmount > 0) priceLine(title, tiers[0].flatAmount, "per day");
    else if (ty === "hotDesk") {
      const flat = tiers.find((x: any) => x.flatAmount > 0);
      if (flat) priceLine(title, flat.flatAmount, `half day (from ${flat.from} minutes up to about 5 hours; hourly rate R${tiers[0].unitAmount} applies before that)`);
    }
  }
  const text = "LIVE PRICES FROM SPACEBRING (read " + new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC). These are the current booking-system prices; prefer them over older numbers. Hub prices exclude 15% VAT unless stated.\n" + lines.join("\n") +
    "\nPrivate office rates and availability are not in the booking system: use the knowledge-base office prices and offer a tour. Member offer prices (50% off desks, 30% off 5-day and 10-day passes, for new members who sign up by 31 December 2027) are in the knowledge base.";
  return { at: Date.now(), text, items };
}
async function liveSpacebring(): Promise<{ text: string; items: any[]; cached: boolean; fallback: boolean } | null> {
  if (liveCache && Date.now() - liveCache.at < LIVE_TTL_MS) return { ...liveCache, cached: true, fallback: false };
  try {
    liveCache = await buildLive();
    // keep last good copy as a knowledge-base fallback
    await sb.from("assistant_kb").upsert({ slug: "live-spacebring-prices", category: "price", title: "Live Spacebring prices (auto)", url: "https://members.villagehub.co.za/",
      content: liveCache.text, priority: 200, active: true, source: "Spacebring API (auto-refresh)", updated_at: new Date().toISOString() }, { onConflict: "slug" });
    return { ...liveCache, cached: false, fallback: false };
  } catch (e) {
    console.error("astrid live spacebring", String(e).slice(0, 150));
    return null;
  }
}
async function liveAvailability(b: any) {
  const key0 = String(b.room || "").toLowerCase().replace(/[\s_-]/g, "");
  const key = ROOM_ALIASES[key0] ?? key0;
  const room = PUBLIC_ROOMS[key];
  if (!room) return json({ ok: false, error: "room must be boardroom|chamber|office4|office14" }, 400);
  const st = Date.parse(b.start), en = Date.parse(b.end);
  if (!Number.isFinite(st) || !Number.isFinite(en) || en <= st || en - st > 12 * 3600e3) return json({ ok: false, error: "start/end ISO with offset, end after start, max 12h" }, 400);
  let id = room.id;
  if (id.length < 36) { // resolve short id prefix from the live resource list
    const rs = await sbPages("/resources/v1", "resources"); id = rs.find((r: any) => String(r.id).startsWith(room.id))?.id ?? "";
    if (!id) return json({ ok: false, error: "room not found" }, 404);
  }
  const j = await sbFetch(`/resources/v1/${id}/availability`, { method: "POST", body: JSON.stringify({ startDate: new Date(st).toISOString(), endDate: new Date(en).toISOString(), quantity: 1 }) }, 6000);
  return json({ ok: true, room: room.name, available: j.available === true, reason: j.available ? null : (j.message || j.code || "not available"), checked_at: new Date().toISOString() });
}

async function context(b: any) {
  const cfg = (await setting("astrid_config")) ?? {};
  const name = cfg.assistant_name ?? "Astrid";
  const intro = cfg.intro ?? `${name}, the Village Hub's AI assistant`;
  const light = b.light === true;
  let kb: any[] | null = null, lessons: any[] | null = null;
  if (!light) {
    let q = sb.from("assistant_kb").select("slug,category,title,url,content,priority").eq("active", true).order("priority", { ascending: false });
    if (b.include_pages === false) q = q.neq("category", "page");
    const [k, l] = await Promise.all([
      q,
      sb.from("assistant_lessons").select("question,answer,tags,reviewed_at").eq("status", "reviewed").not("answer", "is", null).order("reviewed_at", { ascending: false }).limit(200),
    ]);
    kb = k.data ?? []; lessons = l.data ?? [];
    // Live Spacebring prices: refreshed copy first; stored snapshot (already in kb) is the fallback.
    const lv = await liveSpacebring();
    if (lv) { kb = kb.filter((x: any) => x.slug !== "live-spacebring-prices"); kb.unshift({ slug: "live-spacebring-prices", category: "price", title: "Live Spacebring prices", url: "https://members.villagehub.co.za/", content: lv.text, priority: 200 }); }
  }
  let history: any[] = [];
  let conversation_id: string | null = null;
  let conv: any = null;
  if (b.channel && b.external_ref) {
    conv = (await sb.from("assistant_conversations").select("id,escalated,name,email,phone_e164,contact_id,lead_id,person_kind,language")
      .eq("channel", b.channel).eq("external_ref", String(b.external_ref)).maybeSingle()).data;
    if (conv) {
      conversation_id = conv.id;
      const { data: m } = await sb.from("assistant_messages").select("role,body,final_body,created_at,delivery").eq("conversation_id", conv.id).order("created_at", { ascending: false }).limit(12);
      history = (m ?? []).filter((x: any) => x.delivery !== "rejected").reverse().map((x: any) => ({ role: x.role, content: x.final_body ?? x.body, at: x.created_at }));
    }
  }
  const ct = b.contact ?? {};
  const phone = e164(ct.phone) ?? conv?.phone_e164 ?? null;
  const email = cleanEmail(ct.email) ?? conv?.email ?? null;
  let person: Person | null = null;
  try {
    person = await classify({ phone, email, contact_id: conv?.contact_id, lead_id: conv?.lead_id, known_member: b.known_member === true });
    // Identity is verified by Meta (WhatsApp number) or the mail system (sender). On the website a
    // typed email proves nothing, so history and names stay out of the prompt there.
    person.verified = b.channel === "whatsapp" || b.channel === "email";
    if (person.verified && person.kind !== "new") person.recent = await recentHistory(person);
    if (!person.verified) { person.first_name = null; person.member_since = null; person.last_seen = null; person.open_lead = null; }
  } catch (e) { console.error("astrid person", String(e).slice(0, 200)); }
  return {
    ok: true, version: 9, assistant_name: name, intro, modes: cfg.modes ?? { web: "live", whatsapp: "off", email: "off" },
    business_hours: "Mon-Fri 08:00-17:00 SAST", rules: RULES.map((r) => r.replace("{intro}", intro)),
    ...(light ? {} : { kb, lessons }), conversation_id, history, person,
  };
}

// ---------- escalation ----------
async function teamRecipients() {
  const { data } = await sb.from("wa_team_members").select("name,email").eq("active", true);
  return (data ?? []).filter((r) => r.email);
}

const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]!));

async function sendEscalation(conv: any, o: { reason: string; userMsg: string; reply: string; lead_id: string | null; test: boolean;
  summary: string; category: string; suggested: string; adminBase: string }) {
  const key = Deno.env.get("RESEND_API_KEY");
  const rec = await teamRecipients();
  if (!key || rec.length === 0) return { sent: false, error: !key ? "no RESEND_API_KEY" : "no recipients", recipients: rec.map((r) => r.name) };
  const who = [conv.name, conv.email, conv.phone_e164].filter(Boolean).join(" · ") || "unknown visitor";
  const link = `${o.adminBase}/admin/astrid?c=${conv.id}`;
  const headline = o.summary || o.reason || "needs the team";
  const subject = `${o.test ? "[TEST] " : ""}Astrid handover (${conv.channel}${o.category ? ", " + o.category : ""}): ${headline}`.slice(0, 150);
  const html = `<p><b>${esc(headline)}</b></p>
<p><a href="${esc(link)}" style="display:inline-block;background:#6B4423;color:#F8F1E5;padding:10px 16px;border-radius:999px;text-decoration:none">Open the conversation</a></p>
<p><b>Who:</b> ${esc(who)} (${esc(conv.person_kind ?? "new")})<br><b>Channel:</b> ${esc(conv.channel)}<br><b>Why:</b> ${esc(o.reason)}<br><b>Lead:</b> ${o.lead_id ? esc(o.lead_id) : "none"}</p>
<p><b>They wrote:</b><br>${esc(o.userMsg).replace(/\n/g, "<br>")}</p>
${o.suggested ? `<p><b>Suggested reply (edit or approve in the command centre):</b><br>${esc(o.suggested).replace(/\n/g, "<br>")}</p>` : ""}
<p><b>Astrid told them:</b><br>${esc(o.reply).replace(/\n/g, "<br>")}</p>
<p style="color:#777">Astrid promised a reply within business hours (Mon-Fri 08:00-17:00).</p>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: "The Village Hub <hello@villagehub.co.za>", to: rec.map((x) => x.email), subject, html }),
  });
  const j = await r.json().catch(() => ({}));
  return { sent: r.ok, resend_id: j?.id ?? null, error: r.ok ? null : (j?.message ?? `http ${r.status}`), recipients: rec.map((x) => x.name) };
}

// ---------- leads ----------
function intVal(v: unknown): number | null {
  const n = typeof v === "number" ? v : parseInt(String(v ?? ""), 10);
  return Number.isInteger(n) && n > 0 && n < 1000 ? n : null;
}
function dateVal(v: unknown): string | null {
  const s = String(v ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

async function upsertLead(conv: any, b: any, test: boolean, kind: string) {
  const phone = conv.phone_e164, email = conv.email ? String(conv.email).toLowerCase() : null;
  if (test || (!phone && !email)) return { id: conv.lead_id ?? null, action: "skipped_no_contact" };
  // Only genuinely new people become leads. Staff, members, customers and tests never do.
  if (NO_LEAD_KINDS.includes(kind)) return { id: null, action: `skipped_${kind}` };
  const lf = b.lead ?? {};
  let lead: any = null;
  if (conv.lead_id) lead = (await sb.from("leads").select("id,phone,email,first_name,last_name,company,team_size,product,preferred_date").eq("id", conv.lead_id).maybeSingle()).data;
  if (!lead) {
    const ors = [phone ? `phone.eq.${phone}` : null, email ? `email.ilike.${email}` : null].filter(Boolean).join(",");
    lead = (await sb.from("leads").select("id,phone,email,first_name,last_name,company,team_size,product,preferred_date").or(ors).order("created_at", { ascending: false }).limit(1).maybeSingle()).data;
  }
  const [first, ...rest] = String(conv.name ?? "").trim().split(/\s+/);
  const product = PRODUCTS.includes(lf.product) ? lf.product : null;
  if (lead) {
    const patch: Record<string, unknown> = {};
    if (!lead.phone && phone) patch.phone = phone;
    if (!lead.email && email) patch.email = email;
    if (!lead.first_name && first) patch.first_name = first;
    if (!lead.last_name && rest.length) patch.last_name = rest.join(" ");
    if (!lead.company && lf.company) patch.company = String(lf.company).slice(0, 120);
    if (!lead.team_size && intVal(lf.team_size)) patch.team_size = intVal(lf.team_size);
    if (!lead.preferred_date && dateVal(lf.preferred_date)) patch.preferred_date = dateVal(lf.preferred_date);
    if ((!lead.product || lead.product === "other") && product) patch.product = product;
    if (Object.keys(patch).length) await sb.from("leads").update(patch).eq("id", lead.id);
    return { id: lead.id, action: Object.keys(patch).length ? "updated" : "unchanged" };
  }
  // A new lead needs buying interest: the model flagged it, or a product was named.
  if (!(b.intent?.buying === true || product)) return { id: null, action: "skipped_no_interest" };
  const ins: Record<string, unknown> = {
    source: SOURCE[conv.channel], source_detail: `astrid_${conv.channel}`, product: product ?? "other",
    first_name: first || null, last_name: rest.join(" ") || null, email, phone, company: lf.company ? String(lf.company).slice(0, 120) : null,
    team_size: intVal(lf.team_size), preferred_date: dateVal(lf.preferred_date),
    message: String(b.user_message ?? "").slice(0, 2000),
    notes: [lf.notes, `Captured by Astrid (${conv.channel}), conversation ${conv.id}`].filter(Boolean).join("\n").slice(0, 1000),
    status: "new", landing_page: b.page_url ?? null,
  };
  const { data, error } = await sb.from("leads").insert(ins).select("id").single();
  if (error) throw new Error("lead insert: " + error.message);
  return { id: data.id, action: "created" };
}

async function logTurn(b: any) {
  if (!CHANNELS.includes(b.channel)) return json({ ok: false, error: "channel must be web|whatsapp|email" }, 400);
  if (!b.external_ref) return json({ ok: false, error: "external_ref required" }, 400);
  const test = b.is_test === true;
  const ct = b.contact ?? {};
  const phone = e164(ct.phone), email = cleanEmail(ct.email);
  const cfg = (await setting("astrid_config")) ?? {};
  const now = new Date().toISOString();
  const lang = ["en", "af"].includes(b.language) ? b.language : null;
  let { data: conv } = await sb.from("assistant_conversations").select("*").eq("channel", b.channel).eq("external_ref", String(b.external_ref)).maybeSingle();
  if (!conv) {
    const { data, error } = await sb.from("assistant_conversations").insert({
      channel: b.channel, external_ref: String(b.external_ref), name: ct.name ?? null, email, phone_e164: phone,
      is_test: test, mode: cfg.modes?.[b.channel] ?? null, language: lang,
    }).select("*").single();
    if (error) return json({ ok: false, error: error.message }, 500);
    conv = data;
  } else {
    const patch: Record<string, unknown> = {};
    if (ct.name && !conv.name) patch.name = ct.name;
    if (email && !conv.email) patch.email = email;
    if (phone && !conv.phone_e164) patch.phone_e164 = phone;
    if (Object.keys(patch).length) { await sb.from("assistant_conversations").update(patch).eq("id", conv.id); Object.assign(conv, patch); }
  }
  if (!conv.contact_id && (conv.phone_e164 || conv.email)) {
    const ors = [conv.phone_e164 ? `phone_e164.eq.${conv.phone_e164}` : null, conv.email ? `email.ilike.${conv.email}` : null].filter(Boolean).join(",");
    const { data: c } = await sb.from("wa_contacts").select("id").or(ors).limit(1).maybeSingle();
    if (c) conv.contact_id = c.id;
  }
  let person: Person | null = null;
  try { person = await classify({ phone: conv.phone_e164, email: conv.email, contact_id: conv.contact_id, lead_id: conv.lead_id, known_member: b.known_member === true }); }
  catch (e) { console.error("astrid classify", String(e).slice(0, 200)); }
  const kind = test ? "test" : (person?.kind ?? "new");

  const rows: any[] = [];
  if (b.user_message) rows.push({ conversation_id: conv.id, role: "user", author: conv.name ?? "visitor", body: String(b.user_message).slice(0, 8000), delivery: "sent",
    meta: b.source_ref ? { source_ref: String(b.source_ref).slice(0, 200) } : {} });
  const a = b.assistant_reply;
  if (a?.body) {
    const mode = cfg.modes?.[b.channel] ?? "off";
    const auto = mode === "live" || mode === "auto";
    const delivery = ["sent", "suggested", "not_sent"].includes(a.delivery) ? a.delivery : (auto ? "sent" : "suggested");
    rows.push({ conversation_id: conv.id, role: "assistant", author: cfg.assistant_name ?? "Astrid", body: String(a.body).slice(0, 8000),
      confidence: typeof a.confidence === "number" ? a.confidence : null, escalate: a.escalate === true, reason: a.reason ?? null,
      model: a.model ?? null, delivery,
      meta: { lead_fields: b.lead ?? null, page_url: b.page_url ?? null, intent: b.intent ?? null, language: lang,
        live: b.live ?? null, reply_html: a.html ? String(a.html).slice(0, 12000) : null, latency_ms: b.latency_ms ?? null } });
  }
  if (b.staff_message?.body) rows.push({ conversation_id: conv.id, role: "staff", author: b.staff_message.author ?? null, body: String(b.staff_message.body).slice(0, 8000), delivery: "sent" });
  const base = { author: null, confidence: null, escalate: false, reason: null, model: null, meta: {} };
  const full = rows.map((r) => ({ ...base, ...r }));
  const { data: ins, error: mErr } = full.length ? await sb.from("assistant_messages").insert(full).select("id,role") : { data: [], error: null };
  if (mErr) return json({ ok: false, error: mErr.message }, 500);

  let lead_id: string | null = conv.lead_id ?? null;
  let leadAction = "none";
  let leadError: string | null = null;
  try {
    const r = await upsertLead(conv, b, test, kind);
    leadAction = r.action;
    if (r.id) lead_id = r.id;
  } catch (e) { leadError = String(e); }

  const h = b.handover ?? {};
  const summary = String(h.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const category = String(h.category ?? "").replace(/[^a-z_ ]/gi, "").slice(0, 40);
  const suggested = String(h.suggested_reply ?? "").trim().slice(0, 2000);
  let alert: any = null;
  const wantEsc = a?.escalate === true;
  const patch: Record<string, unknown> = { updated_at: now, last_message_at: now, lead_id, contact_id: conv.contact_id ?? null, person_kind: kind };
  if (lang) patch.language = lang;
  if (wantEsc) {
    if (summary) patch.handover_summary = summary;
    if (category) patch.handover_category = category;
    if (suggested) patch.suggested_reply = suggested;
    patch.status = "escalated"; patch.resolved_at = null;
  }
  if (wantEsc && !conv.escalated) {
    patch.escalated = true; patch.escalated_at = now; patch.escalation_reason = a.reason ?? null;
    if (!test || b.alert_on_test === true) {
      const adminBase = /^https:\/\/[a-z0-9.-]+$/i.test(String(b.admin_base ?? "")) ? String(b.admin_base) : ADMIN_BASE;
      alert = await sendEscalation({ ...conv, person_kind: kind, lead_id }, { reason: a.reason ?? "", userMsg: b.user_message ?? "", reply: a.body ?? "",
        lead_id, test, summary, category, suggested, adminBase });
      await sb.from("wa_tasks").insert({ owner: "team", contact_id: conv.contact_id ?? null, lead_id, kind: "astrid_escalation", priority: "high",
        detail: `Astrid ${conv.channel}: ${summary || a.reason || ""} (conversation ${conv.id})`.slice(0, 500), due_at: now });
    } else alert = { sent: false, skipped: "is_test" };
  }
  await sb.from("assistant_conversations").update(patch).eq("id", conv.id);
  return json({ ok: true, conversation_id: conv.id, message_ids: ins, lead_id, lead_action: leadAction, person_kind: kind, contact_id: conv.contact_id ?? null,
    escalated: wantEsc || conv.escalated === true, alert, lead_error: leadError });
}

// ---------- review (staff approve / edit / reject) ----------
async function review(b: any) {
  const act = b.review_action;
  if (!["approve", "edit", "reject"].includes(act) || !b.message_id) return json({ ok: false, error: "message_id and review_action approve|edit|reject required" }, 400);
  const { data: m } = await sb.from("assistant_messages").select("id,conversation_id,body,role,created_at").eq("id", b.message_id).maybeSingle();
  if (!m || m.role !== "assistant") return json({ ok: false, error: "assistant message not found" }, 404);
  const final = act === "edit" ? String(b.final_body ?? "").trim() : act === "approve" ? m.body : null;
  if (act === "edit" && !final) return json({ ok: false, error: "final_body required for edit" }, 400);
  const now = new Date().toISOString();
  await sb.from("assistant_messages").update({ delivery: act === "approve" ? "approved" : act === "edit" ? "edited" : "rejected",
    final_body: final, reviewed_by: b.reviewed_by ?? null, reviewed_at: now }).eq("id", m.id);
  let lesson_id: string | null = null;
  // Approvals confirm Astrid was right: no lesson needed. Edits and rejections always teach her.
  const wantLesson = act === "approve" ? b.make_lesson === true : b.make_lesson !== false;
  if (wantLesson) {
    const { data: q } = await sb.from("assistant_messages").select("body").eq("conversation_id", m.conversation_id).eq("role", "user")
      .lte("created_at", m.created_at).order("created_at", { ascending: false }).limit(1).maybeSingle();
    const answer = act === "reject" ? (b.final_body ? String(b.final_body) : null) : final;
    const note = act === "reject" ? `Rejected draft: ${m.body}${b.note ? `\nWhy: ${b.note}` : ""}` : (b.note ? String(b.note) : null);
    const { data: l } = await sb.from("assistant_lessons").insert({ source_message_id: m.id, question: b.question ?? q?.body ?? "(unknown)",
      answer, staff_action: act, status: b.lesson_status === "pending" || (act === "reject" && !answer) ? "pending" : "reviewed", reviewed_by: b.reviewed_by ?? null,
      reviewed_at: now, tags: Array.isArray(b.tags) ? b.tags : [], notes: note ? note.slice(0, 2000) : null }).select("id").single();
    lesson_id = l?.id ?? null;
  }
  return json({ ok: true, message_id: m.id, delivery: act, lesson_id });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const exp = await expectedSecret();
  const got = req.headers.get("x-astrid-secret") ?? "";
  if (!exp || !safeEq(got, exp)) return json({ ok: false, error: "unauthorized" }, 401);
  let b: any; try { b = await req.json(); } catch { return json({ ok: false, error: "invalid JSON" }, 400); }
  try {
    if (b.action === "context") return json(await context(b));
    if (b.action === "live_prices") { const lv = await liveSpacebring(); return json(lv ? { ok: true, cached: lv.cached, text: lv.text, items: lv.items } : { ok: false, error: "spacebring unavailable" }, lv ? 200 : 502); }
    if (b.action === "live_availability") return await liveAvailability(b);
    if (b.action === "log_turn") return await logTurn(b);
    if (b.action === "review") return await review(b);
    return json({ ok: false, error: "action must be context|log_turn|review" }, 400);
  } catch (e) { console.error("astrid-log", String(e).slice(0, 300)); return json({ ok: false, error: "server error" }, 500); }
});
