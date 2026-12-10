# Exact edits to wifi-booking-voucher-next/index.ts (from live version 4, internal v21/v22)

Everything new is behind `wifi_booking_config.combined_email_enabled`. With it off, the function behaves as it does today.

1. After the `createClient` import, add:

       import { claimConfirmation, detailsOf, holdIsPaid, renderBookingEmail, websiteBooking } from "./booking_email.ts";

2. `const VERSION = "v21";` becomes `const VERSION = "v23";`

3. `handleBooking`, replace
   `if (!isCancel && isHold) return { booking: b.id, action: "skipped_hold_unpaid" };`
   with

       if (!isCancel && isHold) {
         const paid = cfg.combined_email_enabled === true && await holdIsPaid(c, b, async (id) => { const d = await spacebringGet(c, `/billing/invoices/v1/${id}`); return invoiceIsPaid(d?.invoice ?? d); }).catch(() => false);
         if (!paid) return { booking: b.id, action: "skipped_hold_unpaid" };
       }

4. `processBooking`, directly above `// mint (idempotent: reuse an existing code for this booking)`, add:

       const combined = cfg.combined_email_enabled === true;
       const web = combined && !opts.test ? await websiteBooking(c, b) : null;

5. `processBooking`, directly below `const msg = render({ ...row, ...view }, ssidRow?.value?.value ?? null);`, add:

       if (combined && email) {
         const kind = web && (await claimConfirmation(c, b.id)) === "website" ? "code_only" : "confirmation";
         const m = renderBookingEmail({ d: detailsOf(b, web), first, net: ssidRow?.value?.value ?? "The Village Hub Guest", code: String(code), validity: view._validity, kind, menuUrl: MENU_URL, signatureHtml: VH_SIGNATURE_HTML });
         msg.subject = m.subject; msg.html = m.html; msg.email = m.text;
       }

6. `processBooking`, the email must not depend on WhatsApp succeeding. Replace
   `if (email && (liveOk || opts.test) && row.status !== "error") {` and the line under it
   `if (existing?.email_status === "sent") row.email_status = "sent";`
   with

       if (email && (liveOk || opts.test) && (combined || row.status !== "error")) {
         if (existing?.email_status === "sent" || (combined && existing?.email_status === "sending")) row.email_status = existing.email_status;
