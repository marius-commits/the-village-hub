// Astrid books by collecting the same fields as the website forms, one at a time,
// then calling the existing desk and boardroom parsers. A real pipeline call
// (holds, invoice, confirmation) happens only when ASTRID_BOOKING_COMMIT=true.
// Until then, and on every preview, ASTRID_BOOKING_DRY_RUN defaults to true:
// the price and the hold time come from the form rules, and nothing is sent.

const D = require('./_deskday');
const B = require('./_boardroom');
const cfg = {
  dryRun() { return String(process.env.ASTRID_BOOKING_DRY_RUN || 'true').toLowerCase() !== 'false'; },
  commit() { return String(process.env.ASTRID_BOOKING_COMMIT || '').toLowerCase() === 'true'; },
};

const done = new Map();

function blank() {
  return { kind: '', product: '', date: '', start: '', duration_minutes: '', half: '', guests: '', room: '',
    meeting_type: '', catering: '', needs: [], billing: '', company_name: '', first_name: '', last_name: '',
    email: '', phone: '', notes: '', gate_codes: '', terms_accepted: false, popia_consent: false, confirmed: false,
    plan: '', files: [], lang: '' };
}

function saidYes(text) {
  return /^(yes|yep|yeah|ok|okay|confirm|book it|ja|ja dankie|bevestig)\b/i.test(String(text || '').trim());
}

const HOUR_WORDS = { one: 1, een: 1, two: 2, twee: 2, three: 3, drie: 3 };
function hoursIn(text) {
  const t = String(text || '').trim();
  const m = t.match(/\b(\d{1,2})\s*(?:hours?|hrs?|ure|uur)\b/i);
  if (m) return Number(m[1]);
  const w = t.match(/\b(one|een|two|twee|three|drie)\s*(?:hours?|ure|uur)\b/i);
  if (w) return HOUR_WORDS[w[1].toLowerCase()];
  if (/^\d{1,2}$/.test(t)) return Number(t);
  return null;
}
function grab(draft, text, now) {
  const t = String(text || '').trim();
  if (!draft.kind) {
    if (/raadsaal|die raadsaal|boardroom|meeting room|vergader|office 14|kantoor 14/i.test(t)) draft.kind = 'boardroom';
    else if (/virtual office|virtuele kantoor/i.test(t)) draft.kind = 'virtual';
    else if (/desk|day pass|lessenaar|half day|halwe dag|by the hour|per uur/i.test(t)) draft.kind = 'desk';
  }
  if (draft.kind === 'virtual' && !draft.plan) {
    if (/virtual pro|virtueel pro/i.test(t)) draft.plan = 'Village Virtual Pro';
    else if (/village virtual|virtuele kantoor\b/i.test(t) && !/address|adres/i.test(t)) draft.plan = 'Village Virtual';
    else if (/village address|adres-pakket|address plan/i.test(t)) draft.plan = 'Village Address';
  }
  if (draft.kind === 'desk' && !draft.product) {
    if (/half|halwe/i.test(t)) draft.product = 'half';
    else if (/full day|day pass|hele dag|dagpas/i.test(t)) draft.product = 'day';
    else if (/\bhour\b|\buur\b|per uur/i.test(t)) draft.product = 'hour';
  }
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) {
    if (/afternoon|middag/i.test(t)) draft.half = 'afternoon';
    else if (/morning|oggend/i.test(t)) draft.half = 'morning';
  }
  if (!draft.date && now) {
    const parsed = require('./_astrid_live.js').parseDate(t, now);
    if (parsed) draft.date = parsed;
  }
  const time = t.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (time && !draft.start && draft.product !== 'day' && draft.kind !== 'virtual') draft.start = time[1].padStart(2, '0') + ':' + time[2];
  const missing = ask(draft, 'en');
  if (/how long|hoe lank|how many hours|hoeveel ure/i.test(missing)) {
    const h = hoursIn(t);
    if (h && h >= 1 && h <= 12) draft.duration_minutes = String(h * 60);
  } else if (draft.product === 'hour' && !draft.duration_minutes) {
    const h = hoursIn(t);
    if (h && h >= 1 && h <= 3) draft.duration_minutes = String(h * 60);
  }
  const people = t.match(/\b(\d{1,2})\s*(?:people|guests|mense|persone)\b/i);
  if (people && !draft.guests) draft.guests = people[1];
  else if (draft.kind === 'boardroom' && !draft.guests && /^\d{1,2}$/.test(t) && /how many people|hoeveel mense/i.test(missing)) draft.guests = t;
  if (draft.kind === 'boardroom' && !draft.meeting_type) {
    if (/workshop|werkswinkel/i.test(t)) draft.meeting_type = 'workshop';
    else if (/client|klient|kliënt/i.test(t)) draft.meeting_type = 'client_meeting';
    else if (/interview|onderhoud/i.test(t)) draft.meeting_type = 'interviews';
    else if (/video/i.test(t)) draft.meeting_type = 'video_call';
    else if (/strategy|strategie/i.test(t)) draft.meeting_type = 'strategy';
    else if (/\bboard\b|direksie/i.test(t)) draft.meeting_type = 'board_meeting';
    else if (/other|ander/i.test(t) && /kind of meeting|soort vergadering/i.test(missing)) draft.meeting_type = 'other';
  }
  if (draft.kind === 'boardroom' && !draft.catering && /no catering|none|geen spyseniering|geen/i.test(t) && /catering|spyseniering/i.test(missing)) draft.catering = 'none';
  if (!draft.billing && /\bpersonal\b|myself|persoonlik|ek self/i.test(t)) draft.billing = 'personal';
  if (!draft.billing && /\bcompany\b|maatskappy/i.test(t) && !/company name|maatskappy se naam/i.test(missing)) draft.billing = 'company';
  if (draft.billing === 'company' && !draft.company_name && /company name|maatskappy se naam/i.test(missing) && t.length > 1 && t.length < 120) {
    draft.company_name = t.replace(/[<>]/g, '').slice(0, 120);
  }
  const email = t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (email && !draft.email) draft.email = email[0];
  const phone = t.match(/(?:\+27|0)\d{8,10}/);
  if (phone && !draft.phone) draft.phone = phone[0];
  if (/gate access|hektoegang/i.test(missing) && /^\d{1,2}$/.test(t)) draft.gate_codes = t;
  if (/^i agree|^yes, i agree|ek stem saam/i.test(t)) { draft.terms_accepted = true; draft.popia_consent = true; }
  const name = t.match(/^([A-Za-zÀ-ÿ]{2,}) ([A-Za-zÀ-ÿ]{2,})$/);
  if (name && /first and last name|naam en van/i.test(missing)) { draft.first_name = name[1]; draft.last_name = name[2]; }
  return draft;
}

function ask(draft, lang) {
  const af = lang === 'af';
  const q = (en, a) => af ? a : en;
  if (!draft.kind) return q('What should I book: a hot desk, a boardroom, or a virtual office application?', 'Wat moet ek bespreek: \'n warm lessenaar, \'n raadsaal, of \'n virtuele kantoor-aansoek?');
  if (draft.kind === 'virtual' && !draft.plan) return q('A virtual office is an application the team approves. Which plan: Village Address, Village Virtual, or Village Virtual Pro?', 'n Virtuele kantoor is \'n aansoek wat die span goedkeur. Watter plan: Village Address, Village Virtual, of Village Virtual Pro?');
  if (draft.kind === 'virtual' && (!draft.files || draft.files.length < 1)) return q('Please upload your CIPC certificate, director ID and proof of address with the paperclip.', 'Laai asseblief jou CIPC-sertifikaat, direkteur-ID en bewys van adres op met die paperclip.');
  if (draft.kind === 'virtual') return '';
  if (draft.kind === 'desk' && !draft.product) return q('A hot desk can be by the hour, a half day (4 hours, morning or afternoon) or a full day. Which one?', 'n Warm lessenaar kan per uur, \'n halwe dag (4 uur, oggend of middag) of \'n hele dag wees. Watter een?');
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) return q('A half day is 4 hours. Morning (08:00-12:00) or afternoon (13:00-17:00)?', 'n Halwe dag is 4 uur. Oggend (08:00-12:00) of middag (13:00-17:00)?');
  if (!draft.date) return q('Which date? For example this Friday, next Tuesday, or YYYY-MM-DD.', 'Watter datum? Byvoorbeeld hierdie Vrydag, volgende Dinsdag, of JJJJ-MM-DD.');
  if (draft.kind === 'desk' && draft.product === 'hour' && !draft.start) return q('What time should the hour start? (08:00 to 16:00)', 'Hoe laat moet die uur begin? (08:00 tot 16:00)');
  if (draft.kind === 'desk' && draft.product === 'hour' && !draft.duration_minutes) return q('How many hours? One, two or three. Longer than that, the half day (4 hours) is cheaper.', 'Hoeveel ure? Een, twee of drie. Langer as dit is die halwe dag (4 uur) goedkoper.');
  if (draft.kind === 'boardroom' && !draft.start) return q('What time does the meeting start?', 'Hoe laat begin die vergadering?');
  if (draft.kind === 'boardroom' && !draft.duration_minutes) return q('How long, in hours? The minimum is 1 hour.', 'Hoe lank, in ure? Die minimum is 1 uur.');
  if (draft.kind === 'boardroom' && !draft.guests) return q('How many people?', 'Hoeveel mense?');
  if (draft.kind === 'boardroom' && !draft.meeting_type) return q('What kind of meeting: board, client, strategy, workshop, interviews or video call?', 'Watter soort vergadering: direksie, kliënt, strategie, werkswinkel, onderhoude of video-oproep?');
  if (draft.kind === 'boardroom' && !draft.catering) return q('Any catering? Say "no catering" if not.', 'Enige spyseniering? Sê "geen spyseniering" as nie.');
  if (!draft.billing) return q('Should the invoice be personal or a company?', 'Moet die faktuur persoonlik of \'n maatskappy wees?');
  if (draft.billing === 'company' && !draft.company_name) return q('What is the company name for the invoice?', 'Wat is die maatskappy se naam vir die faktuur?');
  if (!draft.first_name) return q('Your first and last name?', 'Jou voornaam en van?');
  if (!draft.email) return q('Your email? The invoice goes there.', 'Jou e-pos? Die faktuur gaan soontoe.');
  if (!draft.phone) return q('Your mobile number? The Wi-Fi code comes by WhatsApp on this number.', 'Jou selfoonnommer? Die Wi-Fi-kode kom per WhatsApp op hierdie nommer.');
  if (draft.gate_codes === '') return q('How many estate gate access codes do you need? 0 if none.', 'Hoeveel landgoed-hektoegangkodes het jy nodig? 0 as geen.');
  if (!draft.terms_accepted) return q('Please confirm you accept the booking terms and that we may use your details for this booking (POPIA). Reply "I agree".', 'Bevestig asseblief dat jy die besprekingsvoorwaardes aanvaar en dat ons jou besonderhede vir hierdie bespreking mag gebruik (POPIA). Antwoord "ek stem saam".');
  return '';
}

function priceLine(draft) {
  if (draft.kind === 'desk') {
    const pr = D.price(draft.product, draft.product === 'hour' ? Number(draft.duration_minutes) : D.PRODUCTS[draft.product].minutes || 60);
    return `R${pr.exVat} excl VAT (R${pr.inclVat} incl VAT)`;
  }
  const hours = Number(draft.duration_minutes) / 60;
  const rate = draft.room === 'boardroom' ? 390 : draft.room === 'chamber' ? 350 : 120;
  const ex = Math.round(rate * hours);
  const incl = Math.round(ex * 1.15 * 100) / 100;
  return `R${ex} excl VAT (R${incl} incl VAT)`;
}

function payloadOf(draft) {
  if (draft.kind === 'desk') {
    return {
      product: draft.product, date: draft.date, start: draft.start || '08:00', half: draft.half,
      duration_minutes: draft.duration_minutes ? Number(draft.duration_minutes) : undefined,
      billing: draft.billing, company_name: draft.company_name, first_name: draft.first_name, last_name: draft.last_name,
      email: draft.email, phone: draft.phone, notes: draft.notes, gate_codes: Number(draft.gate_codes),
      terms_accepted: true, popia_consent: true, source_page: '/hot-desk-stellenbosch',
    };
  }
  return {
    date: draft.date, start: draft.start, duration_minutes: Number(draft.duration_minutes), guests: Number(draft.guests),
    room: draft.room || 'either', meeting_type: draft.meeting_type, catering: draft.catering || 'none', needs: draft.needs,
    billing: draft.billing, company_name: draft.company_name, first_name: draft.first_name, last_name: draft.last_name,
    email: draft.email, phone: draft.phone, notes: draft.notes, gate_codes: Number(draft.gate_codes),
    terms_accepted: true, popia_consent: true, source_page: '/book-boardroom',
  };
}

function idemKey(draft) {
  return [draft.kind, draft.product, draft.date, draft.start, draft.email, draft.guests].join('|');
}

async function place(draft) {
  const key = idemKey(draft);
  if (done.has(key)) return { ...done.get(key), already: true };
  const payload = payloadOf(draft);
  const parsed = draft.kind === 'desk' ? D.parse(payload, new Date()) : B.parse(payload, new Date());
  if (parsed.error) return { error: parsed.error };
  const row = parsed.row;
  const price = draft.kind === 'desk'
    ? { ex: row.amount_ex_vat, incl: row.amount_incl_vat, hold: row.hold_expires_at }
    : { ex: null, incl: null, hold: row.hold_expires_at || null, route: parsed.route, reasons: parsed.reasons };
  if (parsed.route === 'quote') {
    return { quote: true, reasons: parsed.reasons, message: 'This one needs the team to quote it. I will hand it over.' };
  }
  if (!cfg.commit() || cfg.dryRun()) {
    const receipt = { dry: true, reference: 'DRY-' + key.slice(0, 24), price, hold_expires_at: price.hold, pipeline: 'parsed-with-form-rules' };
    done.set(key, receipt);
    return receipt;
  }
  const prevD = process.env.DESK_BOOKING;
  const prevB = process.env.BOARDROOM_BOOKING;
  if (cfg.dryRun()) { process.env.DESK_BOOKING = 'dry'; process.env.BOARDROOM_BOOKING = 'dry'; }
  try {
    const mod = draft.kind === 'desk' ? require('./submit-desk-day') : require('./submit-boardroom');
    const res = await mod.handler({ httpMethod: 'POST', body: JSON.stringify(payload), headers: {} });
    const body = JSON.parse(res.body || '{}');
    const receipt = { dry: cfg.dryRun(), reference: body.reference, state: body.state, price, hold_expires_at: body.hold_expires_at, pipeline: 'existing-function' };
    done.set(key, receipt);
    return receipt;
  } finally {
    if (prevD === undefined) delete process.env.DESK_BOOKING; else process.env.DESK_BOOKING = prevD;
    if (prevB === undefined) delete process.env.BOARDROOM_BOOKING; else process.env.BOARDROOM_BOOKING = prevB;
  }
}

function summary(draft) {
  if (draft.kind === 'virtual') {
    const names = (draft.files || []).map((f) => f.name).filter(Boolean).join(', ') || 'none';
    const af = draft.lang === 'af';
    return af
      ? `Gaan asseblief hierdie aansoek na.\n\n- Plan: ${draft.plan}\n- Lêers: ${names}\n\nAntwoord ja om dit vir die span te stuur. Niks word e-pos voor jy ja sê nie.`
      : `Please check this application.\n\n- Plan: ${draft.plan}\n- Files: ${names}\n\nReply yes to send it to the team. Nothing is emailed until you say yes.`;
  }
  const who = draft.first_name + ' ' + draft.last_name;
  const when = draft.kind === 'desk' && draft.product === 'half'
    ? draft.date + ' half day (4 hours), ' + draft.half
    : draft.date + (draft.start ? ' from ' + draft.start : '');
  return `Please check this before I book it.\n\n- ${draft.kind === 'desk' ? 'Hot desk, ' + (draft.product === 'half' ? 'half day (4 hours)' : draft.product) : 'Meeting room'}: ${when}\n- ${who}, ${draft.email}, ${draft.phone}\n- Invoice: ${draft.billing}${draft.company_name ? ', ' + draft.company_name : ''}\n- Gate codes: ${draft.gate_codes}\n- Price: ${priceLine(draft)}\n\nAn unpaid hold lasts until the time on your invoice, then the booking lapses if it is not paid. Reply yes to book.`;
}

// Returns a reply when this message is part of a booking, otherwise null.
async function bookingTurn(message, draftIn, opts = {}) {
  const person = opts.person;
  if (person && (person.kind === 'staff' || person.kind === 'member' || person.kind === 'customer')) {
    if (/book|bespreek/i.test(message)) {
      return { reply: 'You already have a plan, so this stays off the new-lead list. Book it in the member app: https://members.villagehub.co.za/', draft: null, member: true };
    }
  }
  let draft = draftIn ? { ...blank(), ...draftIn } : null;
  const trimmed = String(message || '').trim();
  const now = opts.now || new Date();
  const explicit = /\b(?:can|could|will) you book me\b|\bplease book me\b|\bek wil (?:graag )?bespreek\b/i.test(trimmed);
  const start = /^(?:i want to book|i'd like to book|please book|ek wil bespreek|bespreek asseblief)\b/i.test(trimmed);
  const hasWhen = /\b(?:tomorrow|today|tonight|friday|monday|tuesday|wednesday|thursday|saturday|sunday|free|available|beskikbaar|môre|vandag|vrydag)\b/i.test(trimmed);
  const apply = /\b(?:apply for|application for) (?:a |the )?virtual office\b|\baansoek.{0,40}virtuele kantoor/i.test(trimmed);
  const raad = /\b(?:raadsaal|die raadsaal)\b/i.test(trimmed) && /\b(?:bespreek|book|wil)\b/i.test(trimmed) && !hasWhen;
  const wants = explicit || apply || raad || (start && !hasWhen);
  if (!draft && !wants) return null;
  if (!draft) draft = blank();
  if (opts.lang === 'af') draft.lang = 'af';
  const lang = draft.lang || opts.lang;
  if (draft.confirmed) {
    if (saidYes(message)) {
      const again = done.get(idemKey(draft));
      return { reply: again ? `That booking is already in: ${again.reference}. A second yes does not book it again.` : 'That booking is already in.', draft, already: true };
    }
  }
  if (opts.files && opts.files.length) {
    draft.files = (draft.files || []).concat(opts.files.map((f) => ({ name: f.name, mime: f.mime || f.type, bytes: f.data ? String(f.data).length : (f.bytes || 0) })));
  }
  grab(draft, message, now);
  const today = require('./_astrid_live.js').sastToday(now);
  if (draft.date && draft.date < today) {
    const passed = draft.date;
    draft.date = '';
    return { reply: lang === 'af' ? `${passed} is verby. Kies 'n datum van vandag af.` : `${passed} has already passed. Pick a date from today onwards.`, draft };
  }
  const closed = draft.date && ((draft.kind === 'desk' && !D.isOpenDay(draft.date)) || (draft.kind === 'boardroom' && B.isClosedDate(draft.date)));
  if (closed) return { reply: 'That day is closed for this booking. Pick the next open weekday.', draft: { ...draft, date: '' }, quote: false };
  const next = ask(draft, lang);
  if (next) return { reply: next, draft };
  const agreeing = /^i agree|^yes, i agree|ek stem saam/i.test(trimmed);
  if (!draft.summaryShown || agreeing) {
    draft.summaryShown = true;
    draft.confirmed = false;
    return { reply: summary(draft), draft };
  }
  if (!saidYes(message)) return { reply: lang === 'af' ? 'Antwoord ja as die opsomming reg is, of sê wat ek moet verander.' : 'Reply yes when the summary is right, or tell me what to change.', draft };
  draft.confirmed = true;
  if (draft.kind === 'virtual') {
    const names = (draft.files || []).map((f) => f.name).filter(Boolean).join(', ') || 'none yet';
    return { reply: lang === 'af'
      ? `Aansoek ontvang vir ${draft.plan}. Lêers: ${names}. Die span kyk daarna. Niks is uit hierdie toets gestuur nie.`
      : `Application noted for ${draft.plan}. Files received: ${names}. The team reviews it. Nothing was emailed from this dry run.`, draft };
  }
  const receipt = await place(draft);
  if (receipt.error) return { reply: receipt.error, draft: { ...draft, confirmed: false, summaryShown: false } };
  if (receipt.quote) return { reply: receipt.message + ' The team will reply within business hours.', draft, escalate: true };
  const pay = receipt.dry
    ? 'This is a dry run, so nothing was sent to Spacebring and no invoice went out.'
    : 'The payment link is on the invoice we email you. Paying it confirms the booking.';
  const told = receipt.dry ? '' : '\n\nThe team has been told.';
  return { reply: `Booked. Reference ${receipt.reference}.\n\n${pay}\n\nThe hold expires at ${receipt.hold_expires_at || 'the time on the invoice'}. If it is not paid by then, the booking lapses.${told}`, draft, receipt };
}

function resetBookingsForTests() { done.clear(); }

module.exports = { bookingTurn, grab, blank, resetBookingsForTests, saidYes };
