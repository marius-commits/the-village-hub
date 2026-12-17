// hello@ email into the CRM, and Astrid's draft replies.
//
// Each run reads new mail on hello@villagehub.co.za (read-only), stores every message in
// email_messages (so crm_messages shows email next to WhatsApp and web chat), and for a real
// client's email asks Astrid for a reply. That reply is a DRAFT: it is logged as "suggested" for
// staff to approve in the command centre and, when gmail.compose is granted, also left as a Gmail
// draft in the same thread. Nothing is ever sent from here.
//
// When staff send a reply by hand from Gmail, the next run sees it, stores it as outbound, and
// compares it with Astrid's draft: the same text counts as an approval, a different text becomes
// an edit and a pending lesson, so Astrid learns from replies written in Gmail too.

import L from "./_lib.js";
import G from "./_gmail_oauth.js";
import HG from "./_hello_gmail.js";
import { runTurn, postLog, logSecret, emailHtml } from "./_astrid_core.mts";

const STATE_KEY = "hello_mail_sync";
const FIRST_LOOKBACK_SEC = 24 * 3600;
const MAX_PER_RUN = 8;
const MAX_ASTRID_PER_RUN = 4;
const STAFF_DOMAINS = ["villagehub.co.za", "brick-field.co.za"];

export function syncMode(env: Record<string, string | undefined> = process.env): "off" | "manual" | "on" {
  const v = String(env.HELLO_MAIL_SYNC || "off").trim().toLowerCase();
  return v === "on" || v === "manual" ? v : "off";
}

export function similarity(a: string, b: string): number {
  const words = (s: string) => new Set(String(s || "").toLowerCase().replace(/https?:\/\/\S+/g, " ").match(/[a-zà-ÿ0-9]+/g) || []);
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  A.forEach((w) => { if (B.has(w)) both++; });
  return both / (A.size + B.size - both);
}

async function readState(): Promise<{ after_sec?: number; last_run?: string }> {
  const rows = await L.selectRows("wa_settings", `key=eq.${STATE_KEY}&select=value`);
  return (rows && rows[0] && rows[0].value) || {};
}
async function writeState(value: Record<string, unknown>) {
  await L.sb("/rest/v1/wa_settings?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key: STATE_KEY, value }),
  });
}

async function staffEmails(): Promise<Set<string>> {
  const set = new Set<string>([G.HELLO]);
  try {
    const [team, staff] = await Promise.all([
      L.selectRows("wa_team_members", "select=email"),
      L.selectRows("staff_access", "select=email"),
    ]);
    for (const r of [...(team || []), ...(staff || [])]) if (r && r.email) set.add(String(r.email).toLowerCase());
  } catch { /* domains still catch the team */ }
  return set;
}

async function matchPerson(email: string) {
  if (!email) return { contact_id: null, lead_id: null };
  const e = encodeURIComponent(email);
  const [c, l] = await Promise.all([
    L.selectRows("wa_contacts", `email=ilike.${e}&select=id&limit=1`).catch(() => []),
    L.selectRows("leads", `email=ilike.${e}&select=id&order=created_at.desc&limit=1`).catch(() => []),
  ]);
  return { contact_id: (c && c[0] && c[0].id) || null, lead_id: (l && l[0] && l[0].id) || null };
}

async function pendingDraft(threadId: string) {
  const conv = await L.selectRows("assistant_conversations", `channel=eq.email&external_ref=eq.${encodeURIComponent("gmail:" + threadId)}&select=id`);
  if (!conv || !conv[0]) return null;
  const msgs = await L.selectRows("assistant_messages",
    `conversation_id=eq.${conv[0].id}&role=eq.assistant&delivery=eq.suggested&select=id,body,meta&order=created_at.desc&limit=1`);
  return msgs && msgs[0] ? { conversationId: conv[0].id, message: msgs[0] } : null;
}

export function gmailDeps() {
  return { db: G.supabaseDb(L), env: process.env, fetch: globalThis.fetch, serviceSecret: process.env.SUPABASE_SERVICE_ROLE_KEY };
}

export async function syncHelloMail(opts: { now?: Date; astrid?: boolean } = {}) {
  const now = opts.now || new Date();
  if (!L.configured()) return { ok: false, reason: "supabase_not_configured" };
  const gm = HG.client(gmailDeps());
  const state = await readState();
  const after = Number(state.after_sec) || Math.floor(now.getTime() / 1000) - FIRST_LOOKBACK_SEC;
  const ids: string[] = await gm.listSince(after - 60);
  const known = ids.length
    ? await L.selectRows("email_messages", `gmail_id=in.(${ids.map((i) => encodeURIComponent(i)).join(",")})&select=gmail_id`)
    : [];
  const seen = new Set((known || []).map((r: any) => r.gmail_id));
  const fresh = ids.filter((id) => !seen.has(id));
  const compose = await gm.canCompose().catch(() => false);
  const team = await staffEmails();
  const summary = { ok: true, listed: ids.length, new: fresh.length, stored: 0, drafted: 0, gmail_drafts: 0, outbound: 0, learned: 0, skipped: 0, compose, errors: [] as string[] };

  const messages = [];
  for (const id of fresh.slice(0, 40)) {
    try { messages.push(await gm.get(id)); } catch (e: any) { summary.errors.push("get " + (e.code || "failed")); }
  }
  messages.sort((a: any, b: any) => a.at.localeCompare(b.at));
  let newest = after;
  let astridRuns = 0;

  for (const m of messages.slice(0, MAX_PER_RUN) as any[]) {
    const isStaffSender = m.direction === "in" && (team.has(m.from_email) || STAFF_DOMAINS.some((d) => m.from_email.endsWith("@" + d)));
    const senderKind = m.direction === "out" ? "staff" : m.automated ? "automated" : isStaffSender ? "staff" : "client";
    const counterpart = m.direction === "out" ? (m.to_emails.find((e: string) => e !== G.HELLO) || "") : (m.reply_to || m.from_email);
    const who = await matchPerson(counterpart);
    const row: Record<string, unknown> = {
      gmail_id: m.gmail_id, thread_id: m.thread_id, rfc_message_id: m.rfc_message_id || null, at: m.at, direction: m.direction,
      from_email: m.from_email, from_name: m.from_name || null, to_emails: m.to_emails, subject: m.subject || null,
      body_text: m.body_text || null, automated: m.automated, sender_kind: senderKind, contact_id: who.contact_id, lead_id: who.lead_id,
    };
    let stored: any;
    try { stored = await L.insertRow("email_messages", row); summary.stored++; }
    catch (e: any) { if (/23505|duplicate/.test(String(e.message))) continue; summary.errors.push("store"); continue; }
    newest = Math.max(newest, Math.floor(Date.parse(m.at) / 1000));

    // A reply staff sent from Gmail: approval or edit of Astrid's pending draft.
    if (m.direction === "out") {
      summary.outbound++;
      try {
        const pending = await pendingDraft(m.thread_id);
        const secret = logSecret();
        if (pending && secret && m.body_text) {
          const same = similarity(m.body_text, pending.message.body) >= 0.8;
          await postLog(secret, same
            ? { action: "review", message_id: pending.message.id, review_action: "approve", reviewed_by: "gmail:" + G.HELLO }
            : { action: "review", message_id: pending.message.id, review_action: "edit", final_body: m.body_text, reviewed_by: "gmail:" + G.HELLO,
                lesson_status: "pending", note: "Written in Gmail instead of Astrid's draft. Check before it teaches Astrid." });
          if (!same) summary.learned++;
          await L.updateRows("email_messages", `id=eq.${stored.id}`, { conversation_id: pending.conversationId, sync_note: same ? "matched_astrid_draft" : "replaced_astrid_draft" });
          const draftRows = await L.selectRows("email_messages", `thread_id=eq.${encodeURIComponent(m.thread_id)}&gmail_draft_id=not.is.null&select=id,gmail_draft_id`);
          for (const d of draftRows || []) {
            if (compose) await gm.deleteDraft(d.gmail_draft_id);
            await L.updateRows("email_messages", `id=eq.${d.id}`, { gmail_draft_id: null });
          }
        }
      } catch { summary.errors.push("reconcile"); }
      continue;
    }

    if (senderKind !== "client" || !m.body_text || opts.astrid === false) { summary.skipped++; continue; }
    if (astridRuns >= MAX_ASTRID_PER_RUN) { summary.skipped++; await L.updateRows("email_messages", `id=eq.${stored.id}`, { sync_note: "astrid_deferred" }); continue; }
    astridRuns++;
    try {
      const result = await runTurn({
        channel: "email", externalRef: "gmail:" + m.thread_id, message: ((m.subject ? "Subject: " + m.subject + "\n\n" : "") + m.body_text).slice(0, 1900),
        contact: { name: m.from_name || "", email: counterpart, phone: "" }, isTest: false, delivery: "suggested", sourceRef: m.gmail_id, now,
      });
      summary.drafted++;
      const assistantId = ((result.logged && result.logged.message_ids) || []).find((x: any) => x.role === "assistant");
      const patch: Record<string, unknown> = { conversation_id: result.conversationId, astrid_message_id: assistantId ? assistantId.id : null };
      if (compose) {
        try {
          const draft = await gm.reply({ threadId: m.thread_id, to: counterpart, subject: m.subject, html: result.turn.html || emailHtml(result.turn.reply),
            inReplyTo: m.rfc_message_id, references: m.references, send: false });
          patch.gmail_draft_id = draft && draft.id ? draft.id : null;
          summary.gmail_drafts++;
        } catch { summary.errors.push("gmail_draft"); }
      }
      await L.updateRows("email_messages", `id=eq.${stored.id}`, patch);
    } catch { summary.errors.push("astrid"); }
  }

  await writeState({ after_sec: newest, last_run: now.toISOString(), last_summary: { ...summary, errors: summary.errors.slice(0, 5) } });
  return summary;
}

// Send an approved reply in the client's thread (staff pressed Send in the command centre).
export async function sendApprovedEmail(conversation: { external_ref: string }, message: { body: string; final_body?: string | null; meta?: any }) {
  const threadId = String(conversation.external_ref || "").replace(/^gmail:/, "");
  if (!threadId) throw Object.assign(new Error("Not an email thread"), { status: 400 });
  const rows = await L.selectRows("email_messages",
    `thread_id=eq.${encodeURIComponent(threadId)}&direction=eq.in&select=id,from_email,subject,rfc_message_id,gmail_draft_id&order=at.desc&limit=1`);
  const last = rows && rows[0];
  if (!last) throw Object.assign(new Error("The original email is not in the CRM yet"), { status: 409 });
  const gm = HG.client(gmailDeps());
  if (!(await gm.canCompose())) throw Object.assign(new Error("hello@ is connected read-only. Reconnect it with sending switched on (GMAIL_ASTRID_COMPOSE=on)."), { status: 409, code: "gmail_readonly" });
  const text = message.final_body || message.body;
  const html = message.final_body && message.final_body !== message.body ? emailHtml(text) : (message.meta && message.meta.reply_html) || emailHtml(text);
  const sent = await gm.reply({ threadId, to: last.from_email, subject: last.subject || "", html, inReplyTo: last.rfc_message_id, send: true });
  if (last.gmail_draft_id) {
    await gm.deleteDraft(last.gmail_draft_id);
    await L.updateRows("email_messages", `id=eq.${last.id}`, { gmail_draft_id: null });
  }
  return { gmail_id: sent && sent.id };
}
