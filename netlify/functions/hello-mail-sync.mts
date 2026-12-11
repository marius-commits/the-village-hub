// Every 5 minutes: hello@ mail into the CRM, and Astrid's draft replies (never sent).
// Dark until HELLO_MAIL_SYNC=on in Netlify. Scheduled functions only run on the published
// production deploy, so a preview never syncs on its own; staff can run one sync from the
// command centre (Astrid tab, "Sync hello@ now") when HELLO_MAIL_SYNC is on or manual.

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
