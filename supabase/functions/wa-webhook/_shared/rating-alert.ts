// Internal hello@ visit-rating alert (same behaviour as vh-rating-click v4).
// 1–3: subject "Low rating – Christel to follow up"; real (non-test) also CC christel@.
// 4–5: "Visit rating N/5 – Name". Test contacts: [TEST] prefix, hello@ only, request left open, low-rating task closed at once.
// Never include phones, emails, Wi-Fi codes, PINs or tokens. Failures must not throw to the caller.

const FROM = "The Village Hub <hello@villagehub.co.za>";
const HELLO = "hello@villagehub.co.za";
const CHRISTEL = "christel@villagehub.co.za";

function fmtDate(iso: string | null | undefined) {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Johannesburg", weekday: "short", day: "2-digit", month: "short", year: "numeric" });
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

async function sendHelloAlert(opts: {
  isTest: boolean; low: boolean; name: string; score: number; space: string; date: string; channel: string;
}): Promise<{ sent: boolean; subject: string; error?: string }> {
  const prefix = opts.isTest ? "[TEST] " : "";
  const subject = opts.low
    ? `${prefix}Low rating – Christel to follow up`
    : `${prefix}Visit rating ${opts.score}/5 – ${opts.name || "a guest"}`;
  const lines = [
    opts.isTest ? "This is a test tap. No client follow-up is needed." : "",
    opts.low
      ? "Low rating (1–3). Please call or reply personally. Do NOT send the Google review link."
      : "Positive rating (4–5). The guest was offered the Google review link where eligible.",
    `Name: ${opts.name || "—"}`,
    `Rating: ${opts.score}/5`,
    `Booking / resource: ${opts.space || "a booking"}`,
    `Date: ${opts.date || "not recorded"}`,
    `Channel: ${opts.channel}`,
  ].filter((x) => x !== "");
  const text = lines.join("\n");
  const html = `<!doctype html><html><body style="font:14px/1.5 Arial,sans-serif;color:#2A2118">
<p>${opts.isTest ? "<strong>[TEST]</strong> This is a test tap. No client follow-up is needed.</p><p>" : ""}${escapeHtml(lines[opts.isTest ? 1 : 0])}</p>
<table cellpadding="6" cellspacing="0" style="border-collapse:collapse">
<tr><td><strong>Name</strong></td><td>${escapeHtml(opts.name || "—")}</td></tr>
<tr><td><strong>Rating</strong></td><td>${opts.score}/5</td></tr>
<tr><td><strong>Booking / resource</strong></td><td>${escapeHtml(opts.space || "a booking")}</td></tr>
<tr><td><strong>Date</strong></td><td>${escapeHtml(opts.date || "not recorded")}</td></tr>
<tr><td><strong>Channel</strong></td><td>${escapeHtml(opts.channel)}</td></tr>
</table>
<p style="color:#6F6355;font-size:12px">Internal Village Hub alert. Sent to hello@ only${opts.low && !opts.isTest ? ", with Christel copied for follow-up" : ""}.</p>
</body></html>`;

  const key = (Deno.env.get("RESEND_API_KEY") || "").trim();
  if (!key) return { sent: false, subject, error: "no_resend_key" };
  const cc = (!opts.isTest && opts.low) ? [CHRISTEL] : undefined;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from: FROM, to: [HELLO], ...(cc ? { cc } : {}), subject, text, html }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { sent: false, subject, error: `resend_${res.status}` + (body ? `:${body.slice(0, 120).replace(/\s+/g, " ")}` : "") };
    }
    return { sent: true, subject };
  } catch (_e) {
    return { sent: false, subject, error: "resend_network" };
  }
}

export async function alertHelloOnRating(sb: any, opts: {
  contactId: string;
  score: number;
  ratingId?: number | string | null;
  spaceName?: string | null;
  bookingEndAt?: string | null;
  channel: string;
}): Promise<{ sent: boolean; subject: string; error?: string; isTest: boolean }> {
  const { data: c } = await sb.from("wa_contacts").select("first_name,last_name,is_test").eq("id", opts.contactId).maybeSingle();
  const name = `${c?.first_name || ""} ${c?.last_name || ""}`.trim();
  let space = opts.spaceName || "";
  let dateIso = opts.bookingEndAt || "";
  let ref = "";
  let rqId: string | null = null;
  if (opts.ratingId != null && opts.ratingId !== "") {
    const { data: rat } = await sb.from("wa_ratings").select("space_name,booking_ref").eq("id", opts.ratingId).maybeSingle();
    if (rat?.space_name) space = space || rat.space_name;
    if (rat?.booking_ref) ref = String(rat.booking_ref);
    const { data: rq } = await sb.from("wa_rating_requests").select("id,booking_end_at,space_name,booking_ref").eq("rating_id", opts.ratingId).maybeSingle();
    if (rq?.booking_end_at) dateIso = dateIso || rq.booking_end_at;
    if (rq?.space_name) space = space || rq.space_name;
    if (rq?.booking_ref) ref = ref || String(rq.booking_ref);
    if (rq?.id) rqId = rq.id;
  }
  const isTest = c?.is_test === true || /^wa-test-/.test(ref) || ref.includes("test-marius") || /:test(?:-|$)/.test(ref);
  if (isTest && rqId) {
    await sb.from("wa_rating_requests").update({ status: "open", answered_at: null }).eq("id", rqId);
  }
  if (false && isTest && ref) { // v20: 1-3 replies now send at once; nothing to block
    // Test taps never queue a reply to anyone.
    await sb.from("wa_message_queue").update({ status: "blocked", blocked_reason: "test_rating_tap" })
      .eq("entity_ref", ref).in("status", ["draft", "pending_approval", "approved"]);
  }
  if (isTest && opts.score <= 3) {
    await sb.from("wa_tasks").update({ done_at: new Date().toISOString() })
      .eq("contact_id", opts.contactId).eq("kind", "low_rating").is("done_at", null);
  }
  const alert = await sendHelloAlert({
    isTest, low: opts.score <= 3, name, score: opts.score,
    space: space || "a booking", date: fmtDate(dateIso), channel: opts.channel,
  });
  await sb.from("wa_message_log").insert({
    direction: "out", contact_id: opts.contactId, trigger_id: "B6", channel: "email", category: "internal",
    body: alert.subject, status: alert.sent ? "sent" : "failed",
    error_code: alert.sent ? null : (alert.error || "send_failed").slice(0, 80),
    error_detail: alert.sent ? null : (alert.error || "send_failed").slice(0, 240),
    counts_toward_cap: false,
  });
  return { ...alert, isTest };
}
