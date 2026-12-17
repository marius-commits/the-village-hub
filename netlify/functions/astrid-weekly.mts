// Mondays 07:00 SAST: email Marius what Astrid got wrong, which drafts were corrected,
// and which questions went unanswered. Override the address with ASTRID_WEEKLY_TO.
// Dark until ASTRID_WEEKLY_ENABLED=true.

import { load, html } from "./_astrid_report.mts";

export default async function handler(): Promise<Response> {
  if (String(process.env.ASTRID_WEEKLY_ENABLED || "").toLowerCase() !== "true") {
    return new Response(JSON.stringify({ ok: true, skipped: "ASTRID_WEEKLY_ENABLED is not true" }));
  }
  try {
    const report = await load(7);
    const to = String(process.env.ASTRID_WEEKLY_TO || "marius@brick-field.co.za")
      .split(",").map((e) => e.trim()).filter(Boolean);
    if (!to.length) return new Response(JSON.stringify({ ok: false, error: "no recipients" }));
    const t = report.totals;
    await L.sendEmail({
      to,
      subject: `Astrid weekly: ${t.conversations} chats, ${t.edited + t.rejected} corrections, ${report.gaps.length} gaps`,
      html: html(report),
    });
    return new Response(JSON.stringify({ ok: true, sent_to: to.length }));
  } catch (err: any) {
    console.error("astrid-weekly failed:", String(err && err.message || err).slice(0, 160));
    return new Response(JSON.stringify({ ok: false }));
  }
}

// 05:00 UTC = 07:00 SAST, Mondays.
export const config = { schedule: "0 5 * * 1" };
