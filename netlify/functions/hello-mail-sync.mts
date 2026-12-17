// Every 5 minutes: hello@ mail into the CRM, read-only. Astrid's replies are drafts
// (delivery "suggested") for staff in the Astrid tab. This function never sends email.
// Stays off until HELLO_MAIL_SYNC=on (or manual) AND a human connects hello@ with
// Gmail read-only OAuth. Do not set GMAIL_ASTRID_COMPOSE unless staff should also
// see Gmail drafts. Scheduled functions run only on the published production deploy.

import { syncHelloMail, syncMode } from "./_astrid_sync.mts";

export default async function handler(): Promise<Response> {
  if (syncMode() !== "on") return new Response(JSON.stringify({ ok: true, skipped: "HELLO_MAIL_SYNC is not on" }), { status: 200 });
  try {
    const summary = await syncHelloMail();
    console.log("hello-mail-sync", JSON.stringify({ ...summary, errors: summary.errors ? summary.errors.length : 0 }));
    return new Response(JSON.stringify(summary), { status: 200 });
  } catch (err: any) {
    console.error("hello-mail-sync failed:", String(err && (err.code || err.message) || err).slice(0, 120));
    return new Response(JSON.stringify({ ok: false }), { status: 200 });
  }
}

export const config = { schedule: "*/5 * * * *" };
