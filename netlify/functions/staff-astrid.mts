// /.netlify/functions/staff-astrid  (command centre, Astrid tab). Approved staff only.
//
// GET  ?section=list[&filter=open|drafts|all|tests]   conversations, handovers and waiting drafts first
// GET  ?section=thread&id=<conversation>              one conversation with messages, lead and email rows
// GET  ?section=lessons                               lessons, pending first
// GET  ?section=report[&days=7]                       the weekly "what Astrid got wrong" report
// GET  ?section=settings                              channel modes and email sync state
// POST { section:"review", message_id, review_action: approve|edit|reject, final_body?, note?, send? }
//        Edits and rejections always become lessons. send:true delivers an approved reply:
//        WhatsApp through wa-inbox-reply (the same path as a staff reply in the inbox),
//        email through hello@ (needs gmail.compose). Website chats cannot be sent to.
// POST { section:"resolve", conversation_id }
// POST { section:"lesson", id, status: reviewed|retired, answer?, question? }
// POST { section:"sync" }                             run one hello@ sync now (HELLO_MAIL_SYNC on or manual)
// POST { section:"mode", channel, mode: off|suggest|auto }   OWNER ONLY. This is Marius's explicit
//        approval switch for client auto-send per channel. Every change is recorded.

import L from "./_lib.js";
import { postLog, logSecret } from "./_astrid_core.mts";
import { load as loadReport } from "./_astrid_report.mts";
import { syncHelloMail, syncMode, sendApprovedEmail } from "./_astrid_sync.mts";

type Res = { statusCode: number; headers?: Record<string, string>; body: string };
const toResponse = (r: Res) => new Response(r.body, { status: r.statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...(r.headers || {}) } });
const ok = (body: unknown) => toResponse(L.ok(body));
const bad = (msg: string, code = 400, errorCode?: string) => toResponse(L.bad(msg, code, errorCode));

const MODES = ["off", "suggest", "auto"];
const CONV_COLS = "id,created_at,channel,external_ref,name,email,phone_e164,status,escalated,escalated_at,escalation_reason,is_test,last_message_at,lead_id,contact_id,person_kind,language,handover_summary,handover_category,suggested_reply,resolved_at,resolved_by";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function eventOf(req: Request) {
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { headers[k] = v; });
  return { httpMethod: req.method, headers, queryStringParameters: Object.fromEntries(new URL(req.url).searchParams) };
}

async function setting(key: string) {
  const rows = await L.selectRows("wa_settings", `key=eq.${key}&select=value`);
  return (rows && rows[0] && rows[0].value) || null;
}

async function list(filter: string) {
  let q = `select=${CONV_COLS}&order=last_message_at.desc.nullslast&limit=80`;
  if (filter === "tests") q += "&is_test=eq.true"; else q += "&is_test=eq.false";
  if (filter === "open") q += "&status=eq.escalated&resolved_at=is.null";
  const convs = (await L.selectRows("assistant_conversations", q)) || [];
  const ids = convs.map((c: any) => c.id);
  let msgs: any[] = [];
  if (ids.length) {
    msgs = (await L.selectRows("assistant_messages",
      `conversation_id=in.(${ids.join(",")})&select=conversation_id,role,body,delivery,created_at&order=created_at.desc&limit=600`)) || [];
  }
  const drafts: Record<string, number> = {};
  const last: Record<string, any> = {};
  for (const m of msgs) {
    if (!last[m.conversation_id]) last[m.conversation_id] = m;
    if (m.role === "assistant" && m.delivery === "suggested") drafts[m.conversation_id] = (drafts[m.conversation_id] || 0) + 1;
  }
  let rows = convs.map((c: any) => ({ ...c, drafts_waiting: drafts[c.id] || 0, last_message: last[c.id] ? { role: last[c.id].role, body: String(last[c.id].body || "").slice(0, 160), at: last[c.id].created_at } : null }));
  if (filter === "drafts") rows = rows.filter((r: any) => r.drafts_waiting > 0);
  const weight = (r: any) => (r.status === "escalated" && !r.resolved_at ? 2 : 0) + (r.drafts_waiting ? 1 : 0);
  rows.sort((a: any, b: any) => weight(b) - weight(a) || String(b.last_message_at || "").localeCompare(String(a.last_message_at || "")));
  const cfg = (await setting("astrid_config")) || {};
  return { conversations: rows, modes: cfg.modes || {} };
}

async function thread(id: string) {
  if (!UUID.test(id)) throw Object.assign(new Error("Unknown conversation"), { status: 404 });
  const convs = await L.selectRows("assistant_conversations", `id=eq.${id}&select=${CONV_COLS}`);
  const conv = convs && convs[0];
  if (!conv) throw Object.assign(new Error("Unknown conversation"), { status: 404 });
  const [messages, lead, emails] = await Promise.all([
    L.selectRows("assistant_messages", `conversation_id=eq.${id}&select=id,created_at,role,author,body,final_body,confidence,escalate,reason,model,delivery,reviewed_by,reviewed_at,meta&order=created_at.asc&limit=200`),
    conv.lead_id ? L.selectRows("leads", `id=eq.${conv.lead_id}&select=id,first_name,last_name,company,email,phone,product,status,preferred_date,team_size,source`) : Promise.resolve([]),
    conv.channel === "email" ? L.selectRows("email_messages", `thread_id=eq.${encodeURIComponent(String(conv.external_ref).replace(/^gmail:/, ""))}&select=id,at,direction,from_email,subject,body_text,gmail_draft_id&order=at.asc`) : Promise.resolve([]),
  ]);
  const waConversation = conv.channel === "whatsapp" ? (String(conv.external_ref).match(/^wa:([0-9a-f-]{36})$/i) || [])[1] || null : null;
  return { conversation: conv, messages: (messages || []).map((m: any) => ({ ...m, meta: m.meta ? { latency_ms: m.meta.latency_ms, live: m.meta.live, sent_at: m.meta.sent_at, sent_via: m.meta.sent_via, language: m.meta.language } : null })),
    lead: (lead && lead[0]) || null, emails: emails || [], can_send: { whatsapp: Boolean(waConversation), email: conv.channel === "email" }, wa_conversation_id: waConversation };
}

async function sendWhatsApp(token: string, waConversationId: string, text: string, messageId: string) {
  const res = await fetch(`${L.SUPABASE_URL}/functions/v1/wa-inbox-reply/send`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, apikey: L.PUBLISHABLE_KEY, "content-type": "application/json" },
    body: JSON.stringify({ conversation_id: waConversationId, text, human_confirmed: true, client_ref: "astrid:approved:" + messageId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw Object.assign(new Error(data.error || "WhatsApp did not send"), { status: res.status || 502 });
  return data;
}

async function review(staff: any, token: string, body: any) {
  const id = String(body.message_id || "");
  const action = String(body.review_action || "");
  if (!UUID.test(id) || !["approve", "edit", "reject"].includes(action)) return bad("message_id and review_action approve, edit or reject are required");
  const rows = await L.selectRows("assistant_messages", `id=eq.${id}&select=id,conversation_id,role,body,final_body,delivery,meta`);
  const msg = rows && rows[0];
  if (!msg || msg.role !== "assistant") return bad("Draft not found", 404);
  const convRows = await L.selectRows("assistant_conversations", `id=eq.${msg.conversation_id}&select=id,channel,external_ref,is_test`);
  const conv = convRows && convRows[0];
  const finalBody = action === "edit" ? L.clean(body.final_body, 4000) : action === "reject" ? L.clean(body.final_body, 4000) : "";
  if (action === "edit" && !finalBody) return bad("Write the reply you want to send");
  const secret = logSecret();
  if (!secret) return bad("ASTRID_LOG_SECRET is not set on this deploy", 503);
  const reviewed = await postLog(secret, {
    action: "review", message_id: id, review_action: action, final_body: finalBody || undefined,
    note: L.clean(body.note, 1000) || undefined, reviewed_by: staff.email,
  });
  let sent: any = null;
  if (body.send === true && action !== "reject") {
    const text = action === "edit" ? finalBody : msg.body;
    if (conv.channel === "whatsapp") {
      const wa = (String(conv.external_ref).match(/^wa:([0-9a-f-]{36})$/i) || [])[1];
      if (!wa) return bad("This WhatsApp chat has no inbox conversation to reply in", 409);
      sent = await sendWhatsApp(token, wa, text, id);
    } else if (conv.channel === "email") {
      sent = await sendApprovedEmail(conv, { body: msg.body, final_body: action === "edit" ? finalBody : null, meta: msg.meta });
    } else {
      return ok({ ok: true, reviewed, sent: false, note: "Website chats cannot be sent to after the visitor leaves. Saved as a lesson." });
    }
    await L.updateRows("assistant_messages", `id=eq.${id}`, { meta: { ...(msg.meta || {}), sent_at: new Date().toISOString(), sent_via: conv.channel, sent_by: staff.email } });
  }
  return ok({ ok: true, reviewed, sent: Boolean(sent) });
}

async function setMode(staff: any, body: any) {
  if (staff.role !== "owner") return bad("Only Marius can switch a channel to auto-send", 403, "owner_only");
  const channel = String(body.channel || "");
  const mode = String(body.mode || "");
  if (!["web", "whatsapp", "email"].includes(channel) || !MODES.concat(channel === "web" ? ["live"] : []).includes(mode)) return bad("channel web|whatsapp|email and mode off|suggest|auto");
  if (mode === "auto" && body.confirm !== "AUTO") return bad('Type AUTO to confirm client auto-send for ' + channel);
  const cfg = (await setting("astrid_config")) || {};
  const modes = { ...(cfg.modes || {}), [channel]: mode };
  const log = Array.isArray(cfg.mode_log) ? cfg.mode_log.slice(-49) : [];
  log.push({ channel, from: (cfg.modes || {})[channel] || null, to: mode, by: staff.email, at: new Date().toISOString() });
  await L.updateRows("wa_settings", "key=eq.astrid_config", { value: { ...cfg, modes, mode_log: log } });
  return ok({ ok: true, modes });
}

export default async function handler(req: Request): Promise<Response> {
  if (!["GET", "POST"].includes(req.method)) return bad("Method Not Allowed", 405);
  if (!L.configured()) return bad("Not configured", 503);
  const event = eventOf(req);
  const gate = await L.guard(event);
  if (gate.response) return toResponse(gate.response);
  const staff = gate.staff;
  const token = L.bearerToken(event) || "";
  const q = event.queryStringParameters as Record<string, string>;
  let body: any = {};
  if (req.method === "POST") { try { body = await req.json(); } catch { return bad("Bad JSON"); } }
  const section = String(body.section || q.section || "list");
  try {
    if (req.method === "GET") {
      if (section === "list") return ok(await list(String(q.filter || "all")));
      if (section === "thread") return ok(await thread(String(q.id || "")));
      if (section === "lessons") {
        const rows = await L.selectRows("assistant_lessons", "select=id,created_at,question,answer,staff_action,status,reviewed_by,notes,tags&order=status.asc,created_at.desc&limit=150");
        return ok({ lessons: rows || [] });
      }
      if (section === "report") return ok(await loadReport(Math.min(31, Math.max(1, Number(q.days) || 7))));
      if (section === "settings") {
        const [cfg, test, sync] = await Promise.all([setting("astrid_config"), setting("astrid_test_mode"), setting("hello_mail_sync")]);
        return ok({ modes: (cfg && cfg.modes) || {}, mode_log: (cfg && cfg.mode_log) || [], test_mode: test ? { enabled: test.enabled, allow_names: test.allow_names, client_suggest: test.client_suggest === true } : null,
          email_sync: { mode: syncMode(), last_run: sync && sync.last_run, last_summary: sync && sync.last_summary }, owner: staff.role === "owner" });
      }
      return bad("Unknown section");
    }
    if (section === "review") return await review(staff, token, body);
    if (section === "resolve") {
      if (!UUID.test(String(body.conversation_id || ""))) return bad("Unknown conversation");
      await L.updateRows("assistant_conversations", `id=eq.${body.conversation_id}`, { status: "closed", escalated: false, resolved_at: new Date().toISOString(), resolved_by: staff.email });
      return ok({ ok: true });
    }
    if (section === "lesson") {
      if (!UUID.test(String(body.id || "")) || !["reviewed", "retired"].includes(body.status)) return bad("id and status reviewed|retired");
      const patch: Record<string, unknown> = { status: body.status, reviewed_by: staff.email, reviewed_at: new Date().toISOString() };
      if (body.answer !== undefined) patch.answer = L.clean(body.answer, 4000) || null;
      if (body.question !== undefined) patch.question = L.clean(body.question, 2000) || "(unknown)";
      if (body.status === "reviewed" && body.answer !== undefined && !patch.answer) return bad("A lesson needs the right answer before Astrid can use it");
      await L.updateRows("assistant_lessons", `id=eq.${body.id}`, patch);
      return ok({ ok: true });
    }
    if (section === "sync") {
      if (syncMode() === "off") return bad("Email sync is off. Set HELLO_MAIL_SYNC=manual (or on) in Netlify first.", 409, "sync_off");
      return ok(await syncHelloMail());
    }
    if (section === "mode") return await setMode(staff, body);
    return bad("Unknown section");
  } catch (err: any) {
    console.error("staff-astrid failed:", String(err && (err.code || err.message) || err).slice(0, 160));
    const status = err && err.status >= 400 && err.status < 500 ? err.status : 502;
    return bad(err && err.message ? String(err.message).slice(0, 200) : "Request failed", status, err && err.code);
  }
}
