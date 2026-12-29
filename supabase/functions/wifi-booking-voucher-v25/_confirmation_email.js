// The one "Booking confirmed" email: booking details and Wi-Fi code together.
//
// Pure functions only (no network, no database), so the same file is imported
// by the edge function (index.ts) and by tests/booking-confirmation.test.js.
//
//   describeBooking(booking, site)   what was booked, from Spacebring and,
//                                    when it came through the website, from
//                                    desk_day_bookings / boardroom_bookings
//   confirmationEmail(details, wifi, gate, door, ask)
//                                    the combined email. gate is left out when
//                                    the booking did not ask for estate gate
//                                    codes, and the email is then unchanged.
//                                    ask: { gate: true } adds the first-booking
//                                    estate-access question. Signature unchanged.
//                                    { jobs } prints each pass. { follow: true }
//                                    says the code will follow. { silent: true }
//                                    leaves it out because every pass failed.
//                                    door: { url, window } adds the Kisi
//                                    door access link (v25); left out, the
//                                    email is unchanged.
//   gateEnqueueBody(booking, site)   the gate-code enqueue body, or null
//   wifiOnlyEmail(details, wifi)     the code on its own, for a booking whose
//                                    confirmation has already gone out
//   alreadyConfirmed(site)           has the website sent a confirmation?

import { VH_SIGNATURE_HTML } from "./_signature.js";
import { LIGHTS } from "./_kisi.js";
import { GATE_ASK } from "./_gate_pref.js";

export const MENU_URL = "https://village-stay-welcome-preview.netlify.app/menu/";
export const MAPS_URL = "https://maps.app.goo.gl/im2Y2uyJzdBsV9gh7";
export const VILLAGE_APP = "https://members.villagehub.co.za";
const TZ = "Africa/Johannesburg";
const HUB_PHONE = "+27 63 260 3513";

// Keep in step with netlify/functions/_closed_days.js (a test compares them).
export const LIMITED_SERVICE = { from: "2026-12-19", to: "2027-01-03" };

// Keep in step with netlify/functions/_boardroom.js (a test compares them).
export const NEEDS = {
  screen: "Screen to present on (HDMI or USB-C)",
  video_call: "Video call set-up (camera and room audio)",
  setup_help: "Someone to help us set up on arrival",
};

const BRAND = { brown: "#6B4423", gold: "#C9A24B", cream: "#FAF8F6", ink: "#2A2118", muted: "#6F6355" };

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export function esc(x) {
  return String(x ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function dateText(d) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(d)).replace(",", "");
}
function timeText(d) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(d));
}
function dateKey(d) { return new Date(new Date(d).getTime() + 2 * 3600000).toISOString().slice(0, 10); } // SAST, no DST

export function rand(n) {
  const [whole, cents] = Number(n).toFixed(2).split(".");
  return "R" + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (cents === "00" ? "" : "." + cents);
}

/** The website reference on a booking, if it has one: HD-2026-0036, BR-2026-0016. */
export function websiteReference(b) {
  const meta = clean(b?.metadata?.vh_reference);
  if (/^(HD|BR)-\d{4}-\d{4,}/.test(meta)) return meta;
  const m = String(b?.title ?? "").match(/\((HD|BR)-\d{4}-\d{4,}(-[A-Z0-9]+)?\)/);
  return m ? m[0].slice(1, -1) : null;
}

const DESK_PRODUCTS = { hour: "Hot desk, by the hour", half: "Hot desk, half day", day: "Hot desk, full day" };

function spaceLabel(b, site) {
  if (site?.kind === "desk" && DESK_PRODUCTS[site.row.product]) return DESK_PRODUCTS[site.row.product];
  const t = String(b?.resource?.title ?? "");
  if (/chamber/i.test(t)) return "Village Chamber";
  if (/boardroom/i.test(t)) return "Village Boardroom";
  if (b?.resource?.type === "hotDesk") {
    if (/nomad|one day/i.test(t)) return DESK_PRODUCTS.day;
    if (/drifter|half day/i.test(t)) return DESK_PRODUCTS.half;
    if (/moment|per hour/i.test(t)) return DESK_PRODUCTS.hour;
    return "Hot desk";
  }
  return clean(t.replace(/\s*-\s*R[\d,]+.*$/, "").replace(/[^\p{L}\p{N} ()&-]/gu, "")) || "Your space";
}

function peopleOf(b, site) {
  if (site?.kind === "boardroom" && Number(site.row.guests) > 0) return Number(site.row.guests);
  if (site?.kind === "desk" && Number(site.row.seats) > 0) return Number(site.row.seats);
  const q = Number(b?.quantity ?? b?.seats);
  if (q > 0) return q;
  const m = String(b?.title ?? "").match(/(\d+)\s*people/i);
  return m ? Number(m[1]) : null; // a room booked in Spacebring does not record a head count
}

function companyOf(b, site) {
  const member = site?.row?.spacebring?.existing_member === true;
  if (site && !member) return site.row.billing === "company" ? clean(site.row.company_name) || null : null;
  if (site?.row?.billing === "company" && clean(site.row.company_name)) return clean(site.row.company_name);
  return clean(b?.customer?.company?.title) || clean(b?.customer?.title) || null;
}

/** What this booking cost. On a shared invoice it is this booking's own share, never the invoice total. */
function amountOf(b, site) {
  const member = site?.row?.spacebring?.existing_member === true;
  if (site && !member && Number(site.row.amount_incl_vat) > 0) return `${rand(site.row.amount_incl_vat)} incl. VAT`;
  const charges = (Array.isArray(b?.payments) ? b.payments : [])
    .filter((x) => (x?.transactionType ?? "charge") === "charge" && String(x?.status ?? "").toLowerCase() === "succeeded");
  let money = 0, credits = 0, passes = 0;
  for (const x of charges) {
    money += Number(x?.price?.money?.grossAmount ?? 0) || 0;
    credits += Number(x?.price?.credits?.totalAmount ?? 0) || 0;
    passes += Number(x?.price?.dayPasses?.totalAmount ?? 0) || 0;
  }
  const parts = [];
  if (money > 0) parts.push(`${rand(money)} incl. VAT`);
  if (credits > 0) parts.push(`${credits} booking ${credits === 1 ? "credit" : "credits"}`);
  if (passes > 0) parts.push(`${passes} day ${passes === 1 ? "pass" : "passes"}`);
  return parts.length ? parts.join(" and ") : null; // unknown: leave the line out rather than guess
}

/** site: { kind: "desk" | "boardroom", row } or null for a booking made in Spacebring. */
export function describeBooking(b, site) {
  const u = b?.userOwner ?? b?.customer?.user ?? b?.attendees?.[0]?.user ?? {};
  const row = site?.row ?? null;
  const name = clean([u.name, u.surname].filter(Boolean).join(" ")) || clean([row?.first_name, row?.last_name].filter(Boolean).join(" "));
  const isDesk = site?.kind === "desk" || b?.resource?.type === "hotDesk";
  const day = dateKey(b.startDate);
  const ends = dateKey(b.endDate) === day ? null : dateText(b.endDate); // only when it runs into another day
  return {
    first: clean(u.name).split(" ")[0] || clean(row?.first_name).split(" ")[0] || "there",
    name: name || null,
    reference: row?.reference ?? websiteReference(b),
    space: spaceLabel(b, site),
    date: dateText(b.startDate),
    time: ends ? `${timeText(b.startDate)} to ${ends}, ${timeText(b.endDate)}` : `${timeText(b.startDate)} to ${timeText(b.endDate)}`,
    starts: ends ? `${dateText(b.startDate)}, ${timeText(b.startDate)}` : null,
    ends: ends ? `${ends}, ${timeText(b.endDate)}` : null,
    people: peopleOf(b, site),
    company: companyOf(b, site),
    amount: amountOf(b, site),
    paidOnline: !!(site && row?.spacebring?.existing_member !== true && ["held", "confirmed"].includes(row.status)),
    isDesk,
    selfService: isDesk && day >= LIMITED_SERVICE.from && day <= LIMITED_SERVICE.to,
    needs: site?.kind === "boardroom" ? (row.needs || []).map((n) => NEEDS[n]).filter(Boolean) : [],
    catering: site?.kind === "boardroom" ? row.catering ?? null : null,
    boardroomSite: site?.kind === "boardroom",
    deskSite: site?.kind === "desk",
    gate: Number(row?.gate_codes) > 0 ? Number(row.gate_codes) : null,
  };
}

/** " Estate gate code: 48291", or the plural with a comma list. Empty when there is no code, so the WhatsApp is unchanged.
 *  One space only: Meta rejects newlines, tabs, and more than four spaces in a row inside a template variable. */
export function gateCodeNote(codes) {
  const list = [];
  for (const raw of codes || []) {
    const code = String(raw ?? "").replace(/\s/g, "");
    if (code) list.push(code);
  }
  if (!list.length) return "";
  return ` ${list.length === 1 ? "Estate gate code" : "Estate gate codes"}: ${list.join(", ")}`;
}

/** Append the note to the variables that already carry the Wi-Fi code. The network-only slot is left alone.
 *  Returns the same object when there is nothing to add. */
export function withGateCode(vars, codes) {
  const note = gateCodeNote(codes);
  if (!note || !vars) return vars;
  const out = { ...vars };
  for (const key of ["wifi_line", "wifi_code", "arrival_info", "arrival_info_warm", "arrival_extra"]) {
    if (typeof out[key] === "string") out[key] += note;
  }
  return out;
}

/** People for gate-code: the booker, then Guest 2, Guest 3, ... up to 10. null when none were asked for. */
export function gateEnqueueBody(b, site) {
  const row = site?.row;
  const n = Math.min(10, Math.floor(Number(row?.gate_codes)));
  if (!(n > 0) || !b?.id) return null;
  const u = b.userOwner ?? b.customer?.user ?? b.attendees?.[0]?.user ?? {};
  const first = clean(u.name).split(" ")[0] || clean(row.first_name).split(" ")[0] || "Guest";
  const last = clean(u.surname) || clean(row.last_name) || "Guest";
  const phone = clean(row.phone) || clean(u.phoneNumber);
  const email = clean(row.email) || clean(u.email);
  const people = [];
  for (let i = 1; i <= n; i++) {
    people.push({ first_name: first, last_name: i === 1 ? last : `Guest ${i}`, phone, email });
  }
  return {
    mode: "enqueue",
    booking_ref: String(b.id),
    source: site.kind === "boardroom" ? "website_boardroom" : "website_desk",
    start_date: dateKey(b.startDate),
    end_date: dateKey(b.endDate),
    people,
    hold_for_confirmation: true,
  };
}

/** True when the website has already sent this booking its own confirmation. */
export function alreadyConfirmed(site) {
  const m = site?.row?.steps?.confirmed_mail;
  return !!m && !m.suppressed && m.via !== "wifi";
}

/** "1 day", "2 days", "10 hours". */
export function validityText(minutes) {
  const n = Number(minutes);
  if (!(n > 0)) return "";
  if (n >= 1440) return `${n / 1440} day${n > 1440 ? "s" : ""}`;
  return `${n / 60} hours`;
}

// ---------- building blocks ----------

// One blank line between paragraphs. Paragraphs are inline text, not <p> or
// <div>, so <br><br> gives exactly one; a table already ends its own line.
const GAP = "<br><br>";

function detailRows(d) {
  return [
    ["Space", d.space],
    ...(d.ends ? [["Starts", d.starts], ["Ends", d.ends]] : [["Date", d.date], ["Time", d.time]]),
    ["People", d.people],
    ["Booked by", d.name],
    ["Company", d.company],
    ["Amount", d.amount],
    ["Gate access", d.gate ? `${d.gate} ${d.gate === 1 ? "code" : "codes"} requested` : null],
    ["Reference", d.reference],
  ].filter(([, v]) => v !== null && v !== undefined && v !== "");
}

function detailsBox(d) {
  const rows = detailRows(d).map(([k, v]) =>
    `<tr><td valign="top" style="padding:3px 16px 3px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:21px;color:${BRAND.muted};white-space:nowrap">${k}</td><td valign="top" style="padding:3px 0;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:21px;color:${BRAND.ink}"><strong>${esc(v)}</strong></td></tr>`).join("\n");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;background-color:${BRAND.cream}"><tbody><tr>
<td width="4" style="width:4px;background-color:${BRAND.gold};font-size:0;line-height:0">&nbsp;</td>
<td style="padding:14px 18px">
<div style="font-size:13px;letter-spacing:1px;color:${BRAND.brown}"><strong>YOUR BOOKING</strong></div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin-top:8px"><tbody>
${rows}
</tbody></table>
</td></tr></tbody></table>`;
}

function wifiBox(w) {
  const lasts = w.validity ? ` ⏱️ The code starts when you first log in and lasts ${esc(w.validity)}.` : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tbody><tr>
<td style="border:2px solid ${BRAND.gold};border-radius:10px;background-color:#FFFFFF;padding:14px 18px">
<div style="font-size:13px;letter-spacing:1px;color:${BRAND.brown}"><strong>YOUR WI-FI</strong></div><br>
<div style="font-size:18px">📶 Network: <strong>${esc(w.network)}</strong></div>
<div style="font-size:18px">🔑 Your code: <strong style="font-size:22px;letter-spacing:2px">${esc(w.code)}</strong></div><br>
<div style="font-size:14px;color:${BRAND.muted}">Connect to <strong>${esc(w.network)}</strong> and enter your code on the login page that pops up.${lasts}</div>
</td></tr></tbody></table>`;
}

function doorBox(door) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tbody><tr>
<td style="border:2px solid ${BRAND.gold};border-radius:10px;background-color:#FFFFFF;padding:14px 18px">
<div style="font-size:13px;letter-spacing:1px;color:${BRAND.brown}"><strong>DOOR ACCESS</strong></div><br>
<div style="font-size:15px">For door access, tap here to open the front door:</div><br>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tbody><tr>
<td style="border-radius:8px;background-color:${BRAND.brown}"><a href="${esc(door.url)}" style="display:inline-block;padding:12px 22px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;color:#FFFFFF;text-decoration:none">🔓 Open the front door</a></td>
</tr></tbody></table><br>
<div style="font-size:15px"><strong>Your access</strong> ${esc(door.window)}</div><br>
<div style="font-size:14px;color:${BRAND.muted}">At the door, tap the button, then tap the door to open it. No app or password needed. The link is just for you, so please don't forward it.</div><br>
<div style="font-size:15px">💡 ${esc(LIGHTS)}</div>
</td></tr></tbody></table>`;
}

function doorText(door) {
  return [
    "DOOR ACCESS", `🔓 For door access, tap here to open the front door: ${door.url}`, `Your access: ${door.window}`, "",
    "At the door, tap the link, then tap the door to open it. No app or password needed. The link is just for you, so please don't forward it.", "",
    `💡 ${LIGHTS}`,
  ];
}

const nb = (s) => esc(s).replace(HUB_PHONE, `<span style="white-space:nowrap">${HUB_PHONE}</span>`);
const link = (href, label) => `<a href="${href}" style="color:${BRAND.brown};font-weight:bold">${label}</a>`;

function wrap(preheader, blocks) {
  return `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:${BRAND.ink};max-width:600px">
${blocks.filter(Boolean).map((x) => x + (x.endsWith("</table>") ? "<br>" : GAP)).join("\n")}
</div>
${VH_SIGNATURE_HTML}`;
}

function extras(d, gate) {
  const out = [];
  if (gate?.jobs?.length || gate?.silent) {
    // The passes are printed below, or every one failed and the team already has the hand-made alert.
  } else if (gate?.follow) {
    out.push("Your estate gate access code will follow in a separate email and WhatsApp shortly.");
  } else if (d.gate) out.push(`Security gate: we'll contact you with your access ${d.gate === 1 ? "code" : "codes"} before your visit.`);
  if (d.needs.length) out.push(`We'll have the following ready for you: ${d.needs.join("; ").toLowerCase().replace("hdmi", "HDMI").replace("usb-c", "USB-C")}.`);
  if (d.catering === "village_table") out.push("Catering: we'll put you in touch with The Village Table, the restaurant downstairs. They'll send you a quote and bill you directly.");
  if (d.catering === "own") out.push("Catering: you're welcome to bring your own.");
  return out;
}

function perk(d) {
  if (d.boardroomSite) return "Coffee, tea and water are included";
  if (d.deskSite) return "Coffee and tea are on us";
  return null;
}

function gatePersonBlock(job) {
  const img = job.pass_url
    ? `<br><br><img src="${esc(job.pass_url)}" alt="Visitor access pass ${esc(job.code)}" width="260" style="width:260px;max-width:100%;height:auto;border:0;border-radius:12px">`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tbody><tr>
<td style="border:2px solid ${BRAND.gold};border-radius:10px;background-color:#FFFFFF;padding:14px 18px">
<div style="font-size:13px;letter-spacing:1px;color:${BRAND.brown}"><strong>ESTATE GATE</strong></div><br>
<div style="font-size:28px;line-height:1.3;font-weight:bold;letter-spacing:3px;color:${BRAND.brown}">${esc(job.code)}</div><br>
<div style="font-size:15px"><strong>For</strong> ${esc(clean(job.first_name))} ${esc(clean(job.last_name))}</div>
<div style="font-size:15px"><strong>Valid</strong> ${esc(job.window)}</div><br>
<div style="font-size:15px">Give the code or show the QR code to security at the Nooitgedacht Village main gate.</div>
</td></tr></tbody></table>${img}`;
}

function gatePlain(jobs) {
  const lines = [];
  for (const job of jobs) {
    lines.push(
      `Code: ${clean(job.code)}`,
      `For: ${clean(job.first_name)} ${clean(job.last_name)}`,
      `Valid ${clean(job.window)}`,
      "Give the code or show the QR code to security at the Nooitgedacht Village main gate.",
      "",
    );
  }
  return lines;
}

/** The combined email. wifi: { network, code, validity }. gate: optional, see the file header. */
export function confirmationEmail(d, wifi, gate, door, ask) {
  const ref = d.reference ? ` (${d.reference})` : "";
  const subject = `Booking confirmed: ${d.space} on ${d.date}${ref}`;
  const intro = `${d.paidOnline ? "Payment received, thank you. " : ""}Your booking at The Village Hub is confirmed. We can't wait to have you! 🌿`;
  const more = extras(d, gate);
  if (ask?.gate) more.unshift(GATE_ASK);
  const passes = gate?.jobs?.length ? gate.jobs : [];
  const help = `Plans changed, or need anything? Just reply to this email or WhatsApp us on ${HUB_PHONE}`;
  const coffee = perk(d);

  const arriveHtml = [
    "📍 1st Floor, The Foundry, Sauvignon Street, Nooitgedacht Village, Stellenbosch",
    `🗺️ ${link(MAPS_URL, "Get directions")}`,
    "🚗 Free parking right outside",
    d.selfService
      ? (door?.url
        ? `🔓 From 19 December to 3 January the floor is self-service. Use your door access link above to let yourself in, or the ${link(VILLAGE_APP, "Village app")}.`
        : `🔓 From 19 December to 3 January the floor is self-service. Download the ${link(VILLAGE_APP, "Village app")} so you can open the door.`)
      : "👋 Front desk open Monday to Friday, 08:00 to 17:00",
    d.selfService && !door?.url ? `💡 ${esc(LIGHTS)}` : null,
    coffee ? `☕ ${coffee}` : null,
    `🍽️ Drinks and food downstairs at The Village Table: ${link(MENU_URL, "View menu")}`,
  ].filter(Boolean).join("<br>\n");

  const html = wrap(`Your booking details, Wi-Fi code${door?.url ? " and door access link" : ""} for ${d.date}.`, [
    `<span style="font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:30px;color:${BRAND.brown}"><strong>Booking confirmed</strong></span>`,
    `<span style="font-size:17px">Hi ${esc(d.first)} 👋</span>`,
    esc(intro),
    detailsBox(d),
    wifiBox(wifi),
    door?.url ? doorBox(door) : null,
    ...passes.map(gatePersonBlock),
    `<span style="font-size:13px;letter-spacing:1px;color:${BRAND.brown}"><strong>WHEN YOU ARRIVE</strong></span><br>\n${arriveHtml}`,
    ...more.map(esc),
    `${nb(help)}${d.reference ? `, quoting <strong>${esc(d.reference)}</strong>` : ""}.`,
  ]);

  const text = [
    "BOOKING CONFIRMED", "",
    `Hi ${d.first} 👋`, "",
    intro, "",
    "YOUR BOOKING", ...detailRows(d).map(([k, v]) => `${k}: ${v}`), "",
    ...wifiText(wifi), "",
    ...(door?.url ? [...doorText(door), ""] : []),
    ...(passes.length ? ["YOUR ESTATE GATE", ...gatePlain(passes)] : []),
    "WHEN YOU ARRIVE",
    "📍 1st Floor, The Foundry, Sauvignon Street, Nooitgedacht Village, Stellenbosch",
    `🗺️ Get directions: ${MAPS_URL}`,
    "🚗 Free parking right outside",
    d.selfService
      ? (door?.url
        ? `🔓 From 19 December to 3 January the floor is self-service. Use your door access link above to let yourself in, or the Village app at ${VILLAGE_APP}.`
        : `🔓 From 19 December to 3 January the floor is self-service. Download the Village app at ${VILLAGE_APP} so you can open the door.`)
      : "👋 Front desk open Monday to Friday, 08:00 to 17:00",
    ...(d.selfService && !door?.url ? [`💡 ${LIGHTS}`] : []),
    ...(coffee ? [`☕ ${coffee}`] : []),
    `🍽️ Drinks and food downstairs at The Village Table: ${MENU_URL}`, "",
    ...more.flatMap((x) => [x, ""]),
    `${help}${d.reference ? `, quoting ${d.reference}` : ""}.`, "",
    "The Village Hub team",
    "hello@villagehub.co.za | www.villagehub.co.za",
  ].join("\n");

  return { subject, html, text };
}

function wifiText(w) {
  return [
    "YOUR WI-FI", `📶 Network: ${w.network}`, `🔑 Your code: ${w.code}`, "",
    `Connect to ${w.network} and enter your code on the login page that pops up.${w.validity ? ` ⏱️ The code starts when you first log in and lasts ${w.validity}.` : ""}`,
  ];
}

/** Only when a confirmation has already gone out. Deliberately not titled "confirmed". */
export function wifiOnlyEmail(d, wifi, door) {
  const subject = `Your Wi-Fi code: ${d.space} on ${d.date}${d.reference ? ` (${d.reference})` : ""}`;
  const intro = `Here is the Wi-Fi code for your booking: ${d.space} on ${d.date}, ${d.time}.`;
  const help = `Need anything? Just reply to this email or WhatsApp us on ${HUB_PHONE}.`;
  return {
    subject,
    html: wrap(`Your Wi-Fi code for ${d.date}.`, [
      `<span style="font-size:17px">Hi ${esc(d.first)} 👋</span>`,
      esc(intro),
      wifiBox(wifi),
      door?.url ? doorBox(door) : null,
      `🍽️ Drinks and food downstairs at The Village Table: ${link(MENU_URL, "View menu")}`,
      nb(help),
    ]),
    text: [`Hi ${d.first} 👋`, "", intro, "", ...wifiText(wifi), "", ...(door?.url ? [...doorText(door), ""] : []), `🍽️ Drinks and food downstairs at The Village Table: ${MENU_URL}`, "", help, "", "The Village Hub team"].join("\n"),
  };
}
