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
    email: '', phone: '', notes: '', gate_codes: '', terms_accepted: false, popia_consent: false, confirmed: false };
}

function saidYes(text) {
  return /^(yes|yep|yeah|ok|okay|confirm|book it|ja|ja dankie|bevestig)\b/i.test(String(text || '').trim());
}

function grab(draft, text) {
  const t = String(text || '').trim();
  if (!draft.kind) {
    if (/boardroom|meeting room|vergader|office 14/i.test(t)) draft.kind = 'boardroom';
    else if (/virtual office|virtuele kantoor/i.test(t)) draft.kind = 'virtual';
    else if (/desk|day pass|lessenaar|half day|by the hour/i.test(t)) draft.kind = 'desk';
  }
  if (draft.kind === 'desk' && !draft.product) {
    if (/half/i.test(t)) draft.product = 'half';
    else if (/full day|day pass|hele dag/i.test(t)) draft.product = 'day';
    else if (/hour|uur/i.test(t)) draft.product = 'hour';
  }
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) {
    if (/afternoon|middag/i.test(t)) draft.half = 'afternoon';
    else if (/morning|oggend/i.test(t)) draft.half = 'morning';
  }
  const date = t.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (date && !draft.date) draft.date = date[1];
  const time = t.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (time && !draft.start && draft.product !== 'day') draft.start = time[1].padStart(2, '0') + ':' + time[2];
  const hours = t.match(/\b([1-3])\s*hours?\b/i);
  if (hours && draft.product === 'hour' && !draft.duration_minutes) draft.duration_minutes = String(Number(hours[1]) * 60);
  const people = t.match(/\b(\d{1,2})\s*(?:people|guests|mense)\b/i);
  if (people && !draft.guests) draft.guests = people[1];
  if (draft.kind === 'boardroom' && !draft.meeting_type) {
    if (/workshop/i.test(t)) draft.meeting_type = 'workshop';
    else if (/client/i.test(t)) draft.meeting_type = 'client_meeting';
    else if (/interview/i.test(t)) draft.meeting_type = 'interviews';
    else if (/video/i.test(t)) draft.meeting_type = 'video_call';
    else if (/strategy/i.test(t)) draft.meeting_type = 'strategy';
    else if (/board/i.test(t)) draft.meeting_type = 'board_meeting';
  }
  if (draft.kind === 'boardroom' && !draft.catering && /no catering|none|geen spyseniering/i.test(t)) draft.catering = 'none';
  if (!draft.billing && /\bpersonal\b|myself|ek self/i.test(t)) draft.billing = 'personal';
  if (!draft.billing && /\bcompany\b|maatskappy/i.test(t)) draft.billing = 'company';
  const email = t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (email && !draft.email) draft.email = email[0];
  const phone = t.match(/(?:\+27|0)\d{8,10}/);
  if (phone && !draft.phone) draft.phone = phone[0];
  if (!draft.gate_codes && /^\d{1,2}$/.test(t) && draft.phone) draft.gate_codes = t;
  if (/^i agree|^yes, i agree|ek stem saam/i.test(t)) { draft.terms_accepted = true; draft.popia_consent = true; }
  const name = t.match(/^([A-Za-zÀ-ÿ]{2,}) ([A-Za-zÀ-ÿ]{2,})$/);
  if (name && draft.billing && !draft.first_name) { draft.first_name = name[1]; draft.last_name = name[2]; }
  return draft;
}

function ask(draft, lang) {
  const af = lang === 'af';
  const q = (en, a) => af ? a : en;
  if (!draft.kind) return q('What should I book: a hot desk, a boardroom, or a virtual office application?', 'Wat moet ek bespreek: \'n warm lessenaar, \'n raadsaal, of \'n virtuele kantoor-aansoek?');
  if (draft.kind === 'virtual') return q('A virtual office is an application the team approves. Which plan, and please upload your CIPC certificate, director ID and proof of address in the chat.', 'n Virtuele kantoor is \'n aansoek wat die span goedkeur. Watter plan, en laai asseblief jou CIPC-sertifikaat, direkteur-ID en bewys van adres hier op.');
  if (draft.kind === 'desk' && !draft.product) return q('A hot desk can be by the hour, a half day (4 hours, morning or afternoon) or a full day. Which one?', 'n Warm lessenaar kan per uur, \'n halwe dag (4 uur, oggend of middag) of \'n hele dag wees. Watter een?');
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) return q('A half day is 4 hours. Morning (08:00-12:00) or afternoon (13:00-17:00)?', 'n Halwe dag is 4 uur. Oggend (08:00-12:00) of middag (13:00-17:00)?');
  if (!draft.date) return q('Which date? Use YYYY-MM-DD.', 'Watter datum? Gebruik JJJJ-MM-DD.');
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
  const wants = /^(?:i want to book|i'd like to book|book me|please book|ek wil bespreek|bespreek asseblief)\b/i.test(trimmed)
    && !/\b(?:tomorrow|today|friday|monday|free|available|beskikbaar|môre)\b/i.test(trimmed);
  if (!draft && !wants) return null;
  if (!draft) draft = blank();
  if (draft.confirmed) {
    if (saidYes(message)) {
      const again = done.get(idemKey(draft));
      return { reply: again ? `That booking is already in: ${again.reference}. A second yes does not book it again.` : 'That booking is already in.', draft, already: true };
    }
  }
  grab(draft, message);
  const closed = draft.date && ((draft.kind === 'desk' && !D.isOpenDay(draft.date)) || (draft.kind === 'boardroom' && B.isClosedDate(draft.date)));
  if (closed) return { reply: 'That day is closed for this booking. Pick the next open weekday.', draft: { ...draft, date: '' }, quote: false };
  const next = ask(draft, opts.lang);
  if (next) return { reply: next, draft };
  if (!saidYes(message) || !draft.confirmed) {
    if (!draft.confirmed && saidYes(message) && ask(draft, opts.lang) === '') {
      /* fall through to place only after the summary was shown */
    }
    if (!draft.summaryShown) {
      draft.summaryShown = true;
      return { reply: summary(draft), draft };
    }
    if (!saidYes(message)) return { reply: 'Reply yes when the summary is right, or tell me what to change.', draft };
  }
  draft.confirmed = true;
  const receipt = await place(draft);
  if (receipt.error) return { reply: receipt.error, draft: { ...draft, confirmed: false, summaryShown: false } };
  if (receipt.quote) return { reply: receipt.message + ' The team will reply within business hours.', draft, escalate: true };
  const pay = receipt.dry
    ? 'This is a dry run, so nothing was sent to Spacebring and no invoice went out.'
    : 'The payment link is on the invoice we email you. Paying it confirms the booking.';
  return { reply: `Booked. Reference ${receipt.reference}.\n\n${pay}\n\nThe hold expires at ${receipt.hold_expires_at || 'the time on the invoice'}. If it is not paid by then, the booking lapses. The team has been told.`, draft, receipt };
}

function resetBookingsForTests() { done.clear(); }

module.exports = { bookingTurn, grab, blank, resetBookingsForTests, saidYes };
