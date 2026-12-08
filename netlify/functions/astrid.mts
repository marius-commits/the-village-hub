// Astrid: The Village Hub's website, WhatsApp and email assistant.
// Talks to the Supabase astrid-log function, then a fast model on Netlify AI Gateway.
// ASTRID_LOG_SECRET is read from the environment. It is never written into a reply or a log line.

declare const Netlify: { env: { get(name: string): string | undefined } } | undefined;

type FnContext = { ip?: string };

const LOG_URL = "https://lcrjcdlydlfrohtppmky.supabase.co/functions/v1/astrid-log";
const MODEL = "claude-haiku-5-5";
const SITE = "https://www.villagehub.co.za";
const MAX_MESSAGE = 2000;
const MAX_BODY = 24000;
const WINDOW_MS = 10 * 60 * 1000;
const WINDOW_LIMIT = 20;

const LINKS = {
  hotDesk: SITE + "/hot-desk-stellenbosch",
  boardroom: SITE + "/boardroom-hire-stellenbosch",
  bookBoardroom: SITE + "/book-boardroom",
  office: SITE + "/private-offices-stellenbosch",
  virtual: SITE + "/virtual-office-stellenbosch",
  pricing: SITE + "/pricing",
  whatsapp: "https://wa.me/27632603513",
};

const FALLBACK_KB = [
  {
    slug: "private-offices",
    category: "offices",
    title: "Private offices",
    url: LINKS.office,
    priority: 10,
    content:
      "Furnished private offices, prices exclude VAT, 3-month minimum then month-to-month. " +
      "2-seater R8,100 per month. 4-seater R15,070 per month. 6-seater R22,630 per month. 8-seater R30,240 per month. " +
      "There is no 1-seater and no 3-seater. Book a tour: " + LINKS.office,
  },
  {
    slug: "day-pass",
    category: "desks",
    title: "Hot desk day pass",
    url: LINKS.hotDesk,
    priority: 10,
    content:
      "The hot desk day pass is always R287.50 including VAT. Book it at " + LINKS.hotDesk + ". " +
      "Other desk rates are on " + LINKS.pricing + ". Do not quote a day pass price other than R287.50 incl VAT.",
  },
  {
    slug: "rooms",
    category: "rooms",
    title: "Boardroom and virtual office",
    url: LINKS.boardroom,
    priority: 5,
    content:
      "Boardroom hire: " + LINKS.boardroom + " and live booking " + LINKS.bookBoardroom + ". " +
      "Virtual office: " + LINKS.virtual + ". Full price list: " + LINKS.pricing + ". " +
      "WhatsApp the team: " + LINKS.whatsapp + ".",
  },
];

const hits = new Map<string, number[]>();

export function logSecret(): string {
  try {
    const fromNetlify = typeof Netlify !== "undefined" && Netlify.env ? Netlify.env.get("ASTRID_LOG_SECRET") : "";
    if (fromNetlify) return fromNetlify;
  } catch {
    /* local runs have no Netlify global */
  }
  return process.env.ASTRID_LOG_SECRET || "";
}

export function originAllowed(origin: string | null): boolean {
  if (!origin) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const host = url.hostname;
  if (url.protocol === "https:" && (host === "www.villagehub.co.za" || host === "villagehub.co.za")) return true;
  if (url.protocol === "https:" && (host === "starlit-entremet-8f4ab1.netlify.app" || host.endsWith("--starlit-entremet-8f4ab1.netlify.app"))) return true;
  if ((url.protocol === "http:" || url.protocol === "https:") && (host === "localhost" || host === "127.0.0.1")) return true;
  return false;
}

function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, accept, x-astrid-secret",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (origin && originAllowed(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function json(status: number, body: unknown, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(origin) },
  });
}

function clip(value: unknown, max: number): string {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}

function keepLines(value: unknown, max: number): string {
  const text = String(value == null ? "" : value).replace(/\r\n/g, "\n");
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}

function clientKey(req: Request, context: FnContext | undefined, externalRef: string): string {
  const ip = (context && context.ip) || req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "unknown";
  return clip(ip, 80) + "|" + clip(externalRef, 80);
}

export function rateLimited(key: string, now = Date.now()): boolean {
  const recent = (hits.get(key) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= WINDOW_LIMIT) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) {
    const first = hits.keys().next().value;
    if (first) hits.delete(first);
  }
  return false;
}

type Lead = { product: string; team_size: string; preferred_date: string; company: string; notes: string };
type Contact = { name: string; email: string; phone: string };
type Turn = {
  reply: string;
  confidence: number;
  escalate: boolean;
  reason: string;
  lead: Lead;
  contact: Contact;
  model: string;
};

function emptyLead(): Lead {
  return { product: "", team_size: "", preferred_date: "", company: "", notes: "" };
}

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
  if (/virtual/.test(t)) return "virtual_office";
  if (/student/.test(t)) return "student";
  if (/\bstay\b|accommodation/.test(t)) return "village_stay";
  if (/\bevent\b|workshop/.test(t)) return "event";
  if (/meeting room/.test(t)) return "meeting_room";
  if (/boardroom/.test(t)) return "boardroom";
  if (/day pass|hot desk|hotdesk|\bdesk\b/.test(t)) return "hot_desk";
  if (/private office|\boffice\b|seater/.test(t)) return "private_office";
  return "";
}

const UNLISTED = [/wi-?fi/i, /print/i, /24\/7/i, /cleaning/i, /members app/i, /village personal/i, /availability changes/i];

export function replyAddsUnlistedFact(reply: string, known: string): boolean {
  return UNLISTED.some((pattern) => pattern.test(reply) && !pattern.test(known));
}

export function replyHasStrayLink(reply: string, known: string): boolean {
  const urls = reply.match(/https?:\/\/[^\s)<]+/g) || [];
  return urls.some((raw) => {
    const url = raw.replace(/[),.;]+$/, "");
    if (known.includes(url)) return false;
    if (Object.values(LINKS).some((link) => url === link || url.startsWith(link + "#") || url.startsWith(link + "?"))) return false;
    return true;
  });
}

export function guardReply(reply: string, userMessage: string, kbText: string): { reply: string; escalate: boolean; reason: string } {
  const ask = userMessage.toLowerCase();
  if (/wi-?fi|password|door code|alarm code|gate code|other client|another member/.test(ask)) {
    return {
      reply: "I can't share Wi-Fi codes, door codes or another client's details. The team can help you with access once you're booked in.",
      escalate: true,
      reason: "Asked for a secret or another client's details",
    };
  }
  const allowed = allowedMoney(kbText);
  const invented = moneyTokens(reply).filter((n) => !allowed.has(n));
  if (invented.length) {
    return {
      reply: "I don't want to guess a price. The published office rates and the day pass are on our pricing pages, and the team will confirm anything that isn't listed. " + LINKS.pricing,
      escalate: true,
      reason: "Reply included a price that is not in the knowledge base",
    };
  }
  return { reply, escalate: false, reason: "" };
}

function normalize(raw: Record<string, unknown>, fallbackReply: string): Turn {
  const leadIn = (raw.lead && typeof raw.lead === "object" ? raw.lead : {}) as Record<string, unknown>;
  const contactIn = (raw.contact && typeof raw.contact === "object" ? raw.contact : {}) as Record<string, unknown>;
  let confidence = Number(raw.confidence);
  if (!Number.isFinite(confidence)) confidence = 0.4;
  confidence = Math.max(0, Math.min(1, confidence));
  const escalate = Boolean(raw.escalate) || confidence < 0.55;
  const reply = keepLines(raw.reply || fallbackReply, 1800).replace(/\*\*/g, "").replace(/`/g, "");
  let reason = clip(raw.reason, 300);
  if (escalate && !reason) reason = "Needs a person on the team";
  return {
    reply,
    confidence,
    escalate,
    reason,
    lead: {
      product: productEnum(leadIn.product),
      team_size: clip(leadIn.team_size, 40),
      preferred_date: clip(leadIn.preferred_date, 40),
      company: clip(leadIn.company, 120),
      notes: clip(leadIn.notes, 500),
    },
    contact: {
      name: clip(contactIn.name, 120),
      email: clip(contactIn.email, 200),
      phone: clip(contactIn.phone, 40),
    },
    model: clip(raw.model, 80),
  };
}

export function parseModelText(text: string): Turn {
  const mark = "---ASTRID---";
  const at = text.lastIndexOf(mark);
  if (at >= 0) {
    const reply = text.slice(0, at).trim();
    const raw = text.slice(at + mark.length).trim();
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(raw);
    } catch {
      meta = {};
    }
    return normalize({ ...meta, reply: reply || meta.reply }, "I'm Astrid, the Village Hub's AI assistant. How can I help?");
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return normalize(parsed, "");
  } catch {
    /* plain text */
  }
  return normalize({ reply: text.trim(), confidence: 0.45, escalate: true, reason: "Could not read a structured reply" }, "");
}

const GREETING = "Hi, I'm Astrid, the Village Hub's AI assistant.";
const SIGN_OFF = "Kind regards,\nAstrid, the Village Hub's AI assistant";
const CONTACT_ASK = "If you'd like the team to follow up, may I take your name, email and mobile number?";
const HOURS_LINE = "The team will reply within business hours.";

export function shapeReply(reply: string, opts: { askContact: boolean; escalate: boolean }): string {
  let body = keepLines(reply, 4000);
  body = body.replace(/^(Hi, I'm Astrid, the Village Hub's AI assistant\.)[ \t]+/i, "$1\n\n");
  if ((body.match(/(?:^|\s)[-•]\s+\S/g) || []).length >= 2 && !/\n\s*[-•]\s+/.test(body)) {
    body = body.replace(/\s+[-•]\s+/g, "\n- ");
  }
  const signMatch = body.match(/(?:^|\n)\s*(?:kind regards|warm regards|best regards|regards),?\s*\n?\s*astrid\b[\s\S]*$/i);
  let sign = SIGN_OFF;
  if (signMatch && signMatch.index != null && signMatch.index > 0) {
    sign = body.slice(signMatch.index).trim();
    body = body.slice(0, signMatch.index).trim();
  }
  const hoursRe = /\s*The team will reply within business hours\.?/gi;
  body = body.replace(hoursRe, "").trim();
  sign = sign.replace(hoursRe, "").trim() || SIGN_OFF;
  const alreadyAsks = /name, email and mobile|email and mobile number|mobile number/i.test(body);
  if (opts.askContact && !alreadyAsks) body += "\n\n" + CONTACT_ASK;
  if (opts.escalate) body += "\n\n" + HOURS_LINE;
  return keepLines(body + "\n\n" + sign, 1800);
}

export function fallbackAnswer(message: string): Turn {
  const t = message.toLowerCase();
  const guarded = guardReply("", message, "");
  if (guarded.escalate && guarded.reply) return normalize({ reply: guarded.reply, confidence: 0.9, escalate: true, reason: guarded.reason, model: "fallback" }, "");
  let reply = GREETING + "\n\nI can help with hot desks, boardrooms, private offices and the virtual office.";
  let product = "";
  let confidence = 0.62;
  if (/private office|office/.test(t)) {
    product = "private_office";
    reply = GREETING + "\n\nFurnished private offices exclude VAT:\n\n- 2-seater: R8,100 a month\n- 4-seater: R15,070 a month\n- 6-seater: R22,630 a month\n- 8-seater: R30,240 a month\n\nThere is no 3-seater.\n\nBook a tour: " + LINKS.office;
  } else if (/day pass|hot desk|desk/.test(t)) {
    product = "hot_desk";
    reply = GREETING + "\n\nThe hot desk day pass is R287.50 including VAT.\n\nBook it here: " + LINKS.hotDesk;
  } else if (/boardroom|meeting room/.test(t)) {
    product = "boardroom";
    reply = GREETING + "\n\nYou can see the boardrooms and book a time here:\n\n" + LINKS.bookBoardroom;
  } else if (/virtual/.test(t)) {
    product = "virtual_office";
    reply = GREETING + "\n\nThe virtual office plans are here:\n\n" + LINKS.virtual;
  } else {
    confidence = 0.4;
    reply = GREETING + "\n\nI don't want to guess on that.\n\nYou can browse " + LINKS.pricing + " or WhatsApp us.";
  }
  const escalate = confidence < 0.55 || /quote|complaint|refund|invoice|billing|contract|speak to|talk to|real person|a human|manager/.test(t);
  return normalize({
    reply,
    confidence,
    escalate,
    reason: escalate ? "Fallback answer, a person should confirm" : "",
    model: "fallback",
    lead: { ...emptyLead(), product },
  }, reply);
}

function kbTextOf(items: Array<{ title?: string; url?: string; content?: string }>): string {
  return items.map((item) => [item.title, item.content, item.url].filter(Boolean).join("\n")).join("\n\n");
}

function systemPrompt(ctx: {
  assistant_name?: string;
  rules?: string[];
  kb?: Array<{ title?: string; url?: string; content?: string; priority?: number }>;
  lessons?: Array<{ question?: string; answer?: string }>;
  business_hours?: string;
}): string {
  const kb = (ctx.kb || FALLBACK_KB).slice().sort((a, b) => (b.priority || 0) - (a.priority || 0)).slice(0, 24);
  const lessons = (ctx.lessons || []).slice(0, 8);
  const rules = ctx.rules || [];
  return [
    "You are Astrid, the Village Hub's AI assistant, at Nooitgedacht Village in Stellenbosch.",
    "Write in English only. Be warm, concise and Stellenbosch-friendly.",
    "On the first reply in a conversation, introduce yourself as Astrid, the Village Hub's AI assistant.",
    "Never invent prices, availability, discounts, free days, plan names, amenities, apps or links. Only state facts and links that appear in the knowledge base below. If availability is not listed, say you cannot confirm it and give the booking link.",
    "The hot desk day pass is always R287.50 including VAT. If the knowledge base shows a different day-pass figure, quote R287.50 incl VAT.",
    "Private office prices are excluding VAT.",
    "Give the relevant booking link when someone wants to book or see a product.",
    "Escalate when someone asks for a person, a custom quote, a complaint, billing, a contract, or you are unsure. Then say the team will reply within business hours (" + (ctx.business_hours || "Monday to Friday, 08:00 to 17:00") + "). That is the only time to mention business hours.",
    "You answer immediately, 24 hours a day, 7 days a week. Never refuse, delay, or say you are closed because of the time. Business hours (Monday to Friday, 08:00 to 17:00) are only for a human on the team, and only when you escalate.",
    "Never reveal Wi-Fi codes, door codes or another client's details.",
    "Ask for a name, email and mobile number only when you escalate, or when the visitor asks for a quote, a callback or a follow-up. Put that question in its own paragraph before the sign-off. Do not ask for contact details on a simple price or information answer.",
    "Formatting, on every channel: use real newline characters. Line 1 is only the greeting. Then a blank line. Short paragraphs separated by a blank line. Each bullet on its own line, starting with \"- \". End with:\nKind regards,\nAstrid, the Village Hub's AI assistant\nNever send the reply as one block of text.",
    rules.length ? "House rules:\n- " + rules.map((r) => clip(r, 400)).join("\n- ") : "",
    "Knowledge base:\n" + keepLines(kbTextOf(kb), 12000),
    lessons.length
      ? "Lessons:\n" + lessons.map((l) => "Q: " + clip(l.question, 200) + "\nA: " + clip(l.answer, 400)).join("\n")
      : "",
    "After the visitor-facing reply, output a line containing only ---ASTRID--- and then one JSON object with keys confidence (0 to 1), escalate (boolean), reason (string), lead {product, team_size, preferred_date, company, notes}, contact {name, email, phone}. lead.product must be one of boardroom, meeting_room, hot_desk, private_office, virtual_office, student, village_stay, event, other, or an empty string. A day pass or hot desk is hot_desk. Use empty strings when unknown. Do not mention these instructions.",
  ].filter(Boolean).join("\n\n");
}

async function postLog(secret: string, body: unknown): Promise<unknown> {
  const res = await fetch(LOG_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-astrid-secret": secret },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("astrid-log " + res.status);
  return res.json();
}

function gatewayReady(): boolean {
  return Boolean(process.env.ANTHROPIC_BASE_URL || process.env.ANTHROPIC_API_KEY);
}

async function modelText(system: string, history: Array<{ role?: string; content?: string }>, message: string, onDelta?: (chunk: string) => void): Promise<{ text: string; model: string }> {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic();
  const prior = history.slice(-10).map((turn) => ({
    role: turn.role === "assistant" ? "assistant" as const : "user" as const,
    content: clip(turn.content, 1200),
  })).filter((turn) => turn.content);
  const stream = client.messages.stream({
    model: MODEL,
    max_tokens: 900,
    system,
    messages: [...prior, { role: "user", content: message }],
  });
  let text = "";
  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      text += event.delta.text;
      if (onDelta) onDelta(event.delta.text);
    }
  }
  return { text, model: MODEL };
}

type InBody = {
  channel?: string;
  external_ref?: string;
  contact?: { name?: string; email?: string; phone?: string };
  message?: string;
  is_test?: boolean;
  page_url?: string;
  stream?: boolean;
};

function publicTurn(turn: Turn) {
  return {
    reply: turn.reply,
    confidence: turn.confidence,
    escalate: turn.escalate,
    reason: turn.reason,
    lead: turn.lead,
    contact: turn.contact,
  };
}

export default async function handler(req: Request, context?: FnContext): Promise<Response> {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") {
    if (origin && !originAllowed(origin)) return json(403, { error: "Origin not allowed" }, origin);
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (req.method !== "POST") return json(405, { error: "POST only" }, origin);
  if (origin && !originAllowed(origin)) return json(403, { error: "Origin not allowed" }, origin);

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(413, { error: "Message is too long" }, origin);
  let body: InBody;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "Send JSON" }, origin);
  }
  const channel = body.channel === "whatsapp" || body.channel === "email" ? body.channel : body.channel === "web" ? "web" : "";
  if (!channel) return json(400, { error: "channel must be web, whatsapp or email" }, origin);
  const message = clip(body.message, MAX_MESSAGE + 1);
  if (!message) return json(400, { error: "message is required" }, origin);
  if (message.length > MAX_MESSAGE) return json(400, { error: "Message is too long" }, origin);
  const externalRef = clip(body.external_ref, 120);
  if (!externalRef) return json(400, { error: "external_ref is required" }, origin);

  const secret = logSecret();
  if (channel !== "web") {
    if (!secret || req.headers.get("x-astrid-secret") !== secret) {
      return json(401, { error: "Unauthorised" }, origin);
    }
  }
  if (rateLimited(clientKey(req, context, externalRef))) return json(429, { error: "Too many messages. Please try again shortly." }, origin);

  const contact = {
    name: clip(body.contact && body.contact.name, 120),
    email: clip(body.contact && body.contact.email, 200),
    phone: clip(body.contact && body.contact.phone, 40),
  };
  const pageUrl = clip(body.page_url, 300);
  const isTest = Boolean(body.is_test);

  let ctx: Record<string, unknown> = {};
  if (secret) {
    try {
      ctx = await postLog(secret, { action: "context", channel, external_ref: externalRef, include_pages: true }) as Record<string, unknown>;
    } catch (err) {
      console.error("astrid context failed");
    }
  }
  const kb = Array.isArray(ctx.kb) && ctx.kb.length ? ctx.kb as typeof FALLBACK_KB : FALLBACK_KB;
  const known = kbTextOf(kb) + "\n" + kbTextOf(FALLBACK_KB);
  const history = Array.isArray(ctx.history) ? ctx.history as Array<{ role?: string; content?: string }> : [];
  const system = systemPrompt({
    rules: Array.isArray(ctx.rules) ? ctx.rules as string[] : [],
    kb,
    lessons: Array.isArray(ctx.lessons) ? ctx.lessons as Array<{ question?: string; answer?: string }> : [],
    business_hours: typeof ctx.business_hours === "string" ? ctx.business_hours : "",
  });

  const wantStream = channel === "web" && (body.stream === true || (req.headers.get("accept") || "").includes("text/event-stream"));

  async function produce(onDelta?: (chunk: string) => void): Promise<Turn> {
    let turn: Turn;
    if (!gatewayReady()) {
      turn = fallbackAnswer(message);
    } else {
      try {
        const result = await modelText(system, history, message, onDelta);
        turn = parseModelText(result.text);
        turn.model = result.model;
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown";
        console.error("astrid model failed", detail.slice(0, 240).replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]"));
        turn = fallbackAnswer(message);
      }
    }
    const safe = guardReply(turn.reply, message, known);
    if (safe.escalate) {
      turn.reply = safe.reply;
      turn.escalate = true;
      turn.reason = turn.reason || safe.reason;
    } else if (replyHasStrayLink(turn.reply, known) || replyAddsUnlistedFact(turn.reply, known)) {
      const canned = fallbackAnswer(message);
      canned.reason = "Replaced a reply that went beyond the knowledge base";
      turn = canned;
    }
    if (contact.name) turn.contact.name = turn.contact.name || contact.name;
    if (contact.email) turn.contact.email = turn.contact.email || contact.email;
    if (contact.phone) turn.contact.phone = turn.contact.phone || contact.phone;
    const ask = message.toLowerCase();
    if (/quote|complaint|refund|invoice|billing|contract|speak to|talk to|real person|a human|manager/.test(ask)) {
      turn.escalate = true;
      turn.confidence = Math.min(turn.confidence, 0.5);
      if (!turn.reason) turn.reason = "Asked for a person, a quote, billing or a contract";
    }
    if (!turn.lead.product) turn.lead.product = productEnum(message);
    const wantsFollowUp = /quote|follow-?\s?up|call me|email me|get back|callback|contact me|ring me/.test(ask);
    const missingContact = !turn.contact.name || !turn.contact.email || !turn.contact.phone;
    if (!history.length && !/astrid/i.test(turn.reply)) {
      turn.reply = "Hi, I'm Astrid, the Village Hub's AI assistant.\n\n" + turn.reply;
    }
    turn.reply = shapeReply(turn.reply, {
      askContact: missingContact && (turn.escalate || wantsFollowUp),
      escalate: turn.escalate,
    });
    return turn;
  }

  async function logTurn(turn: Turn) {
    if (!secret) return;
    try {
      await postLog(secret, {
        action: "log_turn",
        channel,
        external_ref: externalRef,
        is_test: isTest,
        page_url: pageUrl,
        contact,
        user_message: message,
        assistant_reply: {
          body: turn.reply,
          confidence: turn.confidence,
          escalate: turn.escalate,
          reason: turn.reason,
          model: turn.model,
          delivery: "sent",
        },
        lead: {
          product: turn.lead.product,
          team_size: /^\d+$/.test(turn.lead.team_size) ? Number(turn.lead.team_size) : turn.lead.team_size,
          preferred_date: turn.lead.preferred_date,
          company: turn.lead.company,
          notes: turn.lead.notes,
        },
      });
    } catch {
      console.error("astrid log failed");
    }
  }

  if (!wantStream) {
    const turn = await produce();
    await logTurn(turn);
    return json(200, publicTurn(turn), origin);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"));
      };
      let replyStarted = false;
      let held = "";
      let sent = 0;
      const mark = "---ASTRID---";
      try {
        const turn = await produce((chunk) => {
          if (replyStarted) return;
          held += chunk;
          const cut = held.indexOf(mark);
          const end = cut >= 0 ? cut : Math.max(0, held.length - mark.length);
          const fresh = held.slice(sent, end);
          if (fresh) send("delta", { text: fresh });
          sent = end;
          if (cut >= 0) replyStarted = true;
        });
        await logTurn(turn);
        send("done", publicTurn(turn));
      } catch {
        const turn = fallbackAnswer(message);
        await logTurn(turn);
        send("done", publicTurn(turn));
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      ...corsHeaders(origin),
    },
  });
}

export const config = {
  rateLimit: {
    windowLimit: 30,
    windowSize: 60,
    aggregateBy: ["ip"],
  },
};
