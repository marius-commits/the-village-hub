// Astrid STAFF TEST mode (Hub Desk, 11 Dec 2026).
// Only acts when ALL hold: astrid_test_mode.enabled, sender is an active wa_team_members row whose
// name is in astrid_test_mode.allow_names, message is text starting with the prefix ("astrid").
// Replies go ONLY to that staff sender, 24/7 (no business-hours or quiet-hours gate).
// Everyone else and every other message: unchanged. Never throws into the webhook.
//
// v25 (approved by Marius via Hub Desk, 11 Dec 2026): CLIENT SUGGEST path.
// When astrid_test_mode.client_suggest === true, a text from anyone who is NOT team gets an Astrid
// DRAFT: it is logged against the inbox conversation with delivery "suggested" and appears in the
// command centre (Astrid tab) for one-tap approval. Nothing is sent to the client from here.
// STOP/START words, rating replies, non-text messages, team members and muted, internal or test
// contacts never reach Astrid. The draft runs in the background, so inbound handling is unchanged.
// Client drafts stay on unless Marius sets client_suggest to false. Rollback: client_suggest=false (instant) or redeploy v24.
//
// v26 (17 Dec 2026, Marius): CLIENT AUTO path. When astrid_test_mode.client_auto === true, a client
// text gets Astrid's reply sent straight back on WhatsApp (delivery "sent"), the same way the website
// widget answers. Same exclusions as the suggest path. If astrid_test_mode.client_auto_only is a
// non-empty list of numbers, only those senders get auto replies; everyone else still gets a draft.
// Astrid's own handover rules still alert the team. If a person typed a reply in the chat in the last
// 12 hours, Astrid drafts instead of sending. Rollback: client_auto=false (instant).
import { WA_PHONE_NUMBER_ID } from "./constants.ts";

type SB = any;
const GRAPH = "https://graph.facebook.com/v21.0";

async function astridSecret(sb: SB): Promise<string | null> {
  const env = Deno.env.get("ASTRID_LOG_SECRET");
  if (env && env.trim()) return env.trim();
  try {
    const { data } = await sb.rpc("astrid_get_secret");
    return typeof data === "string" && data ? data : null;
  } catch { return null; }
}

export async function maybeAstridStaffTest(
  sb: SB, token: string | null, msg: Record<string, any>, inbound: any,
): Promise<Record<string, unknown> | null> {
  try {
    if (msg.type !== "text") return null;
    const text = String(msg.text?.body || "").trim();
    const { data: cfgRow } = await sb.from("wa_settings").select("value").eq("key", "astrid_test_mode").maybeSingle();
    const cfg = cfgRow?.value;
    if (!cfg || cfg.enabled !== true || !cfg.netlify_endpoint) return null;
    const prefix = String(cfg.prefix || "astrid").toLowerCase();

    const from = String(msg.from || "");
    const { data: member } = await sb.from("wa_team_members").select("name, wa_id").eq("wa_id", from).eq("active", true).maybeSingle();
    const allow: string[] = Array.isArray(cfg.allow_names) ? cfg.allow_names : [];
    if (!member || !allow.includes(String(member.name))) {
      if (!member && (cfg.client_suggest !== false || cfg.client_auto === true)) return clientSuggestInBackground(sb, token, cfg, msg, inbound);
      return null;   // not allowlisted staff -> unchanged
    }

    if (!text.toLowerCase().startsWith(prefix)) return null;            // staff without the prefix -> unchanged
    const question = text.slice(prefix.length).replace(/^[\s:,\-–]+/, "").trim() || "Hi Astrid";
    const convId = inbound?.conversation_id ?? null;
    const secret = await astridSecret(sb);
    let reply = "";
    let err: string | null = null;
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 25000);
      const res = await fetch(String(cfg.netlify_endpoint), {
        method: "POST", signal: ctl.signal,
        headers: { "content-type": "application/json", ...(secret ? { "x-astrid-secret": secret } : {}) },
        body: JSON.stringify({
          channel: "whatsapp", external_ref: `wa:${convId ?? from}`, message: question, is_test: true,
          contact: { name: member.name },
        }),
      });
      clearTimeout(timer);
      const j = await res.json().catch(() => ({}));
      if (res.ok && typeof j?.reply === "string") reply = j.reply.trim();
      else err = `astrid http ${res.status}`;
    } catch (e) { err = String(e).slice(0, 200); }
    if (!reply) reply = "Sorry, Astrid couldn't answer just now (test mode). Please try again in a minute.";

    if (!token) return { astrid_test: "no_token", error: err };
    const res = await fetch(`${GRAPH}/${WA_PHONE_NUMBER_ID}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: from, type: "text",
        text: { body: reply.slice(0, 4000), preview_url: false } }),
    });
    const rj = await res.json().catch(() => ({}));
    const wamid = String(rj?.messages?.[0]?.id || "");
    const now = new Date().toISOString();
    if (convId && inbound?.message_id) {
      const { data: inRow } = await sb.from("wa_messages").select("contact_id").eq("id", inbound.message_id).maybeSingle();
      await sb.from("wa_messages").insert({
        conversation_id: convId, contact_id: inRow?.contact_id ?? null, direction: "out", msg_type: "text",
        body: reply, status: res.ok ? "accepted" : "failed", status_at: now, wa_message_id: wamid || null,
        send_kind: "freeform", client_ref: `astrid:test:${msg.id}`,
        error_code: res.ok ? null : String(rj?.error?.code ?? res.status),
      });
    }
    return { astrid_test: res.ok ? "replied" : "send_failed", staff: member.name, error: err };
  } catch (e) {
    console.error("astrid_test", String(e));
    return null;
  }
}

// ---------- v25 client SUGGEST path (draft only, never sends) ----------
const OPT_OUT = /^\s*(stop|unsubscribe|opt ?out|cancel|end|quit|stopall|uitteken|moenie)\s*[.!]?\s*$/i;

// Inbound storage, consent, ratings and team alerts have already run when this is called.
// The draft runs in the background (EdgeRuntime.waitUntil) so the webhook answers Meta exactly
// as fast as v24 did; any failure is logged and swallowed.
function autoFor(cfg: any, from: string): boolean {
  if (cfg.client_auto !== true) return false;
  const only: string[] = Array.isArray(cfg.client_auto_only) ? cfg.client_auto_only.map((n: unknown) => String(n).replace(/\D/g, "")).filter(Boolean) : [];
  return only.length === 0 || only.includes(from.replace(/\D/g, ""));
}

function clientSuggestInBackground(sb: SB, token: string | null, cfg: any, msg: Record<string, any>, inbound: any): Record<string, unknown> | null {
  const text = String(msg.text?.body || "").trim();
  if (!text || OPT_OUT.test(text)) return null;
  if (inbound?.consent) return null;                          // STOP / START words: consent handling only
  if (inbound?.rating && inbound.rating.handled === true) return null;   // rating replies: rating flow only
  const auto = autoFor(cfg, String(msg.from || "")) && Boolean(token);
  if (!auto && cfg.client_suggest === false) return null;
  const job = clientSuggest(sb, cfg, msg, inbound, auto ? token : null)
    .then((r) => { if (r && r.astrid_client !== "drafted" && r.astrid_client !== "replied") console.error("astrid_client", JSON.stringify(r).slice(0, 200)); })
    .catch((e) => console.error("astrid_client", String(e).slice(0, 200)));
  const rt = (globalThis as any).EdgeRuntime;
  if (rt && typeof rt.waitUntil === "function") rt.waitUntil(job);
  return { astrid_client: auto ? "auto_queued" : "queued" };
}

async function clientSuggest(sb: SB, cfg: any, msg: Record<string, any>, inbound: any, sendToken: string | null = null): Promise<Record<string, unknown> | null> {
  const text = String(msg.text?.body || "").trim();
  const convId = inbound?.conversation_id ?? null;
  if (!convId) return null;                                   // no inbox conversation -> nowhere to approve from
  const from = String(msg.from || "");
  let name: string | undefined;
  let contactId: string | null = null;
  if (inbound?.message_id) {
    const { data: inRow } = await sb.from("wa_messages").select("contact_id").eq("id", inbound.message_id).maybeSingle();
    contactId = inRow?.contact_id ?? null;
    if (inRow?.contact_id) {
      const { data: c } = await sb.from("wa_contacts").select("first_name,last_name,kind,muted,is_internal,is_test").eq("id", inRow.contact_id).maybeSingle();
      if (c?.muted === true || c?.is_internal === true || c?.is_test === true || c?.kind === "staff" || c?.kind === "test") return null;
      name = [c?.first_name, c?.last_name].filter(Boolean).join(" ") || undefined;
    }
  }
  // A person from the team typed a reply in this chat in the last 12 hours: they are handling it,
  // so Astrid only drafts (never talks over Christel or the team).
  if (sendToken) {
    const since = new Date(Date.now() - 12 * 3600_000).toISOString();
    const { data: recent } = await sb.from("wa_messages").select("client_ref").eq("conversation_id", convId)
      .eq("direction", "out").eq("send_kind", "freeform").gte("created_at", since).limit(50);
    if ((recent || []).some((r: any) => !String(r?.client_ref || "").startsWith("astrid:"))) sendToken = null;
  }
  const secret = await astridSecret(sb);
  if (!secret) return { astrid_client: "no_secret" };
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 25000);
    const res = await fetch(String(cfg.netlify_endpoint), {
      method: "POST", signal: ctl.signal,
      headers: { "content-type": "application/json", "x-astrid-secret": secret },
      body: JSON.stringify({
        channel: "whatsapp", external_ref: `wa:${convId}`, message: text.slice(0, 4000), is_test: false,
        delivery: sendToken ? "sent" : "suggested", source_ref: `wamid:${msg.id}`,
        contact: { name, phone: "+" + from.replace(/\D/g, "") },
      }),
    });
    clearTimeout(timer);
    const j = await res.json().catch(() => ({}));
    if (!sendToken || !res.ok) return { astrid_client: res.ok ? "drafted" : `http_${res.status}`, conversation_id: j?.conversation_id ?? null };
    const reply = typeof j?.reply === "string" ? j.reply.trim() : "";
    if (!reply) return { astrid_client: "empty_reply", conversation_id: j?.conversation_id ?? null };
    const sent = await fetch(`${GRAPH}/${WA_PHONE_NUMBER_ID}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sendToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: from, type: "text",
        text: { body: reply.slice(0, 4000), preview_url: false } }),
    });
    const rj = await sent.json().catch(() => ({}));
    await sb.from("wa_messages").insert({
      conversation_id: convId, contact_id: contactId, direction: "out", msg_type: "text",
      body: reply.slice(0, 4000), status: sent.ok ? "accepted" : "failed", status_at: new Date().toISOString(),
      wa_message_id: String(rj?.messages?.[0]?.id || "") || null, send_kind: "freeform", client_ref: `astrid:auto:${msg.id}`,
      error_code: sent.ok ? null : String(rj?.error?.code ?? sent.status),
    });
    return { astrid_client: sent.ok ? "replied" : "send_failed", conversation_id: j?.conversation_id ?? null, escalate: j?.escalate === true };
  } catch (e) {
    return { astrid_client: "error", error: String(e).slice(0, 160) };
  }
}
