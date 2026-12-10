// The one "Booking confirmed" email: full booking details + Wi-Fi code + menu link.
// Used by wifi-booking-voucher-next when wifi_booking_config.combined_email_enabled = true.
//
// One confirmation per booking: website bookings (desk_day_bookings, boardroom_bookings) are claimed in
// public.booking_confirmations (primary key = Spacebring booking id) before the email is queued. The website claims
// the same row before its own fallback. Whoever inserts first sends the confirmation; the other never does.
// If the website got there first, the guest still gets the code, in an email that does not confirm a second time.

const TZ = "Africa/Johannesburg";
const MAPS = "https://maps.app.goo.gl/im2Y2uyJzdBsV9gh7";
const C = { brown: "#6B4423", gold: "#C9A24B", cream: "#FAF8F6", ink: "#2A2118", muted: "#6F6355" };
// Same dates and wording as netlify/functions/_closed_days.js on the website.
const SELF_SERVICE = { from: "2026-12-19", to: "2027-01-03" };
const DOOR_NOTE = "From 19 December to 3 January the floor is self-service. Download the Village app at https://members.villagehub.co.za so you can open the door once your booking is confirmed.";
const NEEDS: Record<string, string> = { screen: "screen to present on (HDMI or USB-C)", video_call: "video call set-up (camera and room audio)", setup_help: "someone to help you set up on arrival" };
const DESK: Record<string, string> = { hour: "Hot desk, by the hour", half: "Hot desk, half day", day: "Hot desk, full day" };

export type Web = { kind: "desk" | "boardroom"; row: any };
export type Details = {
  reference: string | null; space: string; isDesk: boolean; start: Date; end: Date; people: number | null;
  company: string | null; amount: string | null; paidMoney: boolean; web: Web | null;
};

const esc = (x: unknown) => String(x ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clean = (x: unknown) => String(x ?? "").replace(/\s+/g, " ").trim();
const fmt = (o: Intl.DateTimeFormatOptions) => (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...o }).format(d).replace(",", "");
const dayYear = fmt({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
const day = fmt({ weekday: "long", day: "numeric", month: "long" });
const hm = fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const iso = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

export function rand(n: number): string {
  const [w, cents] = n.toFixed(2).split(".");
  return "R" + w.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (cents === "00" ? "" : "." + cents);
}

/** The website's own record of this booking, or null for a Spacebring-only booking. Throws on a database error, so the
 *  booking is retried instead of being mistaken for a Spacebring-only one (which would skip the claim). */
export async function websiteBooking(c: any, b: any): Promise<Web | null> {
  const ref = clean(b.metadata?.vh_reference);
  for (const [kind, table] of [["desk", "desk_day_bookings"], ["boardroom", "boardroom_bookings"]] as const) {
    const byId = await c.from(table).select("*").eq("spacebring->>booking_id", b.id).limit(1);
    if (byId.error) throw new Error(`website booking lookup: ${byId.error.message}`);
    if (byId.data?.[0]) return { kind, row: byId.data[0] };
    if (!ref) continue;
    // The webhook can arrive before the website has saved the booking id. Match on the reference, but only while the
    // row has no other booking id: a second person's booking must never pick up the first person's details.
    const byRef = await c.from(table).select("*").eq("reference", ref).limit(1);
    if (byRef.error) throw new Error(`website booking lookup: ${byRef.error.message}`);
    const row = byRef.data?.[0];
    if (row && !row.spacebring?.booking_id) return { kind, row };
  }
  return null;
}

/** "wifi": this function sends the confirmation (also on a retry). "website": the website already sent one. */
export async function claimConfirmation(c: any, bookingRef: string): Promise<"wifi" | "website"> {
  const ins = await c.from("booking_confirmations").insert({ booking_ref: bookingRef, sent_by: "wifi" });
  if (!ins.error) return "wifi";
  if (String(ins.error.code) !== "23505") throw new Error(`confirmation claim: ${ins.error.message}`);
  const cur = await c.from("booking_confirmations").select("sent_by").eq("booking_ref", bookingRef).maybeSingle();
  if (cur.error || !cur.data) throw new Error(`confirmation claim read: ${cur.error?.message ?? "no row"}`);
  return cur.data.sent_by === "website" ? "website" : "wifi";
}

/** A website hold whose invoice is already paid. The website itself only notices on its 15-minute run. */
export async function holdIsPaid(c: any, b: any, invoicePaid: (id: string) => Promise<boolean>): Promise<boolean> {
  const web = await websiteBooking(c, b);
  const id = web?.row?.spacebring?.invoice_id;
  if (!id || !["held", "confirmed"].includes(web!.row.status)) return false;
  return await invoicePaid(String(id));
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : one.endsWith("s") ? "es" : "s"}`;

function amountOf(b: any, web: Web | null): { text: string | null; money: boolean } {
  if (web) {
    if (web.row.spacebring?.existing_member && !web.row.spacebring?.invoice_id) return { text: "On your Village Hub membership", money: false };
    const n = Number(web.row.amount_incl_vat);
    return web.row.amount_incl_vat != null && Number.isFinite(n) ? { text: `${rand(n)} incl. VAT`, money: true } : { text: null, money: false };
  }
  // payments[] is this booking's own charge, so a shared invoice still shows each person only their own amount.
  const list: any[] = (Array.isArray(b.payments) ? b.payments : b.payment ? [b.payment] : [])
    .filter((x: any) => (x?.transactionType ?? "charge") === "charge" && String(x?.status ?? "").toLowerCase() === "succeeded");
  const sum = (f: (x: any) => unknown) => list.reduce((t, x) => t + (Number(f(x)) || 0), 0);
  const money = Math.round(sum((x) => x.price?.money?.grossAmount) * 100) / 100;
  const credits = sum((x) => x.price?.credits?.totalAmount), passes = sum((x) => x.price?.dayPasses?.totalAmount);
  const parts = [money > 0 ? `${rand(money)} incl. VAT` : "", credits > 0 ? plural(credits, "credit") : "", passes > 0 ? plural(passes, "day pass") : ""].filter(Boolean);
  return { text: parts.length ? parts.join(" + ") : null, money: money > 0 };
}

export function detailsOf(b: any, web: Web | null): Details {
  const title = clean(b.resource?.title);
  const isDesk = web ? web.kind === "desk" : b.resource?.type === "hotDesk";
  let space: string;
  if (web?.kind === "desk") space = DESK[web.row.product] ?? "Hot desk";
  else if (/chamber/i.test(title)) space = "Village Chamber";
  else if (/boardroom/i.test(title)) space = "Village Boardroom";
  else if (isDesk) { const m = title.match(/Village (Moment|Drifter|Nomad|Wanderer|Visitor|Local|Resident)/i); space = m ? `Hot desk (${m[0]})` : "Hot desk"; }
  else space = clean(title.replace(/\s*-\s*R[\d,]+.*$/, "").replace(/[^\p{L}\p{N} ()&-]/gu, "")) || "Your space";
  const n = web ? Number(web.kind === "desk" ? web.row.seats : web.row.guests)
    : isDesk ? Number(b.quantity ?? 1) : Number(b.metadata?.vh_guests) || (b.attendees?.length ? b.attendees.length + 1 : 0);
  const a = amountOf(b, web);
  return {
    reference: web?.row?.reference ?? null, space, isDesk, start: new Date(b.startDate), end: new Date(b.endDate),
    people: Number.isFinite(n) && n > 0 ? n : null,
    company: (web ? clean(web.row.company_name) : clean(b.customer?.company?.title)) || null,
    amount: a.text, paidMoney: a.money, web,
  };
}

export function renderBookingEmail(o: { d: Details; first: string; net: string; code: string; validity: string; kind: "confirmation" | "code_only"; menuUrl: string; signatureHtml: string }) {
  const { d, net, code } = o;
  const confirm = o.kind === "confirmation";
  const sameDay = iso(d.start) === iso(d.end);
  const selfService = iso(d.start) >= SELF_SERVICE.from && iso(d.start) <= SELF_SERVICE.to;
  const ref = d.reference ? ` (${d.reference})` : "";
  const shortSpace = d.isDesk ? "hot desk" : d.space;
  const subject = confirm ? `Booking confirmed: ${shortSpace} on ${day(d.start)}${ref}` : `Your Wi-Fi code for ${day(d.start)}${ref}`;

  const rows: [string, string][] = [];
  if (d.reference) rows.push(["Reference", d.reference]);
  rows.push(["Space", d.space]);
  if (sameDay) rows.push(["Date", dayYear(d.start)], ["Time", `${hm(d.start)} to ${hm(d.end)}`]);
  else rows.push(["Starts", `${dayYear(d.start)}, ${hm(d.start)}`], ["Ends", `${dayYear(d.end)}, ${hm(d.end)}`]);
  if (d.people) rows.push(["People", String(d.people)]);
  if (d.company) rows.push(["Company", d.company]);
  if (d.amount) rows.push(["Amount", d.amount]);

  const intro = !confirm ? `Here is your Wi-Fi code for ${day(d.start)}.`
    : `${d.paidMoney ? "Payment received, thank you. " : ""}Your booking at The Village Hub is confirmed. We can't wait to have you! 🌿`;
  const how = `Connect to ${net} and enter your code on the login page that pops up. The code starts when you first log in and lasts ${o.validity}.`;
  const share = d.web?.kind === "boardroom" ? " You can share it with your guests." : "";

  const extra: string[] = [];
  if (confirm) {
    const r = d.web?.row;
    if (d.web?.kind === "boardroom") {
      const needs = (r.needs ?? []).map((n: string) => NEEDS[n]).filter(Boolean);
      extra.push(`Coffee, tea and water are included.${needs.length ? ` We will also have the following ready for you: ${needs.join("; ")}.` : ""}`);
      if (r.catering === "village_table") extra.push("Catering: we will put you in touch with The Village Table, the restaurant downstairs. They will send you a quote and bill you directly.");
      if (r.catering === "own") extra.push("Catering: you are welcome to bring your own.");
    } else if (d.web) extra.push("Coffee and tea are on us.");
    if (d.isDesk && !selfService) extra.push("Come up to the front desk, open Monday to Friday 08:00 to 17:00, and we will show you to a desk.");
  }
  if (selfService && d.isDesk) extra.push(DOOR_NOTE);

  const help = confirm
    ? `Plans changed, or need anything? Reply to this email or WhatsApp us on +27 63 260 3513${d.reference ? `, quoting ${d.reference}` : ""}.`
    : "Anything you need, just reply to this email or WhatsApp us on +27 63 260 3513.";

  const text = [
    `Hi ${o.first} 👋`, "", intro, "",
    ...(confirm ? ["YOUR BOOKING", ...rows.map(([k, v]) => `${k}: ${v}`), ""] : []),
    "YOUR WI-FI", `📶 Network: ${net}`, `🔑 Your code: ${code}`, "", how + share, "",
    "FINDING US", "📍 1st Floor, The Foundry, Sauvignon Street, Nooitgedacht Village, Stellenbosch", `🗺️ Get directions: ${MAPS}`, "🚗 Free parking right outside", `☕ Coffee, drinks and food downstairs at The Village Table: View menu ${o.menuUrl}`, "",
    ...extra.flatMap((x) => [x, ""]), help,
  ].join("\n");

  const link = `color:${C.brown};font-weight:bold`;
  const head = (t: string) => `<strong style="font-size:13px;letter-spacing:1px;color:${C.brown}">${t}</strong>`;
  const box = (inner: string, border: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;background-color:${C.cream};${border}"><tr><td style="padding:16px 18px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:${C.ink}">${inner}</td></tr></table>`;
  const detailRows = rows.map(([k, v]) => `<tr><td valign="top" style="padding:3px 16px 3px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:${C.muted};white-space:nowrap">${esc(k)}</td><td valign="top" style="padding:3px 0;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:${C.ink}"><strong>${esc(v)}</strong></td></tr>`).join("");
  const linked = (x: string) => esc(x).replace("https://members.villagehub.co.za", `<a href="https://members.villagehub.co.za" style="${link}">members.villagehub.co.za</a>`);
  const html = `<!doctype html><html lang="en-ZA"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background-color:#ffffff">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">Wi-Fi: ${esc(net)}. Your code: ${esc(code)}.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px"><tr><td style="padding:8px 0;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:${C.ink}">
Hi ${esc(o.first)} 👋<br><br>
${esc(intro)}<br><br>
${confirm ? box(`${head("YOUR BOOKING")}<br><br><table role="presentation" cellpadding="0" cellspacing="0" border="0">${detailRows}</table>`, `border-left:4px solid ${C.gold}`) + "<br><br>" : ""}
${box(`${head("YOUR WI-FI")}<br><br><span style="font-size:18px">📶 Network: <strong>${esc(net)}</strong><br>🔑 Your code: <strong style="font-size:24px;letter-spacing:2px">${esc(code)}</strong></span><br><br><span style="font-size:14px;color:${C.muted}">${esc(how + share)}</span>`, `border:2px solid ${C.gold};border-radius:10px`)}<br><br>
${head("FINDING US")}<br>
📍 1st Floor, The Foundry, Sauvignon Street, Nooitgedacht Village, Stellenbosch<br>
🗺️ <a href="${MAPS}" style="${link}">Get directions</a><br>
🚗 Free parking right outside<br>
☕ Coffee, drinks and food downstairs at The Village Table: <a href="${o.menuUrl}" style="${link}">View menu</a><br><br>
${extra.map((x) => linked(x) + "<br><br>\n").join("")}${esc(help)}<br><br>
</td></tr></table>
${o.signatureHtml}</body></html>`;
  return { subject, html, text };
}
