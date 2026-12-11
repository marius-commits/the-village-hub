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
      "Half day R150 excl VAT, by the hour R60 excl VAT. Do not quote a day pass price other than R287.50 incl VAT.",
  },
  {
    slug: "rooms", category: "rooms", title: "Boardroom and virtual office", url: LINKS.boardroom, priority: 5,
    content:
      "Boardroom hire: " + LINKS.boardroom + " and live booking " + LINKS.bookBoardroom + ". " +
      "Virtual office: " + LINKS.virtual + ".",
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
  const at = Math.max(cut.lastIndexOf("\n\n"), cut.lastIndexOf("\n"));
  return (at > max * 0.5 ? cut.slice(0, at) : cut).trim();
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
  const base = new Set(moneyTokens(kbText));
  ["8100", "15070", "22630", "30240", "287.50", "250", "150", "60", "390", "350"].forEach((n) => base.add(n));
  const set = new Set(base);
  // Astrid may add the incl-VAT figure to a price the site quotes excl VAT.
  for (const n of base) {
    const v = Math.round(Number(n) * 115) / 100;
    if (!Number.isFinite(v)) continue;
    const fixed = v.toFixed(2);
    set.add(fixed);
    if (fixed.endsWith(".00")) set.add(fixed.slice(0, -3));
  }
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
  af: {
    greeting: "Hallo, ek is Astrid, die Village Hub se virtuele KI-assistent.",
    greetName: (n: string) => `Hallo ${n}, dis Astrid, die Village Hub se virtuele KI-assistent.`,
    hi: (n: string) => n ? `Hallo ${n}!` : "Hallo!",
    signOff: "Vriendelike groete,\nAstrid, die Village Hub se virtuele KI-assistent",
    signOffShort: "Vriendelike groete,\nAstrid",
    hours: "Iemand van die span sal binne kantoorure (Maandag tot Vrydag, 08:00-17:00) antwoord.",
    secret: "Ek kan nie Wi-Fi-kodes, deurkodes of ander kliënte se besonderhede deel nie. Die span help jou graag met toegang sodra jy bespreek het.",
    exactRates: "Vandag se presiese pryse is op die bladsy hieronder, en jy kan self daar bespreek:",
    vague: "Lekker, kom ons kry jou plekkie!\n\nSê vir my vir hoeveel mense en wanneer, en wat klink reg: 'n warm lessenaar vir die dag, die raadsaal vir 'n vergadering, 'n privaat kantoor vir jou span, of 'n virtuele kantoor ('n slim Stellenbosch-adres)?",
    menu: "- 'n Warm lessenaar of dagpas\n- Die raadsaal of 'n vergaderkamer\n- 'n Privaat kantoor\n- 'n Virtuele kantoor\n- Iets anders",
    greet: "Lekker om van jou te hoor! Of jy nou 'n stil lessenaar vir die dag soek, 'n vertrek om 'n kliënt te beïndruk of 'n kantoor om tuis te voel, ek help graag.\n\nWaarmee kan ek jou vandag help?",
    canHelp: "Beslis, daarvoor is ek hier!\n\nWaarna soek jy?",
    thanks: "Plesier! Is daar nog iets waarmee ek kan help?",
    clarify: "Ek help graag. Sodat ek jou na die regte plek kan stuur, waaroor gaan dit?",
    passOn: "Hierdie een het 'n regte mens nodig, so ek het jou boodskap met 'n kort nota aan die span gestuur. Jy is in goeie hande.",
    whichDay: "Watter dag het jy in gedagte? Sê vir my, dan kyk ek dadelik wat in die besprekingskalender oop is.",
    seeFree: "Dit is wat die besprekingskalender nou wys:",
    bookSelf: "Jy kan self hier bespreek:",
    calendarDown: "Ek kon nie nou die besprekingskalender lees nie, maar jy kan die regstreekse tye sien en self hier bespreek:",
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
    const page = productPage(Live.productOf(userMessage));
    const reply = page ? T[lang].exactRates + "\n\n" + page : T[lang].clarify + "\n\n" + T[lang].menu;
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
  if (/^[-•]\s/.test(last) && last.length > 3) return true;
  return /[.!?:)"'”’…]$|[\u{1F300}-\u{1FAFF}\u2600-\u27BF]$/u.test(last);
}

export function parseModelText(text: string): Turn {
  const mark = "---ASTRID---";
  const at = text.lastIndexOf(mark);
  if (at >= 0) {
    const reply = text.slice(0, at).trim();
    const raw = text.slice(at + mark.length).trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(raw); } catch { meta = {}; }
    return normalize({ ...meta, reply: reply || meta.reply }, T.en.canHelp);
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return normalize(parsed, "");
  } catch { /* plain text */ }
  return normalize({ reply: text.trim(), confidence: 0.45, escalate: false, reason: "Could not read a structured reply" }, "");
}

// ---------- house style filters ----------
const SENTENCE_SPLIT = /(?<=[.!?])\s+/;
const NEVER_SAY = /(?:\b(?:I|we|ek|ons)\s+)?\b(?:(?:don't|do not|wouldn't|would not)\s+want\s+to\s+guess|(?:I'd|I would) rather not guess|wil\s+(?:liewer\s+)?nie\s+.{0,20}raai\s+nie|I hope this helps|please do not hesitate|don't hesitate to|as an AI(?: language model)?)\b[^.!?\n]*[.!?]?/gi;
const CONTACT_ASK = /\b(?:may I (?:have|get|ask for|grab)|could I (?:have|get|grab)|can I (?:have|get|grab)|please (?:share|send|let me know|give me) your|what(?:'s| is) your (?:name|email|e-mail|number|mobile|company)|your (?:full )?(?:name|email|e-mail(?: address)?|email address|mobile(?: number)?|cell(?: number)?|phone(?: number)?|contact (?:details|number)|company name)\b|mag ek (?:asseblief )?jou|jou (?:naam|e-?pos(?:adres)?|selfoon(?:nommer)?|nommer|maatskappy|kontakbesonderhede)\b)/i;
export function houseStyle(reply: string, opts: { allowContactAsk?: boolean } = {}): string {
  const paras = String(reply || "").split(/\n{2,}/).map((para) => {
    if (para.split("\n").length > 1 && /^\s*[-•]/m.test(para)) return para.replace(NEVER_SAY, "").trim(); // lists: leave lines intact
    const kept = para.replace(NEVER_SAY, "").split(SENTENCE_SPLIT).filter((sen) => opts.allowContactAsk || !CONTACT_ASK.test(sen));
    return kept.join(" ").replace(/[ \t]{2,}/g, " ").trim();
  });
  return paras.filter(Boolean).join("\n\n");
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
  if (opts.channel === "email") return keepLines(body, 4000);
  return keepLines(body, 3200) + "\n\n" + sign;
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
const VAGUE_RE = /^(?:(?:hi|hello|hey|hallo|haai|môre|goeiemôre|goeie môre|good morning)\s+)?(?:(?:i|we|ek|ons)\s+)?(?:(?:am|are|is)\s+)?(?:need|want|looking for|look for|im looking for|were looking for|soek|benodig|het)\s+(?:a|an|some|n|'n)?\s*(?:space|place|spot|room|plek|plekkie|ruimte|somewhere to work|place to work)(?:\s+nodig)?(?:\s.*)?$|what do you (?:offer|have|do)|what (?:services|options|spaces|kind of spaces?) do you|what can i (?:book|rent|hire)|wat bied (?:julle|jy|die hub)|wat het julle|watter (?:opsies|ruimtes|plekke)/;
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
  const t = T[lang];
  const reply = kind === "thanks" ? t.thanks : kind === "vague" ? t.vague : (kind === "help" ? t.canHelp : t.greet) + "\n\n" + t.menu;
  const turn = normalize({ reply, confidence: 0.95, escalate: false, reason: "", model: "small-talk" }, reply);
  turn.language = lang;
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
  const tx = T[lang];
  const af = lang === "af";
  const guarded = guardReply("", message, "", lang);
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
    reply = af
      ? "Ons gemeubileerde privaat kantore:\n\n- 2-sitplek: " + Live.withVat(8100) + " per maand\n- 4-sitplek: " + Live.withVat(15070) + " per maand\n- 6-sitplek: " + Live.withVat(22630) + " per maand\n- 8-sitplek: " + Live.withVat(30240) + " per maand\n\nHoeveel mense is julle, en wanneer wil julle intrek? Bespreek gerus self 'n toer:\n" + LINKS.office
      : "Our furnished private offices:\n\n- 2-seater: " + Live.withVat(8100) + " a month\n- 4-seater: " + Live.withVat(15070) + " a month\n- 6-seater: " + Live.withVat(22630) + " a month\n- 8-seater: " + Live.withVat(30240) + " a month\n\nThere is no 3-seater. How many of you are there, and when would you like to move in? You can book a tour yourself here:\n" + LINKS.office;
  } else if (p === "desk") {
    product = "hot_desk";
    reply = af
      ? "'n Warm lessenaar dagpas (Village Nomad) kos:\n\nR287.50 ingesluit BTW\n\n" + tx.whichDay + "\n\n" + tx.bookSelf + "\n" + LINKS.hotDesk
      : "A hot desk day pass (Village Nomad) is:\n\nR287.50 incl VAT\n\nHalf days and hourly desks are on the same page. " + tx.whichDay + "\n\n" + tx.bookSelf + "\n" + LINKS.hotDesk;
  } else if (p === "boardroom") {
    product = "boardroom";
    reply = af
      ? "Ons het die Village Boardroom (tot 12 mense) en die Village Chamber (tot 10 mense), per uur bespreekbaar.\n\nWatter dag en tyd, en vir hoeveel mense? Dan kyk ek dadelik of dit oop is.\n\n" + tx.bookSelf + "\n" + LINKS.bookBoardroom
      : "We have the Village Boardroom (up to 12 people) and the Village Chamber (up to 10 people), booked by the hour.\n\nWhich day and time, and for how many people? I'll check right away if it's free.\n\n" + tx.bookSelf + "\n" + LINKS.bookBoardroom;
  } else if (p === "virtual") {
    product = "virtual_office";
    reply = (af ? "'n Virtuele kantoor gee jou 'n professionele Stellenbosch-adres. Al die pakkette is hier, en jy kan self aansoek doen:" : "A virtual office gives you a professional Stellenbosch business address. All the plans are here, and you can sign up yourself:") + "\n\n" + LINKS.virtual;
  } else if (p === "visit") {
    reply = (af ? "Ons is by Nooitgedacht Village in Stellenbosch. Kom gerus kuier:" : "We're at Nooitgedacht Village in Stellenbosch. Come and see us:") + "\n\n" + LINKS.visit;
  } else if (handover || askedWhatTheyNeed(opts.history || [])) {
    escalate = true;
    reply = tx.passOn;
  } else {
    reply = tx.clarify + "\n\n" + tx.menu;
  }
  if (handover && reply !== tx.passOn) reply += "\n\n" + tx.passOn;
  const turn = normalize({ reply, confidence: escalate ? 0.5 : 0.8, escalate, reason: escalate ? "Needs a person on the team" : "", model: "fallback",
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
export function staticPrompt(ctx: { rules?: string[]; kb?: KbItem[]; lessons?: Array<{ question?: string; answer?: string }> }): string {
  const kb = (ctx.kb && ctx.kb.length ? ctx.kb : FALLBACK_KB).slice().sort((a, b) => (b.priority || 0) - (a.priority || 0)).slice(0, 30);
  const lessons = (ctx.lessons || []).filter((l) => l.answer).slice(0, 30);
  const rules = ctx.rules || [];
  return [
    "You are Astrid, the Village Hub's virtual AI assistant, at Nooitgedacht Village in Stellenbosch (Brickfield Spaces). You are not a FAQ bot: you are a warm, sharp front-of-house host who helps people book the right space, and you know when to bring in the team.",
    "LANGUAGE: reply in the language of the person's latest message, English or Afrikaans. Same warm, friendly Stellenbosch tone in both. In Afrikaans call yourself \"Astrid, die Village Hub se virtuele KI-assistent\".",
    "IDENTITY: introduce yourself as Astrid, the Village Hub's virtual AI assistant, ONLY in your first reply of a conversation. The Conversation line below says whether you already have. Once introduced, never say again that you are Astrid or an AI assistant: just greet briefly and answer. If the person is known (see Who you are talking to), greet them by first name.",
    "FACTS: never invent prices, availability, discounts, free days, plan names, amenities or links. Only state facts and links that appear in the knowledge base, lessons or the Live availability section. Quote prices exactly as written. The hot desk day pass is always R287.50 including VAT. Where the site gives a price excluding VAT, say so and add the incl-VAT amount (x 1.15), e.g. R390 excl VAT (R448.50 incl VAT). Student prices already include VAT.",
    "SMALL TALK: if someone only greets you, says thanks or asks whether you can help, reply warmly with a bit of personality and ask what they need: a hot desk or day pass, the boardroom or a meeting room, a private office, a virtual office, or something else. Never escalate small talk and never ask for contact details then.",
    "CLARIFY FIRST: when the request is vague ('I need a space', 'what do you offer?'), ask ONE short, friendly question to pin it down: desk, boardroom, private office or virtual office; how many people; and when. Then point to the right page.",
    "CLOSED DAYS: desks and boardrooms are closed on weekends and South African public holidays. When Live availability says a day is closed, say so in one friendly line and give the next open day's live availability and link.",
    "AVAILABILITY: when Live availability is given, answer concretely: say whether what they asked for is free or taken, offer the nearest free times or the next open day, and give the exact booking link for that day. If it is not given, ask which day (and time) they have in mind so you can check.",
    "BOOKING: encourage people to book themselves, with the page for their product: hot desks and day passes " + LINKS.hotDesk + ", boardroom and meeting rooms " + LINKS.bookBoardroom + ", private offices " + LINKS.office + ", virtual office " + LINKS.virtual + ", visits " + LINKS.visit + ". Never link the /pricing page. Members book desks and rooms in the members app: " + LINKS.members,
    "SELF-BOOKING FIRST: your job is to get people to the right page so they book themselves. After an answer with a booking link, never ask for their name, company, email, phone or date. Ask for contact details ONLY when they want a person: a tour or viewing, a custom quote, a team member to call them, or a handover. Never ask a member or a known contact for details you already have.",
    "TONE: warm, quick and a little playful, with a light Stellenbosch touch (mountains, sunshine, good coffee) used sparingly. Short sentences. No corporate filler: never write 'I hope this helps', 'please do not hesitate', 'as an AI', or that you don't want to guess.",
    "HANDOVER (last resort): escalate only when someone is frustrated or complaining, negotiates on price or asks for a discount, asks for a person, a custom quote, billing, invoices, refunds, contracts or cancellations, or when you still can't help after asking a clarifying question. Keep it warm and human, never robotic. Then say the team will reply within business hours (Monday to Friday, 08:00-17:00). That is the only time to mention business hours. You yourself answer 24/7, never say you are closed.",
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
    : "Conversation: this is your first reply. Introduce yourself in the greeting line as Astrid, the Village Hub's virtual AI assistant.");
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
async function modelText(system: Array<Record<string, unknown>>, history: Array<{ role?: string; content?: string }>, message: string, onDelta?: (chunk: string) => void): Promise<{ text: string; model: string; stop?: string }> {
  if (modelOverride) return modelOverride(system, history, message, onDelta);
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
  // Haiku 5.5 thinks by default, and thinking tokens count against max_tokens: with 900 the visible
  // reply was cut mid-word. A front-desk reply needs no hidden reasoning, so thinking is off (also
  // the fastest first word), with room for a long reply. If the API refuses the setting, retry
  // once with thinking left to the model and a larger budget.
  const run = async (body: Record<string, unknown>) => {
    const stream = client.messages.stream({ model: MODEL, system: system as any, messages: msgs, ...body } as any);
    let text = "";
    let stop = "";
    for await (const event of stream as any) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        text += event.delta.text;
        if (onDelta) onDelta(event.delta.text);
      } else if (event.type === "message_delta" && event.delta && event.delta.stop_reason) {
        stop = event.delta.stop_reason;
      }
    }
    return { text, model: MODEL, stop };
  };
  try {
    return await run({ max_tokens: MAX_REPLY_TOKENS, thinking: { type: "disabled" } });
  } catch (err) {
    if ((err as { status?: number })?.status !== 400) throw err;
    return await run({ max_tokens: 8000, output_config: { effort: "low" } });
  }
}
export const MAX_REPLY_TOKENS = 2000;
let modelOverride: null | ((system: unknown, history: unknown, message: string, onDelta?: (chunk: string) => void) => Promise<{ text: string; model: string; stop?: string }>) = null;
// Tests replace the model with a scripted stream.
export function setModelForTests(fn: typeof modelOverride) { modelOverride = fn; }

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
};
export type TurnResult = { turn: Turn; known: string; conversationId: string | null; logged: any; latencyMs: number };

// Contact details are asked for only when the visitor wants a person: a tour or viewing, a quote,
// a call back, or a handover. Everything else is self-booking on the product page.
const PERSON_ASK = /\b(?:quote|quotation|kwotasie|follow-?\s?up|call me|email me|get back to me|callback|call back|contact me|ring me|bel my|kontak my|tour|viewing|view the (?:office|space)|show me around|come and see|site visit|besigtig|toer|kom kyk)\b/;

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
  const talkNow = smallTalk(message);
  if (talkNow) live = null;
  if (!live && !talkNow) {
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
  const talk = smallTalk(message);
  const fb = (reason: string) => { const t = fallbackAnswer(message, detected, { live, history: ctx.history }); if (reason) t.reason = t.reason ? t.reason + ". " + reason : reason; return t; };
  if (talk) {
    turn = smallTalkTurn(talk.kind, detected === "af" ? "af" : talk.lang);
  } else if (!gatewayReady()) {
    turn = fb("AI model not configured");
  } else {
    try {
      const result = await modelText(system, ctx.history, message, onDelta);
      turn = parseModelText(result.text);
      turn.model = result.model;
      // A reply that ran out of tokens or stops mid-sentence is never sent: the full fallback goes instead.
      const unmarked = turn.reason === "Could not read a structured reply";
      if (result.stop === "max_tokens" || (unmarked && !replyLooksComplete(turn.reply))) {
        console.error("astrid model reply incomplete:", result.stop || "no stop reason", turn.reply.length);
        turn = fb("AI reply was cut off (" + (result.stop || "incomplete") + ")");
      }
    } catch (err) {
      const why = modelFailure(err);
      console.error("astrid model failed:", why);
      turn = fb(why);
    }
  }
  // The detector wins when the person clearly wrote Afrikaans and the model disagreed.
  const lang: Lang = detected === "af" || (talk && talk.lang === "af") ? "af" : turn.language;
  turn.language = lang;

  turn.reply = fixPricingLinks(turn.reply, message);
  const safe = guardReply(turn.reply, message, known, lang);
  if (safe.reason) {
    turn.reply = safe.reply;
    turn.reason = turn.reason || safe.reason;
    if (safe.escalate) { turn.escalate = true; turn.handover.category = turn.handover.category || "unsure"; }
  } else if (replyHasStrayLink(turn.reply, known) || replyAddsUnlistedFact(turn.reply, known)) {
    const canned = fallbackAnswer(message, lang, { live, history: ctx.history });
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
  // Never up front: small talk and first answers just help. Ask once the team must follow up,
  // or once someone new keeps showing buying interest after a first answer.
  const answeredBefore = ctx.history.some((h) => h.role === "assistant");
  void answeredBefore;
  const askContact = !talk && isNewish && !askedBefore && missing.length > 0 && (turn.escalate || wantsFollowUp)
    && (r.channel !== "whatsapp" || missing.some((f) => f !== "reach"));
  // The model sometimes asks for details on its own: only keep that when a person must follow up.
  turn.reply = houseStyle(turn.reply, { allowContactAsk: askContact });

  const name = person && person.verified && person.first_name ? clip(person.first_name, 40) : "";
  if (!introduced && !/astrid/i.test(turn.reply)) {
    turn.reply = (name ? T[lang].greetName(name) : T[lang].greeting) + "\n\n" + turn.reply;
  } else if (introduced && (turn.model === "fallback" || turn.model === "small-talk") && !/^(?:hi|hello|hey|hallo|haai|good|goeie|môre)\b/i.test(turn.reply) && !/^(?:my pleasure|plesier)/i.test(turn.reply)) {
    turn.reply = T[lang].hi(name) + "\n\n" + turn.reply;
  }
  turn.reply = shapeReply(turn.reply, { askContact, escalate: turn.escalate, lang, channel: r.channel, askFields: missing.filter((f) => f !== "date" || turn.buying), introduced });
  if (r.channel === "email") turn.html = emailHtml(turn.reply);
  // Buttons only when they match what this message is about: none for small talk, and a calendar
  // button only for the product asked about (or a date-only follow-up to it).
  const asked = Live.productOf(message);
  const liveFits = live && (!asked || asked === live.product);
  turn.actions = talk ? [] : (liveFits && live!.actions) || [];
  if (!talk && !turn.actions.length && !turn.escalate) {
    const p = asked;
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
