// Astrid's engine: one turn of a conversation on any channel (web, whatsapp, email).
//
// Used by astrid.mts (website chat and the WhatsApp test path) and hello-mail-sync.mts (email).
// Talks to the Supabase astrid-log function for context and logging, and to a fast model
// through Netlify AI Gateway. ASTRID_LOG_SECRET is read from the environment and is never
// written into a reply or a log line.
//
// Speed: the knowledge base, rules and lessons are cached in memory for 5 minutes and sent as a
// prompt-cached system block; per-turn context (history, who this is, live availability) is
// fetched in parallel and kept small; the website reply is streamed token by token.

import Live from "./_astrid_live.js";

declare const Netlify: { env: { get(name: string): string | undefined } } | undefined;

export const LOG_URL = "https://lcrjcdlydlfrohtppmky.supabase.co/functions/v1/astrid-log";
export const MODEL = "claude-haiku-5-5";
const SITE = "https://www.villagehub.co.za";
const STATIC_TTL_MS = 5 * 60 * 1000;
const MAX_HISTORY = 6;

export const LINKS = {
  hotDesk: SITE + "/hot-desk-stellenbosch",
  boardroom: SITE + "/boardroom-hire-stellenbosch",
  bookBoardroom: SITE + "/book-boardroom",
  office: SITE + "/private-offices-stellenbosch",
  virtual: SITE + "/virtual-office-stellenbosch",
  pricing: SITE + "/pricing",
  visit: SITE + "/nooitgedacht-village-stellenbosch",
  members: "https://members.villagehub.co.za/",
  whatsapp: "https://wa.me/27632603513",
};

export const FALLBACK_KB = [
  {
    slug: "private-offices", category: "offices", title: "Private offices", url: LINKS.office, priority: 10,
    content:
      "Furnished private offices, prices exclude VAT, 3-month minimum then month-to-month. " +
      "2-seater R8,100 per month. 4-seater R15,070 per month. 6-seater R22,630 per month. 8-seater R30,240 per month. " +
      "There is no 1-seater and no 3-seater. Book a tour: " + LINKS.office,
  },
  {
    slug: "day-pass", category: "desks", title: "Hot desk day pass", url: LINKS.hotDesk, priority: 10,
    content:
      "The hot desk day pass (Village Nomad) is always R287.50 including VAT. Book it at " + LINKS.hotDesk + " or in the members app " + LINKS.members + ". " +
      "Other desk rates are on " + LINKS.pricing + ". Do not quote a day pass price other than R287.50 incl VAT.",
  },
  {
    slug: "rooms", category: "rooms", title: "Boardroom and virtual office", url: LINKS.boardroom, priority: 5,
    content:
      "Boardroom hire: " + LINKS.boardroom + " and live booking " + LINKS.bookBoardroom + ". " +
      "Virtual office: " + LINKS.virtual + ". Full price list: " + LINKS.pricing + ". " +
      "WhatsApp the team: " + LINKS.whatsapp + ".",
  },
];

// ---------- small helpers ----------
export function envGet(name: string): string {
  try {
    const v = typeof Netlify !== "undefined" && Netlify.env ? Netlify.env.get(name) : "";
    if (v) return v;
  } catch { /* local runs have no Netlify global */ }
  return process.env[name] || "";
}
export function logSecret(): string { return envGet("ASTRID_LOG_SECRET"); }

export function clip(value: unknown, max: number): string {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}
export function keepLines(value: unknown, max: number): string {
  const text = String(value == null ? "" : value).replace(/\r\n/g, "\n");
  return text.split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

export type Lang = "en" | "af";
export type Lead = { product: string; team_size: string; preferred_date: string; company: string; notes: string };
export type Contact = { name: string; email: string; phone: string };
export type Handover = { summary: string; category: string; suggested_reply: string };
export type Action = { label: string; url: string };
export type Person = { kind: string; verified?: boolean; first_name?: string | null; member_since?: string | null;
  last_seen?: string | null; open_lead?: { product?: string | null; status?: string | null } | null;
  recent?: Array<{ at?: string; channel?: string; direction?: string; body?: string }> };
export type Turn = {
  reply: string; confidence: number; escalate: boolean; reason: string; lead: Lead; contact: Contact; model: string;
  language: Lang; buying: boolean; handover: Handover; actions: Action[]; html?: string;
};

function emptyLead(): Lead { return { product: "", team_size: "", preferred_date: "", company: "", notes: "" }; }

// ---------- guards ----------
function moneyTokens(text: string): string[] {
  const found: string[] = [];
  const re = /R\s?(\d{1,3}(?:[ ,]\d{3})+|\d+)(?:\.(\d{2}))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const whole = m[1].replace(/[ ,]/g, "");
    found.push(m[2] ? whole + "." + m[2] : whole);
  }
  return found;
}
function allowedMoney(kbText: string): Set<string> {
  const set = new Set(moneyTokens(kbText));
  ["8100", "15070", "22630", "30240", "287.50"].forEach((n) => set.add(n));
  return set;
}

const PRODUCTS = ["boardroom", "meeting_room", "hot_desk", "private_office", "virtual_office", "student", "village_stay", "event", "other"];
export function productEnum(raw: unknown): string {
  const text = clip(raw, 120);
  if (PRODUCTS.includes(text)) return text;
  const t = text.toLowerCase();
  if (!t) return "";
  if (/virtual|virtuele/.test(t)) return "virtual_office";
  if (/student/.test(t)) return "student";
  if (/\bstay\b|accommodation|verblyf/.test(t)) return "village_stay";
  if (/\bevent\b|workshop|geleentheid/.test(t)) return "event";
  if (/meeting room/.test(t)) return "meeting_room";
  if (/boardroom|vergaderkamer/.test(t)) return "boardroom";
  if (/day pass|hot desk|hotdesk|\bdesk\b|lessenaar|dagpas/.test(t)) return "hot_desk";
  if (/private office|\boffice\b|seater|kantoor/.test(t)) return "private_office";
  return "";
}

const UNLISTED = [/wi-?fi/i, /print/i, /24\/7/i, /cleaning/i, /village personal/i, /availability changes/i];
export function replyAddsUnlistedFact(reply: string, known: string): boolean {
  return UNLISTED.some((pattern) => pattern.test(reply) && !pattern.test(known));
}
export function replyHasStrayLink(reply: string, known: string): boolean {
  const urls = reply.match(/https?:\/\/[^\s)<]+/g) || [];
  return urls.some((raw) => {
    const url = raw.replace(/[),.;]+$/, "");
    if (known.includes(url)) return false;
    if (Object.values(LINKS).some((link) => url === link || url.startsWith(link.replace(/\/$/, "") + "#") || url.startsWith(link.replace(/\/$/, "") + "?") || url === link.replace(/\/$/, ""))) return false;
    return true;
  });
}

const T = {
  en: {
    greeting: "Hi, I'm Astrid, the Village Hub's AI assistant.",
    greetName: (n: string) => `Hi ${n}, it's Astrid, the Village Hub's AI assistant.`,
    signOff: "Kind regards,\nAstrid, the Village Hub's AI assistant",
    signOffShort: "Kind regards,\nAstrid",
    hours: "Someone from the team will reply within business hours (Monday to Friday, 08:00-17:00).",
    secret: "I can't share Wi-Fi codes, door codes or another client's details. The team can help you with access once you're booked in.",
    noGuess: "I don't want to guess a price. The published rates are on our pricing page, and the team will confirm anything that isn't listed.",
    help: "I can help with hot desks, boardrooms, private offices and the virtual office.",
    unsure: "I don't want to guess on that.",
    browse: "You can browse our prices here, or WhatsApp us:",
    ask: (fields: string[]) => `So the team can help you properly, may I have your ${list(fields, "and")}?`,
    fields: { name: "name", company: "company", need: "what you need", date: "the date you have in mind", reach: "an email address or mobile number" },
  },
  af: {
    greeting: "Hallo, ek is Astrid, die Village Hub se KI-assistent.",
    greetName: (n: string) => `Hallo ${n}, dis Astrid, die Village Hub se KI-assistent.`,
    signOff: "Vriendelike groete,\nAstrid, die Village Hub se KI-assistent",
    signOffShort: "Vriendelike groete,\nAstrid",
    hours: "Iemand van die span sal binne kantoorure (Maandag tot Vrydag, 08:00-17:00) antwoord.",
    secret: "Ek kan nie Wi-Fi-kodes, deurkodes of ander kliënte se besonderhede deel nie. Die span help jou graag met toegang sodra jy bespreek het.",
    noGuess: "Ek wil nie 'n prys raai nie. Ons gepubliseerde pryse is op ons pryslys, en die span sal enigiets bevestig wat nie gelys is nie.",
    help: "Ek kan help met warm lessenaars, raadsale, privaat kantore en die virtuele kantoor.",
    unsure: "Ek wil nie daaroor raai nie.",
    browse: "Jy kan ons pryse hier sien, of ons op WhatsApp kontak:",
    ask: (fields: string[]) => `Sodat die span jou behoorlik kan help, mag ek asseblief jou ${list(fields, "en")} kry?`,
    fields: { name: "naam", company: "maatskappy", need: "wat jy nodig het", date: "die datum wat jy in gedagte het", reach: "e-posadres of selfoonnommer" },
  },
};
function list(items: string[], and: string): string {
  return items.length <= 1 ? items.join("") : items.slice(0, -1).join(", ") + " " + and + " " + items[items.length - 1];
}

export function guardReply(reply: string, userMessage: string, kbText: string, lang: Lang = "en"): { reply: string; escalate: boolean; reason: string } {
  const ask = userMessage.toLowerCase();
  if (/wi-?fi|password|wagwoord|door code|deurkode|alarm code|gate code|hekkode|other client|another member|ander kliënt/.test(ask)) {
    return { reply: T[lang].secret, escalate: true, reason: "Asked for a secret or another client's details" };
  }
  const allowed = allowedMoney(kbText);
  const invented = moneyTokens(reply).filter((n) => !allowed.has(n));
  if (invented.length) {
    return { reply: T[lang].noGuess + "\n\n" + LINKS.pricing, escalate: true, reason: "Reply included a price that is not in the knowledge base" };
  }
  return { reply, escalate: false, reason: "" };
}

// ---------- parsing the model output ----------
const HANDOVER_CATEGORIES = ["frustrated", "complaint", "negotiation", "person", "billing", "quote", "unsure", "other"];
function normalize(raw: Record<string, unknown>, fallbackReply: string): Turn {
  const leadIn = (raw.lead && typeof raw.lead === "object" ? raw.lead : {}) as Record<string, unknown>;
  const contactIn = (raw.contact && typeof raw.contact === "object" ? raw.contact : {}) as Record<string, unknown>;
  const hoIn = (raw.handover && typeof raw.handover === "object" ? raw.handover : {}) as Record<string, unknown>;
  let confidence = Number(raw.confidence);
  if (!Number.isFinite(confidence)) confidence = 0.4;
  confidence = Math.max(0, Math.min(1, confidence));
  const escalate = Boolean(raw.escalate) || confidence < 0.55;
  const reply = keepLines(raw.reply || fallbackReply, 1800).replace(/\*\*/g, "").replace(/`/g, "").replace(/^#+\s*/gm, "");
  let reason = clip(raw.reason, 300);
  if (escalate && !reason) reason = "Needs a person on the team";
  const category = clip(hoIn.category, 30).toLowerCase();
  const email = clip(contactIn.email, 200);
  return {
    reply, confidence, escalate, reason,
    lead: {
      product: productEnum(leadIn.product),
      team_size: clip(leadIn.team_size, 40),
      preferred_date: /^\d{4}-\d{2}-\d{2}$/.test(clip(leadIn.preferred_date, 10)) ? clip(leadIn.preferred_date, 10) : "",
      company: clip(leadIn.company, 120),
      notes: clip(leadIn.notes, 500),
    },
    contact: {
      name: clip(contactIn.name, 120),
      email: /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email) ? email : "",
      phone: clip(contactIn.phone, 40),
    },
    model: clip(raw.model, 80),
    language: raw.language === "af" ? "af" : "en",
    buying: raw.buying === true || (raw.intent as any)?.buying === true,
    handover: {
      summary: clip(hoIn.summary, 200),
      category: HANDOVER_CATEGORIES.includes(category) ? category : (category ? "other" : ""),
      suggested_reply: keepLines(hoIn.suggested_reply, 1500),
    },
    actions: [],
  };
}

export function parseModelText(text: string): Turn {
  const mark = "---ASTRID---";
  const at = text.lastIndexOf(mark);
  if (at >= 0) {
    const reply = text.slice(0, at).trim();
    const raw = text.slice(at + mark.length).trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(raw); } catch { meta = {}; }
    return normalize({ ...meta, reply: reply || meta.reply }, T.en.greeting + " How can I help?");
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return normalize(parsed, "");
  } catch { /* plain text */ }
  return normalize({ reply: text.trim(), confidence: 0.45, escalate: true, reason: "Could not read a structured reply" }, "");
}

// ---------- shaping ----------
const SIGN_RE = /(?:^|\n)\s*(?:kind regards|warm regards|best regards|regards|vriendelike groete|groete|beste wense)[,!]?\s*\n?\s*astrid\b[\s\S]*$/i;
const HOURS_RE = /\s*(?:The team will reply within business hours\.?|Someone from the team will reply within business hours[^.\n]*\.?|Iemand van die span sal binne kantoorure[^.\n]*\.?)/gi;

// Removes Astrid's self-introduction from a reply ("Hi, I'm Astrid, the Village Hub's AI assistant." -> "Hi!").
const INTRO_RE = /[,.!]?[ \t]*(?:I'm|I am|it's|it is|this is|here's|ek is|dis|hier is)[ \t]+Astrid\b(?:,?[ \t]*(?:the|die|your|jou)?[ \t]*(?:Village Hub(?:'s| se)?)?[ \t]*(?:virtual[ \t]+|virtuele[ \t]+)?(?:AI|KI)[- ]?(?:assistant|assistent))?[ \t]*[.!]?/gi;
export function stripIntro(reply: string): string {
  const lines = String(reply || "").split("\n");
  const out = lines.map((line, i) => {
    if (!/astrid/i.test(line)) return line;
    let next = line.replace(INTRO_RE, i === 0 ? "!" : "").replace(/[ \t]{2,}/g, " ").trim();
    next = next.replace(/^((?:Hi|Hello|Hey|Hallo|Haai|Goeie(?:môre|middag|naand)|Good (?:morning|afternoon|evening))[^!\n]*?)!+\s*!*/i, "$1!").replace(/!\s*$/, "!");
    if (i === 0 && /^!+$/.test(next)) return "";
    return next;
  });
  return out.join("\n").replace(/^\n+/, "").replace(/\n{3,}/g, "\n\n");
}

export function shapeReply(reply: string, opts: { askContact?: boolean | string; escalate: boolean; lang?: Lang; channel?: string; askFields?: string[]; introduced?: boolean }): string {
  const lang: Lang = opts.lang === "af" ? "af" : "en";
  const t = T[lang];
  let body = keepLines(reply, 4000);
  body = body.replace(/^((?:Hi|Hallo)[^\n.]{0,40}(?:Astrid)[^\n]*?(?:assistant|assistent)\.)[ \t]+/i, "$1\n\n");
  if ((body.match(/(?:^|\s)[-•]\s+\S/g) || []).length >= 2 && !/\n\s*[-•]\s+/.test(body)) body = body.replace(/\s+[-•]\s+/g, "\n- ");
  let sign = t.signOff;
  const signMatch = body.match(SIGN_RE);
  if (signMatch && signMatch.index != null && signMatch.index > 0) {
    sign = body.slice(signMatch.index).trim();
    body = body.slice(0, signMatch.index).trim();
  }
  body = body.replace(HOURS_RE, "").trim();
  sign = sign.replace(HOURS_RE, "").trim() || t.signOff;
  // After the first reply the sign-off is just her name: she introduces herself once per conversation.
  if (opts.introduced) { sign = t.signOffShort; body = stripIntro(body); }
  const alreadyAsks = /name, email and mobile|email and mobile number|mobile number|your name|jou naam|selfoonnommer/i.test(body);
  if (opts.askContact && !alreadyAsks) {
    const fields = opts.askFields && opts.askFields.length ? opts.askFields : ["name", "reach"];
    body += "\n\n" + t.ask(fields.map((f) => (t.fields as Record<string, string>)[f] || f));
  }
  if (opts.escalate) body += "\n\n" + t.hours;
  // Email: hello@ adds the branded signature, so no sign-off at all.
  if (opts.channel === "email") return keepLines(body, 3000);
  return keepLines(body + "\n\n" + sign, 1800);
}

function escHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
}
// Gmail mobile collapses bare <p> margins, so paragraphs are joined with <br><br>.
export function emailHtml(text: string): string {
  return keepLines(text, 6000).split(/\n{2,}/).map((para) =>
    escHtml(para).replace(/https?:\/\/[^\s<]+/g, (url) => {
      const clean = url.replace(/[),.;]+$/, "");
      return `<a href="${clean}">${clean}</a>${url.slice(clean.length)}`;
    }).replace(/\n/g, "<br>")
  ).join("<br><br>");
}

export function fallbackAnswer(message: string, lang: Lang = Live.language(message) as Lang): Turn {
  const t = message.toLowerCase();
  const tx = T[lang];
  const guarded = guardReply("", message, "", lang);
  if (guarded.escalate && guarded.reply) return { ...normalize({ reply: guarded.reply, confidence: 0.9, escalate: true, reason: guarded.reason, model: "fallback" }, ""), language: lang };
  let reply = tx.greeting + "\n\n" + tx.help;
  let product = "";
  let confidence = 0.62;
  const p = Live.productOf(message);
  if (p === "office" || /\boffice\b/.test(t)) {
    product = "private_office";
    reply = lang === "af"
      ? tx.greeting + "\n\nGemeubileerde privaat kantore (pryse uitgesluit BTW):\n\n- 2-sitplek: R8,100 per maand\n- 4-sitplek: R15,070 per maand\n- 6-sitplek: R22,630 per maand\n- 8-sitplek: R30,240 per maand\n\nBespreek 'n toer:\n" + LINKS.office
      : tx.greeting + "\n\nFurnished private offices exclude VAT:\n\n- 2-seater: R8,100 a month\n- 4-seater: R15,070 a month\n- 6-seater: R22,630 a month\n- 8-seater: R30,240 a month\n\nThere is no 3-seater.\n\nBook a tour: " + LINKS.office;
  } else if (p === "desk") {
    product = "hot_desk";
    reply = lang === "af"
      ? tx.greeting + "\n\n'n Warm lessenaar dagpas kos R287.50 ingesluit BTW.\n\nBespreek hier:\n" + LINKS.hotDesk
      : tx.greeting + "\n\nThe hot desk day pass is R287.50 including VAT.\n\nBook it here: " + LINKS.hotDesk;
  } else if (p === "boardroom") {
    product = "boardroom";
    reply = tx.greeting + "\n\n" + (lang === "af" ? "Sien die raadsale en bespreek 'n tyd hier:" : "You can see the boardrooms and book a time here:") + "\n\n" + LINKS.bookBoardroom;
  } else if (p === "virtual") {
    product = "virtual_office";
    reply = tx.greeting + "\n\n" + (lang === "af" ? "Die virtuele kantoor-pakkette is hier:" : "The virtual office plans are here:") + "\n\n" + LINKS.virtual;
  } else if (p === "visit") {
    reply = tx.greeting + "\n\n" + (lang === "af" ? "Ons is by Nooitgedacht Village in Stellenbosch. Kom gerus kuier:" : "We're at Nooitgedacht Village in Stellenbosch. Come and see us:") + "\n\n" + LINKS.visit;
  } else {
    confidence = 0.4;
    reply = tx.greeting + "\n\n" + tx.unsure + "\n\n" + tx.browse + "\n\n" + LINKS.pricing;
  }
  const sig = Live.signals(message);
  const escalate = confidence < 0.55 || sig.wants_person || sig.admin || sig.frustrated || sig.negotiating;
  const turn = normalize({ reply, confidence, escalate, reason: escalate ? "Fallback answer, a person should confirm" : "", model: "fallback",
    lead: { ...emptyLead(), product } }, reply);
  turn.language = lang;
  return turn;
}

// ---------- context ----------
type KbItem = { title?: string; url?: string; content?: string; priority?: number; category?: string };
type StaticCtx = { at: number; kb: KbItem[]; lessons: Array<{ question?: string; answer?: string }>; rules: string[]; intro: string; modes: Record<string, string> };
let staticCache: StaticCtx | null = null;
export function resetCache() { staticCache = null; }

function kbTextOf(items: KbItem[]): string {
  return items.map((item) => [item.title, item.content, item.url].filter(Boolean).join("\n")).join("\n\n");
}

async function postLog(secret: string, body: unknown, timeoutMs = 6000): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(LOG_URL, {
      method: "POST", signal: ctl.signal,
      headers: { "content-type": "application/json", "x-astrid-secret": secret },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error("astrid-log " + res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}
export { postLog };

export type Context = { kb: KbItem[]; lessons: StaticCtx["lessons"]; rules: string[]; history: Array<{ role?: string; content?: string }>;
  person: Person | null; conversationId: string | null; modes: Record<string, string>; fromCache: boolean };

export async function loadContext(secret: string, req: { channel: string; externalRef: string; contact: Contact; knownMember?: boolean }, now = Date.now()): Promise<Context> {
  const fresh = Boolean(staticCache && now - staticCache.at < STATIC_TTL_MS);
  let res: any = {};
  if (secret) {
    try {
      res = await postLog(secret, { action: "context", channel: req.channel, external_ref: req.externalRef, include_pages: true, light: fresh,
        contact: req.contact, known_member: req.knownMember === true }, 4000);
    } catch { console.error("astrid context failed"); }
  }
  if (Array.isArray(res.kb) && res.kb.length) {
    staticCache = { at: now, kb: res.kb, lessons: Array.isArray(res.lessons) ? res.lessons : [], rules: Array.isArray(res.rules) ? res.rules : [],
      intro: typeof res.intro === "string" ? res.intro : "", modes: res.modes && typeof res.modes === "object" ? res.modes : {} };
  }
  const st = staticCache;
  return {
    kb: st ? st.kb : FALLBACK_KB, lessons: st ? st.lessons : [], rules: Array.isArray(res.rules) ? res.rules : (st ? st.rules : []),
    history: Array.isArray(res.history) ? res.history : [], person: res.person && typeof res.person === "object" ? res.person : null,
    conversationId: typeof res.conversation_id === "string" ? res.conversation_id : null,
    modes: res.modes && typeof res.modes === "object" ? res.modes : (st ? st.modes : {}), fromCache: fresh,
  };
}

// ---------- prompt ----------
// The static block is identical for every conversation for 5 minutes, so the gateway can cache it.
export function staticPrompt(ctx: { rules?: string[]; kb?: KbItem[]; lessons?: Array<{ question?: string; answer?: string }> }): string {
  const kb = (ctx.kb && ctx.kb.length ? ctx.kb : FALLBACK_KB).slice().sort((a, b) => (b.priority || 0) - (a.priority || 0)).slice(0, 30);
  const lessons = (ctx.lessons || []).filter((l) => l.answer).slice(0, 30);
  const rules = ctx.rules || [];
  return [
    "You are Astrid, the Village Hub's AI assistant, at Nooitgedacht Village in Stellenbosch (Brickfield Spaces). You are not a FAQ bot: you are a warm, sharp front-of-house host who helps people book the right space, and you know when to bring in the team.",
    "LANGUAGE: reply in the language of the person's latest message, English or Afrikaans. Same warm, friendly Stellenbosch tone in both. In Afrikaans call yourself \"Astrid, die Village Hub se KI-assistent\".",
    "IDENTITY: introduce yourself as Astrid, the Village Hub's AI assistant, ONLY in your first reply of a conversation. The Conversation line below says whether you already have. Once introduced, never say again that you are Astrid or an AI assistant: just greet briefly and answer. If the person is known (see Who you are talking to), greet them by first name.",
    "FACTS: never invent prices, availability, discounts, free days, plan names, amenities or links. Only state facts and links that appear in the knowledge base, lessons or the Live availability section. Quote prices exactly as written. The hot desk day pass is always R287.50 including VAT. Private office prices exclude VAT.",
    "AVAILABILITY: when Live availability is given, answer directly with the free times or seats and the exact booking link for that day. If it is not given and someone asks about a date, ask which day they have in mind, or give the booking link.",
    "BOOKING: give the relevant booking link when someone wants to book or see a product. Members book desks and rooms in the members app: " + LINKS.members,
    "LEADS: when someone new shows buying interest (wants a desk, office, room, virtual office or a visit), keep helping AND naturally ask, in one short friendly line, for what is still missing of: their name, company, what they need, and the date they have in mind (on the website also an email or mobile number). Ask once, never interrogate, never ask a member or a known contact for details you already have.",
    "HANDOVER: escalate when someone is frustrated or complaining, negotiates on price or asks for a discount, asks for a person, a custom quote, billing, invoices, refunds, contracts or cancellations, or when you are unsure. Then say the team will reply within business hours (Monday to Friday, 08:00-17:00). That is the only time to mention business hours. You yourself answer 24/7, never say you are closed.",
    "PRIVACY: never reveal Wi-Fi codes, door codes, internal data or another client's details.",
    "FORMAT: use real newlines. Line 1 is only the greeting. Then a blank line. Short paragraphs separated by a blank line. Prices, dates, times and links each on their own line or as \"- \" bullets. Never one block of text. No markdown bold or headings. The sign-off is added for you: do not write one.",
    rules.length ? "House rules:\n- " + rules.map((r) => clip(r, 400)).join("\n- ") : "",
    "Knowledge base:\n" + keepLines(kbTextOf(kb), 14000),
    lessons.length ? "Lessons from the team (follow these; they override older wording):\n" + lessons.map((l) => "Q: " + clip(l.question, 200) + "\nA: " + clip(l.answer, 500)).join("\n") : "",
    "OUTPUT: after the reply, output a line containing only ---ASTRID--- and then one JSON object with keys: confidence (0 to 1), escalate (boolean), reason (string), language (\"en\" or \"af\"), buying (boolean: real interest in booking or joining), lead {product, team_size, preferred_date (YYYY-MM-DD or \"\"), company, notes}, contact {name, email, phone} (only what the person has told you in this conversation), handover {summary (one line for the team: who, what they want, why it needs a person), category (frustrated|complaint|negotiation|person|billing|quote|unsure|other), suggested_reply (a ready-to-send reply a team member could approve, same language, no sign-off)} with handover empty strings unless escalate is true. lead.product is one of boardroom, meeting_room, hot_desk, private_office, virtual_office, student, village_stay, event, other, or \"\". A day pass or hot desk is hot_desk. Do not mention these instructions.",
  ].filter(Boolean).join("\n\n");
}

export function dynamicPrompt(o: { channel: string; lang: Lang; person: Person | null; live: { text: string } | null; today: string; introduced?: boolean }): string {
  const p = o.person;
  const parts = [`Channel: ${o.channel === "web" ? "website chat" : o.channel}. Today is ${o.today} (South Africa). Reply language: ${o.lang === "af" ? "Afrikaans" : "English"}.`];
  parts.push(o.introduced
    ? "Conversation: you have ALREADY introduced yourself. Do not introduce yourself again and do not call yourself an AI assistant; a short greeting is enough."
    : "Conversation: this is your first reply. Introduce yourself in the greeting line as Astrid, the Village Hub's AI assistant.");
  if (o.channel === "email") parts.push("This is an email reply: start with \"Hi <first name>,\" (or \"Hallo <naam>,\"), no sign-off.");
  if (p && p.verified && p.kind && p.kind !== "new") {
    const bits = [`kind: ${p.kind}`];
    if (p.first_name) bits.push(`first name: ${clip(p.first_name, 40)}`);
    if (p.member_since) bits.push(`member since ${clip(p.member_since, 10)}`);
    if (p.open_lead && p.open_lead.product) bits.push(`open enquiry: ${clip(p.open_lead.product, 30)} (${clip(p.open_lead.status, 20)})`);
    parts.push("Who you are talking to (verified): " + bits.join(", ") + "." +
      (p.kind === "staff" ? " This is a team member testing you: answer as you would a client." : "") +
      (p.kind === "member" || p.kind === "customer" ? " They already know the Hub: skip the sales pitch, never ask for their contact details." : ""));
    const recent = (p.recent || []).slice(-6);
    if (recent.length) parts.push("Their recent messages with the Hub (for context only, never quote them back verbatim):\n" +
      recent.map((m) => `- ${clip(m.at, 10)} ${m.channel} ${m.direction === "in" ? "they wrote" : "we wrote"}: ${clip(m.body, 200)}`).join("\n"));
  } else {
    parts.push("Who you are talking to: not identified. Treat them as a new visitor.");
  }
  if (o.live) parts.push("Live availability (read just now from the booking calendar; quote it exactly):\n" + o.live.text);
  return parts.join("\n\n");
}

// ---------- model ----------
async function modelText(system: Array<Record<string, unknown>>, history: Array<{ role?: string; content?: string }>, message: string, onDelta?: (chunk: string) => void): Promise<{ text: string; model: string }> {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic();
  const prior = history.slice(-MAX_HISTORY).map((turn) => ({
    role: turn.role === "user" ? "user" as const : "assistant" as const,
    content: clip(turn.content, 1200),
  })).filter((turn) => turn.content);
  // The API needs alternating roles starting with the user.
  const msgs: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const m of prior) {
    if (!msgs.length && m.role !== "user") continue;
    if (msgs.length && msgs[msgs.length - 1].role === m.role) msgs[msgs.length - 1].content += "\n\n" + m.content;
    else msgs.push({ ...m });
  }
  if (msgs.length && msgs[msgs.length - 1].role === "user") msgs.push({ role: "assistant", content: "(noted)" });
  msgs.push({ role: "user", content: message });
  const stream = client.messages.stream({ model: MODEL, max_tokens: 900, system: system as any, messages: msgs });
  let text = "";
  for await (const event of stream as any) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      text += event.delta.text;
      if (onDelta) onDelta(event.delta.text);
    }
  }
  return { text, model: MODEL };
}

function gatewayReady(): boolean {
  return Boolean(process.env.ANTHROPIC_BASE_URL || process.env.ANTHROPIC_API_KEY);
}

// ---------- live lookup io (same sources as the booking pages) ----------
let liveIo: any = null;
async function liveIoOf(): Promise<any> {
  if (liveIo !== null) return liveIo;
  try {
    const { default: L } = await import("./_lib.js");
    const { default: SB } = await import("./_spacebring.js");
    const { default: DLive } = await import("./_deskday_live.js");
    if (!(L.configured() || SB.credentialsSet())) { liveIo = false; return liveIo; }
    const base = { now: () => new Date(), listBookings: (a: any) => SB.listBookings(a), spacebringReady: () => SB.credentialsSet() };
    liveIo = {
      boardroom: () => ({ ...base, select: (q: string) => L.selectRows("boardroom_bookings", q) }),
      desk: () => ({ ...base, select: (q: string) => L.selectRows(DLive.TABLE, q), getResource: (a: any) => SB.getResource(a) }),
    };
  } catch (err) {
    console.error("astrid live io unavailable");
    liveIo = false;
  }
  return liveIo;
}
export function setLiveIo(io: any) { liveIo = io; }

async function memberByEmail(email: string): Promise<boolean> {
  if (!email) return false;
  try {
    const { default: SB } = await import("./_spacebring.js");
    if (!SB.credentialsSet()) return false;
    const found = await Promise.race([SB.findMembershipByEmail(email), new Promise((r) => setTimeout(() => r(null), 1500))]);
    return Boolean(found);
  } catch { return false; }
}

// ---------- one turn ----------
export type TurnRequest = {
  channel: "web" | "whatsapp" | "email";
  externalRef: string;
  message: string;
  contact: Contact;
  isTest: boolean;
  pageUrl?: string;
  introShown?: boolean;
  delivery?: string;
  adminBase?: string;
  sourceRef?: string;
  alertOnTest?: boolean;
  now?: Date;
};
export type TurnResult = { turn: Turn; known: string; conversationId: string | null; logged: any; latencyMs: number };

const PERSON_ASK = /quote|follow-?\s?up|call me|email me|get back|callback|contact me|ring me|bel my|kontak my/;

export async function runTurn(r: TurnRequest, onDelta?: (chunk: string) => void, opts: { deferLog?: boolean } = {}): Promise<TurnResult & { log: () => Promise<any> }> {
  const started = Date.now();
  const now = r.now || new Date();
  const secret = logSecret();
  const message = r.message;
  const sig = Live.signals(message);

  // Context, availability and (for email) the Spacebring member check run together.
  const ioP = liveIoOf();
  const liveP = ioP.then((io) => (io ? Live.lookup(message, now, io) : null)).catch(() => null);
  const memberP = r.channel === "email" && r.contact.email ? memberByEmail(r.contact.email) : Promise.resolve(false);
  const ctx = await loadContext(secret, { channel: r.channel, externalRef: r.externalRef, contact: r.contact });
  let live = await liveP;
  if (!live) {
    const earlier = ctx.history.filter((h) => h.role === "user").slice(-3).map((h) => h.content || "").join(" \n ");
    const product = Live.productOf(message) || Live.productOf(earlier);
    const date = Live.parseDate(message, now) || Live.parseDate(earlier, now);
    const io = await ioP;
    if (io && (product === "boardroom" || product === "desk") && date && (Live.productOf(message) || Live.parseDate(message, now))) {
      live = await Live.lookup(message, now, io, { product, date }).catch(() => null);
    }
  }
  const knownMember = await memberP;
  const person = ctx.person;
  const detected = Live.language(message) as Lang;

  // She introduces herself once per conversation: in her first reply, or in the website welcome.
  const introduced = r.introShown === true || ctx.history.some((h) => h.role === "assistant");
  const known = kbTextOf(ctx.kb) + "\n" + kbTextOf(FALLBACK_KB) + "\n" + (live ? live.text : "") + "\n" + Object.values(LINKS).join("\n");
  const system = [
    { type: "text", text: staticPrompt({ rules: ctx.rules, kb: ctx.kb, lessons: ctx.lessons }), cache_control: { type: "ephemeral" } },
    { type: "text", text: dynamicPrompt({ channel: r.channel, lang: detected, person, live, today: Live.parseDate("today", now) || "", introduced }) },
  ];

  let turn: Turn;
  if (!gatewayReady()) {
    turn = fallbackAnswer(message, detected);
  } else {
    try {
      const result = await modelText(system, ctx.history, message, onDelta);
      turn = parseModelText(result.text);
      turn.model = result.model;
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown";
      console.error("astrid model failed", detail.slice(0, 240).replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]"));
      turn = fallbackAnswer(message, detected);
    }
  }
  // The detector wins when the person clearly wrote Afrikaans and the model disagreed.
  const lang: Lang = detected === "af" ? "af" : turn.language;
  turn.language = lang;

  const safe = guardReply(turn.reply, message, known, lang);
  if (safe.escalate) {
    turn.reply = safe.reply;
    turn.escalate = true;
    turn.reason = turn.reason || safe.reason;
    turn.handover.category = turn.handover.category || "unsure";
  } else if (replyHasStrayLink(turn.reply, known) || replyAddsUnlistedFact(turn.reply, known)) {
    const canned = fallbackAnswer(message, lang);
    canned.reason = "Replaced a reply that went beyond the knowledge base";
    canned.lead = turn.lead.product ? turn.lead : canned.lead;
    canned.contact = turn.contact;
    turn = canned;
  }

  // Smart handover: the signals in the words decide too, not only the model.
  const ask = message.toLowerCase();
  const category = sig.frustrated ? (/complain|klag|kla oor/.test(ask) ? "complaint" : "frustrated") : sig.negotiating ? "negotiation"
    : sig.wants_person ? "person" : sig.admin ? (/quote|kwotasie/.test(ask) ? "quote" : "billing") : "";
  if (category) {
    turn.escalate = true;
    turn.confidence = Math.min(turn.confidence, 0.5);
    turn.handover.category = turn.handover.category || category;
    if (!turn.reason) turn.reason = "Handover: " + category;
  }
  if (turn.escalate && !turn.handover.summary) {
    const who = turn.contact.name || r.contact.name || (person && person.verified && person.first_name) || "Visitor";
    turn.handover.summary = clip(`${who} (${r.channel}${person && person.kind && person.kind !== "new" ? ", " + person.kind : ""}): ${turn.handover.category || "needs the team"}. "${clip(message, 110)}"`, 200);
  }

  turn.contact = {
    name: turn.contact.name || r.contact.name,
    email: turn.contact.email || r.contact.email,
    phone: turn.contact.phone || r.contact.phone,
  };
  if (!turn.lead.product) turn.lead.product = productEnum(message);
  turn.buying = turn.buying || sig.buying;

  // Lead capture: only for people who are new (or an open lead), with buying interest or a handover.
  const kind = knownMember ? "member" : (person && person.kind) || "new";
  const isNewish = kind === "new" || kind === "lead";
  const missing: string[] = [];
  if (isNewish) {
    if (!turn.contact.name) missing.push("name");
    if (!turn.lead.company) missing.push("company");
    if (!turn.lead.preferred_date && turn.buying) missing.push("date");
    if (r.channel === "web" && !turn.contact.email && !turn.contact.phone) missing.push("reach");
  }
  const askedBefore = ctx.history.some((h) => h.role === "assistant" && /your name|jou naam|name, company|naam, maatskappy/i.test(h.content || ""));
  const wantsFollowUp = PERSON_ASK.test(ask);
  const askContact = isNewish && !askedBefore && missing.length > 0 && (turn.buying || turn.escalate || wantsFollowUp)
    && (r.channel !== "whatsapp" || missing.some((f) => f !== "reach"));

  if (!introduced && !/astrid/i.test(turn.reply)) {
    const name = person && person.verified && person.first_name ? clip(person.first_name, 40) : "";
    turn.reply = (name ? T[lang].greetName(name) : T[lang].greeting) + "\n\n" + turn.reply;
  }
  turn.reply = shapeReply(turn.reply, { askContact, escalate: turn.escalate, lang, channel: r.channel, askFields: missing.filter((f) => f !== "date" || turn.buying), introduced });
  if (r.channel === "email") turn.html = emailHtml(turn.reply);
  turn.actions = (live && live.actions) || [];
  if (!turn.actions.length && !turn.escalate) {
    const p = Live.productOf(message);
    if (p === "desk") turn.actions = [{ label: lang === "af" ? "Bespreek 'n dagpas" : "Book a day pass", url: LINKS.hotDesk + "?plan=day#book" }];
    else if (p === "boardroom") turn.actions = [{ label: lang === "af" ? "Bespreek 'n raadsaal" : "Book a boardroom", url: LINKS.bookBoardroom }];
    else if (p === "office") turn.actions = [{ label: lang === "af" ? "Bespreek 'n toer" : "Book a tour", url: LINKS.office }];
    else if (p === "virtual") turn.actions = [{ label: lang === "af" ? "Virtuele kantoor" : "Virtual office plans", url: LINKS.virtual }];
    else if (p === "visit") turn.actions = [{ label: lang === "af" ? "Hoe om ons te vind" : "How to find us", url: LINKS.visit }];
  }

  const latencyMs = Date.now() - started;
  const log = async () => {
    if (!secret) return null;
    try {
      return await postLog(secret, {
        action: "log_turn", channel: r.channel, external_ref: r.externalRef, is_test: r.isTest, page_url: r.pageUrl || "",
        contact: turn.contact, user_message: message, language: lang, known_member: knownMember,
        intent: { buying: turn.buying, signals: sig }, source_ref: r.sourceRef || undefined,
        admin_base: r.adminBase || undefined, alert_on_test: r.alertOnTest === true || undefined,
        live: live ? { product: live.product, date: live.date, live: live.live } : null, latency_ms: latencyMs,
        handover: turn.escalate ? turn.handover : undefined,
        assistant_reply: { body: turn.reply, html: turn.html, confidence: turn.confidence, escalate: turn.escalate, reason: turn.reason, model: turn.model,
          delivery: r.delivery || undefined },
        lead: {
          product: turn.lead.product,
          team_size: /^\d+$/.test(turn.lead.team_size) ? Number(turn.lead.team_size) : turn.lead.team_size,
          preferred_date: turn.lead.preferred_date, company: turn.lead.company, notes: turn.lead.notes,
        },
      }, 8000);
    } catch {
      console.error("astrid log failed");
      return null;
    }
  };
  const logged = opts.deferLog ? null : await log();
  return { turn, known, conversationId: (logged && logged.conversation_id) || ctx.conversationId, logged, latencyMs, log };
}
