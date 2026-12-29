// astrid-wa-auto (17 Dec 2026, Marius approved "switch on for all clients").
// A database trigger on public.assistant_messages calls this with { id } when Astrid saves a
// WhatsApp DRAFT (role assistant, delivery "suggested"). If wa_settings.astrid_test_mode.client_auto
// is true, the draft is sent to the client on WhatsApp and marked "sent"; otherwise nothing happens
// and Christel approves it in the command centre as before.
// Safety: the draft is claimed once (suggested -> approved) so it can never send twice; it is only
// ever sent to that conversation's own number; chats where a person from the team typed a reply in
// the last 12 hours are left as drafts, so Astrid never talks over the team; outside the 24-hour
// WhatsApp window nothing is sent. Rollback: client_auto=false in wa_settings (instant).
// 29 Dec 2026: replies approved in the command centre count as the team (see teamReply below).
import { createClient } from "npm:@supabase/supabase-js@2";

const PHONE_NUMBER_ID = "1433234323205615"; // +27 63 260 3513, the only allowed number
const GRAPH = `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`;
const HUMAN_QUIET_MS = 12 * 3600_000;

const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });

async function waToken(sb: any): Promise<string | null> {
  const env = Deno.env.get("WA_ACCESS_TOKEN");
  if (env && env.trim()) return env.trim();
  const { data } = await sb.rpc("wa_get_secret", { p_name: "wa_access_token" });
  return typeof data === "string" && data.trim() ? data.trim() : null;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false }, 405);
  const { id } = await req.json().catch(() => ({}));
  if (!id || typeof id !== "string") return json({ ok: false, error: "id" }, 400);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const { data: cfgRow } = await sb.from("wa_settings").select("value").eq("key", "astrid_test_mode").maybeSingle();
  if (cfgRow?.value?.client_auto !== true) return json({ ok: true, skipped: "auto_off" });

  const { data: msg } = await sb.from("assistant_messages").select("id, conversation_id, role, delivery, body, final_body, meta").eq("id", id).maybeSingle();
  if (!msg || msg.role !== "assistant" || msg.delivery !== "suggested") return json({ ok: true, skipped: "not_draft" });
  const { data: conv } = await sb.from("assistant_conversations").select("channel, external_ref, phone_e164, is_test").eq("id", msg.conversation_id).maybeSingle();
  if (!conv || conv.channel !== "whatsapp" || conv.is_test) return json({ ok: true, skipped: "not_wa_client" });
  const waConvId = String(conv.external_ref || "").replace(/^wa:/, "");
  const { data: waConv } = await sb.from("wa_conversations").select("id, contact_id, wa_id, window_expires_at").eq("id", waConvId).maybeSingle();
  if (!waConv?.wa_id) return json({ ok: true, skipped: "no_wa_conversation" });
  if (waConv.window_expires_at && new Date(waConv.window_expires_at).getTime() < Date.now()) return json({ ok: true, skipped: "window_closed" });

  const since = new Date(Date.now() - HUMAN_QUIET_MS).toISOString();
  const { data: recent } = await sb.from("wa_messages").select("client_ref").eq("conversation_id", waConv.id)
    .eq("direction", "out").eq("send_kind", "freeform").gte("created_at", since).limit(50);
  // A reply a person approved or wrote in the command centre (meta.source "hubdesk" / meta.approved_by) is the team
  // talking, not Astrid. It is always sent, and it starts the 12-hour quiet time like a typed reply (29 Dec 2026:
  // Astrid answered a client 8 minutes after Marius had replied through the command centre).
  const teamReply = Boolean(msg.meta?.approved_by || msg.meta?.source === "hubdesk");
  if (!teamReply) {
    if ((recent || []).some((r: any) => !String(r?.client_ref || "").startsWith("astrid:"))) return json({ ok: true, skipped: "team_handling" });
    const { data: teamRecent } = await sb.from("assistant_messages").select("id").eq("conversation_id", msg.conversation_id)
      .neq("id", id).gte("created_at", since).or("meta->>source.eq.hubdesk,meta->>approved_by.not.is.null").limit(1);
    if ((teamRecent || []).length) return json({ ok: true, skipped: "team_handling" });
  }

  const reply = String(msg.final_body || msg.body || "").trim();
  if (!reply) return json({ ok: true, skipped: "empty" });
  // Claim the draft once.
  const { data: claimed } = await sb.from("assistant_messages").update({ delivery: "approved", reviewed_by: "astrid-auto", reviewed_at: new Date().toISOString() })
    .eq("id", id).eq("delivery", "suggested").select("id");
  if (!claimed || claimed.length !== 1) return json({ ok: true, skipped: "already_claimed" });

  const token = await waToken(sb);
  if (!token) {
    await sb.from("assistant_messages").update({ delivery: "suggested", reviewed_by: null, reviewed_at: null }).eq("id", id);
    return json({ ok: false, error: "no_token" }, 500);
  }
  const res = await fetch(GRAPH, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: waConv.wa_id, type: "text", text: { body: reply.slice(0, 4000), preview_url: false } }),
  });
  const rj = await res.json().catch(() => ({}));
  const now = new Date().toISOString();
  await sb.from("wa_messages").insert({
    conversation_id: waConv.id, contact_id: waConv.contact_id, direction: "out", msg_type: "text", body: reply.slice(0, 4000),
    status: res.ok ? "accepted" : "failed", status_at: now, wa_message_id: String(rj?.messages?.[0]?.id || "") || null,
    send_kind: "freeform", client_ref: teamReply ? `team:command:${id}` : `astrid:auto:${id}`, error_code: res.ok ? null : String(rj?.error?.code ?? res.status),
  });
  if (res.ok) {
    await sb.from("assistant_messages").update({ delivery: "sent", final_body: reply }).eq("id", id);
    await sb.from("wa_conversations").update({ last_message_at: now, last_message_preview: reply.slice(0, 120), last_direction: "out" }).eq("id", waConv.id);
  } else {
    await sb.from("assistant_messages").update({ delivery: "suggested", reviewed_by: null, reviewed_at: null }).eq("id", id);
  }
  return json({ ok: res.ok, sent: res.ok, error: res.ok ? undefined : rj?.error?.code ?? res.status });
});
