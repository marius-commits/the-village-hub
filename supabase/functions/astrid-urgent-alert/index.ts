// astrid-urgent-alert (22 Dec 2026, Marius: alerts to "Both", him and Christel).
// A database trigger on public.assistant_messages calls this with { id } when Astrid saves a reply that
// hands the chat to the team (escalate = true). If the handover is urgent (a client locked out or paid
// without access, a complaint or refund, an unhappy client, an existing booking that needs sorting),
// Marius and Christel get a WhatsApp on top of the usual email, via the approved staff template T33
// vh_staff_alert, so it arrives even when their 24-hour window is closed.
// Safety: staff only. Recipients come from wa_settings (marius_alert_phone, christel_alert_phone) and must
// be active wa_team_members; nothing is ever sent to a client. One alert per conversation per cooldown
// (default 120 minutes). Test conversations only reach wa_settings.astrid_urgent_wa.test_phone, marked TEST.
// Switch: wa_settings.astrid_urgent_wa.enabled (false = off, instant rollback).
import { createClient } from "npm:@supabase/supabase-js@2";

const GRAPH = "https://graph.facebook.com/v21.0/1433234323205615/messages"; // +27 63 260 3513, the Hub number
const ADMIN_BASE = "https://www.villagehub.co.za";
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });
const oneLine = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function urgentKind(o: { reason: string; summary: string; category: string }): string | null {
  const r = `${o.reason} ${o.summary}`;
  if (/locked out|paid without access|\bURGENT\b/i.test(r)) return "client locked out";
  if (/existing booking/i.test(r)) return "booking needs sorting";
  if (/complain|refund/i.test(r) || o.category === "complaint") return "complaint";
  if (/frustrat/i.test(r) || o.category === "frustrated") return "unhappy client";
  return null;
}

async function waToken(sb: any): Promise<string | null> {
  const env = Deno.env.get("WA_ACCESS_TOKEN");
  if (env && env.trim()) return env.trim();
  const { data } = await sb.rpc("wa_get_secret", { p_name: "wa_access_token" });
  return typeof data === "string" && data.trim() ? data.trim() : null;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false }, 405);
  const { id } = await req.json().catch(() => ({}));
  if (!id || typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, error: "id" }, 400);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const setting = async (k: string) => (await sb.from("wa_settings").select("value").eq("key", k).maybeSingle()).data?.value ?? null;

  const cfg = (await setting("astrid_urgent_wa")) ?? {};
  if (cfg.enabled !== true) return json({ ok: true, skipped: "off" });

  const { data: msg } = await sb.from("assistant_messages").select("id, conversation_id, role, escalate, reason, created_at").eq("id", id).maybeSingle();
  if (!msg || msg.role !== "assistant" || msg.escalate !== true) return json({ ok: true, skipped: "not_escalation" });
  // astrid-log writes the handover note on the conversation just after the messages: give it a moment.
  await new Promise((r) => setTimeout(r, 2500));
  const { data: conv } = await sb.from("assistant_conversations")
    .select("id, channel, name, email, phone_e164, is_test, contact_id, lead_id, handover_summary, handover_category").eq("id", msg.conversation_id).maybeSingle();
  if (!conv) return json({ ok: true, skipped: "no_conversation" });
  const kind = urgentKind({ reason: String(msg.reason ?? ""), summary: String(conv.handover_summary ?? ""), category: String(conv.handover_category ?? "") });
  if (!kind) return json({ ok: true, skipped: "not_urgent" });

  const cooldown = Math.max(10, Number(cfg.cooldown_minutes) || 120) * 60_000;
  const { data: prior } = await sb.from("wa_tasks").select("id").eq("kind", "astrid_urgent_wa")
    .gte("created_at", new Date(Date.now() - cooldown).toISOString()).ilike("detail", `%${conv.id}%`).limit(1);
  if (prior && prior.length) return json({ ok: true, skipped: "cooldown" });

  const test = conv.is_test === true;
  const phones: string[] = [];
  if (test) { if (cfg.test_phone) phones.push(String(cfg.test_phone)); }
  else for (const k of ["marius_alert_phone", "christel_alert_phone"]) { const v = await setting(k); if (v?.value) phones.push(String(v.value)); }
  const waIds = [...new Set(phones.map((p) => p.replace(/\D/g, "")).filter((p) => p.length >= 9))];
  if (!waIds.length) return json({ ok: true, skipped: "no_recipients" });
  const { data: team } = await sb.from("wa_team_members").select("wa_id").eq("active", true).in("wa_id", waIds);
  const to = (team ?? []).map((t: any) => String(t.wa_id));
  if (!to.length) return json({ ok: true, skipped: "not_team" });

  const { data: um } = await sb.from("assistant_messages").select("body").eq("conversation_id", conv.id).eq("role", "user")
    .lte("created_at", msg.created_at).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const who = [conv.name, conv.phone_e164 || conv.email].filter(Boolean).join(", ") || "A visitor";
  const where = conv.channel === "whatsapp" ? "on WhatsApp" : conv.channel === "email" ? "by email" : "in the website chat";
  const summary = oneLine(`${test ? "[TEST] " : ""}${who} ${where} wrote: "${oneLine(um?.body ?? conv.handover_summary ?? "", 140)}"`, 220);
  const link = `${ADMIN_BASE}/admin/astrid?c=${conv.id}`;

  const token = await waToken(sb);
  if (!token) return json({ ok: false, error: "no_token" }, 500);
  const results: any[] = [];
  for (const wa of to) {
    const r = await fetch(GRAPH, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: wa, type: "template",
        template: { name: "vh_staff_alert", language: { code: "en" }, components: [{ type: "body", parameters: [
          { type: "text", parameter_name: "alert_type", text: oneLine(`urgent Astrid handover (${kind})`, 60) },
          { type: "text", parameter_name: "summary", text: summary },
          { type: "text", parameter_name: "admin_link", text: link },
        ] }] } }),
    });
    const j = await r.json().catch(() => ({}));
    results.push({ to: wa.slice(-4), ok: r.ok, error: r.ok ? null : String(j?.error?.code ?? r.status) });
  }
  await sb.from("wa_tasks").insert({ owner: "team", contact_id: conv.contact_id ?? null, lead_id: conv.lead_id ?? null, kind: "astrid_urgent_wa", priority: "high",
    detail: `Urgent WhatsApp alert (${kind})${test ? " [TEST]" : ""}: ${results.map((x) => `...${x.to} ${x.ok ? "sent" : "failed " + x.error}`).join(", ")} (conversation ${conv.id})`.slice(0, 500),
    due_at: new Date().toISOString() });
  return json({ ok: true, kind, sent: results.filter((x) => x.ok).length, results });
});
