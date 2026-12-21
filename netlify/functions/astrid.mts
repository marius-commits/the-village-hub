// Astrid: The Village Hub's website, WhatsApp and email assistant. HTTP entry point.
//
// POST /.netlify/functions/astrid
//   web       public, origin-checked, rate-limited. Streams Server-Sent Events when asked:
//             "delta" events carry reply text as the model writes it, "done" carries the
//             final shaped reply plus booking actions. The turn is logged after "done".
//   whatsapp  server-to-server only (x-astrid-secret). Returns JSON.
//   email     server-to-server only (x-astrid-secret). Returns JSON with reply_html.
//
// The engine is in _astrid_core.mts. Nothing here sends a message to a client: WhatsApp and
// email replies are drafts until staff approve them (SUGGEST mode) unless Marius has switched
// that channel to auto in the command centre.

import {
  runTurn, logSecret, clip,
  guardReply, parseModelText, shapeReply, fallbackAnswer, productEnum, replyAddsUnlistedFact, replyHasStrayLink, emailHtml,
  type Turn,
} from "./_astrid_core.mts";

export { logSecret, guardReply, parseModelText, shapeReply, fallbackAnswer, productEnum, replyAddsUnlistedFact, replyHasStrayLink, emailHtml };

type FnContext = { ip?: string };

const MAX_MESSAGE = 2000;
const MAX_BODY = 24000;
const MAX_BODY_WITH_FILE = 6_500_000;
const WINDOW_MS = 10 * 60 * 1000;
const WINDOW_LIMIT = 20;
const hits = new Map<string, number[]>();

export function originAllowed(origin: string | null): boolean {
  if (!origin) return false;
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  const host = url.hostname;
  if (url.protocol === "https:" && (host === "www.villagehub.co.za" || host === "villagehub.co.za")) return true;
  if (url.protocol === "https:" && (host === "starlit-entremet-8f4ab1.netlify.app" || host.endsWith("--starlit-entremet-8f4ab1.netlify.app"))) return true;
  if ((url.protocol === "http:" || url.protocol === "https:") && (host === "localhost" || host === "127.0.0.1")) return true;
  return false;
}

// Escalation emails link to the command centre on the same deploy that answered.
export function adminBaseOf(reqUrl: string): string {
  try {
    const u = new URL(reqUrl);
    if (u.protocol === "https:" && originAllowed(u.origin) && u.hostname !== "villagehub.co.za") return u.origin;
  } catch { /* fall through */ }
  return "https://www.villagehub.co.za";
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

function clientKey(req: Request, context: FnContext | undefined, externalRef: string): string {
  const ip = (context && context.ip) || req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "unknown";
  return clip(ip, 80) + "|" + clip(externalRef, 80);
}

async function limited(key: string): Promise<boolean> {
  if (rateLimited(key)) return true;
  try {
    const { default: L } = await import("./_lib.js");
    if (!L.configured()) return false;
    const hour = new Date().toISOString().slice(0, 13);
    const bucket = encodeURIComponent(key.slice(0, 60) + ":" + hour);
    const rows = await L.selectRows("astrid_rate_hits", `bucket=eq.${bucket}&select=hits&limit=1`);
    const count = rows && rows[0] ? Number(rows[0].hits) : 0;
    if (count >= WINDOW_LIMIT) return true;
    await L.sb("/rest/v1/astrid_rate_hits?on_conflict=bucket", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ bucket: decodeURIComponent(bucket), hits: count + 1, window_start: new Date().toISOString() }),
    });
  } catch { /* memory limit above still applies */ }
  return false;
}

// WhatsApp has no browser to hand the booking draft back each turn (the website widget does),
// so the server keeps it per conversation in astrid_drafts. A draft older than 6 hours is dropped.
const DRAFT_TTL_MS = 6 * 3600_000;
export async function loadDraft(externalRef: string): Promise<Record<string, unknown> | null> {
  try {
    const { default: L } = await import("./_lib.js");
    if (!L.configured()) return null;
    const rows = await L.selectRows("astrid_drafts", `external_ref=eq.${encodeURIComponent(externalRef)}&select=draft,updated_at&limit=1`);
    const row = rows && rows[0];
    if (!row || !row.draft || typeof row.draft !== "object") return null;
    if (Date.now() - new Date(row.updated_at).getTime() > DRAFT_TTL_MS) return null;
    return row.draft as Record<string, unknown>;
  } catch { return null; }
}
export async function saveDraft(externalRef: string, draft: Record<string, unknown> | null): Promise<void> {
  try {
    const { default: L } = await import("./_lib.js");
    if (!L.configured()) return;
    await L.sb("/rest/v1/astrid_drafts?on_conflict=external_ref", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ external_ref: externalRef, draft, updated_at: new Date().toISOString() }),
    });
  } catch (e) { console.error("astrid draft save failed", String(e).slice(0, 200)); }
}

export function rateLimited(key: string, now = Date.now()): boolean {
  const recent = (hits.get(key) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= WINDOW_LIMIT) { hits.set(key, recent); return true; }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) {
    const first = hits.keys().next().value;
    if (first) hits.delete(first);
  }
  return false;
}

export function previewChannelTest(url: string, wantsTest: boolean): boolean {
  if (!wantsTest) return false;
  const ctx = String(process.env.CONTEXT || "");
  // Netlify sets CONTEXT=production on the live site. This path is deploy previews,
  // branch deploys, and local dev only. A production context is refused even if the URL looks like a preview.
  if (ctx === "production") return false;
  if (ctx && ctx !== "deploy-preview" && ctx !== "branch-deploy" && ctx !== "dev") return false;
  try {
    const parsed = new URL(url);
    if (parsed.searchParams.get("astrid_test") !== "1") return false;
    const host = parsed.hostname;
    return host === "localhost" || host === "127.0.0.1" || host.endsWith("--starlit-entremet-8f4ab1.netlify.app");
  } catch { return false; }
}

export function webTestAllowed(origin: string | null, wantsTest: boolean): boolean {
  if (!wantsTest || !origin) return false;
  try {
    const host = new URL(origin).hostname;
    return host === "localhost" || host === "127.0.0.1" || host.endsWith("--starlit-entremet-8f4ab1.netlify.app");
  } catch { return false; }
}

function safeEqual(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let o = 0;
  for (let i = 0; i < a.length; i++) o |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return o === 0;
}

type InBody = {
  channel?: string;
  external_ref?: string;
  contact?: { name?: string; email?: string; phone?: string };
  message?: string;
  subject?: string;
  is_test?: boolean;
  alert_on_test?: boolean;
  page_url?: string;
  stream?: boolean;
  delivery?: string;
  source_ref?: string;
  intro_shown?: boolean;
  draft?: Record<string, unknown> | null;
  files?: Array<{ name?: string; mime?: string; type?: string; data?: string }>;
};

function publicTurn(turn: Turn, extra: Record<string, unknown> = {}) {
  return {
    reply: turn.reply,
    reply_html: turn.html,
    language: turn.language,
    confidence: turn.confidence,
    escalate: turn.escalate,
    reason: turn.reason,
    actions: turn.actions,
    lead: turn.lead,
    contact: turn.contact,
    ...extra,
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
  if (raw.length > MAX_BODY_WITH_FILE) return json(413, { error: "Message is too long" }, origin);
  let body: InBody;
  try { body = JSON.parse(raw); } catch { return json(400, { error: "Send JSON" }, origin); }
  const channel = body.channel === "whatsapp" || body.channel === "email" ? body.channel : body.channel === "web" ? "web" : "";
  if (!channel) return json(400, { error: "channel must be web, whatsapp or email" }, origin);
  let message = clip(body.message, MAX_MESSAGE + 1);
  const files = Array.isArray(body.files) ? body.files.filter((f) => f && typeof f.name === "string" && typeof f.data === "string" && f.data.length < 6_000_000).slice(0, 3) : [];
  if (raw.length > MAX_BODY && !files.length) return json(413, { error: "Message is too long" }, origin);
  if (!message) return json(400, { error: "message is required" }, origin);
  if (message.length > MAX_MESSAGE) return json(400, { error: "Message is too long" }, origin);
  const externalRef = clip(body.external_ref, 120);
  if (!externalRef) return json(400, { error: "external_ref is required" }, origin);

  const secret = logSecret();
  const trusted = Boolean(secret) && safeEqual(req.headers.get("x-astrid-secret") || "", secret);
  const previewTest = previewChannelTest(req.url, body.is_test === true);
  if (channel === "web" && !origin && !previewTest) return json(403, { error: "Origin required" }, null);
  if (channel !== "web" && !trusted && !previewTest) return json(401, { error: "Unauthorised" }, origin);
  if (await limited(clientKey(req, context, externalRef))) return json(429, { error: "Too many messages. Please try again shortly." }, origin);
  if (channel === "email" && body.subject) message = clip("Subject: " + body.subject, 200) + "\n\n" + message;

  // Production visitors cannot mark a chat as a test. A deploy preview, or localhost, can:
  // the live eval sets is_test so an escalation does not email the team or open a task.
  const isTest = trusted ? Boolean(body.is_test) : (previewTest || webTestAllowed(origin, body.is_test === true));
  const delivery = trusted && ["sent", "suggested", "not_sent"].includes(String(body.delivery)) ? String(body.delivery)
    : channel === "web" ? "sent" : isTest ? "sent" : undefined;
  const request = {
    channel: channel as "web" | "whatsapp" | "email",
    externalRef,
    message,
    contact: {
      name: clip(body.contact && body.contact.name, 120),
      email: clip(body.contact && body.contact.email, 200),
      phone: clip(body.contact && body.contact.phone, 40),
    },
    isTest,
    pageUrl: clip(body.page_url, 300),
    // The website widget shows Astrid's welcome (with her introduction) before the first question.
    introShown: channel === "web" && body.intro_shown === true,
    delivery,
    adminBase: adminBaseOf(req.url),
    sourceRef: trusted ? clip(body.source_ref, 200) : "",
    alertOnTest: trusted && body.alert_on_test === true,
    draft: body.draft && typeof body.draft === "object" ? body.draft : (channel === "whatsapp" && (trusted || previewTest) ? await loadDraft(externalRef) : null),
    files: files.map((f) => ({ name: clip(f.name, 180), mime: clip(f.mime || f.type, 80), data: f.data })),
  };

  const wantStream = channel === "web" && (body.stream === true || (req.headers.get("accept") || "").includes("text/event-stream"));
  if (!wantStream) {
    let result;
    try { result = await runTurn(request); }
    catch { const turn = fallbackAnswer(message); return json(200, publicTurn(turn), origin); }
    if (channel === "whatsapp" && (trusted || previewTest)) await saveDraft(externalRef, result.bookingDraft || null);
    return json(200, publicTurn(result.turn, {
      conversation_id: result.conversationId,
      draft: result.bookingDraft || null,
      ...(isTest && result.classifier ? { classifier: result.classifier } : {}),
      ...(trusted ? { latency_ms: result.latencyMs, lead_action: result.logged && result.logged.lead_action, person_kind: result.logged && result.logged.person_kind } : {}),
    }), origin);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"));
      };
      // Open the stream at once so the browser shows Astrid typing with no dead air.
      controller.enqueue(encoder.encode(": ok\n\n"));
      let held = "";
      let sent = 0;
      let stopped = false;
      const mark = "---ASTRID---";
      try {
        const result = await runTurn(request, (chunk) => {
          if (stopped) return;
          held += chunk;
          const cut = held.indexOf(mark);
          const end = cut >= 0 ? cut : Math.max(0, held.length - mark.length);
          const fresh = held.slice(sent, end);
          if (fresh) send("delta", { text: fresh });
          sent = end;
          if (cut >= 0) stopped = true;
        }, { deferLog: true });
        send("done", publicTurn(result.turn, { draft: result.bookingDraft || null }));
        await result.log();
      } catch {
        send("done", publicTurn(fallbackAnswer(message)));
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
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip"] },
};

