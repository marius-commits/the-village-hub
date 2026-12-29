// GENERATED: merged from _shared/rules.ts, engine.ts, inbox.ts, secrets.ts (deploy file limit).
import { AUTO_SEND, GRAPH_MESSAGES_URL, REVIEW_LINK, TIMEZONE, WA_PHONE_NUMBER_ID, WA_WABA_ID } from "./constants.ts";
import { serviceClient } from "./db.ts";
import { alertHelloOnRating } from "./rating-alert.ts";
// ---- rules.ts ----

export const OPT_OUT_PHRASES = [
  "stop",
  "unsubscribe",
  "opt out",
  "opt-out",
  "nee dankie",
  "please stop",
  "stop messages",
];

export function isOptOutText(text: string | undefined): boolean {
  if (!text) return false;
  const n = text.trim().toLowerCase();
  return OPT_OUT_PHRASES.some((p) => n === p || n.includes(p));
}

/** Minutes from midnight SAST for a Date. */
export function sastParts(at: Date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(at).map((p) => [p.type, p.value]),
  );
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const weekday = parts.weekday; // Mon, Tue, ...
  return { hour, minute, weekday, minutes: hour * 60 + minute };
}

export function inQuietHours(at: Date = new Date()): boolean {
  const { hour } = sastParts(at);
  return hour >= 20 || hour < 7;
}

export function isSundaySast(at: Date = new Date()): boolean {
  return sastParts(at).weekday === "Sun";
}

export function inBusinessHours(at: Date = new Date()): boolean {
  const { hour, weekday } = sastParts(at);
  const weekdayOpen = ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(weekday);
  return weekdayOpen && hour >= 7 && hour < 18;
}

export function nextSendAt(category: string, at: Date = new Date()): Date {
  // If in quiet hours, wait until 07:00 SAST (marketing 09:00). Sunday marketing → Monday 09:00.
  const marketing = category === "marketing";
  if (marketing && isSundaySast(at)) {
    // Push to Monday 09:00 SAST — compute via iterating hours.
    const next = new Date(at.getTime());
    for (let i = 0; i < 48; i++) {
      next.setTime(next.getTime() + 60 * 60 * 1000);
      const p = sastParts(next);
      if (p.weekday === "Mon" && p.hour === 9) {
        next.setMinutes(0, 0, 0);
        return next;
      }
    }
  }
  if (inQuietHours(at)) {
    const targetHour = marketing ? 9 : 7;
    const next = new Date(at.getTime());
    for (let i = 0; i < 24; i++) {
      next.setTime(next.getTime() + 60 * 60 * 1000);
      const p = sastParts(next);
      if (p.hour === targetHour) {
        next.setMinutes(0, 0, 0);
        return next;
      }
    }
  }
  return at;
}

export function renderTemplate(
  body: string,
  variables: Record<string, string | number | undefined>,
): string {
  return body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => {
    const v = variables[key];
    return v === undefined || v === null ? `{{${key}}}` : String(v);
  });
}

export function reviewLinkAllowed(score: number, route: string): boolean {
  if (score < 4) return false;
  return route === "review";
}

export function normalizeName(s: string): string {
  return s.toLowerCase().trim().replace(/\s+/g, " ");
}

export const PRICE_RULE =
  "Quote Village Hub prices excluding 15% VAT, except student plans (including VAT). Never invent a price.";
export const FREE_DAY_RULE =
  "No standalone free day pass. A free day is only for tour bookers, offered by Christel, never automatic.";
export const VILLAGE_TABLE_RULE =
  "Catering is on request from The Village Table. Never attack or criticise The Village Table.";
export const REVIEW_RULE =
  `Ratings 4–5 may get ${REVIEW_LINK} only after the reviewer-list check and a 6-month cap. Ratings 1–3 go to Christel and never get the link.`;

// ---- engine.ts ----

export type InboundEvent = {
  dry_run_test?: boolean;
  event?: string;
  trigger_id?: string;
  product?: string;
  text?: string;
  rating?: number;
  contact?: {
    first_name?: string;
    last_name?: string;
    phone?: string;
    email?: string;
    is_test?: boolean;
  };
  variables?: Record<string, string>;
  referral?: Record<string, unknown>;
  lead_id?: string;
};

export function pickTriggerId(ev: InboundEvent): string {
  if (ev.trigger_id) return ev.trigger_id;
  if (ev.referral) return "A4";
  if (isOptOutText(ev.text)) return "D6";
  if (typeof ev.rating === "number") {
    return ev.rating <= 3 ? "B8" : "B7";
  }
  const product = (ev.product || "").toLowerCase();
  if (product.includes("board") || product.includes("meeting") || product.includes("event")) return "A7";
  if (product.includes("office")) return "A8";
  if (product.includes("student")) return "A9";
  if (product.includes("virtual")) return "A6";
  if (ev.event === "inbound") return "D1";
  return "A5";
}


const APPROVAL_PAGE =
  "https://marius-commits.github.io/village-hub-whatsapp-approvals/approve.html";
const CHRISTEL_PHONE = "+27725310904";

async function loadSetting(
  sb: ReturnType<typeof serviceClient>,
  key: string,
): Promise<Record<string, unknown> | null> {
  const { data } = await sb.from("wa_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

async function getChristelContact(sb: ReturnType<typeof serviceClient>) {
  const setting = await loadSetting(sb, "christel_alert_phone");
  const phone = (typeof setting?.value === "string" && setting.value) || CHRISTEL_PHONE;
  const { data } = await sb
    .from("wa_contacts")
    .select("id, first_name, last_name, phone_e164, kind, is_test, muted, is_internal")
    .eq("phone_e164", phone)
    .maybeSingle();
  return data;
}

function isStaffAlertEvent(triggerId: string, templateCode?: string | null, kind?: string | null) {
  return triggerId === "D2" || templateCode === "T33" || kind === "internal";
}

async function queueChristelStaffAlert(
  sb: ReturnType<typeof serviceClient>,
  opts: {
    parentQueueId: string;
    leadId?: string | null;
    alertType: string;
    contactName: string;
    contactPhone: string;
    summary: string;
    isTest: boolean;
  },
) {
  const christel = await getChristelContact(sb);
  const { data: tpl } = await sb
    .from("wa_templates")
    .select("body, name, code, language")
    .eq("code", "T33")
    .eq("language", "en")
    .maybeSingle();
  const pageSetting = await loadSetting(sb, "approval_page_url");
  const base = (typeof pageSetting?.value === "string" && pageSetting.value) || APPROVAL_PAGE;
  const adminLink = `${base}?id=${opts.parentQueueId}`;
  const variables = {
    alert_type: opts.alertType,
    summary: `From ${opts.contactName} (${opts.contactPhone}). ${opts.summary}`.slice(0, 220),
    admin_link: adminLink,
  };
  const rendered = tpl
    ? renderTemplate(tpl.body, variables)
    : `Village Hub staff alert: there is a new ${variables.alert_type} that needs a follow-up today. ${variables.summary} Please open the approval page for the full details and take it from there: ${adminLink} Thank you.`;
  const { error } = await sb.from("wa_message_queue").insert({
    trigger_id: "D2",
    contact_id: christel?.id ?? null,
    lead_id: opts.leadId ?? null,
    entity_ref: opts.parentQueueId,
    dedupe_key: `D2:staff-alert:${opts.parentQueueId}`,
    channel: "whatsapp",
    kind: "internal",
    template_name: tpl?.name ?? "vh_staff_alert",
    template_code: "T33",
    template_lang: "en",
    variables,
    rendered_text: rendered,
    parent_queue_id: opts.parentQueueId,
    status: "pending_approval",
    is_test: opts.isTest,
    send_after: new Date().toISOString(),
  });
  if (error && !String(error.message).toLowerCase().includes("duplicate")) {
    throw new Error(error.message);
  }
}

async function upsertContact(
  sb: ReturnType<typeof serviceClient>,
  ev: InboundEvent,
) {
  const phone = ev.contact?.phone;
  const isTest = ev.contact?.is_test === true || ev.dry_run_test === true;
  if (!phone && !ev.contact?.email) return null;

  if (phone) {
    const { data: existing } = await sb
      .from("wa_contacts")
      .select("id, first_name, last_name, phone_e164, kind, is_test, muted, is_internal")
      .eq("phone_e164", phone)
      .maybeSingle();
    if (existing) return existing;
  }

  const { data, error } = await sb
    .from("wa_contacts")
    .insert({
      first_name: ev.contact?.first_name ?? null,
      last_name: ev.contact?.last_name ?? null,
      phone_e164: phone ?? null,
      email: ev.contact?.email ?? null,
      kind: isTest ? "test" : "lead",
      is_test: isTest,
    })
    .select("id, first_name, last_name, phone_e164, kind, is_test, muted, is_internal")
    .single();
  if (error) throw error;

  await sb.from("wa_consent").insert({
    contact_id: data.id,
    service_ok: true,
    marketing_opt_in: false,
  });
  return data;
}

export async function handleInboundEvent(ev: InboundEvent) {
  const triggerId = pickTriggerId(ev);
  const sb = serviceClient();

  const { data: trigger, error: tErr } = await sb
    .from("wa_trigger_config")
    .select("*")
    .eq("trigger_id", triggerId)
    .maybeSingle();
  if (tErr) throw new Error(tErr.message);
  if (!trigger) throw new Error(`unknown trigger ${triggerId}`);

  let contact = await upsertContact(sb, ev);
  if (triggerId === "D2") {
    const christel = await getChristelContact(sb);
    if (christel) contact = christel;
  }

  if (isOptOutText(ev.text) && contact) {
    await sb.from("wa_consent").upsert({
      contact_id: contact.id,
      whatsapp_opt_out: true,
      marketing_opt_in: false,
      updated_at: new Date().toISOString(),
    });
    await sb.from("wa_consent_events").insert({
      contact_id: contact.id,
      change: "stop",
      source: "wa-trigger-router",
      raw_text: ev.text ?? null,
    });
    await sb
      .from("wa_message_queue")
      .update({ status: "blocked", blocked_reason: "opt_out" })
      .eq("contact_id", contact.id)
      .in("status", ["draft", "pending_approval", "approved"]);
  }

  let template: {
    body: string;
    name: string;
    code: string;
    language: string;
    category: string;
  } | null = null;
  if (trigger.template_code) {
    const { data: tpl } = await sb
      .from("wa_templates")
      .select("body, name, code, language, category")
      .eq("code", trigger.template_code)
      .eq("language", trigger.template_lang ?? "en")
      .maybeSingle();
    template = tpl;
  }

  const firstName = ev.contact?.first_name || contact?.first_name || "there";
  const variables = {
    first_name: firstName,
    product: ev.product || "The Village Hub",
    agent_name: "Christel",
    ...(ev.variables || {}),
  };
  let rendered = template
    ? renderTemplate(template.body, variables)
    : ev.text || `Internal event ${triggerId}`;

  let blockedReason: string | null = null;
  let status: "draft" | "pending_approval" | "blocked" = "pending_approval";

  if (typeof ev.rating === "number") {
    const { data: route, error: rErr } = await sb.rpc("wa_route_rating", {
      p_contact: contact?.id ?? null,
      p_score: ev.rating,
    });
    if (rErr) throw new Error(rErr.message);
    if (ev.rating <= 3) {
      if (rendered.includes("g.page") || rendered.includes("review")) {
        blockedReason = "low_rating_must_never_include_review_link";
        status = "blocked";
      }
      if (contact) {
        await sb.from("wa_ratings").insert({
          contact_id: contact.id,
          trigger_id: "B8",
          score: ev.rating,
          routed: "escalated",
        });
        await sb.from("wa_tasks").insert({
          owner: "christel",
          contact_id: contact.id,
          kind: "low_rating",
          priority: "high",
          detail: `Rating ${ev.rating}. Do not send the Google review link.`,
        });
      }
    } else if (route !== "review" && triggerId === "B7") {
      const { data: thanks } = await sb
        .from("wa_templates")
        .select("body, name, code, language, category")
        .eq("code", "F-B7B")
        .eq("language", "en")
        .maybeSingle();
      if (thanks) {
        template = thanks;
        rendered = renderTemplate(thanks.body, variables);
      }
    }
  }

  if (contact?.muted || contact?.is_internal) {
    status = "blocked";
    blockedReason = "blocked_internal_or_muted";
  }

  if (contact) {
    const { data: gate } = await sb.rpc("wa_can_send", {
      p_contact: contact.id,
      p_category: trigger.category,
      p_at: new Date().toISOString(),
    });
    if (typeof gate === "string" && gate.startsWith("blocked_")) {
      status = "blocked";
      blockedReason = gate;
    }
  }

  if (status !== "blocked") {
    // First week: every outbound message, including dry-run, lands in the
    // approval queue. Auto-send stays off; nothing leaves without approve.
    status = "pending_approval";
  }

  const sendAfter = nextSendAt(trigger.category || "utility");
  const entity = ev.lead_id || ev.contact?.phone || ev.event || "event";
  const dedupe = `${triggerId}:${entity}:${ev.event || "ack"}:${Date.now()}`;

  const { data: queued, error: qErr } = await sb
    .from("wa_message_queue")
    .insert({
      trigger_id: triggerId,
      contact_id: contact?.id ?? null,
      lead_id: ev.lead_id ?? null,
      entity_ref: entity,
      dedupe_key: dedupe,
      channel: "whatsapp",
      kind: triggerId === "D2" || trigger.category === "internal"
        ? "internal"
        : (template && String(template.code).startsWith("T") ? "template" : "text"),
      template_name: template?.name ?? trigger.template_name,
      template_code: template?.code ?? trigger.template_code,
      template_lang: template?.language ?? "en",
      variables,
      rendered_text: rendered,
      status,
      is_test: ev.dry_run_test === true || ev.contact?.is_test === true,
      send_after: sendAfter.toISOString(),
      blocked_reason: blockedReason,
    })
    .select("id, status, trigger_id, rendered_text, is_test, blocked_reason")
    .single();
  if (qErr) throw new Error(qErr.message);

  const queuedKind = template && String(template.code).startsWith("T") && trigger.category !== "internal"
    ? "template"
    : (trigger.category === "internal" || triggerId === "D2" ? "internal" : "text");
  if (
    queued &&
    queued.status === "pending_approval" &&
    !isStaffAlertEvent(triggerId, template?.code ?? trigger.template_code, queuedKind)
  ) {
    await queueChristelStaffAlert(sb, {
      parentQueueId: queued.id,
      leadId: ev.lead_id ?? null,
      alertType: triggerId.startsWith("A") ? "New lead awaiting approval" : "Message awaiting approval",
      contactName: ev.contact?.first_name || contact?.first_name || "a contact",
      contactPhone: ev.contact?.phone || contact?.phone_e164 || "hidden",
      summary: (queued.rendered_text || rendered || "").slice(0, 180),
      isTest: ev.dry_run_test === true || ev.contact?.is_test === true,
    });
  }

  if (ev.text && contact) {
    await sb.from("wa_message_log").insert({
      direction: "in",
      contact_id: contact.id,
      trigger_id: triggerId,
      channel: "whatsapp",
      body: ev.text,
      status: "received",
      referral: ev.referral ?? null,
      counts_toward_cap: false,
    });
    await sb.from("wa_contacts").update({
      last_inbound_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("id", contact.id);
  }

  return {
    ok: true,
    auto_send: AUTO_SEND,
    sent: false,
    trigger_id: triggerId,
    trigger_enabled: trigger.enabled,
    trigger_dry_run: trigger.dry_run,
    quiet_hours: inQuietHours(),
    queue: queued,
  };
}

// ---- inbox.ts ----
import { dispatchTeamAlerts, handleTeamStatus, maybeRelayTeamReply } from "./team-alerts.ts";
import { maybeAstridStaffTest } from "./astrid-test.ts";

type SB = ReturnType<typeof serviceClient>;
const INBOX_URL = "https://marius-commits.github.io/village-hub-whatsapp-approvals/inbox.html";
const MARIUS_PHONE = "+27827568081";
const DEFAULT_CHRISTEL_PHONE = "+27725310904";
const HUB_PHONE = "+27632603513";
const GRAPH = "https://graph.facebook.com/v21.0";
const DAY_MS = 24 * 60 * 60 * 1000;
const ALERT_RATE_MS = 10 * 60 * 1000;
const OPT_IN_WORDS = ["start", "unstop", "subscribe", "begin"];

function tsFromMeta(t: unknown): string {
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
}

function e164(waId: string): string {
  const d = String(waId || "").replace(/[^0-9]/g, "");
  return d ? `+${d}` : "";
}

// Turn any inbound message into a body + media metadata. Media is stored as id only.
export function describeMessage(msg: Record<string, any>) {
  const type = String(msg.type || "unknown");
  let body = "";
  let media: { id?: string; mime?: string; filename?: string; sha256?: string } = {};
  switch (type) {
    case "text": body = msg.text?.body ?? ""; break;
    case "image": case "video": case "audio": case "sticker": case "document": {
      const m = msg[type] || {};
      media = { id: m.id, mime: m.mime_type, filename: m.filename, sha256: m.sha256 };
      body = m.caption || (type === "document" ? `[document] ${m.filename || ""}`.trim() : `[${type}]`);
      break;
    }
    case "button": body = msg.button?.text ?? "[button]"; break;
    case "interactive": {
      const i = msg.interactive || {};
      body = i.button_reply?.title || i.list_reply?.title || i.nfm_reply?.body || "[interactive reply]";
      break;
    }
    case "location": {
      const l = msg.location || {};
      body = `[location] ${[l.name, l.address].filter(Boolean).join(", ")} (${l.latitude}, ${l.longitude})`;
      break;
    }
    case "contacts": body = `[contact card] ${(msg.contacts || []).map((c: any) => c?.name?.formatted_name).filter(Boolean).join(", ")}`; break;
    case "reaction": body = `[reaction ${msg.reaction?.emoji ?? ""}]`; break;
    case "order": body = "[catalogue order]"; break;
    default: body = `[${type}]`;
  }
  return { type, body, media };
}

async function getOrCreateContact(sb: SB, waId: string, name: string) {
  const phone = e164(waId);
  const { data: existing } = await sb.from("wa_contacts")
    .select("id, first_name, last_name, phone_e164, kind, language").eq("phone_e164", phone).maybeSingle();
  if (existing) return existing;
  const parts = (name || "").trim().split(/\s+/);
  const { data, error } = await sb.from("wa_contacts").insert({
    phone_e164: phone,
    first_name: parts[0] || null,
    last_name: parts.slice(1).join(" ") || null,
    kind: "lead",
  }).select("id, first_name, last_name, phone_e164, kind, language").single();
  if (error) {
    // race: someone inserted it in parallel
    const { data: again } = await sb.from("wa_contacts")
      .select("id, first_name, last_name, phone_e164, kind, language").eq("phone_e164", phone).maybeSingle();
    if (again) return again;
    throw new Error(error.message);
  }
  await sb.from("wa_consent").insert({ contact_id: data.id, service_ok: true, marketing_opt_in: false });
  return data;
}

async function getOrCreateConversation(sb: SB, contactId: string, waId: string, name: string) {
  const { data: conv } = await sb.from("wa_conversations").select("*").eq("contact_id", contactId).maybeSingle();
  if (conv) return conv;
  const { data, error } = await sb.from("wa_conversations")
    .insert({ contact_id: contactId, wa_id: waId, profile_name: name || null })
    .select("*").single();
  if (error) {
    const { data: again } = await sb.from("wa_conversations").select("*").eq("contact_id", contactId).maybeSingle();
    if (again) return again;
    throw new Error(error.message);
  }
  return data;
}

async function handleConsentWords(sb: SB, contactId: string, text: string) {
  const t = (text || "").trim().toLowerCase();
  if (isOptOutText(text)) {
    await sb.from("wa_consent").upsert({
      contact_id: contactId, whatsapp_opt_out: true, marketing_opt_in: false, updated_at: new Date().toISOString(),
    });
    await sb.from("wa_consent_events").insert({ contact_id: contactId, change: "stop", source: "wa-webhook", raw_text: text });
    await sb.from("wa_message_queue").update({ status: "blocked", blocked_reason: "opt_out" })
      .eq("contact_id", contactId).in("status", ["draft", "pending_approval", "approved"]);
    return "opt_out";
  }
  if (OPT_IN_WORDS.includes(t)) {
    await sb.from("wa_consent").upsert({
      contact_id: contactId, whatsapp_opt_out: false, updated_at: new Date().toISOString(),
    });
    await sb.from("wa_consent_events").insert({ contact_id: contactId, change: "start", source: "wa-webhook", raw_text: text });
    return "opt_in";
  }
  return null;
}

function settingVal(row: { value?: any } | null, fallback: string = ""): string {
  const v = row?.value?.value;
  if (v === false || v === null || v === undefined) return fallback;
  return String(v).trim();
}

function e164OrEmpty(phone: string): string {
  const d = String(phone || "").replace(/[^0-9]/g, "");
  return d ? `+${d}` : "";
}

async function loadWaSetting(sb: SB, key: string): Promise<any | null> {
  const { data } = await sb.from("wa_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

async function upsertStaffContact(sb: SB, name: string, phone: string, email?: string) {
  const { data: existing } = await sb.from("wa_contacts")
    .select("id, first_name, phone_e164, kind, email")
    .eq("phone_e164", phone).maybeSingle();
  if (existing) {
    const patch: Record<string, unknown> = { kind: "staff", updated_at: new Date().toISOString() };
    if (email && !existing.email) patch.email = email;
    await sb.from("wa_contacts").update(patch).eq("id", existing.id);
    return existing;
  }
  const parts = (name || "").trim().split(/\s+/);
  const { data, error } = await sb.from("wa_contacts").insert({
    phone_e164: phone,
    first_name: parts[0] || name,
    last_name: parts.slice(1).join(" ") || null,
    email: email || null,
    kind: "staff",
    is_internal: false,
    is_test: false,
  }).select("id, first_name, phone_e164, kind, email").single();
  if (error) {
    const { data: again } = await sb.from("wa_contacts")
      .select("id, first_name, phone_e164, kind, email").eq("phone_e164", phone).maybeSingle();
    if (again) return again;
    throw new Error(error.message);
  }
  return data;
}

type StaffRecipient = { name: string; phone: string; email?: string; contactId: string | null };

async function staffAlertRecipients(sb: SB): Promise<StaffRecipient[]> {
  const mariusSet = await loadWaSetting(sb, "marius_alert_phone");
  const christelSet = await loadWaSetting(sb, "christel_alert_phone");
  const francoisSet = await loadWaSetting(sb, "francois_alert_phone");
  const planned: Array<{ name: string; phone: string; email?: string }> = [
    { name: "Marius", phone: e164OrEmpty(settingVal(mariusSet ? { value: mariusSet } : null, MARIUS_PHONE)), email: "marius@brick-field.co.za" },
    { name: "Christel", phone: e164OrEmpty(settingVal(christelSet ? { value: christelSet } : null, DEFAULT_CHRISTEL_PHONE)), email: "christel@villagehub.co.za" },
    { name: "Francois", phone: e164OrEmpty(settingVal(francoisSet ? { value: francoisSet } : null, "")), email: "francois@brick-field.co.za" },
  ];
  const out: StaffRecipient[] = [];
  const seen = new Set<string>();
  for (const p of planned) {
    if (!p.phone || seen.has(p.phone)) continue;
    seen.add(p.phone);
    const contact = await upsertStaffContact(sb, p.name, p.phone, p.email);
    out.push({ ...p, contactId: contact?.id ?? null });
  }
  return out;
}

async function staffPhoneSet(sb: SB, recipients: StaffRecipient[]): Promise<Set<string>> {
  const set = new Set<string>([HUB_PHONE, ...recipients.map((r) => r.phone)]);
  const { data } = await sb.from("wa_contacts")
    .select("phone_e164")
    .or("kind.eq.staff,is_internal.eq.true");
  for (const row of data || []) {
    const p = e164OrEmpty(row.phone_e164 || "");
    if (p) set.add(p);
  }
  return set;
}

async function t33LiveStatus(sb: SB, token: string | null): Promise<string> {
  if (token) {
    try {
      const res = await fetch(
        `${GRAPH}/${WA_WABA_ID}/message_templates?name=vh_staff_alert&limit=10&fields=id,name,language,status`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      const j = await res.json().catch(() => ({}));
      const row = (j.data || []).find((t: any) =>
        t?.name === "vh_staff_alert" && String(t.language || "").toLowerCase().startsWith("en")
      ) || (j.data || [])[0];
      if (row?.status) {
        const status = String(row.status).toUpperCase();
        const patch: Record<string, unknown> = { meta_status: status };
        if (row.id) patch.meta_template_id = String(row.id);
        await sb.from("wa_templates").update(patch).eq("code", "T33").eq("language", "en");
        return status;
      }
    } catch {
      // Fall back to the stored status. Never log the token or the raw Graph body.
    }
  }
  const { data } = await sb.from("wa_templates").select("meta_status").eq("code", "T33").eq("language", "en").maybeSingle();
  return String(data?.meta_status || "UNKNOWN").toUpperCase();
}

async function sendStaffTemplate(token: string, toPhone: string, variables: Record<string, string>) {
  const to = toPhone.replace(/[^0-9]/g, "");
  const payload = {
    messaging_product: "whatsapp",
    to,
    type: "template",
    template: {
      name: "vh_staff_alert",
      language: { code: "en" },
      components: [{
        type: "body",
        parameters: [
          { type: "text", parameter_name: "alert_type", text: variables.alert_type },
          { type: "text", parameter_name: "summary", text: variables.summary },
          { type: "text", parameter_name: "admin_link", text: variables.admin_link },
        ],
      }],
    },
  };
  const res = await fetch(GRAPH_MESSAGES_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = j?.error || {};
    return { ok: false as const, error: String(err.error_data?.details || err.message || res.status), code: String(err.code ?? res.status) };
  }
  return { ok: true as const, wa_message_id: j?.messages?.[0]?.id ?? null };
}

async function dispatchStaffInboxAlerts(sb: SB, opts: {
  conversationId: string; waMessageId: string; contactName: string; contactPhone: string; preview: string;
}) {
  const master = await loadWaSetting(sb, "inbox_alert_christel");
  if (master && master.value === false) return { skipped: "disabled" };
  const recipients = await staffAlertRecipients(sb);
  const staffPhones = await staffPhoneSet(sb, recipients);
  const from = e164OrEmpty(opts.contactPhone);
  if (from && staffPhones.has(from)) return { skipped: "from_staff" };
  if (!recipients.length) return { skipped: "no_recipients" };

  const since = new Date(Date.now() - ALERT_RATE_MS).toISOString();
  const { data: recent } = await sb.from("wa_message_queue")
    .select("id")
    .eq("template_code", "T33")
    .eq("entity_ref", opts.conversationId)
    .in("status", ["held_template_pending", "sent", "approved", "pending_approval"])
    .gte("created_at", since)
    .limit(1);
  if (recent && recent.length) return { skipped: "rate_limited" };

  const bypassSet = await loadWaSetting(sb, "staff_alerts_bypass_approval");
  const bypass = bypassSet?.value !== false;
  const token = await accessToken();
  const tplStatus = await t33LiveStatus(sb, token);
  const approved = tplStatus === "APPROVED";
  const { data: tpl } = await sb.from("wa_templates").select("name, body").eq("code", "T33").eq("language", "en").maybeSingle();
  const link = `${INBOX_URL}?c=${opts.conversationId}`;
  const preview = (opts.preview || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const variables = {
    alert_type: "WhatsApp message",
    summary: `From ${opts.contactName}: ${preview}`.slice(0, 220),
    admin_link: link,
  };
  const rendered = tpl?.body
    ? renderTemplate(tpl.body, variables)
    : `Village Hub staff alert: there is a new ${variables.alert_type} that needs a follow-up today. ${variables.summary} Please open the approval page for the full details and take it from there: ${link} Thank you.`;

  const results: unknown[] = [];
  for (const rec of recipients) {
    let status: "held_template_pending" | "pending_approval" | "sent" | "blocked" = "pending_approval";
    let blockedReason: string | null = null;
    if (!approved) {
      status = "held_template_pending";
      blockedReason = `template_status_${tplStatus.toLowerCase()}`;
    } else if (bypass) {
      status = "held_template_pending"; // reserved; flipped to sent after a successful send
    }

    const { data: row, error } = await sb.from("wa_message_queue").insert({
      trigger_id: "D2",
      contact_id: rec.contactId,
      entity_ref: opts.conversationId,
      dedupe_key: `INBOX:staff-alert:${opts.waMessageId}:${rec.phone}`,
      channel: "whatsapp",
      kind: "internal",
      template_name: tpl?.name ?? "vh_staff_alert",
      template_code: "T33",
      template_lang: "en",
      variables,
      rendered_text: rendered,
      status,
      is_test: false,
      send_after: new Date().toISOString(),
      blocked_reason: blockedReason,
    }).select("id, status").single();
    if (error) {
      if (String(error.message).toLowerCase().includes("duplicate")) {
        results.push({ phone: rec.phone, skipped: "duplicate" });
        continue;
      }
      results.push({ phone: rec.phone, error: error.message });
      continue;
    }

    if (!approved) {
      results.push({ phone: rec.phone, status: "held_template_pending", template_status: tplStatus });
      continue;
    }
    if (!bypass) {
      results.push({ phone: rec.phone, status: "pending_approval" });
      continue;
    }
    if (!token) {
      await sb.from("wa_message_queue").update({
        status: "held_template_pending",
        blocked_reason: "no_access_token",
        error: "WA_ACCESS_TOKEN not available",
      }).eq("id", row.id);
      results.push({ phone: rec.phone, status: "held_template_pending", reason: "no_token" });
      continue;
    }

    const sent = await sendStaffTemplate(token, rec.phone, variables);
    if (!sent.ok) {
      await sb.from("wa_message_queue").update({
        status: "blocked",
        blocked_reason: "send_failed",
        error: `${sent.code}: ${sent.error}`,
      }).eq("id", row.id);
      await sb.from("wa_message_log").insert({
        direction: "out", queue_id: row.id, contact_id: rec.contactId, trigger_id: "D2",
        channel: "whatsapp", category: "internal", template_name: "vh_staff_alert",
        body: rendered, status: "failed", error_code: sent.code, error_detail: sent.error,
        counts_toward_cap: false,
      });
      results.push({ phone: rec.phone, status: "blocked", error: sent.error });
      continue;
    }
    await sb.from("wa_message_queue").update({
      status: "sent",
      approved_by: "staff_alerts_bypass_approval",
      approved_at: new Date().toISOString(),
      approval_via: "auto",
      blocked_reason: null,
      error: null,
    }).eq("id", row.id);
    await sb.from("wa_message_log").insert({
      direction: "out", queue_id: row.id, contact_id: rec.contactId, trigger_id: "D2",
      channel: "whatsapp", category: "internal", template_name: "vh_staff_alert",
      body: rendered, wa_message_id: sent.wa_message_id, status: "sent",
      counts_toward_cap: false,
    });
    results.push({ phone: rec.phone, status: "sent" });
  }
  return { ok: true, template_status: tplStatus, results };
}

export async function processTemplateStatusUpdate(sb: SB, value: Record<string, any>) {
  const name = String(value.message_template_name || value.name || "");
  const lang = String(value.message_template_language || value.language || "en");
  const event = String(value.event || value.status || "").toUpperCase();
  const id = value.message_template_id != null ? String(value.message_template_id) : "";
  const reason = value.reason || value.rejected_reason || null;
  if (!event || (!name && !id)) return { skipped: "incomplete template status" };
  let q = sb.from("wa_templates").update({
    meta_status: event,
    meta_rejected_reason: reason ? String(reason) : null,
  });
  if (id) q = q.eq("meta_template_id", id);
  else q = q.eq("name", name).eq("language", lang.startsWith("en") ? "en" : lang);
  const { error } = await q;
  return { template: name || id, status: event, error: error?.message ?? null };
}


// v19 (30 Nov 2026, approved by Marius): immediate thank-you + review link for every 4-5 rating reply.
// Free-form inside the 24h window the rating reply itself just opened. Never used for 1-3.
export async function sendRatingThanks(sb: SB, o: { contactId: string; convId: string; waId: string; first: string; replyTo?: string; low?: boolean }) {
  const code = o.low ? "F-B8" : "F-B7A"; const trig = o.low ? "B8" : "B7";
  const { data: rq } = await sb.from("wa_rating_requests").select("booking_ref").eq("contact_id", o.contactId)
    .order("answered_at", { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
  const ref = String(rq?.booking_ref || "");
  const { data: c } = await sb.from("wa_contacts").select("is_test").eq("id", o.contactId).maybeSingle();
  const isTest = c?.is_test === true || /^wa-test-/.test(ref) || ref.includes("test-marius") || /:test(?:-|$)/.test(ref);
  const { data: rendered } = await sb.rpc("wa_hd_render", { p_code: code, p_lang: "en", p_vars: { first_name: (o.first || "there").split(" ")[0] } });
  const body = String(rendered || "");
  if (!body) return { ok: false, error: "copy_missing" };
  if (o.low && /g\.page|review/i.test(body)) return { ok: false, error: "refused_low_with_review_link" };
  if (!o.low && !body.includes("g.page/r/CZOda7c0eiF9EBM/review")) return { ok: false, error: "copy_missing_review_link" };
  const token = await accessToken();
  if (!token) return { ok: false, error: "no_token" };
  const r = await fetch(`${GRAPH}/1433234323205615/messages`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: o.waId, type: "text",
      ...(o.replyTo ? { context: { message_id: o.replyTo } } : {}), text: { body, preview_url: !o.low } }),
  });
  const j: any = await r.json().catch(() => ({}));
  const wamid = j?.messages?.[0]?.id || null;
  const now = new Date().toISOString();
  await sb.from("wa_messages").insert({ conversation_id: o.convId, contact_id: o.contactId, direction: "out", msg_type: "text", body,
    status: wamid ? "accepted" : "failed", status_at: now, wa_message_id: wamid, wa_timestamp: now, send_kind: "session",
    sent_by_email: "hello@villagehub.co.za", error_code: wamid ? null : String(j?.error?.code ?? r.status) });
  await sb.from("wa_message_log").insert({ direction: "out", contact_id: o.contactId, trigger_id: trig, channel: "whatsapp", category: "service",
    body: (isTest ? "[TEST] " : "") + body, wa_message_id: wamid, status: wamid ? "accepted" : "failed", counts_toward_cap: false });
  if (wamid && ref) {
    await sb.from("wa_message_queue").update({ status: "sent", blocked_reason: null }).eq("entity_ref", ref).eq("trigger_id", trig)
      .in("status", ["draft", "pending_approval", "approved", "blocked"]);
    if (!isTest && !o.low) await sb.from("wa_reviews_asked").insert({ contact_id: o.contactId, trigger_id: "B7" });
  }
  await sb.from("wa_conversations").update({ last_message_at: now, last_message_preview: body.slice(0, 140), last_direction: "out", updated_at: now }).eq("id", o.convId);
  return { ok: !!wamid, test: isTest, error: wamid ? null : "send_failed" };
}

const RATING_TEMPLATES = ["vh_recent_visit_rating_cheerful_v2", "vh_visit_rating_cheerful_v2", "vh_recent_visit_rating_cheerful", "vh_visit_rating_cheerful", "vh_visit_rating"];

function ratingText(msg: Record<string, any>): string {
  if (msg.type === "button") return String(msg.button?.text || msg.button?.payload || "");
  if (msg.type === "interactive") return String(msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || "");
  if (msg.type === "text") return String(msg.text?.body || "");
  return "";
}

export async function isRatingReply(sb: SB, msg: Record<string, any>): Promise<boolean> {
  const from = String(msg.from || "");
  if (!from) return false;
  const ctx = msg.context?.id ? String(msg.context.id) : "";
  if (ctx) {
    const { data: m } = await sb.from("wa_messages").select("template_name").eq("wa_message_id", ctx).maybeSingle();
    if (m && RATING_TEMPLATES.includes(String(m.template_name || ""))) return true;
  }
  const txt = ratingText(msg);
  if (!txt) return false;
  const { data: score } = await sb.rpc("wa_hd_parse_rating", { p_text: txt });
  if (score == null) return false;
  const { data: c } = await sb.from("wa_contacts").select("id").eq("phone_e164", "+" + from.replace(/^\+/, "")).maybeSingle();
  if (!c) return false;
  const { data: rq } = await sb.from("wa_rating_requests").select("id").eq("contact_id", c.id).eq("status", "open")
    .not("booking_ref", "like", "email-%").gt("expires_at", new Date().toISOString()).limit(1).maybeSingle();
  return !!rq;
}

export async function processInboundMessage(
  sb: SB, msg: Record<string, any>, contacts: Array<Record<string, any>>, signatureStatus: string,
  opts: { ratingFirst?: boolean } = {},
) {
  const waId = String(msg.from || "");
  if (!waId) return { skipped: "no from" };
  const waMessageId = String(msg.id || "");
  const { data: dup } = await sb.from("wa_messages").select("id").eq("wa_message_id", waMessageId).maybeSingle();
  if (dup) return { duplicate: true, id: dup.id };

  const profile = contacts.find((c) => c?.wa_id === waId) || contacts[0] || {};
  const name = profile?.profile?.name || "";
  const contact = await getOrCreateContact(sb, waId, name);
  const conv = await getOrCreateConversation(sb, contact.id, waId, name);
  const { type, body, media } = describeMessage(msg);
  const at = tsFromMeta(msg.timestamp);
  const windowExpires = new Date(new Date(at).getTime() + DAY_MS).toISOString();

  const { data: row, error } = await sb.from("wa_messages").insert({
    conversation_id: conv.id,
    contact_id: contact.id,
    direction: "in",
    wa_message_id: waMessageId || null,
    msg_type: type,
    body,
    media_id: media.id ?? null,
    media_mime: media.mime ?? null,
    media_filename: media.filename ?? null,
    media_sha256: media.sha256 ?? null,
    context_wa_message_id: msg.context?.id ?? null,
    referral: msg.referral ?? null,
    wa_timestamp: at,
    window_expires_at: windowExpires,
    status: "received",
    signature_status: signatureStatus,
    raw: msg,
  }).select("id").single();
  if (error) {
    if (String(error.message).toLowerCase().includes("duplicate")) return { duplicate: true };
    throw new Error(error.message);
  }

  const lastInbound = conv.last_inbound_at && conv.last_inbound_at > at ? conv.last_inbound_at : at;
  await sb.from("wa_conversations").update({
    updated_at: new Date().toISOString(),
    profile_name: name || conv.profile_name,
    last_message_at: at,
    last_message_preview: body.slice(0, 140),
    last_direction: "in",
    last_inbound_at: lastInbound,
    window_expires_at: new Date(new Date(lastInbound).getTime() + DAY_MS).toISOString(),
    unread_count: (conv.unread_count ?? 0) + 1,
    status: "open",
  }).eq("id", conv.id);
  await sb.from("wa_contacts").update({ last_inbound_at: lastInbound, updated_at: new Date().toISOString() })
    .eq("id", contact.id);
  await sb.from("wa_message_log").insert({
    direction: "in", contact_id: contact.id, channel: "whatsapp", body,
    wa_message_id: waMessageId || null, status: "received", referral: msg.referral ?? null,
    counts_toward_cap: false,
  });

  const consent = type === "text" || type === "button" ? await handleConsentWords(sb, contact.id, body) : null;

  // Hub Desk B7/B8 rating hook. Runs after consent words so STOP wins. Only acts when
  // the contact has an open wa_rating_requests row. Queues pending_approval only, never sends.
  // Wrapped so a failure here can never break inbound storage.
  let rating: unknown = null;
  if ((type === "text" || type === "button" || type === "interactive") && consent !== "opt_out" && body) {
    try {
      const { data, error } = await sb.rpc("wa_hd_handle_rating_reply", {
        p_contact: contact.id,
        p_text: body,
        p_wa_message_id: waMessageId || null,
      });
      rating = error ? { handled: false, error: error.message } : data;
    } catch (e) {
      rating = { handled: false, error: String(e) };
    }
    if (rating && typeof rating === "object" && (rating as any).handled === true && Number.isInteger(Number((rating as any).score))) {
      try {
        const hello = await alertHelloOnRating(sb, {
          contactId: contact.id,
          score: Number((rating as any).score),
          ratingId: (rating as any).rating_id ?? null,
          channel: "WhatsApp rating reply",
        });
        rating = { ...(rating as object), hello_alert: { sent: hello.sent, error: hello.error || null } };
      } catch (e) {
        rating = { ...(rating as object), hello_alert: { sent: false, error: String(e) } };
      }
      // v19: every 4-5 gets the thank-you + Google review link at once (test contacts too, logged [TEST]).
      {
        try {
          const thanks = await sendRatingThanks(sb, { contactId: contact.id, convId: conv.id, waId, first: contact.first_name || name || "", replyTo: waMessageId, low: Number((rating as any).score) <= 3 });
          rating = { ...(rating as object), thanks };
        } catch (e) {
          rating = { ...(rating as object), thanks: { ok: false, error: String(e).replace(/EAA[A-Za-z0-9]+/g, "[hidden]") } };
        }
      }
    }
  }

  // First-booking gate question: a clear YES/NO is stored and, on YES, a pass is queued.
  // Ambiguous replies are left for staff. A failure here never breaks inbound storage.
  let gate: unknown = null;
  if ((type === "text" || type === "button") && consent !== "opt_out" && body) {
    try { gate = await maybeHandleGateReply(sb, contact, body); }
    catch (e) { gate = { handled: false, error: String(e) }; }
  }

  let alert: unknown = null;
  if (opts.ratingFirst) {
    // Rating replies routed here first never fire lead/staff alerts (the hello@ email is the alert).
    return { ok: true, message_id: row.id, conversation_id: conv.id, consent, rating, alert: { skipped: "rating_reply" } };
  }
  try {
    const teamOn = (await loadWaSetting(sb, "team_alerts_enabled"))?.value === true;
    alert = teamOn
      ? await dispatchTeamAlerts(sb, await accessToken(), {
          conversationId: conv.id, contactId: contact.id, triggerWaMessageId: waMessageId || row.id,
          name: name || contact.first_name || "", phone: contact.phone_e164 || e164(waId),
          message: body, contactLang: contact.language })            // 10-min per-conversation limit is inside
      : await dispatchStaffInboxAlerts(sb, {
      conversationId: conv.id,
      waMessageId: waMessageId || row.id,
      contactName: name || contact.first_name || "a contact",
      contactPhone: contact.phone_e164 || e164(waId),
      preview: body,
    });
  } catch (e) {
    alert = { ok: false, error: String(e) };
  }
  return { ok: true, message_id: row.id, conversation_id: conv.id, consent, rating, gate, alert };
}

async function maybeHandleGateReply(sb: SB, contact: Record<string, any>, body: string) {
  const { parseGateReply } = await import("../../_shared/gate_pref.js");
  const parsed = parseGateReply(body);
  if (parsed === "ambiguous") return { handled: false, ambiguous: true };
  const phone = contact.phone_e164 || null;
  if (!phone) return { handled: false, reason: "no_phone" };
  const { data: asked } = await sb.from("wa_wifi_vouchers").select("booking_ref,gate_ask,contact_phone,created_at")
    .eq("contact_phone", phone).eq("gate_ask", true).order("created_at", { ascending: false }).limit(1);
  if (!asked?.length) return { handled: false, reason: "no_open_ask" };
  const key = await wifiFnKey(sb);
  if (!key) return { handled: false, reason: "no_wifi_key" };
  const { data: tgt } = await sb.from("wa_settings").select("value").eq("key", "wifi_webhook_target").maybeSingle();
  const slug = String(tgt?.value?.function || "wifi-booking-voucher-v25");
  const url = `${Deno.env.get("SUPABASE_URL")}/functions/v1/${slug}`;
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vh-key": key },
    body: JSON.stringify({
      mode: "gate_reply",
      text: body,
      phone,
      email: contact.email || null,
      customer_id: contact.spacebring_customer_id || null,
      source: "whatsapp",
    }),
  });
  const d = await r.json().catch(() => ({}));
  return { handled: d?.handled === true, reply: parsed, status: r.status, result: d };
}

async function wifiFnKey(sb: SB): Promise<string | null> {
  const env = Deno.env.get("WIFI_FN_KEY");
  if (env && env.trim()) return env.trim();
  const { data } = await sb.rpc("wifi_get_secret", { p_name: "wifi_fn_key" });
  return typeof data === "string" && data.trim() ? data.trim() : null;
}

export async function processStatus(sb: SB, st: Record<string, any>) {
  const id = String(st.id || "");
  if (!id) return;
  const at = tsFromMeta(st.timestamp);
  await sb.from("wa_message_statuses").insert({
    wa_message_id: id, status: String(st.status || ""), wa_timestamp: at,
    recipient_id: st.recipient_id ?? null, error: st.errors ?? null, pricing: st.pricing ?? null, raw: st,
  });
  const rank: Record<string, number> = { accepted: 1, sent: 2, delivered: 3, read: 4, failed: 5 };
  const { data: m } = await sb.from("wa_messages").select("id, status").eq("wa_message_id", id).maybeSingle();
  const next = String(st.status || "");
  if (m && (rank[next] ?? 0) >= (rank[m.status] ?? 0)) {
    const err = Array.isArray(st.errors) && st.errors[0] ? st.errors[0] : null;
    await sb.from("wa_messages").update({
      status: next, status_at: at,
      error_code: err ? String(err.code ?? "") : null,
      error_detail: err ? String(err.title || err.message || err.error_data?.details || "") : null,
    }).eq("id", m.id);
  }
  await sb.from("wa_message_log").update({ status: next }).eq("wa_message_id", id);
  // v10: Team Alerts delivery tracking + 131047 -> T33 fallback (staff numbers only).
  try {
    return await handleTeamStatus(sb, await accessToken(), st, !!m);
  } catch (e) {
    return { team: "error", error: String(e) };
  }
}

export async function processMetaPayload(sb: SB, payload: Record<string, any>, signatureStatus: string) {
  const results: unknown[] = [];
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const field = String(change.field || "");
      if (field === "message_template_status_update") {
        results.push(await processTemplateStatusUpdate(sb, change.value || change));
        continue;
      }
      if (field && field !== "messages") continue;
      const value = change.value || {};
      const pnid = value.metadata?.phone_number_id;
      if (pnid && pnid !== WA_PHONE_NUMBER_ID) { results.push({ ignored_phone_number_id: pnid }); continue; }
      for (const msg of value.messages || []) {
        if (msg.group_id) { results.push({ group_message_ignored: true }); continue; } // never into the 1:1 inbox
        // v11: Approve/Change replies + follow-up notes -> marketing_caption_reviews (never relayed or sent).
        let review: unknown = null;
        try { review = await maybeLogCaptionReview(sb, msg, signatureStatus); }
        catch (e) { review = null; console.error("caption_review", String(e)); }
        if (review) { results.push(review); continue; }
        // Rating first: a reply to a rating ask (T42/T43/T17 context, or an open rating request
        // for this sender) is handled as a rating whatever the sender's staff status.
        let ratingFirst = false;
        try { ratingFirst = await isRatingReply(sb, msg); } catch (e) { console.error("rating_first", String(e)); }
        if (ratingFirst) {
          results.push(await processInboundMessage(sb, msg, value.contacts || [], signatureStatus, { ratingFirst: true }));
          continue;
        }
        const relay = await maybeRelayTeamReply(sb, await accessToken(), msg, signatureStatus);        // null => not a team reply
        if (relay) { results.push(relay); continue; }
        const inRes = await processInboundMessage(sb, msg, value.contacts || [], signatureStatus);
        // v24: Astrid staff test mode (allowlisted staff + "astrid" prefix only). Wrapped; never breaks inbound.
        let astrid: unknown = null;
        if (inRes && (inRes as any).ok && !(inRes as any).duplicate) {
          try { astrid = await maybeAstridStaffTest(sb, await accessToken(), msg, inRes); } catch (e) { astrid = null; }
        }
        results.push(astrid ? { ...(inRes as object), astrid } : inRes);
      }
      for (const st of value.statuses || []) {
        const team = await processStatus(sb, st);
        results.push({ status: st.status, id: st.id, ...(team ? { team } : {}) });
      }
    }
  }
  return results;
}

// ---- secrets.ts ----

// Prefer Supabase function secrets (env). Fall back to Supabase Vault via the
// service-role-only RPC wa_get_secret. Values are never logged or returned.
const cache = new Map<string, { v: string | null; at: number }>();

export async function getSecret(envName: string, vaultName: string): Promise<string | null> {
  const env = Deno.env.get(envName);
  if (env && env.trim()) return env.trim();
  const hit = cache.get(vaultName);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  try {
    const sb = serviceClient();
    const { data, error } = await sb.rpc("wa_get_secret", { p_name: vaultName });
    const v = !error && typeof data === "string" && data.trim() ? data.trim() : null;
    cache.set(vaultName, { v, at: Date.now() });
    return v;
  } catch {
    return null;
  }
}

export const accessToken = () => getSecret("WA_ACCESS_TOKEN", "wa_access_token");
export const appSecret = () => getSecret("WA_APP_SECRET", "wa_app_secret");
export const verifyToken = () => getSecret("WA_VERIFY_TOKEN", "wa_verify_token");

// ---- caption-reviews.ts (v11) ----
// v11 (16 Nov 2026, approved by Marius): log WhatsApp Approve/Change replies to the
// weekly_post_approval template into public.marketing_caption_reviews.
// Additive only. Runs before the team-relay path so approval taps/notes never get relayed
// to a client and never trigger a staff echo. Never sends any WhatsApp message.


export const REVIEWERS: Record<string, string> = {
  "27827568081": "Marius",
  "27725310904": "Christel",
  "27721900939": "Francois",
};

const WEEK_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const POST_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const NOTE_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEDUPE_MS = 60 * 1000;
const NOTE_MAX = 2000;

export type ApprovalTap = { week_id: string; post_id: string; status: "approved" | "edits_requested" };

export function reviewerFor(waId: unknown): string | null {
  const d = String(waId ?? "").replace(/[^0-9]/g, "");
  return REVIEWERS[d] ?? null;
}

// Payload format: vhpa|<week_id>|<post_id>|approve|change
export function parseApprovalPayload(p: unknown): ApprovalTap | null {
  const parts = String(p ?? "").trim().split("|");
  if (parts.length !== 4 || parts[0] !== "vhpa") return null;
  const [, week_id, post_id, act] = parts;
  if (!WEEK_RE.test(week_id) || !POST_RE.test(post_id)) return null;
  const a = act.toLowerCase();
  if (a === "approve") return { week_id, post_id, status: "approved" };
  if (a === "change") return { week_id, post_id, status: "edits_requested" };
  return null;
}

// Template quick replies arrive as type "button" (button.payload); also accept interactive button_reply.id.
export function extractButtonPayload(msg: Record<string, any>): string | null {
  if (msg?.type === "button") return msg.button?.payload ? String(msg.button.payload) : null;
  if (msg?.type === "interactive" && msg.interactive?.type === "button_reply") {
    return msg.interactive.button_reply?.id ? String(msg.interactive.button_reply.id) : null;
  }
  return null;
}

export function noteText(msg: Record<string, any>): string | null {
  if (msg?.type !== "text") return null;
  const t = String(msg.text?.body ?? "").trim();
  if (!t) return null;
  if (/^#A\d+\b/i.test(t)) return null; // explicit lead-relay syntax stays on the relay path
  return t.slice(0, NOTE_MAX);
}

function msgTime(msg: Record<string, any>): Date {
  const n = Number(msg?.timestamp);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
}

async function alreadyProcessed(sb: SB, waMessageId: string): Promise<boolean> {
  if (!waMessageId) return false;
  try {
    const since = new Date(Date.now() - 7 * NOTE_WINDOW_MS).toISOString();
    const { data } = await sb.from("wa_webhook_events").select("id")
      .eq("processed", true).gte("received_at", since)
      .contains("payload", { entry: [{ changes: [{ value: { messages: [{ id: waMessageId }] } }] }] })
      .limit(1);
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

// Returns null when the message is not an approval reply (existing flow continues unchanged).
export async function maybeLogCaptionReview(sb: SB, msg: Record<string, any>, signatureStatus: string) {
  if (signatureStatus !== "valid") return null;           // only Meta-signed events
  const reviewer = reviewerFor(msg?.from);
  if (!reviewer) return null;                               // unknown numbers: ignore for this table
  const waMessageId = String(msg?.id || "");

  const tap = parseApprovalPayload(extractButtonPayload(msg));
  if (tap) {
    if (await alreadyProcessed(sb, waMessageId)) return { caption_review: "duplicate", wa_message_id: waMessageId };
    const since = new Date(Date.now() - DEDUPE_MS).toISOString();
    const { data: recent } = await sb.from("marketing_caption_reviews").select("id")
      .eq("reviewer", reviewer).eq("week_id", tap.week_id).eq("post_id", tap.post_id)
      .eq("status", tap.status).gte("created_at", since).limit(1);
    if (Array.isArray(recent) && recent.length) return { caption_review: "duplicate", id: recent[0].id };
    const { data, error } = await sb.from("marketing_caption_reviews")
      .insert({ ...tap, reviewer, note: "" }).select("id").single();
    if (error) return { caption_review: "error", error: error.message };
    return { caption_review: tap.status, id: data.id, reviewer, week_id: tap.week_id, post_id: tap.post_id };
  }

  const text = noteText(msg);
  if (!text) return null;
  // A swipe-reply to something that is not an approval message stays on the existing path.
  const ctx = msg?.context?.id ? String(msg.context.id) : null;
  if (ctx) {
    const { data: m } = await sb.from("wa_messages").select("template_name")
      .eq("wa_message_id", ctx).maybeSingle();
    if (!m || m.template_name !== "weekly_post_approval") return null;
  }
  const since = new Date(msgTime(msg).getTime() - NOTE_WINDOW_MS).toISOString();
  const { data: latest } = await sb.from("marketing_caption_reviews").select("id, note, status, created_at")
    .eq("reviewer", reviewer).gte("created_at", since)
    .order("created_at", { ascending: false }).limit(1);
  const row = Array.isArray(latest) ? latest[0] : null;
  if (!row || row.status !== "edits_requested" || (row.note ?? "") !== "") return null;
  const { data: upd, error } = await sb.from("marketing_caption_reviews").update({ note: text })
    .eq("id", row.id).eq("note", "").select("id");
  if (error) return { caption_review: "error", error: error.message };
  if (!upd || !upd.length) return { caption_review: "duplicate", id: row.id };
  return { caption_review: "note", id: row.id, reviewer };
}
