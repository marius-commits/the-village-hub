import assert from "node:assert/strict"; import test from "node:test";
import * as M from "./booking_email.ts";
const SIG = "<!--SIG-->";
function db(t: Record<string, any[]>) { return { t, from(n: string) { let f: any[] = []; const q: any = {
  select: () => q, limit: () => Promise.resolve(run()), maybeSingle: () => { const r = run(); return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error }); },
  eq: (k: string, v: any) => { f.push([k, v]); return q; },
  insert: (r: any) => { t[n] ??= []; if (t[n].some((x) => x.booking_ref === r.booking_ref)) return Promise.resolve({ error: { code: "23505", message: "dup" } }); t[n].push(r); return Promise.resolve({ error: null }); } };
  const get = (r: any, k: string) => k.includes("->>") ? r[k.split("->>")[0]]?.[k.split("->>")[1]] : r[k];
  const run = () => ({ data: (t[n] ?? []).filter((r) => f.every(([k, v]) => get(r, k) === v)), error: null as any }); return q; } }; }
const desk = { title: "🏕 Village Nomad (One Day Pass) - R250 / Day", type: "hotDesk" };
const bk = (o: any) => ({ startDate: "2026-12-14T04:30:00Z", endDate: "2026-12-14T19:00:00Z", resource: desk, quantity: 1, ...o });
const row = (o: any) => ({ product: "day", seats: 1, amount_incl_vat: "287.50", status: "held", ...o });
const mail = (d: any, kind: any = "confirmation", first = "Liam", code = "abc123") => M.renderBookingEmail({ d, first, net: "The Village Hub Guest", code, validity: "1 day", kind, menuUrl: "https://village-stay-welcome-preview.netlify.app/menu/", signatureHtml: SIG });

test("shared invoice: each person has their own booking, details, amount and code", async () => {
  const c = db({ desk_day_bookings: [row({ reference: "HD-35", spacebring: { booking_id: "b1", invoice_id: "i" } }), row({ reference: "HD-35-S", spacebring: { booking_id: "b2", invoice_id: "i" } })] });
  const a: any = bk({ id: "b1", metadata: { vh_reference: "HD-35" } }), b: any = bk({ id: "b2", metadata: { vh_reference: "HD-35-S" } });
  const da = M.detailsOf(a, await M.websiteBooking(c, a)), dd = M.detailsOf(b, await M.websiteBooking(c, b));
  assert.equal(da.reference, "HD-35"); assert.equal(dd.reference, "HD-35-S"); assert.equal(da.amount, "R287.50 incl. VAT");
  assert.equal(await M.claimConfirmation(c, "b1"), "wifi"); assert.equal(await M.claimConfirmation(c, "b2"), "wifi");
  const ma = mail(da, "confirmation", "Liam", "aaa111"), mb = mail(dd, "confirmation", "Stacie", "bbb222");
  assert.match(ma.html, /aaa111/); assert.doesNotMatch(ma.html, /bbb222/); assert.match(mb.html, /<strong[^>]*>bbb222<\/strong>/);
});
test("a reused reference never borrows another booking's details; a webhook ahead of the website still matches", async () => {
  const c = db({ desk_day_bookings: [row({ reference: "HD-1", spacebring: { booking_id: "b1" } }), row({ reference: "HD-2", spacebring: {} })] });
  assert.equal(await M.websiteBooking(c, { id: "b9", metadata: { vh_reference: "HD-1" } }), null);
  assert.equal((await M.websiteBooking(c, { id: "b2", metadata: { vh_reference: "HD-2" } }))!.row.reference, "HD-2");
});
test("claim: retry keeps it, website's claim wins, code-only email does not confirm again", async () => {
  const c = db({ booking_confirmations: [{ booking_ref: "w", sent_by: "website" }], desk_day_bookings: [] });
  assert.equal(await M.claimConfirmation(c, "x"), "wifi"); assert.equal(await M.claimConfirmation(c, "x"), "wifi"); assert.equal(await M.claimConfirmation(c, "w"), "website");
  const m = mail(M.detailsOf(bk({ id: "w" }), null), "code_only");
  assert.doesNotMatch(m.subject + m.html + m.text, /confirmed/i); assert.match(m.html, /abc123/);
});
test("hold: only a paid invoice opens it", async () => {
  const c = db({ desk_day_bookings: [row({ spacebring: { booking_id: "b1", invoice_id: "i1" } }), row({ status: "released", spacebring: { booking_id: "b3", invoice_id: "i1" } }), row({ spacebring: { booking_id: "b4" } })] });
  assert.equal(await M.holdIsPaid(c, { id: "b1" }, async () => true), true); assert.equal(await M.holdIsPaid(c, { id: "b1" }, async () => false), false);
  for (const id of ["b3", "b4", "none"]) assert.equal(await M.holdIsPaid(c, { id }, async () => true), false);
});
test("Spacebring-only: amounts from the booking's own charge", () => {
  const p = (price: any) => [{ transactionType: "charge", status: "succeeded", price }];
  const am = (price: any) => M.detailsOf(bk({ id: "x", payments: p(price) }), null).amount;
  assert.equal(am({ money: { grossAmount: 1794 } }), "R1,794 incl. VAT"); assert.equal(am({ dayPasses: { totalAmount: 1 } }), "1 day pass"); assert.equal(am({ dayPasses: { totalAmount: 2 } }), "2 day passes"); assert.equal(am({ credits: { totalAmount: 2 } }), "2 credits");
  assert.equal(M.detailsOf(bk({ id: "x", paymentCategory: "free" }), null).amount, null);
});
const real = { deskWeb: { d: M.detailsOf(bk({ id: "1" }), { kind: "desk", row: row({ reference: "HD-2026-TEST", company_name: "Example Company (Pty) Ltd", spacebring: { invoice_id: "i" } }) }), k: "confirmation" },
  spacebringRoom: { d: M.detailsOf({ id: "2", startDate: "2026-12-14T07:30:00Z", endDate: "2026-12-14T08:30:00Z", resource: { title: "VILLAGE CHAMBER", type: "room" }, customer: { company: { title: "Example Company (Pty) Ltd" } }, payments: [{ transactionType: "charge", status: "succeeded", price: { money: { grossAmount: 402.5 } } }] }, null), k: "confirmation" },
  boardroomWeb: { d: M.detailsOf({ id: "3", startDate: "2026-12-14T07:00:00Z", endDate: "2026-12-14T09:00:00Z", resource: { title: "Village Boardroom", type: "room" } }, { kind: "boardroom", row: { reference: "BR-2026-TEST", guests: 8, amount_incl_vat: "920", needs: ["screen"], catering: "village_table", spacebring: { invoice_id: "i" } } }), k: "confirmation" },
  festive: { d: M.detailsOf(bk({ id: "4", startDate: "2026-12-21T04:30:00Z", endDate: "2026-12-21T19:00:00Z" }), null), k: "confirmation" }, codeOnly: { d: M.detailsOf(bk({ id: "5" }), null), k: "code_only" } };
test("every version: code bold, menu link, blank lines, no WhatsApp-code line, no em dash, text matches", () => {
  for (const [n, r] of Object.entries(real)) { const m = mail(r.d, r.k, "Marius"); 
    assert.match(m.html, /<strong[^>]*>abc123<\/strong>/); assert.match(m.html, /<strong>The Village Hub Guest<\/strong>/); assert.match(m.html, /village-stay-welcome-preview\.netlify\.app\/menu\//); assert.match(m.html, /<br><br>/); assert.ok(m.html.includes(SIG));
    for (const s of [m.subject, m.html, m.text]) { assert.doesNotMatch(s, /by WhatsApp|undefined|null|NaN|—|Invalid/); } assert.match(m.text, /abc123/); }
  assert.match(mail(real.festive.d).text, /self-service/); assert.doesNotMatch(mail(real.festive.d).text, /front desk/);
});
test("names and companies are escaped", () => { const m = mail({ ...real.deskWeb.d, company: "<b>A & B</b>" }, "confirmation", "<i>x"); assert.doesNotMatch(m.html, /<b>A|<i>x/); });
