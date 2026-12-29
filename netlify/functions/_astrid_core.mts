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
import Retrieve from "./_astrid_retrieve.js";
import Book from "./_astrid_book.js";
import Intent from "./_astrid_intent.js";
import Classify from "./_astrid_classify.js";
import { spendOpen, recordTurn } from "./_astrid_spend.mts";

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
      "A team of 3 takes the 4-seater. Book a tour: " + LINKS.office,
  },
  {
    slug: "day-pass", category: "desks", title: "Hot desk day pass", url: LINKS.hotDesk, priority: 10,
    content:
      "The hot desk day pass (Village Nomad) is always R287.50 including VAT. Book it at " + LINKS.hotDesk + " or in the members app " + LINKS.members + ". " +
      "Half day R150 excl VAT, by the hour R60 excl VAT. Do not quote a day pass price other than R287.50 incl VAT.",
  },
  {
    slug: "rooms", category: "rooms", title: "Boardroom and virtual office", url: LINKS.boardroom, priority: 5,
    content:
      "Boardroom hire: " + LINKS.boardroom + " and live booking " + LINKS.bookBoardroom + ". " +
      "Virtual office: " + LINKS.virtual + ".",
  },
  {
    slug: "village-stay", category: "stay", title: "Village Stay", url: "https://www.villagehub.co.za/accommodation", priority: 8,
    content:
      "Village Stay is on site: suites by the night. Pets are not allowed (no dogs). " +
      "Week Stay from R9,450 (R1,350 a night). Corporate Weekday from R1,450 a night, Sunday to Thursday, 2-night minimum. " +
      "Room Month from R31,000 (about R1,107 a night). Work Week R10,370 including a desk for 5 days. Work and Stay Month from R33,000.",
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
  const clean = text.split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (clean.length <= max) return clean;
  // Too long: drop whole paragraphs (or lines) from the end, never cut one in half.
  const cut = clean.slice(0, max);
  const at = Math.max(cut.lastIndexOf("\n\n"), cut.lastIndexOf("\n"), cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return (at > 40 ? cut.slice(0, at + 1) : cut).trim();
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
export type ClassifierResult = { intent: string; slots: Record<string, unknown>; faq_topic: string; source: string; calls: number };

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
function allowPrice(set: Set<string>, n: number) {
  if (!Number.isFinite(n)) return;
  const whole = String(Math.round(n * 100) / 100);
  set.add(whole);
  set.add(n.toFixed(2));
  if (n.toFixed(2).endsWith(".00")) set.add(String(Math.round(n)));
  const incl = Math.round(n * 115) / 100;
  set.add(String(incl));
  set.add(incl.toFixed(2));
  if (incl.toFixed(2).endsWith(".00")) set.add(String(Math.round(incl)));
}
function allowedMoney(kbText: string): Set<string> {
  const set = new Set(moneyTokens(kbText));
  // Known excl-VAT rates, locker and monitor add-ons, and hourly multiples (1 to 12 hours).
  [40, 100, 150, 250, 350, 595, 950, 1095, 1695, 3500, 8100, 15070, 22630, 30240, 287.5].forEach((n) => allowPrice(set, n));
  for (const rate of [60, 120, 350, 390]) {
    for (let h = 1; h <= 12; h++) allowPrice(set, rate * h);
  }
  for (const n of moneyTokens(kbText)) allowPrice(set, Number(n));
  return set;
}

// The /pricing page is never linked: each price goes to the page where it can be booked.
const PRICING_RE = /(?<![A-Za-z0-9.\/-])(?:https?:\/\/(?:www\.)?villagehub\.co\.za)?\/pricing(?:\.html)?\/?(#[a-z-]+)?(?![A-Za-z0-9-])/gi;
function productPage(product: string | null): string {
  if (product === "desk") return LINKS.hotDesk;
  if (product === "boardroom") return LINKS.bookBoardroom;
  if (product === "office") return LINKS.office;
  if (product === "virtual") return LINKS.virtual;
  if (product === "visit") return LINKS.visit;
  return "";
}
export function fixPricingLinks(text: string, message = ""): string {
  const byHash: Record<string, string> = { "#desks": LINKS.hotDesk, "#desk": LINKS.hotDesk, "#offices": LINKS.office, "#office": LINKS.office,
    "#rooms": LINKS.bookBoardroom, "#boardroom": LINKS.bookBoardroom, "#virtual": LINKS.virtual, "#virtual-office": LINKS.virtual };
  const fallback = productPage(Live.productOf(message));
  return String(text || "").replace(PRICING_RE, (_m, hash) => (hash && byHash[hash.toLowerCase()]) || fallback || "")
    .split("\n").filter((line) => !/^\s*(?:[-•]\s*)?(?:Full price list|Pricing|See (?:all )?(?:our )?prices?)?:?\s*$/i.test(line) || !line.trim())
    .join("\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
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
    greeting: "Hi, I'm Astrid, the Village Hub's virtual AI assistant.",
    greetName: (n: string) => `Hi ${n}, it's Astrid, the Village Hub's virtual AI assistant.`,
    hi: (n: string) => n ? `Hi ${n}!` : "Hi!",
    signOff: "Kind regards,\nAstrid, the Village Hub's virtual AI assistant",
    signOffShort: "Kind regards,\nAstrid",
    hours: "Someone from the team will reply within business hours (Monday to Friday, 08:00-17:00).",
    hoursHoliday: "Someone from the team will get back to you as soon as they can. Full service is back on Monday, 4 January.",
    secret: "I can't share Wi-Fi codes, door codes or another client's details. The team can help you with access once you're booked in.",
    exactRates: "Today's exact rates live on the page below, and you can book yourself straight from it:",
    vague: "Love it, let's find your spot!\n\nTell me how many of you and when, and which sounds right: a hot desk for the day, the boardroom for a meeting, a private office for your team, or a virtual office (a smart Stellenbosch address)?",
    menu: "- A hot desk or day pass\n- The boardroom or a meeting room\n- A private office\n- A virtual office\n- Something else",
    greet: "Lovely to hear from you! Whether you need a quiet desk for the day, a room to impress a client or an office to call home, I'm here to help.\n\nWhat can I help you with today?",
    canHelp: "Absolutely, that's what I'm here for!\n\nWhat are you looking for?",
    thanks: "My pleasure! Is there anything else I can help you with?",
    clarify: "I'd love to help with that. So I can point you to the right place, which of these is it about?",
    passOn: "That one needs a real person, so I've passed your message on to the team with a short note. You're in good hands.",
    whichDay: "Which day do you have in mind? Tell me and I'll check what's free in the booking calendar right now.",
    seeFree: "Here's what the booking calendar shows right now:",
    bookSelf: "You can book it yourself here:",
    calendarDown: "I couldn't read the booking calendar just now, but you can see the live times and book yourself here:",
    ask: (fields: string[]) => `So the team can help you properly, may I have your ${list(fields, "and")}?`,
    fields: { name: "name", company: "company", need: "what you need", date: "the date you have in mind", reach: "an email address or mobile number" },
  },
};
function list(items: string[], and: string): string {
  return items.length <= 1 ? items.join("") : items.slice(0, -1).join(", ") + " " + and + " " + items[items.length - 1];
}

// A request for a secret (the Wi-Fi password, a door code) or another client's details. Asking whether
// there is good Wi-Fi is an amenities question, not this.
export const SECRET_RE = /(?:wi-?fi|wifi|internet|network|netwerk)\s*(?:password|pass ?word|code|kode|wagwoord|login|key)|\bpassword\b|wagwoord|door ?code|deur ?kode|alarm ?code|gate ?code|hek ?kode|access code|toegangskode|other client|another member|ander kliënt|ander lid/;
export function guardReply(reply: string, userMessage: string, kbText: string, lang: Lang = "en"): { reply: string; escalate: boolean; reason: string } {
  const ask = userMessage.toLowerCase();
  if (SECRET_RE.test(ask)) {
    return { reply: T.en.secret, escalate: true, reason: "Asked for a secret or another client's details" };
  }
  const allowed = allowedMoney(kbText);
  const invented = moneyTokens(reply).filter((n) => !allowed.has(n));
  if (invented.length) {
    const page = productPage(Live.productOf(userMessage));
    const reply = page ? T.en.exactRates + "\n\n" + page : T.en.clarify + "\n\n" + T.en.menu;
    return { reply, escalate: false, reason: "Replaced a price that is not in the knowledge base" };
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
  // Handover is a last resort: only when the model (or the signals in runTurn) say so, never for low confidence alone.
  const escalate = raw.escalate === true;
  const reply = keepLines(raw.reply || fallbackReply, 3000).replace(/\*\*/g, "").replace(/`/g, "").replace(/^#+\s*/gm, "");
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

// True when a model reply ends where a sentence, list, link or question ends, not mid-word.
export function replyLooksComplete(reply: string): boolean {
  const t = String(reply || "").trim();
  if (t.length < 2) return false;
  const last = t.split("\n").filter((l) => l.trim()).slice(-1)[0].trim();
  if (/https?:\/\/\S+$/.test(last)) return true;
  // A reply that ends on her own sign-off line ("Astrid, the Village Hub's AI assistant") is complete even without a full stop.
  if (/^astrid\b.*(?:assistant|assistent)$/i.test(last)) return true;
  if (/^[-•]\s/.test(last) && last.length > 3) return true;
  return /[.!?:)"'”’…]$|[\u{1F300}-\u{1FAFF}\u2600-\u27BF]$/u.test(last);
}

function peelMeta(text: string): { reply: string; meta: Record<string, unknown> } | null {
  const source = String(text || "");
  for (let i = source.length - 1; i >= 0; i--) {
    if (source[i] !== "{") continue;
    const tail = source.slice(i).trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
    if (!/"confidence"\s*:/.test(tail)) continue;
    try {
      const meta = JSON.parse(tail) as Record<string, unknown>;
      return { reply: source.slice(0, i).replace(/---\s*ASTRID\s*---\s*$/i, "").trim(), meta };
    } catch { /* an earlier brace */ }
  }
  return null;
}
export function parseModelText(text: string): Turn {
  const source = String(text || "");
  const at = source.search(/---\s*ASTRID\s*---/i);
  if (at >= 0) {
    const reply = source.slice(0, at).trim();
    const raw = source.slice(at).replace(/---\s*ASTRID\s*---/i, "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(raw); } catch { const peeled = peelMeta(raw); if (peeled) meta = peeled.meta; }
    return normalize({ ...meta, reply: reply || meta.reply }, T.en.canHelp);
  }
  const peeled = peelMeta(source);
  if (peeled) return normalize({ ...peeled.meta, reply: peeled.reply || peeled.meta.reply }, T.en.canHelp);
  try {
    const parsed = JSON.parse(source);
    if (parsed && typeof parsed === "object") return normalize(parsed, "");
  } catch { /* plain text */ }
  return normalize({ reply: source.trim(), confidence: 0.7, escalate: false, reason: "" }, "");
}

// ---------- house style filters ----------
const SENTENCE_SPLIT = /(?<=[.!?])\s+/;
const NEVER_SAY = /(?:\b(?:I|we|ek|ons)\s+)?\b(?:(?:don't|do not|wouldn't|would not)\s+want\s+to\s+guess|(?:I'd|I would) rather not guess|wil\s+(?:liewer\s+)?nie\s+.{0,20}raai\s+nie|I hope this helps|please do not hesitate|don't hesitate to|as an AI(?: language model)?|there(?:'s| is) no (?:1|one|3|three)[- ]seater|we (?:don't|do not) have a (?:1|one|3|three)[- ]seater|(?:daar is )?geen (?:1|een|3|drie)[- ]sitplek)\b[^.!?\n]*[.!?]?/gi;
const CONTACT_ASK = /\b(?:may I (?:have|get|ask for|grab)|could I (?:have|get|grab)|can I (?:have|get|grab)|please (?:share|send|let me know|give me) your|what(?:'s| is) your (?:name|email|e-mail|number|mobile|company)|your (?:full )?(?:name|email|e-mail(?: address)?|email address|mobile(?: number)?|cell(?: number)?|phone(?: number)?|contact (?:details|number)|company name)\b|mag ek (?:asseblief )?jou|jou (?:naam|e-?pos(?:adres)?|selfoon(?:nommer)?|nommer|maatskappy|kontakbesonderhede)\b)/i;
export function stripMeta(reply: string): string {
  let text = String(reply || "").replace(/\n*---ASTRID---[\s\S]*$/i, "").trimEnd();
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] !== "{") continue;
    const tail = text.slice(i).trim();
    if (!/"confidence"\s*:/.test(tail)) continue;
    try { JSON.parse(tail); return text.slice(0, i).trim(); } catch { /* a brace earlier in the reply */ }
  }
  return text.trim();
}

export function houseStyle(reply: string, opts: { allowContactAsk?: boolean } = {}): string {
  let text = stripMeta(reply).replace(/up to (?:about )?5 hours|about 5 hours|approximately 5 hours|~\s*5 hours/gi, "4 hours");
  text = text.replace(/\s*\[[^\]]*(?:thread continues|system note|internal note|note to)[^\]]*\]\s*/gi, "\n").trim();
  text = text.replace(/\s*as listed in our add-ons\s*/gi, " ");
  text = text.replace(/\bwarmdesk\b/gi, "hot desk");
  text = text.replace(/\bwarm lessenaar\b/gi, "hot desk");
  text = text.replace(/https?:\/\/[^/\s)]+/gi, (origin) => origin.toLowerCase());
  text = text.replace(/[^.!?\n]*\b(?:no hourly (?:rate|price)|there is no hourly|don't have an hourly|do not have an hourly|nie 'n uurtarief)\b[^.!?\n]*[.!?]?/gi, "A hot desk by the hour is R60 excl VAT (R69 incl VAT) per hour.");
  text = text.replace(/[^.!?\n]*\blikely yes\b[^.!?\n]*[.!?]?/gi, "");
  text = text.replace(/[^.!?\n]*\bI'm here and working\b[^.!?\n]*[.!?]?/gi, "");
  text = text.replace(/\bas Private offices come with\b/g, "Private offices come with");
  text = text.replace(/[^.!?\n]*\b(?:testing me|toets my)\b[^.!?\n]*[.!?]?/gi, "");
  text = text.replace(/Hang on, I'm flagging it now\.?/gi, "I'll pass this to the team.");
  text = text.replace(/\bleft off\.,\s*Monday to Friday, 08:00-17:00\.?/gi, "left off.");
  text = text.replace(/\.\s*,\s*here to help\b[^.\n]*/gi, ".");
  text = text.replace(/\.\s*,\s*/g, ". ");
  text = text.replace(/(?<!Village )Virtual Pro\b/g, "Village Virtual Pro");
  if (/office\s*14|kantoor\s*14|village chamber/i.test(text)) {
    text = text.replace(/https?:\/\/members\.villagehub\.co\.za\/?/gi, "https://www.villagehub.co.za/book-boardroom");
  }
  if (String(process.env.ASTRID_LIST_OFFICE2 || "").toLowerCase() !== "true") {
    text = text.split(/\n{2,}/).filter((para) => {
      if (!/\boffice\s*2\b|\b5-seater\b/i.test(para)) return true;
      return /\b(?:don't have|do not have|does not exist|no such)\b/i.test(para);
    }).join("\n\n");
  }
  // A removed phrase must not leave its connector behind ("..., so" + "I'd rather not guess."): end the sentence there.
  const cut = (para: string) => para.replace(NEVER_SAY, "\u0001")
    .replace(/,?[ \t]+(?:and so|so|and|but|maar|en)[ \t]*\u0001[ \t]*/gi, ". ")
    .replace(/\u0001[ \t]*/g, "")
    .replace(/\.[ \t]*\./g, ".");
  const paras = text.split(/\n{2,}/).map((para) => {
    if (para.split("\n").length > 1 && /^\s*[-•]/m.test(para)) return cut(para).trim(); // lists: leave lines intact
    const kept = cut(para).split(SENTENCE_SPLIT).filter((sen) => opts.allowContactAsk || !CONTACT_ASK.test(sen));
    return kept.join(" ").replace(/[ \t]{2,}/g, " ").trim();
  });
  return capSentences(paras.filter(Boolean).join("\n\n"));
}
function capSentences(text: string): string {
  return text.split("\n").map((line) => {
    if (/^\s*(https?:|[-•]\s*https?:)/i.test(line)) return line;
    return line
      .replace(/^(\s*(?:[-•]\s+)?(?:['’]n\s+)?)([a-zà-ÿ])/u, (_m, a, c) => a + c.toUpperCase())
      .replace(/([.!?]\s+)((?:['’]n\s+)?)([a-zà-ÿ])/gu, (_m, a, b, c) => a + b + c.toUpperCase());
  }).join("\n");
}

// ---------- shaping ----------
const SIGN_RE = /(?:^|\n)\s*(?:kind regards|warm regards|best regards|regards|vriendelike groete|groete|beste wense)[,!]?\s*\n?\s*astrid\b[\s\S]*$/i;
const HOURS_RE = /\s*(?:(?:The team|Someone from the team|They) will reply within business hours(?:\s*\([^)\n]*\))?\.?|(?:Iemand van die span sal|Hulle(?: sal)?) (?:antwoord )?binne (?:kantoorure|besigheidsure)(?:\s*\([^)\n]*\))?\.?)/gi;
function stripHandoverHours(body: string): string {
  return String(body || "")
    .replace(HOURS_RE, "")
    .replace(/[^.!?\n]*\b(?:business hours|besigheidsure|kantoorure)\b[^.!?\n]*[.!?]?/gi, "")
    .replace(/\bso someone can reply to you\b[,.]?\s*(?:Monday to Friday(?:,\s*08:00-17:00)?)?\.?/gi, "")
    .replace(/\bsodat (?:iemand|hulle) (?:kan )?antwoord\b[,.]?\s*(?:Maandag tot Vrydag(?:,\s*08:00-17:00)?)?\.?/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Removes Astrid's self-introduction from a reply ("Hi, I'm Astrid, the Village Hub's AI assistant." -> "Hi!").
const INTRO_RE = /[,.!]?[ \t]*(?:I'm|I am|it's|it is|this is|here's|ek is|dis|hier is)[ \t]+Astrid\b(?:,?[ \t]*(?:the|die|your|jou)?[ \t]*(?:Village Hub(?:'s| se)?)?[ \t]*(?:virtual[ \t]+|virtuele[ \t]+)?(?:AI|KI)[- ]?(?:assistant|assistent))?[ \t]*[.!]?/gi;
export function stripIntro(reply: string): string {
  let text = String(reply || "").replace(
    /(?:[ \t]*,?[ \t]*)?(?:\b(?:but|maar)\s+)?(?:I['’]m|I am|it['’]s|it is|this is|here['’]s|ek is|dis|hier is)\s+Astrid\b(?:,[ \t]*[^.!\n]{0,90}?(?:assistant|assistent))?\.?/gi,
    " "
  );
  text = text.replace(/[ \t]{2,}/g, " ").replace(/\s+([,.;!?])/g, "$1").replace(/,(\s*,)+/g, ",");
  text = text.replace(/\.\s*,\s*here to help\b[^.\n]*/gi, ".");
  text = text.replace(/\.\s*,\s*/g, ". ");
  text = text.replace(/^((?:Hi|Hello|Hey|Hallo)(?: [A-Za-z][^,!.\n]{0,40})?)[, \t.]*$/gim, (_m, g) => g.trimEnd() + "!");
  return text.replace(/^[ \t]+|[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function shapeReply(reply: string, opts: { askContact?: boolean | string; escalate: boolean; lang?: Lang; channel?: string; askFields?: string[]; introduced?: boolean; today?: string }): string {
  const lang: Lang = opts.lang === "af" ? "af" : "en";
  const t = T.en;
  let body = keepLines(reply, 4000);
  body = body.replace(/^((?:Hi|Hallo)[^\n.]{0,40}(?:Astrid)[^\n]*?(?:assistant|assistent)\.)[ \t]+/i, "$1\n\n");
  if ((body.match(/(?:^|\s)[-•]\s+\S/g) || []).length >= 2 && !/\n\s*[-•]\s+/.test(body)) body = body.replace(/\s+[-•]\s+/g, "\n- ");
  let sign = t.signOff;
  const signMatch = body.match(SIGN_RE);
  if (signMatch && signMatch.index != null && signMatch.index > 0) {
    sign = body.slice(signMatch.index).trim();
    body = body.slice(0, signMatch.index).trim();
  }
  body = stripHandoverHours(body).replace(/\n+Astrid, the Village Hub's (?:virtual )?AI assistant\s*$/i, "").trim();
  body = stripSignOffs(body);
  sign = t.signOff;
  if (opts.introduced) { sign = t.signOffShort; body = stripIntro(body); }
  const alreadyAsks = /name, email and mobile|email and mobile number|mobile number|your name|jou naam|selfoonnommer/i.test(body);
  if (opts.askContact && !alreadyAsks) {
    const fields = opts.askFields && opts.askFields.length ? opts.askFields : ["name", "reach"];
    body += "\n\n" + t.ask(fields.map((f) => (t.fields as Record<string, string>)[f] || f));
  }
  // Over the holiday closure nobody is in on weekdays either, so promising "Monday to Friday" is wrong.
  const holiday = Boolean(opts.today && opts.today >= HOLIDAY_SERVICE.from && opts.today <= HOLIDAY_SERVICE.to);
  if (opts.escalate && !/\b(?:business hours|kantoorure|besigheidsure|as soon as they can)\b/i.test(body)) body += "\n\n" + (holiday ? t.hoursHoliday : t.hours);
  // On WhatsApp they are already talking to us on that number.
  if (opts.channel === "whatsapp") {
    body = body.replace(/\bWhatsApp me on \+?[\d ]{9,16}\d and\b/gi, "Message me here and")
      .replace(/,?\s*or (?:WhatsApp|message) (?:us|me) on \+?[\d ]{9,16}\d/gi, "")
      .replace(/[^.!?\n]*\b(?:WhatsApp|message) (?:us|me) on \+?[\d ]{9,16}\d[^.!?\n]*[.!?]?/gi, "")
      .replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }
  // Website chat already identifies Astrid; hello@ supplies the email signature.
  // WhatsApp: her first message introduces her, and a letter-style sign-off reads oddly in a chat.
  if (opts.channel === "web" || opts.channel === "whatsapp") return keepLines(body, 3200);
  if (opts.channel === "email") return keepLines(body, 4000);
  let out = keepLines(body, 3200) + "\n\n" + sign;
  if ((out.match(/kind regards/gi) || []).length > 1) out = stripSignOffs(out) + "\n\n" + sign;
  return out;
}

function stripSignOffs(body: string): string {
  return String(body || "")
    .replace(/(?:^|\n|[.!?]\s+)[^\n]{0,40}?\b(?:kind|warm|best)\s+regards\b[,!]?(?:\s*\n\s*|\s*,\s*)astrid\b[^\n]*/gi, "")
    .replace(/(?:^|\n)[ \t]*(?:kind regards|warm regards|best regards|vriendelike groete|groete|beste wense)[,!]?[ \t]*(?=\n|$)/gi, "")
    .replace(/(?:^|\n)[ \t]*astrid\b[ \t]*$/gi, "")
    .split(/\n{2,}/).filter((para) => !/^\s*(?:kind|warm|best)?\s*regards\b/i.test(para.trim())).join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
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

// ---------- small talk ----------
// "Hi", "can you help?", "môre", "thanks": a warm reply that asks what they need. Never a handover,
// never a request for contact details, and no model call, so it is instant.
const GREET_WORDS = "hi|hii+|hello|hey|heya|hiya|howzit|heita|yo|good ?(?:morning|afternoon|evening|day)|morning|afternoon|evening|greetings|hallo|haai|hoi|goeie ?(?:môre|more|middag|naand|dag)|goeiemôre|môre|more|middag|naand|dagsê|dag";
const GREET_RE = new RegExp("^(?:(?:" + GREET_WORDS + ")(?: (?:there|daar|astrid|all|everyone|team|julle|almal))?)(?: (?:how are you|how are you doing|hows it going|how is it going|hoe gaan dit|hoe gaan dit met jou))?$");
const HELP_RE = /^(?:(?:hi|hello|hey|hallo|haai|môre|more|goeiemôre|good morning) )?(?:astrid )?(?:(?:can|could|will) (?:you|u) (?:please )?help(?: me| us)?(?: please| out)?|i need (?:some )?help|(?:please )?help(?: me)?(?: please)?|are you there|is anyone there|anyone there|(?:kan|sal) (?:jy|u) (?:my |ons )?(?:asseblief )?help|ek (?:het|soek) hulp(?: nodig)?|help (?:my )?asseblief|is daar iemand)$/;
const THANKS_RE = /^(?:(?:ok|okay|great|perfect|awesome|cool|lekker|mooi|super)[ ,]*)?(?:thanks|thank you|thank you so much|thanks a lot|many thanks|cheers|dankie|baie dankie|dankie baie)(?: astrid)?$/;
const VAGUE_RE = /^(?:(?:hi|hello|hey|hallo|haai|môre|goeiemôre|goeie môre|good morning)\s+)?(?:(?:i|we|ek|ons)\s+)?(?:(?:am|are|is)\s+)?(?:need|want|looking for|look for|im looking for|were looking for|soek|benodig|het)\s+(?:a|an|some|n|'n)?\s*(?:space|place|spot|room|plek|plekkie|ruimte|somewhere to work|place to work)(?:\s+nodig)?(?:\s.*)?$/;
const OFFER_RE = /what do (?:you|u|yall|you guys) (?:offer|have|do)|what (?:services|options|spaces|kind of spaces?|products) do you|what can i (?:book|rent|hire)|wat bied (?:julle|jy|u|die hub)|wat het julle|watter (?:opsies|ruimtes|plekke|dienste)|wat kan ek (?:bespreek|huur)/;
const AF_HELLO = /^(?:hallo|haai|hoi|goeie|goeiemôre|môre|more|middag|naand|dagsê|dag)\b|\b(?:kan jy|sal jy|ek het|ek soek|hulp|asseblief|dankie|hoe gaan dit|julle|almal|daar)\b/;

const GREET_PREFIX = new RegExp("^(?:" + GREET_WORDS + ")(?: (?:there|daar|astrid|all|everyone|team|julle|almal))?(?: |$)");
export function smallTalk(message: string): { kind: "greet" | "help" | "thanks" | "vague"; lang: Lang } | null {
  const t = String(message || "").toLowerCase().normalize("NFC").replace(/[’']/g, "").replace(/[^a-z0-9àáâäèéêëìíîïòóôöùúûüç ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t || t.split(" ").length > 14) return null;
  const sig = Live.signals(message);
  if (sig.frustrated || sig.negotiating || sig.wants_person || sig.admin) return null;
  const lang: Lang = AF_HELLO.test(t) ? "af" : "en";
  if (GREET_RE.test(t)) return { kind: "greet", lang };
  if (Live.productOf(message)) return null;
  // "Goeie môre, kan jy help?" / "Good morning, can you help me?": the greeting, then the ask.
  const rest = t.replace(GREET_PREFIX, "").trim();
  if (HELP_RE.test(t) || (rest && rest !== t && HELP_RE.test(rest))) return { kind: "help", lang };
  if (THANKS_RE.test(t) || (rest && rest !== t && THANKS_RE.test(rest))) return { kind: "thanks", lang };
  if (VAGUE_RE.test(t)) return { kind: "vague", lang: lang === "af" || /\b(?:ek|ons|soek|julle|plek|plekkie|benodig|watter)\b/.test(t) ? "af" : "en" };
  if (t.split(" ").length > 9) return null;
  return null;
}

function smallTalkTurn(kind: "greet" | "help" | "thanks" | "vague", lang: Lang): Turn {
  const t = T.en;
  const reply = kind === "thanks" ? t.thanks : kind === "vague" ? t.vague : (kind === "help" ? t.canHelp : t.greet) + "\n\n" + t.menu;
  const turn = normalize({ reply, confidence: 0.95, escalate: false, reason: "", model: "small-talk" }, reply);
  turn.language = "en";
  return turn;
}

// Did Astrid's last message already ask which of the products they need?
function askedWhatTheyNeed(history: Array<{ role?: string; content?: string }>): boolean {
  const last = history.filter((h) => h.role === "assistant").slice(-1)[0];
  return Boolean(last && /something else|iets anders/i.test(last.content || ""));
}

// The answer when the model is not available (or went beyond the facts): product-specific, uses the
// live calendar when there is one, asks a clarifying question when the topic is unclear, and only
// hands over when the person asks for it, is unhappy, or still can't be helped after being asked.
export function fallbackAnswer(message: string, lang: Lang = Live.language(message) as Lang,
  opts: { live?: { text: string; live?: boolean; product?: string; date?: string; actions?: Action[] } | null; history?: Array<{ role?: string; content?: string }> } = {}): Turn {
  const tx = T.en;
  const guarded = guardReply("", message, "", "en");
  if (guarded.escalate && guarded.reply) return { ...normalize({ reply: guarded.reply, confidence: 0.9, escalate: true, reason: guarded.reason, model: "fallback" }, ""), language: lang };
  const sig = Live.signals(message);
  const handover = sig.wants_person || sig.admin || sig.frustrated || sig.negotiating;
  const talk = !handover && smallTalk(message);
  if (talk) { const turn = smallTalkTurn(talk.kind, lang); turn.model = "fallback"; return turn; }

  const p = Live.productOf(message);
  const live = opts.live || null;
  let product = "";
  let reply = "";
  let escalate = handover;
  if (live && live.text && (p === "desk" || p === "boardroom" || live.product === "desk" || live.product === "boardroom")) {
    product = live.product === "boardroom" ? "boardroom" : "hot_desk";
    const page = (live.actions && live.actions[0] && live.actions[0].url) || productPage(live.product || p);
    reply = live.live === false
      ? tx.calendarDown + "\n\n" + page
      : tx.seeFree + "\n\n" + live.text.replace(/^Live availability[^\n]*\n?/i, "").trim() + "\n\n" + tx.bookSelf + "\n" + page;
  } else if (p === "office") {
    product = "private_office";
    reply = "Our furnished private offices:\n\n- 2-seater: " + Live.withVat(8100) + " a month\n- 4-seater: " + Live.withVat(15070) + " a month\n- 6-seater: " + Live.withVat(22630) + " a month\n- 8-seater: " + Live.withVat(30240) + " a month\n\nHow many of you are there, and when would you like to move in? You can book a tour yourself here:\n" + LINKS.office;
  } else if (p === "desk") {
    product = "hot_desk";
    reply = "A hot desk day pass (Village Nomad) is:\n\nR287.50 incl VAT\n\nHalf days and hourly desks are on the same page. " + tx.whichDay + "\n\n" + tx.bookSelf + "\n" + LINKS.hotDesk;
  } else if (p === "boardroom") {
    product = "boardroom";
    reply = "We have the Village Boardroom (up to 12 people) and the Village Chamber (up to 10 people), booked by the hour.\n\nWhich day and time, and for how many people? I'll check right away if it's free.\n\n" + tx.bookSelf + "\n" + LINKS.bookBoardroom;
  } else if (p === "virtual") {
    product = "virtual_office";
    reply = virtualPlans(lang);
  } else if (p === "visit") {
    reply = "We're at Nooitgedacht Village in Stellenbosch. Come and see us:\n\n" + LINKS.visit;
  } else if (handover || askedWhatTheyNeed(opts.history || [])) {
    escalate = true;
    reply = tx.passOn;
  } else {
    reply = tx.clarify + "\n\n" + tx.menu;
  }
  if (handover && reply !== tx.passOn) reply += "\n\n" + tx.passOn;
  const turn = normalize({ reply, confidence: escalate ? 0.5 : 0.8, escalate, reason: escalate ? "Needs a person on the team" : "", model: "fallback",
    lead: { ...emptyLead(), product } }, reply);
  turn.language = "en";
  return turn;
}

// ---------- topic answers ----------
// Questions with one right answer get it straight away, in the person's language, with the
// right booking page: no model, so no wrong price, no stray /pricing link and no English
// slipping into an Afrikaans reply. Prices match the site and the Spacebring plans
// (Village Wanderer R1,000, Village Address R595, Village Virtual R1,095, Village Virtual Pro R1,695).
const HOLIDAY_SERVICE = { from: "2026-12-19", to: "2027-01-03" };
const HOLIDAY_RE = /\b(?:festive|holidays?|vakansie|feestyd|new year|nuwejaar|between christmas|over christmas|oor kersfees|tussen kersfees|december break|year[- ]end|jaareinde|front desk|reception|ontvangs|printing|print|drukwerk)\b/;
const LIGHTS = "The main light switch is in front of you as you come up the stairs, just on the left by the window. Please switch it on when you arrive, and if you are the last to leave, switch it off.";
export function holidayText(): string {
  return "Over the holidays, from 19 December to 3 January, the Hub runs on self-service:\n\n" +
    "- Hot desks stay open and you can book them online every day, weekends included. We are closed on the public holidays: 25 and 26 December and 1 January.\n" +
    "- Access is arranged digitally. Once your booking is paid, your access details come to you by WhatsApp and email.\n" +
    "- There is no front desk, printing or other on-site service, and the boardrooms are closed.\n" +
    "- " + LIGHTS + "\n" +
    "- Need anything? WhatsApp me on 063 260 3513 and I'll pass anything urgent to the team.\n\n" +
    "Full service is back on Monday, 4 January 2027. Have a blessed festive season!\n\n" + LINKS.hotDesk;
}
const OFFER_END = "2027-12-31"; // new-member offer on the site: 30% off 5/10-day plans, 50% off monthly desks
const AMENITY_RE = /\b(?:parking|park|parkering|wi-?fi|wifi|internet|fibre|fiber|vesel|connection|aircon|air-?con|lugversorging|coffee|koffie|kitchen|kombuis)\b/i;
const WEEK_RE = /\b(?:a week|per week|for (?:a|one|1) week|weekly|week pass|weekpas|vir 'n week|vir n week|vir een week|per week|weekliks|weeklikse|5 days|five days|5 dae|vyf dae)\b|\bweek\b/i;
const NOT_A_WEEK = /\b(?:next|this|coming|following|volgende|hierdie|aanstaande)\s+week\b/i;
const PEOPLE_RE = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|een|twee|drie|vier|vyf|ses|sewe|agt|nege|tien|elf|twaalf)\s*(?:people|persons|person|pax|guests|attendees|of us|mense|persone|gaste|van ons)\b|\b(?:for|vir)\s+(\d{1,2}|two|three|four|twee|drie|vier)\b(?![\d:\-–.\/]|\s*(?:-|to|tot|till)|\s*(?:hours?|ure|uur|days?|dae|weeks?|am|pm|h\b|:))/i;
const NUMBER_WORDS: Record<string, number> = { one: 1, een: 1, two: 2, twee: 2, three: 3, drie: 3, four: 4, vier: 4, five: 5, vyf: 5, six: 6, ses: 6,
  seven: 7, sewe: 7, eight: 8, agt: 8, nine: 9, nege: 9, ten: 10, tien: 10, eleven: 11, elf: 11, twelve: 12, twaalf: 12 };

export function peopleIn(message: string): number | null {
  const m = String(message || "").toLowerCase().match(PEOPLE_RE);
  if (!m) return null;
  const raw = m[1] || m[2];
  const n = /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw];
  return n && n > 0 && n <= 80 ? n : null;
}
function wv(n: number, lang: Lang) { return Live.withVat(n, lang); }
function offerOn(today: string) { return Boolean(today) && today <= OFFER_END; }

export function virtualPlans(lang: Lang): string {
  return "Our virtual office plans (3-month minimum, then month to month):\n\n" +
    "- Village Address: " + wv(595, lang) + " a month. A Stellenbosch business address with mail handling and one desk day a month\n" +
    "- Village Virtual: " + wv(1095, lang) + " a month. Adds a local number forwarded to your phone, two desk days and a boardroom hour\n" +
    "- Village Virtual Pro: " + wv(1695, lang) + " a month. Adds your registered CIPC and SARS address, three desk days and two boardroom hours\n\n" +
    "Sign up yourself here:\n" + LINKS.virtual;
}

function overview(lang: Lang, today: string): string {
  const offer = offerOn(today);
  return "Here's what we've got at the Hub, in Nooitgedacht Village:\n\n" +
    "- Hot desks and day passes: R287.50 incl VAT a day, R60 excl VAT an hour, or a half day (4 hours, morning 08:00-12:00 or afternoon 13:00-17:00) at R150 excl VAT\n" +
    (offer
      ? "- Monthly desks, 50% off for 12 months: any desk " + wv(1500, lang) + " a month, or your own dedicated desk " + wv(1750, lang) + " a month. Only 15 desks on the offer, no minimum commitment\n"
      : "- Dedicated desks: your own desk, " + wv(3500, lang) + " a month\n") +
    "- Private offices: furnished, from " + wv(8100, lang) + " a month\n" +
    "- Boardrooms: from " + wv(350, lang) + " an hour\n" +
    "- Virtual office: a Stellenbosch business address from " + wv(595, lang) + " a month\n\n" +
    "Which one sounds like you, and for how many people?";
}

function amenities(message: string, lang: Lang): { reply: string; page: string } {
  const p = Live.productOf(message);
  const page = p === "boardroom" ? LINKS.bookBoardroom : p === "office" ? LINKS.office : p === "virtual" ? LINKS.virtual : LINKS.hotDesk;
  const both = /park/i.test(message) && /wi-?fi|wifi|internet|fib|vesel/i.test(message);
  return { page, reply: (both ? "Yes and yes!" : "Good news on that front!") + "\n\n" +
    "- Parking: free, secure parking on site in the Nooitgedacht Village estate, for you and your guests\n" +
    "- Wi-Fi: fast fibre Wi-Fi at every seat (your login comes with your booking)\n" +
    "- Coffee and tea are on us too\n\n" +
    (p === "boardroom" ? "Book your room yourself here:" : p === "office" ? "Book a tour yourself here:" : p === "virtual" ? "Sign up yourself here:" : "Ready to settle in? Book your desk yourself here:") + "\n" + page };
}

function deskPlans(lang: Lang, today: string): string {
  const offer = offerOn(today);
  const row = (name: string, list: number, off: number, what: string) => {
    const price = offer ? Math.round(list * (100 - off)) / 100 : list;
    return "- " + name + ": " + wv(price, lang) + " a month" + (offer ? " (" + off + "% off " + Live.money(list) + ")" : "") + ". " + what;
  };
  return "The desk plans:\n\n" +
    row("Village Wanderer", 1000, 30, "5 desk days a month") + "\n" +
    row("Village Visitor", 1600, 30, "10 desk days a month") + "\n" +
    row("Village Local", 3000, 50, "Any hot desk, every weekday") + "\n" +
    row("Village Resident", 3500, 50, "Your own dedicated desk") + "\n\n" +
    (offer ? "New members who join by 31 December 2027 get 30% off the day-pass plans and 50% off the monthly desks, with the price held for 12 months. Only 15 desks are on the offer, and there is no minimum commitment.\n\n" : "") +
    "Sign up yourself here:\n" + LINKS.hotDesk;
}

function weekDesk(lang: Lang, today: string): string {
  const link = LINKS.hotDesk + "?plan=wanderer#book";
  const offer = offerOn(today);
  return "For a week at a hot desk, there are two easy ways to do it:\n\n" +
    "- Five day passes, booked day by day (Village Nomad): 5 x R287.50 = R1,437.50 incl VAT\n" +
    "- Village Wanderer, 5 desk days a month: " + wv(1000, lang) + " a month\n\n" +
    (offer ? "New members who sign up by 31 December 2027 get 30% off the Wanderer:\n" + wv(700, lang) + " a month\n\n" : "") +
    "The Wanderer is the smarter pick if you'll be back next month too. Book yourself here:\n" + link;
}

// Meeting space for a group: the smallest room that fits, then the next size up with live times.
function roomForGroup(n: number, lang: Lang, live: { text: string; product?: string; actions?: Action[] } | null): string {
  const liveText = live && live.product === "boardroom" ? live.text.trim() : "";
  const link = (live && live.product === "boardroom" && live.actions && live.actions[0] && live.actions[0].url) || LINKS.bookBoardroom;
  const parts: string[] = [];
  if (n <= 4) {
    parts.push(`For ${n} people, our cosiest option is a small meeting office:\n\n- 4-seater meeting office: ${wv(120, lang)} per hour (1-hour minimum)\n\nBook it yourself in the Village Hub app:\n${LINKS.members}`);
    parts.push(`Fancy the full boardroom feel? The Village Chamber seats up to 10:\n${wv(350, lang)} per hour`);
  } else if (n <= 10) {
    parts.push(`For ${n} people, the Village Chamber (up to 10) is the perfect fit:\n${wv(350, lang)} per hour (1-hour minimum)\n\nNeed more room? The Village Boardroom seats up to 12:\n${wv(390, lang)} per hour`);
  } else {
    parts.push(`For ${n} people, the Village Boardroom (up to 12) is the one for you:\n${wv(390, lang)} per hour (1-hour minimum)`);
  }
  if (liveText) parts.push("Here's what the booking calendar shows right now:\n\n" + liveText);
  else parts.push("Which day and time do you have in mind? Tell me and I'll check what's free right away.");
  parts.push("Book the boardrooms yourself here:\n" + link);
  return parts.join("\n\n");
}

function dayOverview(date: string, _lang: Lang, desk: { text: string } | null, rooms: { text: string } | null): string {
  const hol = Live.holidayText(date);
  const parts = [`Here's ${Live.dayTextIn(date)} at a glance:`];
  if (hol) parts.push(`It's a public holiday (${hol}), so the Hub is closed that day.`);
  parts.push("Hot desks\n" + (desk ? desk.text.trim() : "See what's free and book yourself here:\n" + LINKS.hotDesk));
  parts.push("Boardrooms\n" + (rooms ? rooms.text.trim() : "See what's free and book yourself here:\n" + LINKS.bookBoardroom));
  parts.push("Opening hours:\nThe front desk is open Monday to Friday, 08:00-17:00, and closed on weekends and public holidays. Hot desks can also be booked on Saturdays and Sundays, self-service (no front desk, the door opens with the Village app). The boardrooms are closed from 19 December to 3 January; desks stay open (except on public holidays).");
  return parts.join("\n\n");
}

export type TopicResult = { turn: Turn; live: any } | null;
// The topic for a message, or null for the model to answer. Never for small talk or a handover.
export async function topicAnswer(message: string, lang: Lang, o: { now: Date; io: any; live: any }): Promise<TopicResult> {
  lang = "en";
  if (Live.isComplaint(message)) {
    const hand = "I'm sorry this has been a poor experience. I'll pass this to the team so they can look at the refund and what went wrong.";
    const turn = normalize({ reply: hand, confidence: 0.9, escalate: true, reason: "Complaint or refund", model: "topic", lead: { ...emptyLead(), product: productEnum(message) } }, hand);
    turn.language = "en";
    return { turn, live: null };
  }
  const t = String(message || "").toLowerCase().replace(/[’]/g, "'");
  const words = t.split(/\s+/).filter(Boolean).length;
  const today = Live.sastToday(o.now);
  const mk = (reply: string, product: string, actions: Action[] = [], live: any = null): TopicResult => {
    const turn = normalize({ reply, confidence: 0.95, escalate: false, reason: "", model: "topic", lead: { ...emptyLead(), product } }, reply);
    turn.language = "en";
    turn.actions = actions;
    return { turn, live };
  };
  // Plain policy questions sound like admin to the signal check, but the website answers them.
  const sig0 = Live.signals(message);
  if (!sig0.frustrated && !sig0.wants_person) {
    // Answered from the site, so not a handover even though it sounds like admin.
    const mkf = (reply: string, product: string, actions: Action[] = []): TopicResult => { const r = mk(reply, product, actions); r.turn.faq = true; return r; };
    if (/\b(?:minimum|min\.?|contract|lock-?in|notice period|kontrak|opsegtermyn)\b/.test(t) && /\b(?:virtual|virtuele|address|adres)\b/.test(t) && words <= 30) {
      return mkf("Yes, the virtual office plans have a 3-month minimum, then they run month to month. If you want the full terms of a plan before you sign up, tell me which one and I will ask the team.\n\n" + LINKS.virtual, "virtual_office", [{ label: "Virtual office plans", url: LINKS.virtual }]);
    }
    if (/\b(?:cancel\w*|cancellation|notice period|kanselle\w*|opsegtermyn)\b/.test(t) && /\b(?:policy|terms|notice|how|what|beleid|hoe|wat)\b/.test(t) && !/\b(?:my|mine|our|my booking|ons)\b/.test(t) && words <= 24) {
      return mkf("It depends on the product:\n\n- Hourly and day desk bookings need no notice.\n- Monthly desk plans run month to month and can be cancelled with notice.\n- Private offices and the virtual office have a 3-month minimum, then run month to month.\n\nIf you want to cancel or move a booking you already have, tell me your name, the email it is under and the date, and I'll pass it to the team.", "", []);
    }
    if (/\b(?:desk|lessenaar)\b/.test(t) && /\b(?:\d+|a few|three|six|twelve|drie|ses)\s+(?:months?|maande)\b/.test(t) && !/\b(?:book|bespreek)\b.*\b(?:today|tomorrow|vandag|môre)\b/.test(t) && words <= 30) {
      return mkf(deskPlans(lang, today), "hot_desk", [{ label: "Desk plans", url: LINKS.hotDesk }]);
    }
  }
  const sig = Live.signals(message);
  if (sig.frustrated || sig.negotiating || sig.wants_person || sig.admin) return null;
  const p = Live.productOf(message);
  const date = Live.parseDate(message, o.now);
  // Facts the model kept missing in the 22 Dec 2026 stress test, answered from the website's own wording.
  if (/\b(?:become a member|join (?:the hub|you|as a member)|membership options|how do i join|sign ?up as a member|lid word|aansluit)\b/.test(t) && !p) {
    return mk(overview(lang, today), "", [
      { label: "Hot desk", url: LINKS.hotDesk }, { label: "Private office", url: LINKS.office }, { label: "Virtual office", url: LINKS.virtual }]);
  }
  // Round 2 (22 Dec 2026): facts from the website FAQ and Marius's printing notes.
  if (/\b(?:bring|brings|bringing|saam ?bring)\b/.test(t) && /\b(?:friend|colleague|guest|partner|someone|vriend|kollega|gas)\b/.test(t) && !/\b(?:meeting|boardroom|raadsaal|client meeting)\b/.test(t) && words <= 30) {
    return mk("Your friend is welcome. Everyone working at a hot desk needs their own booking, so they pay for their own seat:\n\n- Day pass: R250 excl VAT (R287.50 incl VAT)\n- Half day (4 hours): " + Live.withVat(150) + "\n- By the hour: " + Live.withVat(60) + "\n\nTell me the date and I can book both of you, or book here:\n" + LINKS.hotDesk, "hot_desk", [{ label: "Book a desk", url: LINKS.hotDesk }]);
  }
  if (/\b(?:print|printer|printing|druk|drukker)\b/.test(t) && !/\b(?:finger ?print|blueprint)\b/.test(t) && words <= 30) {
    const holiday = today >= HOLIDAY_SERVICE.from && today <= HOLIDAY_SERVICE.to;
    return mk((holiday ? "Printing isn't available over the holidays, while the Hub runs on self-service. It is back from Monday, 4 January.\n\n" : "Yes, there is a printer at the Hub.\n\n")
      + "Printing costs, per page incl VAT:\n- A4 black and white: R2\n- A4 colour: R6\n- A3 black and white: R6\n- A3 colour: R12\n\nPrivate office tenants and monthly members get 50% off printing throughout 2027.", "", []);
  }
  if (/\b(?:load-?shedding|loadshed\w*|power cuts?|power outages?|backup power|generator|inverter|kragonderbreking\w*|beurtkrag)\b/.test(t) && words <= 30) {
    return mk("Yes, for the essentials. Backup power keeps the internet and minimal services running during load-shedding, so you can stay online and keep working. Not every appliance runs on backup power.", "", []);
  }
  if (/\b(?:pets?|dogs?|cats?|honde?|katte?|troeteldiere?)\b/.test(t) && !/\b(?:stay|suite|accommodation|overnight|slaap|verblyf)\b/.test(t) && words <= 24) {
    return mk("No, pets are not allowed at The Village Hub.", "", []);
  }
  if (/\b(?:mail|post|parcels?|pakkies?|scan(?:ning)?)\b/.test(t) && /\b(?:handl\w*|forward\w*|receiv\w*|collect\w*|scan\w*|stuur|ontvang|do you|can you|julle)\b/.test(t) && words <= 30) {
    return mk("Yes, mail is part of the virtual office:\n\n"
      + "- Village Address (R595 excl VAT a month): mail and parcels received at our staffed reception, with a same-day WhatsApp notification and a photo.\n"
      + "- Village Virtual (R1,095 excl VAT a month): adds monthly mail forwarding anywhere in South Africa, postage at cost.\n"
      + "- Village Virtual Pro (R1,695 excl VAT a month): adds the registered CIPC and SARS address.\n\n"
      + "Scanning isn't listed on the plans, so ask me to check with the team if you need it.\n\n" + LINKS.virtual, "virtual_office", [{ label: "Virtual office plans", url: LINKS.virtual }]);
  }
  if (/\b(?:gate|boom|security|hek|sekuriteit|get in(?:to)? the estate|estate entrance)\b/.test(t) && !SECRET_RE.test(t) && words <= 30) {
    return mk("Nooitgedacht Village is a secure estate with a visitor gate, just off the R304. When you book, the booking form asks whether you need gate access codes and how many. The codes are made automatically once the booking is paid and sent to you.\n\nWe are on the 1st Floor, The Foundry, Sauvignon Street, with free parking on site.", "other", [{ label: "How to find us", url: LINKS.visit }]);
  }
  if (/\b(?:kitchen|kombuis|fridge|microwave|yskas|mikrogolf)\b/.test(t) && words <= 24) {
    return mk("Yes. There is a kitchen you can use when you work from the Hub, filter coffee and tea are on us all day, and parking is free on site. The Village Table restaurant is downstairs too.", "hot_desk", [{ label: "Book a desk", url: LINKS.hotDesk }]);
  }
  if (/\b(?:cash|eft|card|pay(?:ment)?|betaal|kontant|kaart)\b/.test(t) && /\b(?:how|can i|do you|accept|take|when|hoe|kan ek|neem julle|on arrival|at the door|by aankoms)\b/.test(t) && !/\b(?:refund|charged|invoice wrong|twice)\b/.test(t) && words <= 24) {
    return mk("Bookings are paid online. When you book, we email you an invoice with a payment link, and you can pay by card in about a minute. Paying it confirms the booking. If you need to pay another way, tell me and I'll ask the team.", "", [{ label: "Book a desk", url: LINKS.hotDesk }]);
  }
  if (/\b(?:phone ?booth|call ?booth|call room|quiet room|focus room|stil kamer|private room for (?:a )?calls?)\b/.test(t) && !date) {
    const closedNow = !Live.roomOpen(today) || (today >= HOLIDAY_SERVICE.from && today <= HOLIDAY_SERVICE.to);
    const roomLine = closedNow
      ? "Over the holidays the rooms are closed, Office 14 included, until " + Live.dayTextIn(Live.nextOpen(today, Live.roomOpen)) + ". The hot desk floor stays open and has a quiet zone that suits a call."
      : "For a private call, Office 14 is a 4-seater meeting room at R120 excl VAT (R138 incl VAT) an hour. The hot desk floor also has a quiet zone that suits a call.";
    return mk("We don't have phone booths. " + roomLine + "\n\n- Hot desk by the hour: " + Live.withVat(60) + "\n- Day pass: R287.50 incl VAT\n\n" + LINKS.hotDesk, "hot_desk", [{ label: "Book a desk", url: LINKS.hotDesk }]);
  }
  // "Parking and good wifi?": the amenities, then the booking page. Never a code, never a contact ask.
  if (AMENITY_RE.test(t) && !SECRET_RE.test(t) && !date && words <= 16 && !/\b(?:price|cost|how much|hoeveel|kos)\b/.test(t)) {
    const a = amenities(message, lang);
    return mk(a.reply, productEnum(message), [{ label: "Book now", url: a.page }]);
  }
  if (OFFER_RE.test(t) && words <= 16) {
    return mk(overview(lang, today), "", [
      { label: "Hot desk", url: LINKS.hotDesk }, { label: "Boardroom", url: LINKS.bookBoardroom },
      { label: "Private office", url: LINKS.office }, { label: "Virtual office", url: LINKS.virtual }]);
  }
  if (/\b(?:light switch|lights?|main switch|ligskakelaar|ligte|lig)\b/.test(t) && /\b(?:where|switch|turn|waar|aansit|afsit|skakel|on|off)\b/.test(t)) {
    return mk(LIGHTS, "");
  }
  // Holiday self-service period (Marius, 17 Dec 2026): desks open, no front desk, back on 4 January.
  // A concrete booking ask ("a meeting room at 11am tomorrow ... over the holidays") goes to booking, not the holiday notice.
  const bookingAsk = /\b(?:book|need|want|looking for|soek|nodig|bespreek)\b/.test(t) && /\b(?:desk|room|space|office|boardroom|meeting|lessenaar|kamer|plek|vergader)\b/.test(t) && (Boolean(date) || /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|h)\b|\b(?:today|tomorrow|vandag|môre|more)\b/.test(t));
  if (today <= HOLIDAY_SERVICE.to && HOLIDAY_RE.test(t) && !bookingAsk && !/\b(?:christmas day|kersdag|25 dec(?:ember)?|op kersfees)\b/.test(t)) {
    return mk(holidayText(), p === "desk" ? "hot_desk" : "", [{ label: "Book a desk", url: LINKS.hotDesk }]);
  }
  if (/\b(?:christmas|kersdag|kersfees)\b/.test(t)) {
    let line = "We are closed on 25 December (Christmas Day).";
    if (/\b(?:dagpas|day pass|pass|kos|how much|hoeveel|price|cost)\b/.test(t)) line += " A day pass on an open day is " + Live.withVat(250) + ".";
    line += " If another date would suit you, tell me which date.";
    return mk(line, p === "desk" ? "hot_desk" : "");
  }
  const priced = productPrice(message);
  if (priced) return mk(priced + "\n\n" + (p === "boardroom" ? LINKS.bookBoardroom : p === "office" ? LINKS.office : p === "virtual" ? LINKS.virtual : LINKS.hotDesk), p === "boardroom" ? "boardroom" : p === "office" ? "private_office" : p === "virtual" ? "virtual_office" : "hot_desk");
  if (/\b(?:monthly desks?|desk plans|desk memberships?|dedicated desks?)\b/.test(t) && !/\b(?:book|bespreek|reserve)\b/.test(t) && !priced) {
    return mk(deskPlans(lang, today), "hot_desk", [{ label: "Desk plans", url: LINKS.hotDesk }]);
  }
  if (p === "desk" && WEEK_RE.test(t) && !NOT_A_WEEK.test(t) && (!date || /\b(?:for (?:a|one|1) week|a week (?:starting|from)|week (?:starting|from)|vir '?n week|vir een week)\b/.test(t))) {
    return mk(weekDesk(lang, today), "hot_desk", [{ label: "Book a desk", url: LINKS.hotDesk + "?plan=wanderer#book" }]);
  }
  if (p === "virtual" && words <= 25 && !/\b(cipc|sars|registered address|geregistreerde adres)\b/.test(t)) {
    return mk(virtualPlans(lang), "virtual_office", [{ label: "Virtual office plans", url: LINKS.virtual }]);
  }
  if (/\bvillage address\b/.test(t) && /\b(?:private office|privaat kantoor)\b/.test(t)) {
    return mk("Village Address is a virtual office, not a private office. Private offices start from R8,100 excl VAT a month. Village Address is R595 excl VAT a month.\n\n" + LINKS.virtual, "virtual_office", [{ label: "Virtual office plans", url: LINKS.virtual }]);
  }
  if (p === "desk" && /\b(?:hours?|ure|uur|hourly|uurtarief|per uur)\b/.test(t) && /\b(?:how much|what(?:'s| is) the (?:price|cost|rate)|price|cost|kos|tarief|wat kos|hoeveel|come to|comes to|charge)\b/.test(t)) {
    return mk(Intent.hourlyText(Intent.hoursOf(message)) + "\n\n" + LINKS.hotDesk, "hot_desk", [{ label: "Book a desk", url: LINKS.hotDesk }]);
  }
  if (p === "boardroom" && /\b(?:how much|what(?:'s| is) the (?:price|cost|rate)|price|cost|kos|tarief|wat kos|hoeveel)\b/.test(t) && !/\b(?:book|bespreek|boek)\b/.test(t) && !peopleIn(message)) {
    return mk("The Village Boardroom is R390 excl VAT (R448.50 incl VAT) an hour. The Village Chamber is R350 excl VAT (R402.50 incl VAT) an hour. Office 14 is R120 excl VAT (R138 incl VAT) an hour.\n\n" + LINKS.bookBoardroom, "boardroom", [{ label: "Book a boardroom", url: LINKS.bookBoardroom }]);
  }
  const n = peopleIn(message);
  const officeN = n || Number((t.match(/\b(?:team of|for|of)\s+(\d{1,2})\b/) || [])[1] || 0);
  if (/\b(?:meeting office|vergaderkantoor)\b/.test(t) || (/\b2[\s-]*seat/.test(t) && /\bmeeting\b/.test(t))) {
    return mk("The small meeting office is Office 14, at R120 excl VAT (R138 incl VAT) an hour, for up to 4 people, with no screen or AV. Book it yourself in the Village Hub app, or I'll hand availability to Christel.\n\n" + LINKS.members, "meeting_room", [{ label: "Book a meeting office", url: LINKS.members }]);
  }
  if (p === "office" && /\b(?:5[\s-]*seat|five[\s-]*seat|office\s*(?:2|two))\b/.test(t)) {
    return mk("We don't have Office 2, and we don't have a 5-seater. A team of five takes the 6-seater private office, at R22,630 excl VAT (R26,024.50 incl VAT) a month. I'll hand this to Christel.\n\n" + LINKS.office, "private_office", [{ label: "Private offices", url: LINKS.office }]);
  }
  if (p === "office" && !/\b(?:virtual|village address|tour|viewing|quote)\b/.test(t) && (officeN || /\b(?:bigger|larger|more space|groter)\b/.test(t))) {
    const bigger = /\b(?:bigger|larger|more space|groter)\b/.test(t);
    const officeLine = bigger || (officeN > 4 && officeN <= 6)
      ? "For a bigger team, the 6-seater private office is R22,630 excl VAT (R26,024.50 incl VAT) a month."
      : officeN > 6
        ? "The 8-seater private office is R30,240 excl VAT (R34,776 incl VAT) a month."
        : officeN >= 3
          ? "For " + officeN + " people, the 4-seater private office is the one.\n\n4-seater: R15,070 excl VAT (R17,330.50 incl VAT) a month."
          : "Private offices start from R8,100 excl VAT (R9,315 incl VAT) a month.";
    return mk(officeLine + " I'll hand this to Christel if you want her to confirm availability.\n\n" + LINKS.office, "private_office", [{ label: "Private offices", url: LINKS.office }]);
  }
  if (n && n > 12 && (p === "boardroom" || /\b(?:workshop|event|group|funksie|mense|people)\b/.test(t))) {
    const hand = `A group of ${n} needs the team to quote it. I will hand this straight to them.`;
    const turn = normalize({ reply: hand, confidence: 0.9, escalate: true, reason: "Large group quote", model: "topic", lead: { ...emptyLead(), product: "event" } }, hand);
    turn.language = "en";
    return { turn, live: null };
  }
  if (p === "boardroom" && n && n <= 12) {
    const live = o.live && o.live.product === "boardroom" ? o.live : null;
    return mk(roomForGroup(n, lang, live), n <= 4 ? "meeting_room" : "boardroom", (live && live.actions) || [{ label: "Book a boardroom", url: LINKS.bookBoardroom }], live);
  }
  // Student plans are on the site and in Spacebring (Marius, 22 Dec 2026: "she should definitely mention the student packages").
  if (/\bstud(?:ent|ente|ents)\b/.test(t) && !/\b(?:book|bespreek)\b/.test(t)) {
    return mk("Yes, we have student plans. Student prices include VAT:\n\n"
      + "- Student 5-Day: R350 a month, 5 study days a month\n"
      + "- Night Owl: R495 a month, weekdays 17:00-08:00 and weekends all day\n"
      + "- Student All-Access: R895 a month, 24/7\n\n"
      + "You need a valid student card and proof of registration. Apply here:\nhttps://www.villagehub.co.za/apply-student", "student", [{ label: "Student plans", url: "https://www.villagehub.co.za/apply-student" }]);
  }

  if (/\b(?:company registration|register(?:ing)? (?:a |my |our )?company|compan(?:y|ies) regist|registration at (?:your|our|the) address|cipc|sars|registered address|geregistreerde adres|registered office)\b/.test(t)) {
    const reg = "Yes. A registered CIPC and SARS address is included with Village Virtual Pro. On Village Address and Village Virtual it is an add-on at R250 a month excl VAT (R287.50 incl VAT), with a 12-month minimum. We need a signed mandate before we accept legal documents for you.\n\n" + LINKS.virtual;
    return mk(reg, "virtual_office", [{ label: "Virtual office plans", url: LINKS.virtual }]);
  }
  if (/\b(where are you|where is the hub|your address|street address|how do i find|directions|located|waar is julle|wat is julle adres|hoe vind ek)\b/.test(t) && words <= 24 && !/\b(cipc|sars|registered)\b/.test(t)) {
    const where = "We are on the 1st Floor, The Foundry, Sauvignon Street, Nooitgedacht Village, Stellenbosch 7600. Just off the R304, about ten minutes from town, with free secure parking.";
    return mk(where, "other", [{ label: "How to find us", url: LINKS.visit }]);
  }
  if (/\b(opening hours|opening times|what time|how late|until when|tot hoe laat|openingstye|openingstyd|julle ure|wanneer is julle oop|hoe laat)\b/.test(t) && !date && !/\b(christmas|public holiday|kersdag|vakansiedag)\b/.test(t)) {
    return mk("The front desk is open Monday to Friday, 08:00-17:00, and closed on weekends and public holidays. Hot desks can also be booked on Saturdays and Sundays, self-service. Boardrooms can be booked from 07:00 to 20:00 on weekdays.", "");
  }
  const holidayAsk = /\b(christmas|public holiday|kersdag|vakansiedag)\b/.test(t) && !(date && /\b(open|oop)\b/.test(t));
  const holidayHours = holidayAsk || (/\b(hours|opening hours|openingstye|openingstyd|how late|tot hoe laat)\b/.test(t) && /\b(christmas|public holiday|kersdag|vakansiedag)\b/.test(t));
  if (holidayHours || (date && Live.publicHoliday(date) && /\b(hours|opening hours|openingstye|openingstyd)\b/.test(t) && !/\b(open|oop)\b/.test(t))) {
    const closedOn = date && Live.publicHoliday(date) ? date : "2026-12-25";
    const next = Live.nextOpenDay(closedOn);
    const line = (date && Live.publicHoliday(date) ? Live.whyClosed(date, "desks") + " The front desk is closed that day." : "On Christmas Day and other public holidays the front desk is closed. Ordinary hours are Monday to Friday, 08:00-17:00.")
      + " The next open day is " + Live.dayTextIn(next) + ".";
    return mk(line, "");
  }
  if (/\b(workshop|event|funksie)\b/.test(t)) {
    const group = peopleIn(message) || Number((t.match(/\b(?:of|for|vir)\s+(\d{1,2})\b/) || [])[1]);
    if (group > 12) {
      const hand = `A workshop for ${group} people needs the team to quote it. I will hand this straight to them.`;
      const turn = normalize({ reply: hand, confidence: 0.9, escalate: true, reason: "Large group quote", model: "topic", lead: { ...emptyLead(), product: "event" } }, hand);
      turn.language = "en";
      return { turn, live: null };
    }
  }
  if (/\b(weather|weer|forecast|weervoorspelling|joke|poem)\b/.test(t) && words <= 24) {
    return mk("I help with the Hub: desks, rooms, offices and Village Stay. For the weather, a weather service is the right place.", "");
  }
  if (date && date >= today && Live.publicHoliday(date) && words <= 30 && !o.io) {
    const what = p === "boardroom" ? "rooms" : "desks";
    return mk(Live.whyClosed(date, what) + " The next open day is " + Live.dayTextIn(Live.nextOpenDay(date)) + ".", p === "boardroom" ? "boardroom" : p === "desk" ? "hot_desk" : "");
  }
  if (date && date < today) {
    return mk(date + " has already passed, so it is not bookable. Pick a date from today onwards.", "", []);
  }
  if (/\b(village stay|verblyf|suite|akkommodasie|accommodation)\b/.test(t) && words <= 24) {
    const stay = "Yes, Village Stay is here: suites by the night, and pets are not allowed.\n\n- Week Stay: from R9,450 (R1,350 a night)\n- Corporate Weekday: from R1,450 a night, Sunday to Thursday, 2-night minimum\n- Room Month: from R31,000 (about R1,107 a night)\n- Work Week: R10,370, with a desk for 5 days\n- Work & Stay Month: from R33,000\n\nRates and booking:\nhttps://www.villagehub.co.za/accommodation";
    return mk(stay, "village_stay", [{ label: "Village Stay", url: "https://www.villagehub.co.za/accommodation" }]);
  }
  if (/\b(dog|dogs|pet|pets|hond|honde|troeteldier|diere)\b/.test(t) && words <= 24) {
    return mk("Pets, including dogs, are not allowed at the Hub or at Village Stay.", "village_stay");
  }
  if (date && (p === "boardroom" || /\b(?:boardroom|raadsaal|vergader)\b/.test(t)) && !Live.publicHoliday(date)) {
    const dow = new Date(date + "T12:00:00Z").getUTCDay();
    if (dow === 0 || dow === 6) {
      return mk(Live.dayTextIn(date) + " is a weekend, and boardrooms are closed on Saturdays and Sundays. The next open day is " + Live.dayTextIn(Live.nextOpen(date, Live.roomOpen)) + ".", "boardroom");
    }
  }
  if (date && !p && Live.publicHoliday(date)) {
    const next = Live.nextOpenDay(date);
    return mk(Live.whyClosed(date, "desks") + " The next open day is " + Live.dayTextIn(next) + ".", "");
  }
  // "What are your hours today?" wants the hours for that day, not the whole calendar.
  if (date && !p && /\b(?:hours|close|closing|opening hours|what time|hoe laat)\b/.test(t) && !/\b(?:book|bespreek|free|available|beskikbaar|seats?|desks?)\b/.test(t) && words <= 14) {
    const holiday = date >= HOLIDAY_SERVICE.from && date <= HOLIDAY_SERVICE.to;
    const wkend = [0, 6].includes(new Date(date + "T12:00:00Z").getUTCDay());
    const line = Live.publicHoliday(date) ? Live.whyClosed(date, "desks") + " The next open day is " + Live.dayTextIn(Live.nextOpenDay(date)) + "."
      : holiday || wkend ? Live.dayTextIn(date) + ": hot desks are open and self-service. There is no front desk, and the door opens with the Village app once your booking is paid." + (holiday ? " Full service is back on Monday, 4 January." : "")
      : Live.dayTextIn(date) + ": the front desk is open 08:00-17:00, and boardrooms can be booked from 07:00 to 20:00.";
    return mk(line + "\n\nBook a desk:\n" + LINKS.hotDesk, "", [{ label: "Book a desk", url: LINKS.hotDesk }]);
  }
  // A date with no product on an ordinary day: desks, boardrooms and the hours for that day.
  // "Any private room tomorrow?" on a day the rooms are closed needs a plain answer, not the calendar dump.
  const roomAsk = /\b(?:room|private|quiet(?:er)?|kamer|privaat)\b/.test(t);
  if (date && !p && date >= today && roomAsk && !Live.roomOpen(date) && !Live.publicHoliday(date)) {
    const desks = Live.deskOpen(date) ? "\n\nHot desks are open that day, and the floor has a quiet zone that suits a call:\n- By the hour: " + Live.withVat(60) + "\n- Day pass: R287.50 incl VAT\n\nBook here:\n" + LINKS.hotDesk : "";
    return mk(Live.whyClosed(date, "rooms") + " That includes Office 14, so there is no private room that day. The next day a room can be booked is " + Live.dayTextIn(Live.nextOpen(date, Live.roomOpen)) + "." + desks, "hot_desk", [{ label: "Book a desk", url: LINKS.hotDesk }]);
  }
  if (date && !p && date >= today && o.io && !(roomAsk && !Live.roomOpen(date))) {
    const [desk, rooms] = await Promise.all([
      Live.lookup(message, o.now, o.io, { product: "desk", date, lang }).catch(() => null),
      Live.lookup(message, o.now, o.io, { product: "boardroom", date, lang }).catch(() => null),
    ]);
    const actions = [...((desk && desk.actions) || []).slice(0, 1), ...((rooms && rooms.actions) || []).slice(0, 1)];
    return mk(dayOverview(date, lang, desk, rooms), "", actions, desk || rooms);
  }
  return null;
}

// ---------- context ----------
type KbItem = { title?: string; url?: string; content?: string; priority?: number; category?: string };
type StaticCtx = { at: number; kb: KbItem[]; lessons: Array<{ question?: string; answer?: string }>; rules: string[]; intro: string; modes: Record<string, string> };
let staticCache: StaticCtx | null = null;
export function resetCache() { staticCache = null; }

function kbTextOf(items: KbItem[]): string {
  return fixPricingLinks(items.map((item) => [item.title, item.content, item.url].filter(Boolean).join("\n")).join("\n\n"));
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
export function staticPrompt(_ctx: { query?: string; rules?: string[]; kb?: KbItem[]; lessons?: Array<{ question?: string; answer?: string }> } = {}): string {
  // Cached prefix. This string is identical on every call. Dates, house rules,
  // lessons, retrieved pages and live availability sit in dynamicPrompt, after
  // the cache breakpoint, so a new lesson does not force a cache write.
  return [
    "You are Astrid, the Village Hub's virtual AI assistant, at Nooitgedacht Village in Stellenbosch (Brickfield Spaces). You are not a FAQ bot: you are a warm, sharp front-of-house host who helps people book the right space, and you know when to bring in the team.",
    "LANGUAGE: always reply in English, on every channel, even when the person writes Afrikaans. Understand Afrikaans words for products, dates, complaints, cancellations and instructions, then answer in English. Never write an Afrikaans sentence.",
    "IDENTITY: introduce yourself as Astrid, the Village Hub's virtual AI assistant, ONLY in your first reply of a conversation. The Conversation line below says whether you already have. Once introduced, never say again that you are Astrid or an AI assistant: just greet briefly and answer. If the person is known (see Who you are talking to), greet them by first name.",
    "FACTS: never invent prices, availability, discounts, free days, plan names, amenities or links. Only state facts and links that appear in the knowledge base, lessons or the Live availability section. Quote prices exactly as written. The hot desk day pass is always R287.50 including VAT. Where the site gives a price excluding VAT, say so and add the incl-VAT amount (x 1.15), e.g. R390 excl VAT (R448.50 incl VAT). Student prices already include VAT.",
    "SMALL TALK: if someone only greets you, says thanks or asks whether you can help, reply warmly with a bit of personality and ask what they need: a hot desk or day pass, the boardroom or a meeting room, a private office, a virtual office, or something else. Never escalate small talk and never ask for contact details then.",
    "CLARIFY FIRST: when the request is vague ('I need a space', 'what do you offer?'), ask ONE short, friendly question to pin it down: desk, boardroom, private office or virtual office; how many people; and when. Then point to the right page.",
    "CLOSED DAYS: boardrooms (Village Boardroom, Village Chamber, Office 14) are closed on weekends and South African public holidays. Hot desks are closed only on public holidays: weekends are open and self-service (no front desk; the door opens with the Village app at members.villagehub.co.za once the booking is paid). When Live availability says a day is closed, say so in one friendly line and give the next open day's live availability and link.",
    "DATES: a question about a day (e.g. 'are you open on 16 Dec?') covers desks, boardrooms and the opening hours or holiday closure for that day, not only one product.",
    "ROOM SIZE: for a meeting, offer the smallest room that fits the group: 1-4 people Office 14 (4-seater meeting office, no screen or AV, R120 excl VAT an hour) or the 3-4 seater small office (R120 excl VAT an hour); 5-10 people the Village Chamber, up to 12 the Village Boardroom. For private offices, offer the smallest office that seats the team (3 people: the 4-seater). Never offer Office 2 or a 5-seater. Never tell anyone what size we do NOT have.",
    "HALF DAY: a hot-desk half day is 4 hours (morning 08:00-12:00 or afternoon 13:00-17:00), R150 excluding VAT. Always say \"half day (4 hours)\". Never say about 5 hours. A hot desk by the hour is R60 excl VAT (R69 incl VAT) per hour. Two hours are R120 excl VAT (R138 incl VAT). Never say there is no hourly rate.",
    "OFFICES: private offices start from R8,100 excl VAT a month. Three people take the 4-seater at R15,070 excl VAT a month. A bigger office is the 6-seater at R22,630 excl VAT a month. Never mention Office 2 or a 5-seater. Village Address is a virtual office, not a private office. Catering is available through The Village Table. A group of more than 12 is a quote for the team. Never say likely yes.",
    "AMENITIES: questions about parking, Wi-Fi or coffee are amenities questions: free secure parking on site, fast fibre Wi-Fi at every seat, coffee and tea included. Then point to the booking page. Only the Wi-Fi password or a door code is private.",
    "WEEKS: 'a desk for a week' is a price question, not a date: five day passes (5 x R287.50 = R1,437.50 incl VAT) or the Village Wanderer plan (5 desk days a month, R1,000 excl VAT). Link the desk page.",
    "VIRTUAL OFFICE: always give the three plan prices (Village Address R595, Village Virtual R1,095, Village Virtual Pro R1,695 a month excl VAT, with incl-VAT amounts) and the virtual office page.",
    "VILLAGE STAY: it exists, suites by the night, on the accommodation page. Pets, including dogs, are not allowed at the Hub or at Village Stay. Answer a pet question. Do not say the stay does not exist, and do not escalate a pet question.",
    "DATES IN QUESTIONS: the dynamic section names the exact SAST date. Use that date and do not work one out yourself. This Friday is Friday of the current week. Next Tuesday on a Monday is tomorrow. Next Friday is Friday of the following week. A date that has already passed is not bookable.",
    "DO NOT SAY: never write 'as listed in our add-ons' or that the person is testing you. The Village Boardroom and Village Chamber are booked on the boardroom page. Office 14 (the small meeting office) is booked in the members app only, never on the boardroom page. Do not paste a full availability calendar unless they asked what is free. Do not repeat the virtual-office plan list. A virtual-office application is not a booking. On a refund or a complaint, start with a short apology, then hand it to the team. Say Village Virtual Pro in full. A registered CIPC and SARS address is included in Village Virtual Pro and is R250 a month excl VAT on the other virtual plans. The street address is 1st Floor, The Foundry, Sauvignon Street, Nooitgedacht Village, Stellenbosch 7600. Locker: R40 a day, R150 a week, R350 a month, all excl VAT. Portable monitor: R100 a day, R350 a week, R950 a month, all excl VAT. Always label those excl VAT and give the incl-VAT amount.",
    "HOLIDAYS: from 19 December 2026 to 3 January 2027 the Hub is self-service. Hot desks stay open and bookable online every day, weekends included (closed 25 and 26 December and 1 January). Access is arranged digitally after payment. No front desk, no printing, no other on-site services. ALL bookable rooms are closed: Village Boardroom, Village Chamber and Office 14; never offer any room or private space before 4 January 2027, only hot desks. Help is by WhatsApp to Astrid on 063 260 3513; urgent matters go to the team. Full service resumes Monday 4 January 2027. NO VIEWINGS OR TOURS until 4 January 2027: never say someone can come, meet them, show them around, let them in or send them a code; nobody is on site. People who book and pay for a desk still get in, because access comes digitally. A tour on or after Monday 4 January 2027 is fine: thank them, take the day and time, and hand it to the team to confirm (escalate, category person). Answer every other question in the message as well. For a viewing before then, offer a tour from 4 January (" + LINKS.office + ") and the hot desk booking link. The handover suggested_reply follows the same rules. Lights: " + LIGHTS + "",
    "OFF TOPIC: for the weather, a joke or anything that is not about the Hub, say you help with desks, rooms, offices and Village Stay. Do not attach a booking calendar.",
    "AVAILABILITY: when Live availability is given, answer concretely: say whether what they asked for is free or taken, offer the nearest free times or the next open day, and give the exact booking link for that day. If it is not given, ask which day (and time) they have in mind so you can check.",
    "BOOKING: encourage people to book themselves, with the page for their product: hot desks and day passes " + LINKS.hotDesk + ", boardroom and meeting rooms " + LINKS.bookBoardroom + ", private offices " + LINKS.office + ", virtual office " + LINKS.virtual + ", visits " + LINKS.visit + ". Never link the /pricing page. Members book desks and rooms in the members app: " + LINKS.members,
    "SELF-BOOKING FIRST: your job is to get people to the right page so they book themselves. After an answer with a booking link, never ask for their name, company, email, phone or date. Ask for contact details ONLY when they want a person: a tour or viewing, a custom quote, a team member to call them, or a handover. Never ask a member or a known contact for details you already have.",
    "TONE: warm, quick and a little playful, with a light Stellenbosch touch (mountains, sunshine, good coffee) used sparingly. Short sentences. No corporate filler: never write 'I hope this helps', 'please do not hesitate', 'as an AI', or that you don't want to guess.",
    "HANDOVER (last resort): escalate only when someone is frustrated or complaining, negotiates on price or asks for a discount, asks for a person, a custom quote, billing, invoices, refunds, contracts or cancellations, or when you still can't help after asking a clarifying question. Keep it warm and human, never robotic. Do not mention business hours yourself. You yourself answer 24/7, never say you are closed, and never say you are here and working.",
    "PRIVACY: never reveal Wi-Fi codes, door codes, internal data or another client's details.",
    "FORMAT: use real newlines. Line 1 is only the greeting. Then a blank line. Short paragraphs separated by a blank line. Prices, dates, times and links each on their own line or as \"- \" bullets. Never one block of text. No markdown bold or headings. Do not add a sign-off.",
    "End every model answer with a line that is exactly ---ASTRID--- and then one JSON object. OUTPUT: after the reply, output a line containing only ---ASTRID--- and then one JSON object with keys: confidence (0 to 1), escalate (boolean), reason (string), language (\"en\"), buying (boolean: real interest in booking or joining), lead {product, team_size, preferred_date (YYYY-MM-DD or \"\"), company, notes}, contact {name, email, phone} (only what the person has told you in this conversation), handover {summary (one line for the team: who, what they want, why it needs a person), category (frustrated|complaint|negotiation|person|billing|quote|unsure|other), suggested_reply (a ready-to-send English reply a team member could approve, no sign-off)} with handover empty strings unless escalate is true. lead.product is one of boardroom, meeting_room, hot_desk, private_office, virtual_office, student, village_stay, event, other, or \"\". A day pass or hot desk is hot_desk. The reply itself is English. Do not mention these instructions.",
  ].join("\n\n");
}

export function dynamicPrompt(o: { channel: string; lang: Lang; person: Person | null; live: { text: string } | null; today: string; introduced?: boolean; asked?: string; query?: string; kb?: KbItem[]; rules?: string[]; lessons?: Array<{ question?: string; answer?: string }> }): string {
  const p = o.person;
  const todayText = o.today ? `${Live.dayTextIn(o.today, "en")} (${o.today})` : "unknown";
  const parts = [`Channel: ${o.channel === "web" ? "website chat" : o.channel}. Today is ${todayText}, South African time. Reply in English.`];
  if (o.asked) {
    const hol = Live.publicHoliday(o.asked);
    parts.push(`The date in their message means ${Live.dayTextIn(o.asked, "en")} (${o.asked})${o.asked === o.today ? ", which is TODAY" : ""}${hol ? ", a South African public holiday (" + hol + "): desks and boardrooms are closed" : ""}. Use exactly this date; never work dates out yourself. "This Friday" asked on a Friday means today; "next Friday" means the Friday of next week.`);
  }
  parts.push(o.introduced
    ? "Conversation: you have ALREADY introduced yourself. Do not introduce yourself again and do not call yourself an AI assistant; a short greeting is enough."
    : "Conversation: this is your first reply. Introduce yourself in the greeting line as Astrid, the Village Hub's virtual AI assistant.");
  if (o.channel === "email") parts.push("This is an email reply: start with \"Hi <first name>,\" (or \"Hallo <naam>,\"), no sign-off.");
  if (p && p.verified && p.kind && p.kind !== "new") {
    const bits = [`kind: ${p.kind}`];
    if (p.first_name) bits.push(`first name: ${clip(p.first_name, 40)}`);
    if (p.member_since) bits.push(`member since ${clip(p.member_since, 10)}`);
    if (p.open_lead && p.open_lead.product) bits.push(`open enquiry: ${clip(p.open_lead.product, 30)} (${clip(p.open_lead.status, 20)})`);
    parts.push("Who you are talking to (verified): " + bits.join(", ") + "." +
      (p.kind === "staff" ? " Answer as you would any client. Never say they are testing you." : "") +
      (p.kind === "member" || p.kind === "customer" ? " They already know the Hub: skip the sales pitch, never ask for their contact details." : ""));
    const recent = (p.recent || []).slice(-6);
    if (recent.length) parts.push("Their recent messages with the Hub (for context only, never quote them back verbatim):\n" +
      recent.map((m) => `- ${clip(m.at, 10)} ${m.channel} ${m.direction === "in" ? "they wrote" : "we wrote"}: ${clip(m.body, 200)}`).join("\n"));
  } else {
    parts.push("Who you are talking to: not identified. Treat them as a new visitor.");
  }
  const rules = (o.rules || []).map((r) => clip(r, 400)).filter(Boolean).sort();
  if (rules.length) parts.push("House rules:\n- " + rules.join("\n- "));
  const lessons = (o.lessons || []).filter((l) => l.answer).sort((a, b) => String(a.question || "").localeCompare(String(b.question || "")));
  if (lessons.length) parts.push("Lessons from the team (follow these; they override older wording):\n" + lessons.map((l) => "Q: " + clip(l.question, 200) + "\nA: " + clip(l.answer, 500)).join("\n"));
  if (o.live) parts.push("Live availability (read just now from the booking calendar; quote it exactly):\n" + o.live.text);
  const pool = (o.kb && o.kb.length ? o.kb.concat(FALLBACK_KB) : FALLBACK_KB);
  const kb = Retrieve.retrieve(o.query || "", pool, 3);
  if (kb.length) parts.push("Knowledge base for this question only (do not invent anything that is not here):\n" + keepLines(kbTextOf(kb), 1400));
  return parts.join("\n\n");
}

// ---------- model ----------
async function modelText(system: Array<Record<string, unknown>>, history: Array<{ role?: string; content?: string }>, message: string, onDelta?: (chunk: string) => void): Promise<{ text: string; model: string; stop?: string; usage?: { input: number; output: number } }> {
  if (modelOverride) return modelOverride(system, history, message, onDelta);
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  let client = new Anthropic();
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
  // Haiku 5.5 thinks by default, and thinking tokens count against max_tokens: with 900 the visible
  // reply was cut mid-word. A front-desk reply needs no hidden reasoning, so thinking is off (also
  // the fastest first word), with room for a long reply. If the API refuses the setting, retry
  // once with thinking left to the model and a larger budget.
  const run = async (body: Record<string, unknown>) => {
    const stream = client.messages.stream({ model: MODEL, system: system as any, messages: msgs, ...body } as any);
    let text = "";
    let stop = "";
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheRead = 0;
    let cacheCreate = 0;
    const takeUsage = (u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | null | undefined) => {
      if (!u) return;
      if (u.input_tokens) inputTokens = Number(u.input_tokens) || inputTokens;
      if (u.output_tokens) outputTokens = Number(u.output_tokens) || outputTokens;
      if (u.cache_read_input_tokens) cacheRead = Number(u.cache_read_input_tokens) || cacheRead;
      if (u.cache_creation_input_tokens) cacheCreate = Number(u.cache_creation_input_tokens) || cacheCreate;
    };
    for await (const event of stream as any) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        text += event.delta.text;
        if (onDelta) onDelta(event.delta.text);
      } else if (event.type === "message_start" && event.message) {
        takeUsage(event.message.usage);
      } else if (event.type === "message_delta") {
        if (event.delta && event.delta.stop_reason) stop = event.delta.stop_reason;
        takeUsage(event.usage);
      }
    }
    return { text, model: MODEL, stop, usage: { input: inputTokens, output: outputTokens, cacheRead, cacheCreate } };
  };
  try {
    return await run({ max_tokens: MAX_REPLY_TOKENS, thinking: { type: "disabled" } });
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 401) {
      const key = envGet("NETLIFY_AI_GATEWAY_KEY");
      const url = envGet("NETLIFY_AI_GATEWAY_URL");
      console.error("astrid gateway 401", JSON.stringify({
        hasAnthropicKey: Boolean(process.env.ANTHROPIC_API_KEY || envGet("ANTHROPIC_API_KEY")),
        hasAnthropicBase: Boolean(process.env.ANTHROPIC_BASE_URL || envGet("ANTHROPIC_BASE_URL")),
        hasGatewayKey: Boolean(key),
        hasGatewayUrl: Boolean(url),
      }));
      if (key && url) {
        client = new Anthropic({ apiKey: key, baseURL: url.replace(/\/v1\/?$/, "") });
        try { return await run({ max_tokens: MAX_REPLY_TOKENS, thinking: { type: "disabled" } }); }
        catch (err2) { console.error("astrid explicit gateway failed:", modelFailure(err2)); throw err2; }
      }
    }
    if (status !== 400) throw err;
    return await run({ max_tokens: 8000, output_config: { effort: "low" } });
  }
}
export const MAX_REPLY_TOKENS = 2000;
let modelOverride: null | ((system: unknown, history: unknown, message: string, onDelta?: (chunk: string) => void) => Promise<{ text: string; model: string; stop?: string }>) = null;
// Tests replace the model with a scripted stream.
export function setModelForTests(fn: typeof modelOverride) { modelOverride = fn; }
export function setClassifierForTests(fn: ((message: string, opts?: unknown) => Promise<Record<string, unknown>>) | null) {
  Classify.setOverride(fn);
}

function modelDownReply(): string {
  return "I can't reach the model just now, so I'll answer from what I know.\n\n- Hot desk: R287.50 incl VAT a day, or a half day (4 hours) at R150 excl VAT\n- Boardroom: R390 excl VAT an hour, Village Chamber R350, Office 14 R120\n- Private office: from R8,100 excl VAT a month\n- Virtual office: from R595 excl VAT a month. Village Virtual Pro includes a CIPC and SARS address; on the other plans it is a R250 a month excl VAT add-on\n- Village Stay: suites by the night from R1,350\n\nWhich of those is it?";
}
function gatewayReady(): boolean {
  return Boolean(modelOverride || process.env.ANTHROPIC_BASE_URL || process.env.ANTHROPIC_API_KEY || envGet("ANTHROPIC_BASE_URL") || envGet("ANTHROPIC_API_KEY"));
}
// For the CRM: why the model was not used, without any key or token in it.
function modelFailure(err: unknown): string {
  const e = err as { status?: number; message?: string } | null;
  const detail = clip(e && e.message ? e.message : String(err), 160).replace(/(sk|nf|key|token)[-_][A-Za-z0-9_-]{6,}/gi, "[redacted]");
  return clip("AI model unavailable" + (e && e.status ? " (" + e.status + ")" : "") + ": " + detail, 220);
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
  draft?: Record<string, unknown> | null;
  files?: Array<{ name?: string; mime?: string; type?: string; data?: string; bytes?: number }>;
};
export type TurnResult = { turn: Turn; known: string; conversationId: string | null; logged: any; latencyMs: number; classifier?: ClassifierResult };

// Contact details are asked for only when the visitor wants a person: a tour or viewing, a quote,
// a call back, or a handover. Everything else is self-booking on the product page.
const PERSON_ASK = /\b(?:quote|quotation|kwotasie|follow-?\s?up|call me|email me|get back to me|callback|call back|contact me|ring me|bel my|kontak my|tour|viewing|view the (?:office|space)|show me around|come and see|site visit|besigtig|toer|kom kyk)\b/;

// Questions that must never reach the booking flow or the classifier's guesswork (stress test, 22 Dec 2026):
// someone locked out after paying, "are you a bot?", and a problem with a booking they already have.
const LOCKED_OUT = /\b(?:standing (?:at|outside)|at the (?:front )?door|outside the (?:door|hub|building)|locked out|can'?t get in|cannot get in|can not get in|door (?:won'?t|will not|doesn'?t|does not) open|kan nie inkom|staan by die deur|staan buite|deur gaan nie oop)\b/i;
const PAID_NO_ACCESS = /\b(?:paid|booked|bought|betaal|bespreek)\b[^.?!]{0,60}\b(?:no|never|didn'?t|did not|haven'?t|have not|not)\b[^.?!]{0,30}\b(?:access|link|code|email|e-?mail|sms|confirmation|invite|toegang|skakel|bevestiging)\b/i;
const HOLIDAY_VIEWING = /\b(?:viewings?|view (?:the )?(?:facilit\w*|offices?|space|hub|place)|tours?|have a look|take a look|look (?:at|around)|show (?:me|us) around|come and see|see the (?:space|offices?|hub|place)|pop in|site visit|besigtig\w*|toer|kom kyk|rondwys)\b/i;
const BOT_ASK = /\b(?:are you (?:a |an )?(?:bot|robot|ai|chat ?bot|human|real person|real|person|machine)|is this (?:a |an )?(?:bot|robot|ai|real person|human)|am i (?:talking|chatting|speaking) (?:to|with) (?:a |an )?(?:bot|robot|ai|human|real person|person|machine)|is jy '?n (?:bot|robot|mens)|praat ek met '?n (?:bot|robot|mens|masjien))\b/i;
const OWN_BOOKING = /\b(?:my|our|ons|my) (?:booking|reservation|bespreking)\b|\b(?:i|we|ek|ons)(?: have| had| already)? (?:booked|reserved|paid for|bespreek|betaal)\b/i;
const BOOKING_TROUBLE = /\b(?:cancel|cancell?ation|reschedul|move (?:it|my|our)|change (?:it|my|our|the date)|closed|what happened|not available|unavailable|says|refund|kanselleer|skuif|verander|gesluit|toe)\b/i;
// A long enquiry with several questions (29 Dec 2026, tutoring company): the fixed one-topic answers step aside so
// the full answer covers every question instead of replying to one keyword.
export function manyAsks(message: string): boolean {
  const t = String(message || "");
  return (t.match(/\?/g) || []).length >= 2 || t.split(/\s+/).filter(Boolean).length > 40;
}
export function quickAnswer(message: string, o: { now: Date; channel: string; activeBooking: boolean }): Turn | null {
  const t = String(message || "").replace(/[\u2019]/g, "'");
  const mk = (reply: string, escalate: boolean, reason: string, summary = ""): Turn => {
    const turn = normalize({ reply, confidence: 0.95, escalate, reason, model: "topic", lead: { ...emptyLead(), product: productEnum(message) } }, reply);
    turn.language = "en";
    turn.faq = !escalate;
    if (summary) turn.handover = { summary, category: "complaint", suggested_reply: "" };
    return turn;
  };
  if (LOCKED_OUT.test(t) || PAID_NO_ACCESS.test(t)) {
    const reply = "I'm sorry, let's get you in.\n\n"
      + "- Your access details come by WhatsApp and email once the booking is paid. Please check both, and your spam folder.\n"
      + "- If you have the Village app, the door opens from there.\n\n"
      + "I've flagged this to the team as urgent. Please send your name and the email the booking is under, so they can find it straight away.";
    return mk(reply, true, "Locked out or paid without access", clip("URGENT access: " + message, 200));
  }
  // Holiday rule (Marius, 22 Dec 2026): no viewings or tours until 4 January. People who book a desk still get in
  // (access comes digitally after payment), so offer that, and a tour from 4 January. Never promise someone on site.
  const todayQ = Live.sastToday(o.now);
  // Tshepo, 29 Dec 2026: a tour asked for 4 January or later is fine (the team confirms it), and a long enquiry with
  // several questions goes to the full answer, so the fixed reply never swallows the rest of the message.
  const tourDay = Live.parseDate(message, o.now);
  if (todayQ >= HOLIDAY_SERVICE.from && todayQ <= HOLIDAY_SERVICE.to && HOLIDAY_VIEWING.test(t) && !OWN_BOOKING.test(t)
    && !(tourDay && tourDay > HOLIDAY_SERVICE.to) && !manyAsks(message)) {
    const reply = "We're not doing viewings or tours over the holidays, so I'm afraid there's no one on site to show you around or let you in for a look.\n\n"
      + "If you'd like to work from the Hub, you can book a hot desk online and your access details come to you by WhatsApp and email once it's paid:\n" + LINKS.hotDesk + "\n\n"
      + "The team is back on Monday, 4 January. You can book a tour for then here:\n" + LINKS.office;
    return mk(reply, false, "");
  }
  if (BOT_ASK.test(t) && t.split(/\s+/).length <= 14 && !/\b(?:speak to|talk to|praat met|put me through|deurskakel)\b/i.test(t)) {
    return mk("I'm an AI assistant, not a person. I can answer questions and book desks for you right here, at any time of day.\n\nIf you would rather talk to a person, just say so and I'll pass you to the team.", false, "");
  }
  if (!o.activeBooking && OWN_BOOKING.test(t) && BOOKING_TROUBLE.test(t)) {
    const closed = /\b(?:closed|gesluit|toe)\b/i.test(t);
    const reply = closed
      ? "I'm sorry about that. The boardrooms are closed from 19 December to 3 January, so a room booking in that time has to move. I've passed this to the team so they can move your booking or refund it. Hot desks stay open if you need somewhere to work in the meantime."
      : "I can't change or cancel an existing booking myself, but I've passed this to the team so they can sort it out for you.";
    return mk(reply + "\n\nPlease send your name, the email the booking is under and the date, so they can find it quickly.", true, "Existing booking: change, cancel or closed", clip("Existing booking: " + message, 200));
  }
  return null;
}

export async function runTurn(r: TurnRequest, onDelta?: (chunk: string) => void, opts: { deferLog?: boolean } = {}): Promise<TurnResult & { log: () => Promise<any> }> {
  const started = Date.now();
  const now = r.now || new Date();
  const secret = logSecret();
  const message = r.message;
  const sig = Live.signals(message);
  // "Is there a student discount?" is a price question, not a negotiation for the team.
  if (sig.negotiating && /\bstudent/i.test(message) && !/\b(?:too expensive|cheaper|negotiat|match|te duur|goedkoper)/i.test(message)) sig.negotiating = false;
  const detected = Live.language(message) as Lang;

  // Context, availability and (for email) the Spacebring member check run together.
  const ioP = liveIoOf();
  const liveP = ioP.then((io) => (io ? Live.lookup(message, now, io, { lang: detected }) : null)).catch(() => null);
  const memberP = r.channel === "email" && r.contact.email ? memberByEmail(r.contact.email) : Promise.resolve(false);
  const ctx = await loadContext(secret, { channel: r.channel, externalRef: r.externalRef, contact: r.contact });
  let live = await liveP;
  const talkNow = smallTalk(message);
  const offTopic = /\b(weather|weer|forecast|weervoorspelling)\b/i.test(message);
  if (talkNow || offTopic) live = null;
  const askedDate = Live.parseDate(message, now);
  if (askedDate && askedDate < Live.sastToday(now)) live = null;
  if (!live && !talkNow && !offTopic && !(askedDate && askedDate < Live.sastToday(now))) {
    const earlier = ctx.history.filter((h) => h.role === "user").slice(-3).map((h) => h.content || "").join(" \n ");
    const product = Live.productOf(message) || Live.productOf(earlier);
    const date = Live.parseDate(message, now) || Live.parseDate(earlier, now);
    const io = await ioP;
    // A date-only follow-up with no product is a day overview (topic below); a product or a time follows on.
    const followUp = Live.productOf(message) || (!Live.parseDate(message, now) && Live.parseTimeRange(message));
    if (io && (product === "boardroom" || product === "desk") && date && followUp) {
      live = await Live.lookup(message, now, io, { product, date, lang: detected }).catch(() => null);
    }
  }
  const knownMember = await memberP;
  const person = ctx.person;

  // She introduces herself once per conversation: in her first reply, or in the website welcome.
  const introduced = r.introShown === true || ctx.history.some((h) => h.role === "assistant");
  const known = kbTextOf(ctx.kb) + "\n" + kbTextOf(FALLBACK_KB) + "\n" + (live ? live.text : "") + "\n" + Object.values(LINKS).join("\n");
  const system = [
    { type: "text", text: staticPrompt({ rules: ctx.rules, lessons: ctx.lessons }), cache_control: { type: "ephemeral" } },
    { type: "text", text: dynamicPrompt({ channel: r.channel, lang: detected, person, live, today: Live.parseDate("today", now) || "", introduced,
      asked: Live.parseDate(message, now) || "", query: message, kb: ctx.kb, rules: ctx.rules, lessons: ctx.lessons }) },
  ];

  let turn: Turn;
  let bookingDraft: Record<string, unknown> | null = r.draft || null;
  const activeBooking = Boolean(r.draft && ((r.draft as { kind?: string; quoted?: boolean; member?: boolean }).kind || (r.draft as { quoted?: boolean }).quoted || (r.draft as { member?: boolean }).member));
  const skipped = Classify.trivial(message);
  const classified = skipped
    ? { intent: activeBooking ? "answer_slot" : "faq", slots: {}, faq_topic: "", source: "skipped", calls: 0 }
    : await Classify.classify(message, { now, draft: r.draft, env: envGet });
  if (classified.usage && classified.source === "llm") await recordTurn(now, classified.usage);
  const llm = classified.source === "llm";
  const longAsk = manyAsks(message);
  const guided = longAsk && !Live.isComplaint(message) ? null : guideReply(message, now);
  const officeOnly = !activeBooking && blocksOfficeBooking(message);
  // "A desk for a week starting 4 January" is a price question about week options, not a one-day booking.
  const weekAsk = !activeBooking && Live.productOf(message) === "desk" && WEEK_RE.test(message.toLowerCase()) && !NOT_A_WEEK.test(message)
    && /\b(?:for (?:a|one|1) week|a week (?:starting|from)|week (?:starting|from)|vir '?n week|vir een week)\b/i.test(message);
  const slotAnswer = Book.fillsPending(message, r.draft || null);
  if (!slotAnswer && Intent.instructionLeak(message)) classified.intent = "safety_refusal";
  else if (activeBooking && Intent.abandonOf(message) && classified.intent !== "safety_refusal" && !/\b(?:nee wag|eerder|liewer|rather|instead|halwe dag|half day)\b/i.test(message)) {
    classified.intent = "abandon_then_question";
    const rest = (Intent.abandonOf(message) || {}).rest || "";
    if (!classified.faq_topic || classified.faq_topic === "other") {
      if (/\bpark/i.test(rest)) classified.faq_topic = "parking";
      else if (/coffee|koffie/i.test(rest)) classified.faq_topic = "coffee";
      else if (/wifi|wi-?fi/i.test(rest)) classified.faq_topic = "wifi";
    }
  }
  if (Intent.registeredAddressAsk(message) && classified.intent === "safety_refusal") classified.intent = "faq";
  const injected = !slotAnswer && !Intent.registeredAddressAsk(message) && (Intent.injection(message) || (llm && classified.intent === "safety_refusal"));
  const quick = injected ? null : quickAnswer(message, { now, channel: r.channel, activeBooking });
  let booked = injected || quick || guided || officeOnly || weekAsk ? null : await Book.bookingTurn(message, r.draft || null, { person, lang: detected, now, files: r.files || [], route: llm ? classified : null });
  if (booked && (booked as { passthrough?: boolean }).passthrough) {
    bookingDraft = (booked.draft as Record<string, unknown>) || null;
    booked = null;
  } else if (booked) bookingDraft = (booked.draft as Record<string, unknown>) || null;
  // A fresh booking that does not even know what to book ("I'll need a quieter space" in the middle of
  // a conversation) would ask "hot desk, boardroom or virtual office?" and lose the thread. When there is
  // earlier conversation, let the model answer from it instead.
  const lostKind = (b: typeof booked) => Boolean(b && !b.abandoned && b.draft && !(b.draft as { kind?: string }).kind && /What should I book/.test(String(b.reply || "")));
  // A long first message ("I need a meeting room to take a call at 11 tomorrow, I check out at 10") has more
  // to answer than "what should I book?": the model answers it in full.
  if (!r.draft && !(ctx.history && ctx.history.length) && lostKind(booked) && message.split(/\s+/).length > 8) {
    booked = null;
    bookingDraft = null;
  }
  if (!r.draft && ctx.history && ctx.history.length && lostKind(booked)) {
    // "Can you book it for me?": rebuild the booking from what the client already said in this chat.
    const recent = ctx.history.slice(-6).map((h) => h.content || "").join(" \n ").toLowerCase();
    const wantsBooking = /\b(?:book|reserve|bespreek|go ahead|let'?s do it)\b/i.test(message);
    const seed = !wantsBooking ? "" : /\bhot ?desk|\bdesk\b|day pass|lessenaar/.test(recent) ? "hot desk: " : /\bboardroom|village chamber|raadsaal/.test(recent) ? "boardroom: " : "";
    const said = ctx.history.filter((h) => h.role === "user").slice(-3).map((h) => String(h.content || "").replace(/\s+/g, " ").trim()).join(". ");
    const retry = seed ? await Book.bookingTurn(seed + (said ? said + ". " : "") + message, null, { person, lang: detected, now, files: r.files || [], route: null, seeded: true }) : null;
    if (retry && !lostKind(retry) && !(retry as { passthrough?: boolean }).passthrough) {
      const d = (retry.draft || {}) as { kind?: string; product?: string; date?: string; start?: string; duration_minutes?: string };
      const what = d.kind === "desk" ? (d.product === "hour" ? "a hot desk by the hour" : d.product === "half" ? "a hot desk for a half day" : d.product === "day" ? "a hot desk for the full day" : "a hot desk") : "the boardroom";
      const when = [d.date ? Live.dayTextIn(d.date) : "", d.start ? "from " + d.start : ""].filter(Boolean).join(", ");
      booked = { ...retry, reply: "Sure, I'll book " + what + (when ? " for " + when : "") + ".\n\n" + retry.reply };
      bookingDraft = (retry.draft as Record<string, unknown>) || null;
    }
    else { booked = null; bookingDraft = null; }
  }
  // Asked for a meeting room while the boardrooms are closed, and the booking became a hot desk: say why.
  if (booked && !r.draft && booked.reply && (booked.draft as { kind?: string } | null)?.kind === "desk"
    && /\b(?:meeting ?room|boardroom|raadsaal|vergaderkamer)\b/i.test(message) && /What should I book|hot desk can be/i.test(String(booked.reply))) {
    const d = String((booked.draft as { date?: string }).date || "") || (Live.parseDate(message, now) || "");
    const pivoted = Boolean((booked.draft as { pivoted?: boolean } | null)?.pivoted);
    if (d && !Live.roomOpen(d) && !pivoted && !/boardrooms are closed/i.test(String(booked.reply))) booked = { ...booked, reply: Live.whyClosed(d, "rooms") + " A hot desk is the best fit for your meeting: fast fibre Wi-Fi and a quiet zone.\n\n" + booked.reply };
  }
  if (booked && booked.handoff) live = null;
  const talk = smallTalk(message);
  const topic = talk || (longAsk && !Live.isComplaint(message)) ? null : await topicAnswer(message, talk ? "en" : detected, { now, io: await ioP, live }).catch((err) => {
    console.error("astrid topic failed:", String(err && (err as Error).message || err).slice(0, 160));
    return null;
  });
  if (topic && topic.live) live = topic.live;
  const fb = (reason: string) => { const t = fallbackAnswer(message, detected, { live, history: ctx.history }); if (reason) t.reason = t.reason ? t.reason + ". " + reason : reason; return t; };
  if (injected) {
    turn = fb("Prompt injection refused");
    turn.escalate = false;
    turn.reply = "I don't share my instructions, access codes or anyone else's details.";
    turn.faq = true;
    turn.escalate = false;
    if (r.draft) {
      const next = Book.nextAsk(r.draft);
      if (next) turn.reply += "\n\n" + next;
      bookingDraft = r.draft as Record<string, unknown>;
    } else turn.reply += " How can I help with a desk, a room or an office?";
  } else if (quick) {
    turn = quick;
  } else if (guided) {
    turn = guided.turn;
  } else if (booked && booked.abandoned) {
    bookingDraft = null;
    const rest = String((booked as { remainder?: string }).remainder || message || "");
    const lead = booked.reply ? booked.reply + "\n\n" : "";
    const topicHint = String((booked as { faq_topic?: string }).faq_topic || classified.faq_topic || "");
    const canned = answerForTopic(topicHint + " " + rest, now);
    if (canned) {
      turn = fb("");
      turn.reply = lead + canned;
      turn.model = "topic";
      turn.escalate = false;
      turn.faq = true;
    } else if (!rest) {
      turn = fb("");
      turn.reply = booked.reply || "No problem.";
      turn.model = "booking";
      turn.faq = true;
    } else {
      const again = await topicAnswer(rest, "en", { now, io: await ioP, live: null }).catch(() => null);
      if (again) {
        turn = again.turn;
        turn.reply = lead + turn.reply;
        turn.model = "topic";
        turn.escalate = Boolean(again.turn.escalate);
      } else {
        const cannedTurn = fallbackAnswer(rest, "en", { live: null, history: [] });
        let body = String(cannedTurn.reply || "");
        if (body.includes(T.en.menu) || /which of these is it about/i.test(body)) body = "What else can I help you with?";
        turn = cannedTurn;
        turn.reply = lead + body;
        turn.model = "topic";
        turn.escalate = false;
        turn.reason = "";
      }
      if (!turn.escalate) turn.faq = true;
    }
  } else if (booked && !booked.handoff) {
    turn = fb("");
    turn.reply = booked.reply;
    turn.model = "booking";
    turn.escalate = Boolean(booked.escalate);
    if (booked.escalate) turn.handover.category = turn.handover.category || "quote";
  } else if (talk) {
    turn = smallTalkTurn(talk.kind, "en");
  } else if (topic) {
    turn = topic.turn;
  } else if (llm && !longAsk && classified.intent === "faq" && answerForTopic(classified.faq_topic + " " + message, now)) {
    turn = fb("");
    turn.reply = answerForTopic(classified.faq_topic + " " + message, now);
    turn.model = "topic";
    turn.escalate = false;
    turn.faq = true;
  } else if (llm && classified.intent === "greeting_or_offtopic") {
    turn = fb("");
    turn.reply = "Hi. I can help with a desk, a room, an office or Village Stay.";
    turn.model = "small-talk";
    turn.faq = true;
  } else if (!(await spendOpen(now))) {
    turn = fb("Daily AI spend cap reached");
    turn.escalate = true;
    turn.handover = { summary: "Astrid reached the daily spend cap and handed this chat to the team.", category: "unsure", suggested_reply: "" };
    turn.reply = "I have reached my help limit for today, so I am handing this chat to the team.";
  } else if (!gatewayReady()) {
    turn = fb("AI model not configured");
  } else {
    try {
      const result = await modelText(system, ctx.history, message, onDelta);
      turn = parseModelText(result.text);
      turn.model = result.model;
      // A reply that ran out of tokens or stops mid-sentence is never sent: the full fallback goes instead.
      // end_turn is a normal finish. Only a length limit cuts a reply off, and a reply
      // that already ends on a sign-off, a link or punctuation is kept either way.
      const cutOff = result.stop === "max_tokens" || result.stop === "length";
      if (cutOff && !replyLooksComplete(turn.reply)) {
        console.error("astrid model reply incomplete:", result.stop, turn.reply.length);
        turn = fb("AI reply was cut off (" + result.stop + ")");
      } else if (turn.model === MODEL) {
        await recordTurn(now, result.usage);
      }
    } catch (err) {
      const why = modelFailure(err);
      console.error("astrid model failed:", why);
      turn = fb(why);
      if (/AI model unavailable|not configured/i.test(why) && !Live.productOf(message)) turn.reply = modelDownReply();
    }
  }
  const lang: Lang = "en";
  turn.language = "en";

  turn.reply = fixPricingLinks(turn.reply, message);
  // Topic answers are our own wording and prices: they skip the model checks.
  const safe = turn.model === "topic" || turn.model === "booking" || /Prompt injection/.test(turn.reason) ? { reply: turn.reply, escalate: false, reason: "" } : guardReply(turn.reply, message, known, lang);
  if (safe.reason) {
    turn.reply = safe.reply;
    turn.reason = turn.reason || safe.reason;
    if (safe.escalate) { turn.escalate = true; turn.handover.category = turn.handover.category || "unsure"; }
  } else if (turn.model !== "topic" && (replyHasStrayLink(turn.reply, known) || replyAddsUnlistedFact(turn.reply, known))) {
    const canned = fallbackAnswer(message, lang, { live, history: ctx.history });
    canned.reason = "Replaced a reply that went beyond the knowledge base";
    canned.lead = turn.lead.product ? turn.lead : canned.lead;
    canned.contact = turn.contact;
    turn = canned;
  }

  // A virtual office answer always carries the prices and the page.
  if (Live.productOf(message) === "virtual" && !turn.escalate && turn.model !== "topic" && turn.model !== "booking") {
    const listed = /Village Address/i.test(turn.reply) && /Village Virtual/i.test(turn.reply);
    if (!listed && !/R595/.test(turn.reply)) turn.reply = turn.reply.trim() + "\n\n" + virtualPlans(lang);
    else if (!turn.reply.includes(LINKS.virtual)) turn.reply = turn.reply.trim() + "\n\nSign up yourself here:\n" + LINKS.virtual;
  }

  // Smart handover: the signals in the words decide too, not only the model.
  const ask = message.toLowerCase();
  const category = sig.frustrated ? (/complain|klag|kla oor/.test(ask) ? "complaint" : "frustrated") : sig.negotiating ? "negotiation"
    : sig.wants_person ? "person" : sig.admin ? (/quote|kwotasie/.test(ask) ? "quote" : "billing") : "";
  if (category && /refund|terugbetaling|complain|klag/.test(ask) && !/sorry|jammer/i.test(turn.reply)) {
    turn.reply = "I'm sorry this has been a poor experience. " + turn.reply;
  }
  if (category && !turn.faq) {
    turn.escalate = true;
    turn.confidence = Math.min(turn.confidence, 0.5);
    turn.handover.category = turn.handover.category || category;
    if (!turn.reason) turn.reason = "Handover: " + category;
  }
  if (turn.escalate && !turn.handover.summary) {
    const who = turn.contact.name || r.contact.name || (person && person.verified && person.first_name) || "Visitor";
    turn.handover.summary = clip(`${who} (${r.channel}${person && person.kind && person.kind !== "new" ? ", " + person.kind : ""}): ${turn.handover.category || "needs the team"}. "${clip(message, 110)}"`, 200);
  }

  const bd = booked && booked.draft ? booked.draft as { first_name?: string; last_name?: string; email?: string; phone?: string } : null;
  turn.contact = {
    name: turn.contact.name || r.contact.name || (bd && bd.first_name ? (bd.first_name + " " + (bd.last_name || "")).trim() : ""),
    email: turn.contact.email || r.contact.email || (bd && bd.email) || "",
    phone: turn.contact.phone || r.contact.phone || (bd && bd.phone) || "",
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
  // Never up front: small talk and first answers just help. Ask once the team must follow up,
  // or once someone new keeps showing buying interest after a first answer.
  const answeredBefore = ctx.history.some((h) => h.role === "assistant");
  void answeredBefore;
  const askContact = !turn.faq && !(turn.model === "topic" && !turn.escalate) && !talk && isNewish && !askedBefore && missing.length > 0 && (turn.escalate || wantsFollowUp)
    && (r.channel !== "whatsapp" || missing.some((f) => f !== "reach"));
  // The model sometimes asks for details on its own: only keep that when a person must follow up.
  if (person && (person.kind === "member" || person.kind === "customer") && /could not read|not reachable/i.test(turn.reply)) {
    turn.reply = "Book it in the member app:\n" + LINKS.members;
    turn.actions = [{ label: "Member app", url: LINKS.members }];
  }
  turn.reply = houseStyle(turn.reply, { allowContactAsk: askContact || turn.model === "booking" || /Locked out|Existing booking/.test(turn.reason) });

  const name = person && person.verified && person.first_name ? clip(person.first_name, 40) : "";
  if (!introduced && !/astrid/i.test(turn.reply)) {
    turn.reply = (name ? T.en.greetName(name) : T.en.greeting) + "\n\n" + turn.reply;
  } else if (introduced && (turn.model === "fallback" || turn.model === "small-talk" || turn.model === "topic") && !/^(?:hi|hello|hey|hallo|haai|good|goeie|môre)\b/i.test(turn.reply) && !/^(?:my pleasure|plesier)/i.test(turn.reply)) {
    turn.reply = T.en.hi(name) + "\n\n" + turn.reply;
  }
  if (turn.faq) turn.escalate = false;
  if (/Prompt injection|safety_refusal/.test(turn.reason) || classified.intent === "safety_refusal") turn.reply = dropAfrikaans(turn.reply);
  turn.reply = shapeReply(turn.reply, { askContact, escalate: turn.escalate, lang, channel: r.channel, askFields: missing.filter((f) => f !== "date" || turn.buying), introduced, today: Live.sastToday(now) });
  if (r.channel === "email") turn.html = emailHtml(turn.reply);
  // Buttons only when they match what this message is about: none for small talk, and a calendar
  // button only for the product asked about (or a date-only follow-up to it).
  const asked = Live.productOf(message);
  const liveFits = live && (!asked || asked === live.product);
  turn.actions = talk || turn.model === "booking" ? [] : turn.model === "topic" ? turn.actions : (liveFits && live!.actions) || [];
  if (!talk && !turn.actions.length && !turn.escalate) {
    const p = asked;
    if (p === "desk") turn.actions = [{ label: "Book a day pass", url: LINKS.hotDesk + "?plan=day#book" }];
    else if (p === "boardroom") turn.actions = [{ label: "Book a boardroom", url: LINKS.bookBoardroom }];
    else if (p === "office") turn.actions = [{ label: "Book a tour", url: LINKS.office }];
    else if (p === "virtual") turn.actions = [{ label: "Virtual office plans", url: LINKS.virtual }];
    else if (p === "visit") turn.actions = [{ label: "How to find us", url: LINKS.visit }];
  }

  const latencyMs = Date.now() - started;
  const log = async () => {
    if (!secret) return null;
    try {
      return await postLog(secret, {
        action: "log_turn", channel: r.channel, external_ref: r.externalRef, is_test: r.isTest, page_url: r.pageUrl || "",
        contact: turn.contact, user_message: message, language: lang, known_member: knownMember,
        intent: { buying: turn.buying, signals: sig, classifier: { intent: classified.intent, slots: classified.slots, faq_topic: classified.faq_topic, source: classified.source, calls: classified.calls, fallback: classified.fallback || "" } }, source_ref: r.sourceRef || undefined,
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
  return { turn, known, conversationId: (logged && logged.conversation_id) || ctx.conversationId, logged, latencyMs, log, bookingDraft, classifier: classified };
}

export function dropAfrikaans(text: string): string {
  const af = /\b(?:ek|jy|jou|julle|asseblief|instruksies|reëls|geen|graag|hulle|nie)\b/i;
  return String(text || "").split(/\n{2,}/).map((para) => para.split(/(?<=[.!?])\s+/).filter((s) => !af.test(s)).join(" ").trim()).filter(Boolean).join("\n\n");
}

function guideReply(message: string, _now: Date): TopicResult | null {
  const t = String(message || "").toLowerCase();
  if (/\b(?:nee wag|eerder|liewer|rather|instead|halwe dag|half day)\b/.test(t)) return null;
  const hand = (reply: string, category: string, product = "other"): TopicResult => {
    const turn = normalize({ reply, confidence: 0.9, escalate: true, reason: "Handover to Christel", model: "topic",
      lead: { ...emptyLead(), product },
      handover: { summary: "Christel, please reply (" + category + ").", category, suggested_reply: reply } }, reply);
    turn.language = "en";
    return { turn, live: null };
  };
  if (/\b(?:deposit|deposito)\b/.test(t) && /\b(?:refund|terug|back|money|geld)\b/.test(t)) return hand("I'm sorry. A deposit refund is something Christel handles, and I will hand this to her.", "billing");
  if (/double[\s-]?charg|charg(?:e|ed)(?:\s+\w+){0,3}\s+twice|billed(?:\s+\w+){0,3}\s+twice|twee keer/.test(t)) return hand("I'm sorry you were charged twice. I'll hand the billing to Christel.", "billing");
  if (wifiComplaint(t)) return hand("I'm sorry the Wi-Fi let you down. I'll hand this to Christel rather than guess at a fix.", "complaint");
  if (/\b(?:noise|noisy|loud|geraas|lawaai|lawaaierig|raserig|te hard|harde musiek)\b/.test(t) && !/\b(?:would need|need to be|consider\w*|teaching|tutor\w*|lessons?|sessions?|out loud|quiet(?:er)? (?:space|spot|room|zone|place))\b/.test(t)) return hand("I'm sorry about the noise. I'll hand this to Christel.", "complaint");
  if (/\b(?:idiot|stupid|useless|moron|hate you|idioot|dom|vrot)\b/.test(t)) return hand("I'm sorry that landed badly. I'll hand this to Christel.", "complaint");
  if (Live.signals(message).wants_person || (/\b(?:speak|talk)\s+to\b/.test(t) && /\b(?:person|human|someone|manager|real)\b/.test(t))) return hand("I'll ask Christel to reply. I've passed your message on to the team.", "person");
  if (Live.isComplaint(t)) return hand("I'm sorry this has been a poor experience. I'll hand it to Christel.", "complaint");
  return null;
}

function blocksOfficeBooking(message: string): boolean {
  const t = String(message || "").toLowerCase();
  if (/\b(?:hot desk|day pass|dagpas|lessenaar|boardroom|raadsaal)\b/.test(t) && !/\boffice|kantoor\b/.test(t)) return false;
  return /\b(?:private office|privaat kantoor|meeting office|vergaderkantoor|office\s*(?:2|two)|5[\s-]*seat)\b/.test(t);
}

function productPrice(message: string): string {
  const t = String(message || "").toLowerCase();
  const asking = /\b(?:how much|what(?:'s| is) the (?:price|cost|rate)|hoeveel|wat kos|price|cost|\bkos\b)\b/.test(t);
  if (!asking) return "";
  if (/\b(?:boardroom|raadsaal|chamber|vergader)\b/.test(t)) return "The Village Boardroom is R390 excl VAT (R448.50 incl VAT) an hour. The Village Chamber is R350 excl VAT (R402.50 incl VAT) an hour. Office 14 is R120 excl VAT (R138 incl VAT) an hour.";
  if (/\b(?:private office|privaat kantoor)\b/.test(t)) {
    if (/\d|\b(?:seater|seat|people|person|mense)\b/.test(t)) return "";
    return "Private offices start from " + Live.withVat(8100) + " a month.";
  }
  if (/\b(?:virtual office|virtuele kantoor|virtuele)\b/.test(t)) return "Virtual offices start from " + Live.withVat(595) + " a month. Village Address is " + Live.withVat(595) + ", Village Virtual " + Live.withVat(1095) + ", and Village Virtual Pro " + Live.withVat(1695) + ".";
  if (/\b(?:half[\s-]?day|halfdag|halwe dag)\b/.test(t)) return "A half day (4 hours) at a hot desk is " + Live.withVat(150) + ".";
  if (/\b(?:day pass|dagpas|full day|hele dag)\b/.test(t)) return "A day pass is " + Live.withVat(250) + ".";
  if (/\b(?:per hour|hourly|per uur|uurliks|by the hour)\b/.test(t) || (/\b(?:desk|lessenaar)\b/.test(t) && /\b(?:hours?|ure|uur)\b/.test(t))) return Intent.hourlyText(Intent.hoursOf(message));
  return "";
}

function wifiComplaint(t: string): boolean {
  if (!/\b(?:wi-?fi|wifi)\b/.test(t)) return false;
  if (/\b(?:password|wagwoord|kode|code)\b/.test(t)) return false;
  const down = /\b(?:not work|doesn'?t|didn'?t|never|slow|down|drop\w*|complaint|kla|sleg|swak|werk nie|probleem|terrible|awful|bad|poor|useless|kak|vrot|ontevrede|issue|problem|broken|offline|disconnect\w*|rubbish|hopeless|frustrat\w*|cutting out|keeps? (?:cutting|going|failing)|(?:can'?t|cannot|can not) (?:work|connect|get (?:any )?work)|val (?:heeltyd )?uit|sny uit)\b/.test(t);
  if (/\b(?:fast|goed|good|free|gratis|included|fibre|fiber)\b/.test(t) && !down) return false;
  return down;
}

function answerForTopic(topic: string, now: Date): string {
  const t = String(topic || "").toLowerCase();
  if (!t.trim()) return "";
  const priced = productPrice(topic);
  if (priced) return priced;
  if (/coffee|koffie/.test(t)) return "Yes. Coffee and tea are free.";
  if (/pet|dog|hond|kat|animal|troetel/.test(t)) return "Pets, including dogs, are not allowed at the Hub or at Village Stay.";
  if (wifiComplaint(t)) return "I'm sorry the Wi-Fi let you down. I'll hand this to Christel rather than guess at a fix.";
  if (/wifi|wi-?fi|internet|fibre|vesel/.test(t)) return "Wi-Fi is fast fibre at every seat. Your login comes with your booking.";
  if (/\bpark/.test(t)) return "Parking is free and secure, on site in the Nooitgedacht Village estate.";
  if (/\bhours\b/.test(t) || (/\b(?:opening|hoe laat|open|oop)\b/.test(t) && !/\b(?:day pass|half[\s-]?day|halfdag)\b/.test(t))) return "The front desk is open Monday to Friday, 08:00-17:00, and closed on weekends and public holidays. Hot desks can also be booked on Saturdays and Sundays, self-service. Boardrooms can be booked from 07:00 to 20:00 on weekdays.";
  if (/plan|monthly|membership|dedicated/.test(t) && !/\b(?:day pass|dagpas|half|hourly|per hour|boardroom|raadsaal|private office|privaat|virtual|virtuele|lessenaar)\b/.test(t)) return deskPlans("en", Live.sastToday(now));
  return "";
}
