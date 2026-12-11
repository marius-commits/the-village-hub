// Mondays 07:00 SAST: email Marius, Christel and Francois what Astrid got wrong last week and
// which questions the knowledge base could not answer. Dark until ASTRID_WEEKLY_ENABLED=true.

import L from "./_lib.js";
import { load, html } from "./_astrid_report.mts";

export default async function handler(): Promise<Response> {
  if (String(process.env.ASTRID_WEEKLY_ENABLED || "").toLowerCase() !== "true") {
    return new Response(JSON.stringify({ ok: true, skipped: "ASTRID_WEEKLY_ENABLED is not true" }));
  }
  try {
    const report = await load(7);
    const team = (await L.selectRows("wa_team_members", "active=eq.true&select=email")) || [];
    const to = team.map((r: any) => r.email).filter(Boolean);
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
