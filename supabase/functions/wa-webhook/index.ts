// wa-webhook v20: rating-first, hello@ alert on every rating, immediate reply to every rating (4-5 review link, 1-3 warm sorry, no link) (Hub Desk, 30 Nov 2026).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { AUTO_SEND, WA_APP_ID, WA_PHONE_NUMBER_ID } from "./_shared/constants.ts";
import { corsHeaders, json, serviceClient } from "./_shared/db.ts";
import { handleInboundEvent, type InboundEvent } from "./_shared/logic.ts";
import { processMetaPayload } from "./_shared/logic.ts";
import { appSecret, verifyToken } from "./_shared/logic.ts";

/**
 * WhatsApp Cloud API webhook receiver for +27 63 260 3513 (phone ID 1433234323205615).
 * GET: Meta verify handshake. POST: stores inbound messages and statuses in wa_* for the
 * shared inbox, and may send a T33 staff alert (Marius, Christel, Francois) when an inbound
 * customer message arrives, if staff_alerts_bypass_approval is true and T33 is APPROVED.
 * Until T33 is approved the alert is logged as held_template_pending. Customer-facing
 * automation is unchanged and is not sent from this function. Checks X-Hub-Signature-256
 * when WA_APP_SECRET exists; until then requests are accepted but flagged unsigned.
 */

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  if (req.method === "GET") {
    const url = new URL(req.url);
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode) {
      const expected = await verifyToken();
      if (mode === "subscribe" && expected && token && timingSafeEqual(token, expected) && challenge) {
        return new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } });
      }
      return new Response("forbidden", { status: 403 });
    }
    return json({
      ok: true, service: "wa-webhook", auto_send: AUTO_SEND,
      allowed_phone_number_id: WA_PHONE_NUMBER_ID, allowed_app_id: WA_APP_ID,
      signature_check: (await appSecret()) ? "on" : "off_until_WA_APP_SECRET",
    }, 200, corsHeaders);
  }

  if (req.method !== "POST") return json({ ok: false, error: "GET or POST only" }, 405, corsHeaders);

  const raw = await req.text();
  let payload: Record<string, any>;
  try { payload = JSON.parse(raw || "{}"); } catch { return json({ ok: false, error: "invalid JSON" }, 400, corsHeaders); }

  // Engine test path (queues a pending_approval draft, never sends).
  if (payload.dry_run_test === true) {
    try { return json(await handleInboundEvent(payload as InboundEvent), 200, corsHeaders); }
    catch (e) { return json({ ok: false, error: String(e) }, 500, corsHeaders); }
  }

  const sb = serviceClient();
  const secret = await appSecret();
  let signatureStatus = "unsigned_no_secret";
  if (secret) {
    const header = req.headers.get("x-hub-signature-256") || "";
    const expected = "sha256=" + await hmacSha256Hex(secret, raw);
    if (!header || !timingSafeEqual(header, expected)) {
      await sb.from("wa_webhook_events").insert({
        signature_status: "invalid", object: payload.object ?? null,
        payload: { rejected: true, object: payload.object ?? null }, processed: false, error: "bad or missing signature",
      });
      return json({ ok: false, refused: true, reason: "BAD_SIGNATURE" }, 401, corsHeaders);
    }
    signatureStatus = "valid";
  }

  if (payload.object !== "whatsapp_business_account") {
    return json({ ok: true, ignored: true }, 200, corsHeaders);
  }

  const { data: ev } = await sb.from("wa_webhook_events").insert({
    signature_status: signatureStatus, object: payload.object, payload,
  }).select("id").single();

  try {
    const results = await processMetaPayload(sb, payload, signatureStatus);
    if (ev) await sb.from("wa_webhook_events").update({ processed: true }).eq("id", ev.id);
    return json({ ok: true, sent: false, signature: signatureStatus, results }, 200, corsHeaders);
  } catch (e) {
    if (ev) await sb.from("wa_webhook_events").update({ error: String(e) }).eq("id", ev.id);
    // 200 so Meta does not retry forever; the raw event is kept for replay.
    return json({ ok: false, error: "stored_for_replay" }, 200, corsHeaders);
  }
});
