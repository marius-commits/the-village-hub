// Astrid books by collecting the same fields as the website forms, one at a time,
// then calling the existing desk and boardroom parsers. A real pipeline call
// (holds, invoice, confirmation) happens only when ASTRID_BOOKING_COMMIT=true.
// Until then, and on every preview, ASTRID_BOOKING_DRY_RUN defaults to true:
// the price and the hold time come from the form rules, and nothing is sent.

const D = require('./_deskday');
const B = require('./_boardroom');
const Live = require('./_astrid_live.js');
const cfg = {
  dryRun() { return String(process.env.ASTRID_BOOKING_DRY_RUN || 'true').toLowerCase() !== 'false'; },
  commit() { return String(process.env.ASTRID_BOOKING_COMMIT || '').toLowerCase() === 'true'; },
};

const done = new Map();

function blank() {
  return { kind: '', product: '', date: '', start: '', duration_minutes: '', half: '', guests: '', room: '',
    meeting_type: '', catering: '', needs: [], billing: '', company_name: '', first_name: '', last_name: '',
    email: '', phone: '', notes: '', gate_codes: '', terms_accepted: false, popia_consent: false, confirmed: false,
    plan: '', files: [], lang: '', summaryShown: false, pending: '', misses: 0, quoted: false, desk_count: '' };
}

function saidYes(text) {
  return /^(yes|yep|yeah|ok|okay|confirm|book it|ja|ja dankie|bevestig)\b/i.test(String(text || '').trim());
}

const HOUR_WORDS = { one: 1, een: 1, two: 2, twee: 2, three: 3, drie: 3, four: 4, vier: 4 };
function pad(n) { return String(Number(n)).padStart(2, '0'); }
function hoursIn(text) {
  const t = String(text || '').trim();
  const m = t.match(/\b(\d{1,2})\s*(?:hours?|hrs?|ure|uur)\b/i);
  if (m) return Number(m[1]);
  const w = t.match(/\b(one|een|two|twee|three|drie|four|vier)\s*(?:hours?|ure|uur)\b/i);
  if (w) return HOUR_WORDS[w[1].toLowerCase()];
  if (/^\d{1,2}$/.test(t)) return Number(t);
  return null;
}
const CLOCK_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, een: 1, twee: 2, drie: 3, vier: 4, vyf: 5, ses: 6, sewe: 7, agt: 8, nege: 9, tien: 10, elf: 11, twaalf: 12 };
function wordHour(word) {
  if (/^\d{1,2}$/.test(word)) return Number(word);
  return CLOCK_WORDS[word] || null;
}
function clockIn(text) {
  const t = String(text || '').toLowerCase();
  let m = t.match(/\bhalf past ([a-z]+|\d{1,2})\b/);
  if (m) { const h = wordHour(m[1]); if (h) return pad(h) + ':30'; }
  m = t.match(/\bquarter past ([a-z]+|\d{1,2})\b/);
  if (m) { const h = wordHour(m[1]); if (h) return pad(h) + ':15'; }
  m = t.match(/\b(?:quarter to|kwart voor) ([a-z]+|\d{1,2})\b/);
  if (m) {
    const h = wordHour(m[1]);
    if (h) return pad(h === 1 ? 12 : h - 1) + ':45';
  }
  m = t.match(/\b(?:quarter past|kwart oor) ([a-z]+|\d{1,2})\b/);
  if (m) {
    const h = wordHour(m[1]);
    if (h) return pad(h >= 1 && h <= 7 ? h + 12 : h) + ':15';
  }
  m = t.match(/\bhalf (?!past\b)([a-z]+|\d{1,2})\b/);
  if (m) {
    const h = wordHour(m[1]);
    if (h) {
      let hour = h === 1 ? 12 : h - 1;
      if (hour >= 1 && hour <= 7) hour += 12;
      return pad(hour) + ':30';
    }
  }
  m = t.match(/\b([01]?\d|2[0-3])\s*h\s*([0-5]\d)\b/);
  if (m) return pad(m[1]) + ':' + m[2];
  m = t.match(/\b([01]?\d|2[0-3])\s*:\s*([0-5]\d)\b/);
  if (m) return pad(m[1]) + ':' + m[2];
  m = t.match(/\b([01]?\d|2[0-3])\s*(am|pm)\b/);
  if (!m) return null;
  let h = Number(m[1]);
  if (m[2] === 'pm' && h < 12) h += 12;
  if (m[2] === 'am' && h === 12) h = 0;
  if (h > 23) return null;
  return pad(h) + ':00';
}
function fuzzyDesk(text) {
  const t = String(text || '').toLowerCase();
  if (/h[ae]?lf|haf\b|hlaf|halwe/.test(t)) return 'half';
  if (/ful+\s*day|full day|hele dag|dagpas|day pass/.test(t)) return 'day';
  if (/\bhour\b|\buur\b|per uur/.test(t)) return 'hour';
  return null;
}
function endTime(start, minutes) {
  if (!start || !minutes) return '';
  const [h, m] = start.split(':').map(Number);
  const total = h * 60 + m + Number(minutes);
  return pad(Math.floor(total / 60) % 24) + ':' + pad(total % 60);
}
function isWeekend(date) {
  const w = new Date(date + 'T12:00:00Z').getUTCDay();
  return w === 0 || w === 6;
}
function isChange(text) {
  return /\b(?:actually|change|make it|rather|instead|verander|eerder|maak dit|eintlik)\b/i.test(String(text || ''));
}

function roomOf(draft) {
  if (draft.room === 'office14') return { rate: 120, title: draft.lang === 'af' ? 'Kantoor 14' : 'Office 14' };
  if (draft.room === 'chamber') return { rate: 350, title: 'Village Chamber' };
  if (draft.room === 'boardroom') return { rate: 390, title: draft.lang === 'af' ? 'Village-raadsaal' : 'Village Boardroom' };
  const guests = Number(draft.guests) || 1;
  if (guests <= 10) return { rate: 350, title: 'Village Chamber' };
  return { rate: 390, title: draft.lang === 'af' ? 'Village-raadsaal' : 'Village Boardroom' };
}

function missingKey(draft) {
  if (!draft.kind) return 'kind';
  if (draft.kind === 'virtual' && !draft.plan) return 'plan';
  if (draft.kind === 'virtual' && (!draft.files || draft.files.length < 1)) return 'files';
  if (draft.kind === 'virtual') return '';
  if (draft.kind === 'desk' && !draft.product) return 'product';
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) return 'half';
  if (!draft.date) return 'date';
  if (draft.kind === 'desk' && draft.product === 'hour' && !draft.start) return 'start';
  if (draft.kind === 'desk' && draft.product === 'hour' && !draft.duration_minutes) return 'duration';
  if (draft.kind === 'boardroom' && !draft.start) return 'start';
  if (draft.kind === 'boardroom' && !draft.duration_minutes) return 'duration';
  if (draft.kind === 'boardroom' && !draft.guests) return 'guests';
  if (draft.kind === 'boardroom' && !draft.meeting_type) return 'meeting';
  if (draft.kind === 'boardroom' && !draft.catering) return 'catering';
  if (!draft.billing) return 'billing';
  if (draft.billing === 'company' && !draft.company_name) return 'company';
  if (!draft.first_name) return 'name';
  if (!draft.email) return 'email';
  if (!draft.phone) return 'phone';
  if (draft.gate_codes === '') return 'gate';
  if (!draft.terms_accepted) return 'terms';
  return '';
}

function grab(draft, text, now) {
  const t = String(text || '').trim();
  const key = missingKey(draft);
  const ws = t.match(/\b(?:workshop|event|funksie)\b[^.]{0,30}\b(\d{1,2})\b/i);
  if (ws) { draft.kind = draft.kind || 'boardroom'; if (!draft.guests) draft.guests = ws[1]; }
  const many = t.match(/\b(\d{1,2})\s+desks?\b/i) || t.match(/\bdesks?\s+for\s+(\d{1,2})\b/i);
  if (many) { draft.kind = draft.kind || 'desk'; draft.desk_count = many[1]; }
  if (!draft.kind) {
    if (/office 14|kantoor 14/i.test(t)) { draft.kind = 'boardroom'; draft.room = 'office14'; }
    else if (/village chamber|\bchamber\b|raadsaal|die raadsaal|boardroom|vergader/i.test(t)) draft.kind = 'boardroom';
    else if (/virtual office|virtuele kantoor|virtuele/i.test(t)) draft.kind = 'virtual';
    else if (/desk|day pass|lessenaar|half day|halwe dag|by the hour|per uur/i.test(t)) draft.kind = 'desk';
  }
  if (draft.kind === 'boardroom') {
    if (/office 14|kantoor 14/i.test(t)) draft.room = 'office14';
    else if (/village chamber|\bchamber\b/i.test(t)) draft.room = 'chamber';
    else if (!draft.room && /raadsaal|boardroom/i.test(t)) draft.room = 'boardroom';
  }
  if (draft.kind === 'virtual' && !draft.plan) {
    if (/virtual pro|virtueel pro/i.test(t)) draft.plan = 'Village Virtual Pro';
    else if (/village address|adres-pakket|address plan/i.test(t)) draft.plan = 'Village Address';
    else if (/village virtual/i.test(t) && !/address|adres/i.test(t)) draft.plan = 'Village Virtual';
  }
  if (draft.kind === 'desk' && !draft.product) {
    draft.product = fuzzyDesk(t) || '';
  }
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) {
    if (/afternoo?n|afernoon|middag/i.test(t)) draft.half = 'afternoon';
    else if (/mornin|morning|oggend/i.test(t)) draft.half = 'morning';
  }
  if (now) {
    const parsed = Live.parseDate(t, now);
    if (parsed && (!draft.date || /\d{4}-\d{2}-\d{2}|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|maandag|dinsdag|woensdag|donderdag|vrydag|saterdag|sondag)\b/i.test(t))) draft.date = parsed;
  }
  const clock = clockIn(t);
  if (clock && !draft.start && draft.product !== 'day' && draft.kind !== 'virtual' && (key === 'start' || key === '')) draft.start = clock;
  if (!draft.duration_minutes && draft.kind === 'boardroom' && /\b(?:hours?|ure|uur)\b/i.test(t)) {
    const stated = hoursIn(t);
    if (stated && stated >= 1 && stated <= 12) draft.duration_minutes = String(stated * 60);
  }
  const hNow = hoursIn(t);
  if (draft.kind === 'desk' && hNow === 4 && /\b(?:hours?|ure|uur)\b/i.test(t)) {
    draft.product = 'half';
    draft.duration_minutes = '';
    draft.switchedToHalf = true;
  } else if (key === 'duration' || (draft.product === 'hour' && !draft.duration_minutes && key !== 'guests' && key !== 'gate')) {
    const cap = draft.kind === 'boardroom' ? 12 : 3;
    if (hNow && hNow >= 1 && hNow <= cap && (key === 'duration' || /\b(?:hours?|ure|uur)\b/i.test(t))) draft.duration_minutes = String(hNow * 60);
  }
  const people = t.match(/\b(\d{1,2})\s*(?:people|guests|mense|persone)\b/i);
  if (people && !draft.guests) draft.guests = people[1];
  else if (draft.kind === 'boardroom' && !draft.guests && /^\d{1,2}$/.test(t) && key === 'guests') draft.guests = t;
  if (draft.kind === 'boardroom' && !draft.meeting_type && key === 'meeting') {
    if (/workshop|werkswinkel/i.test(t)) draft.meeting_type = 'workshop';
    else if (/client|klient|kliënt/i.test(t)) draft.meeting_type = 'client_meeting';
    else if (/interview|onderhoud/i.test(t)) draft.meeting_type = 'interviews';
    else if (/video/i.test(t)) draft.meeting_type = 'video_call';
    else if (/strategy|strategie/i.test(t)) draft.meeting_type = 'strategy';
    else if (/\bboard\b|direksie/i.test(t)) draft.meeting_type = 'board_meeting';
    else if (/other|ander/i.test(t)) draft.meeting_type = 'other';
  }
  if (draft.kind === 'boardroom' && !draft.catering && key === 'catering' && /no catering|none|geen spyseniering|^geen$|^none$/i.test(t)) draft.catering = 'none';
  if (!draft.billing && key === 'billing' && /\bpersonal\b|myself|persoonlik|ek self/i.test(t)) draft.billing = 'personal';
  if (!draft.billing && key === 'billing' && /\bcompany\b|maatskappy/i.test(t)) draft.billing = 'company';
  if (draft.billing === 'company' && !draft.company_name && key === 'company' && t.length > 1 && t.length < 120) {
    draft.company_name = t.replace(/[<>]/g, '').slice(0, 120);
  }
  const email = t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (email && !draft.email) draft.email = email[0];
  const phone = t.match(/(?:\+27|0)\d{8,10}/);
  if (phone && !draft.phone) draft.phone = phone[0];
  if (key === 'gate' && /^\d{1,2}$/.test(t)) draft.gate_codes = t;
  if (/^i agree|^yes, i agree|ek stem saam/i.test(t)) { draft.terms_accepted = true; draft.popia_consent = true; }
  const name = t.match(/^([A-Za-zÀ-ÿ]{2,}) ([A-Za-zÀ-ÿ]{2,})$/);
  if (name && key === 'name') { draft.first_name = name[1]; draft.last_name = name[2]; }
  return draft;
}

function applyChange(draft, text, now) {
  const t = String(text || '').trim();
  const h = hoursIn(t);
  if (draft.kind === 'desk' && /\b(?:half day|halwe dag)\b/i.test(t)) {
    draft.product = 'half';
    draft.duration_minutes = '';
    if (/morning|oggend/i.test(t)) draft.half = 'morning';
    else if (/afternoon|middag/i.test(t)) draft.half = 'afternoon';
  }
  if (draft.kind === 'desk' && /\b(?:full day|hele dag|day pass|dagpas)\b/i.test(t)) {
    draft.product = 'day';
    draft.half = '';
    draft.duration_minutes = '';
    draft.start = '';
  }
  if (draft.kind === 'desk' && h === 4 && /\b(?:hours?|ure|uur)\b/i.test(t)) {
    draft.product = 'half';
    draft.duration_minutes = '';
    draft.switchedToHalf = true;
  } else if (h && h >= 1 && h <= 12 && /\b(?:hours?|ure|uur)\b/i.test(t)) draft.duration_minutes = String(h * 60);
  const parsed = Live.parseDate(t, now);
  if (parsed && (/\d{4}-\d{2}-\d{2}/.test(t) || /\b(?:friday|monday|tuesday|wednesday|thursday|saturday|sunday|vrydag|maandag|dinsdag|woensdag|donderdag|saterdag|sondag|this|next|hierdie|volgende)\b/i.test(t))) draft.date = parsed;
  const clock = clockIn(t);
  if (clock && draft.kind !== 'virtual' && draft.product !== 'day') draft.start = clock;
  const people = t.match(/\b(\d{1,2})\s*(?:people|guests|mense|persone)\b/i);
  if (people) draft.guests = people[1];
  if (/virtual pro|virtueel pro/i.test(t)) draft.plan = 'Village Virtual Pro';
  else if (/village address|adres-pakket/i.test(t)) draft.plan = 'Village Address';
  else if (/village virtual/i.test(t) && !/address|adres/i.test(t)) draft.plan = 'Village Virtual';
  const email = t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (email && /email|e-?pos/i.test(t)) draft.email = email[0];
  const phone = t.match(/(?:\+27|0)\d{8,10}/);
  if (phone && /phone|mobile|cell|selfoon|nommer/i.test(t)) draft.phone = phone[0];
  return draft;
}

function ask(draft, lang, examples) {
  const af = lang === 'af';
  const q = (en, a) => af ? a : en;
  if (!draft.kind) return q('What should I book: a hot desk, a boardroom, or a virtual office application?', 'Wat moet ek bespreek: \'n warm lessenaar, \'n raadsaal, of \'n virtuele kantoor-aansoek?');
  if (draft.kind === 'virtual' && !draft.plan) return examples
    ? q('Which plan should I put on the application: Village Address, Village Virtual, or Village Virtual Pro?', 'Watter plan sit ek op die aansoek: Village Address, Village Virtual, of Village Virtual Pro?')
    : q('A virtual office is an application the team approves. Which plan: Village Address, Village Virtual, or Village Virtual Pro?', '\'n Virtuele kantoor is \'n aansoek wat die span goedkeur. Watter plan: Village Address, Village Virtual, of Village Virtual Pro?');
  if (draft.kind === 'virtual' && (!draft.files || draft.files.length < 1)) return q('Please upload your CIPC certificate, director ID and proof of address with the paperclip.', 'Laai asseblief jou CIPC-sertifikaat, direkteur-ID en bewys van adres op met die paperclip.');
  if (draft.kind === 'virtual') return '';
  if (draft.kind === 'desk' && !draft.product) return examples
    ? q('Say which one: "half day", "full day", or "by the hour". A half day is 4 hours.', 'Sê watter een: "halwe dag", "hele dag", of "per uur". \'n Halwe dag is 4 uur.')
    : q('A hot desk can be by the hour, a half day (4 hours, morning or afternoon) or a full day. Which one?', '\'n Warm lessenaar kan per uur, \'n halwe dag (4 uur, oggend of middag) of \'n hele dag wees. Watter een?');
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) return q('A half day is 4 hours. Morning (08:00-12:00) or afternoon (13:00-17:00)?', '\'n Halwe dag is 4 uur. Oggend (08:00-12:00) of middag (13:00-17:00)?');
  if (!draft.date) return examples
    ? q('I still need the date. For example this Friday, next Friday, or 2027-01-20.', 'Ek het nog die datum nodig. Byvoorbeeld hierdie Vrydag, volgende Vrydag, of 2027-01-20.')
    : q('Which date? For example this Friday, next Friday, or YYYY-MM-DD.', 'Watter datum? Byvoorbeeld hierdie Vrydag, volgende Vrydag, of JJJJ-MM-DD.');
  if ((draft.kind === 'desk' && draft.product === 'hour' && !draft.start) || (draft.kind === 'boardroom' && !draft.start)) return examples
    ? q('I still need a start time. For example 10:00, 10am or 10h00.', 'Ek het nog \'n begintyd nodig. Byvoorbeeld 10:00, 10am of 10h00.')
    : q(draft.kind === 'boardroom' ? 'What time does the meeting start?' : 'What time should the hour start? (08:00 to 16:00)', draft.kind === 'boardroom' ? 'Hoe laat begin die vergadering?' : 'Hoe laat moet die uur begin? (08:00 tot 16:00)');
  if (draft.kind === 'desk' && draft.product === 'hour' && !draft.duration_minutes) return q('How many hours? One, two or three. Longer than that, the half day (4 hours) is cheaper.', 'Hoeveel ure? Een, twee of drie. Langer as dit is die halwe dag (4 uur) goedkoper.');
  if (draft.kind === 'boardroom' && !draft.duration_minutes) return examples
    ? q('How many hours is the meeting? For example 2 hours, or just 2.', 'Hoeveel ure is die vergadering? Byvoorbeeld 2 ure, of net 2.')
    : q('How long, in hours? The minimum is 1 hour.', 'Hoe lank, in ure? Die minimum is 1 uur.');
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

function groupMoney(n) {
  const rounded = Math.round(Number(n) * 100) / 100;
  const [w, c] = String(rounded).split('.');
  return w.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (c ? '.' + c : '');
}
function priceLine(draft, lang) {
  const af = lang === 'af' || draft.lang === 'af';
  if (draft.kind === 'desk') {
    const pr = D.price(draft.product, draft.product === 'hour' ? Number(draft.duration_minutes) : (D.PRODUCTS[draft.product] && D.PRODUCTS[draft.product].minutes) || 60);
    if (!pr) return af ? 'die prys op die lessenaarbladsy' : 'the price on the desk page';
    const n = Number(draft.desk_count) || 1;
    const one = af ? `R${groupMoney(pr.exVat)} uitgesluit BTW (R${groupMoney(pr.inclVat)} ingesluit BTW)` : `R${groupMoney(pr.exVat)} excl VAT (R${groupMoney(pr.inclVat)} incl VAT)`;
    if (n > 1) {
      const ex = Math.round(pr.exVat * n * 100) / 100;
      const incl = Math.round(pr.inclVat * n * 100) / 100;
      return af ? `${n} lessenaars × ${one} = R${groupMoney(ex)} uitgesluit BTW (R${groupMoney(incl)} ingesluit BTW)` : `${n} desks × ${one} = R${groupMoney(ex)} excl VAT (R${groupMoney(incl)} incl VAT)`;
    }
    return one;
  }
  if (draft.kind === 'virtual') {
    const rates = { 'Village Address': 595, 'Village Virtual': 1095, 'Village Virtual Pro': 1695 };
    const ex = rates[draft.plan];
    if (!ex) return draft.plan || '';
    const incl = Math.round(ex * 1.15 * 100) / 100;
    return af ? `R${groupMoney(ex)} uitgesluit BTW (R${groupMoney(incl)} ingesluit BTW) per maand` : `R${groupMoney(ex)} excl VAT (R${groupMoney(incl)} incl VAT) a month`;
  }
  const room = roomOf(draft);
  const hours = Number(draft.duration_minutes) / 60 || 1;
  const ex = Math.round(room.rate * hours);
  const incl = Math.round(ex * 1.15 * 100) / 100;
  return af ? `R${groupMoney(ex)} uitgesluit BTW (R${groupMoney(incl)} ingesluit BTW)` : `R${groupMoney(ex)} excl VAT (R${groupMoney(incl)} incl VAT)`;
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
    room: draft.room === 'office14' ? 'either' : (draft.room || 'either'), meeting_type: draft.meeting_type, catering: draft.catering || 'none', needs: draft.needs,
    billing: draft.billing, company_name: draft.company_name, first_name: draft.first_name, last_name: draft.last_name,
    email: draft.email, phone: draft.phone, notes: draft.notes, gate_codes: Number(draft.gate_codes),
    terms_accepted: true, popia_consent: true, source_page: '/book-boardroom',
  };
}

function idemKey(draft) {
  return [draft.kind, draft.product, draft.room, draft.date, draft.start, draft.duration_minutes, draft.email, draft.guests].join('|');
}
function shortRef(draft) {
  const raw = idemKey(draft);
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) h = Math.imul(h ^ raw.charCodeAt(i), 16777619);
  return 'DRY-' + (h >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
}
function holdText(iso, lang) {
  if (!iso) return lang === 'af' ? 'die tyd op die faktuur' : 'the time on the invoice';
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = {};
  for (const part of fmt.formatToParts(new Date(iso))) p[part.type] = part.value;
  if (lang === 'af') {
    const wd = { Mon: 'Ma', Tue: 'Di', Wed: 'Wo', Thu: 'Do', Fri: 'Vr', Sat: 'Sa', Sun: 'So' };
    const mo = { Jan: 'Jan', Feb: 'Feb', Mar: 'Mrt', Apr: 'Apr', May: 'Mei', Jun: 'Jun', Jul: 'Jul', Aug: 'Aug', Sep: 'Sep', Oct: 'Okt', Nov: 'Nov', Dec: 'Des' };
    return `${wd[p.weekday] || p.weekday} ${p.day} ${mo[p.month] || p.month}, ${p.hour}:${p.minute}`;
  }
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute}`;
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
    let hold = price.hold;
    if (!hold && draft.kind === 'boardroom' && draft.date && draft.start) {
      const startMin = B.minutesOf(draft.start);
      if (startMin != null) hold = B.holdExpiry(new Date(), B.instant(draft.date, startMin)).toISOString();
    }
    const receipt = { dry: true, reference: shortRef(draft), price, hold_expires_at: hold, pipeline: 'parsed-with-form-rules' };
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

function needsQuote(draft) {
  const guests = Number(draft.guests);
  if (draft.kind !== 'boardroom') return '';
  if (guests > 12) return 'guests';
  if (draft.date && isWeekend(draft.date)) return 'weekend';
  return '';
}

function quoteReply(draft, lang) {
  const af = lang === 'af';
  const who = [draft.first_name, draft.last_name].filter(Boolean).join(' ');
  const reach = [who, draft.company_name, draft.email, draft.phone].filter(Boolean).join(', ');
  const why = needsQuote(draft) === 'guests'
    ? (af ? `${draft.guests} mense` : `${draft.guests} people`)
    : (af ? "'n naweek" : 'a weekend');
  draft.quoted = true;
  draft.summaryShown = false;
  draft.confirmed = false;
  const named = draft.first_name ? draft.first_name + ', ' : '';
  const reply = af
    ? `${named}${named ? 'dit' : 'Dit'} het 'n kwotasie van die span nodig (${why}).${reach ? ' Ek gee vir hulle ' + reach + '.' : ''}`
    : `${named}${named ? 'this' : 'This'} one needs a quote from the team (${why}).${reach ? ' I will pass on ' + reach + '.' : ' I will hand it to the team.'}`;
  return { reply, draft, escalate: true, quote: true };
}

function summary(draft) {
  const af = draft.lang === 'af';
  if (draft.kind === 'virtual') {
    const names = (draft.files || []).map((f) => f.name).filter(Boolean).join(', ') || (af ? 'geen' : 'none');
    return af
      ? `Gaan asseblief hierdie aansoek na.\n\n- Plan: ${draft.plan}\n- Lêers: ${names}\n\nAntwoord ja om dit vir die span te stuur. Niks word gepos voor jy ja sê nie.`
      : `Please check this application.\n\n- Plan: ${draft.plan}\n- Files: ${names}\n\nReply yes to send it to the team. Nothing is emailed until you say yes.`;
  }
  const who = [draft.first_name, draft.last_name].filter(Boolean).join(' ');
  const room = draft.kind === 'boardroom' ? roomOf(draft) : null;
  const end = endTime(draft.start, draft.duration_minutes);
  const hoursN = Math.round(Number(draft.duration_minutes) / 60) || 0;
  const hourWord = af ? (hoursN === 1 ? 'uur' : 'ure') : (hoursN === 1 ? 'hour' : 'hours');
  const halfWord = af ? (draft.half === 'afternoon' ? 'middag' : 'oggend') : draft.half;
  const bill = af ? (draft.billing === 'personal' ? 'persoonlik' : draft.billing === 'company' ? 'maatskappy' : draft.billing) : draft.billing;
  const when = draft.kind === 'desk' && draft.product === 'half'
    ? `${draft.date}, ${af ? 'halwe dag (4 uur)' : 'half day (4 hours)'}, ${halfWord}`
    : draft.kind === 'desk' && draft.product === 'day'
      ? `${draft.date}, ${af ? 'hele dag' : 'full day'}`
      : `${draft.date}, ${draft.start || ''}${end ? '-' + end : ''} (${hoursN} ${hourWord})`;
  const count = Number(draft.desk_count) || 1;
  const what = draft.kind === 'desk'
    ? (af ? 'Warm lessenaar, ' : 'Hot desk, ') + (count > 1 ? count + ' × ' : '') + (draft.product === 'half' ? (af ? 'halwe dag (4 uur)' : 'half day (4 hours)') : draft.product === 'day' ? (af ? 'hele dag' : 'full day') : draft.product === 'hour' ? (af ? 'per uur' : 'by the hour') : draft.product)
    : room.title;
  if (af) return `Gaan asseblief dit na voor ek bespreek.\n\n- Vertrek: ${what}\n- Wanneer: ${when}\n- Mense: ${draft.guests || '1'}\n- ${who}, ${draft.email}, ${draft.phone}\n- Faktuur: ${bill}${draft.company_name ? ', ' + draft.company_name : ''}\n- Hekkodes: ${draft.gate_codes}\n- Prys: ${priceLine(draft, 'af')}\n\n'n Onbetaalde houvas duur tot die tyd op jou faktuur, dan verval die bespreking as dit nie betaal is nie. Antwoord ja om te bespreek.`;
  return `Please check this before I book it.\n\n- Room: ${what}\n- When: ${when}\n- People: ${draft.guests || '1'}\n- ${who}, ${draft.email}, ${draft.phone}\n- Invoice: ${draft.billing}${draft.company_name ? ', ' + draft.company_name : ''}\n- Gate codes: ${draft.gate_codes}\n- Price: ${priceLine(draft, 'en')}\n\nAn unpaid hold lasts until the time on your invoice, then the booking lapses if it is not paid. Reply yes to book.`;
}

function sideAnswer(draft, text, lang) {
  const t = String(text || '').toLowerCase();
  const af = lang === 'af';
  const cont = af ? 'Wil jy voortgaan met die bespreking?' : 'Shall I carry on with the booking?';
  if (/\b(opening hours|what time (?:do you|are you) open|hours are you|julle ure|oop ure|wanneer is julle oop)\b/.test(t)) {
    const hours = af
      ? 'Die ontvangs is Maandag tot Vrydag oop, 08:00-17:00. Raadsale kan 07:00-20:00 bespreek word.'
      : 'The front desk is open Monday to Friday, 08:00-17:00. Boardrooms can be booked from 07:00 to 20:00.';
    return hours + '\n\n' + cont;
  }
  if (/\b(how much is that|how much (?:is|does) (?:it|this)|what(?:'s| is) the price|wat kos dit|hoeveel kos dit|hoeveel is dit)\b/.test(t)) {
    return (af ? 'Dit kos ' : 'That comes to ') + priceLine(draft, lang) + '.\n\n' + cont;
  }
  return '';
}

function closedReply(draft, lang) {
  const saved = draft.date;
  draft.date = '';
  if (Live.publicHoliday(saved)) {
    const again = lang === 'af' ? ' Kies \'n ander weeksdag, dan gaan ons voort.' : ' Pick another weekday and we will carry on.';
    return { reply: Live.whyClosed(saved, draft.kind === 'boardroom' ? 'rooms' : 'desks', lang) + again, draft };
  }
  if (draft.kind === 'boardroom') return { reply: B.closedMessage(saved), draft };
  return { reply: lang === 'af' ? 'Daardie dag is toe vir hierdie bespreking. Kies die volgende oop weeksdag.' : 'That day is closed for this booking. Pick the next open weekday.', draft };
}

// Returns a reply when this message is part of a booking, otherwise null.
async function bookingTurn(message, draftIn, opts = {}) {
  const person = opts.person;
  if (person && (person.kind === 'staff' || person.kind === 'member' || person.kind === 'customer')) {
    if (/book|bespreek/i.test(message)) {
      if (/office\s*14|kantoor\s*14|village chamber|\bchamber\b/i.test(message)) {
        return { reply: 'Office 14 and the Village Chamber are booked on the boardroom page: https://www.villagehub.co.za/book-boardroom', draft: null, member: true };
      }
      return { reply: 'You already have a plan, so this stays off the new-lead list. Book it in the member app: https://members.villagehub.co.za/', draft: null, member: true };
    }
  }
  let draft = draftIn ? { ...blank(), ...draftIn } : null;
  const trimmed = Live.normalizeTypos(String(message || '').trim());
  const now = opts.now || new Date();
  const explicit = /\b(?:can|could|will) you book me\b|\bplease book me\b|\bek wil (?:graag )?bespreek\b/i.test(trimmed);
  const start = /^(?:i want to book|i'd like to book|please book|ek wil bespreek|bespreek asseblief)\b/i.test(trimmed);
  const hasWhen = /\b(?:tomorrow|today|tonight|friday|monday|tuesday|wednesday|thursday|saturday|sunday|free|available|beskikbaar|môre|vandag|vrydag)\b/i.test(trimmed);
  const apply = (/\b(?:apply for|application for) (?:a |the )?virtual office\b/i.test(trimmed) || (/\baansoek\b/i.test(trimmed) && /virtuel/i.test(trimmed)));
  const afBook = /\b(?:bespreek|boek)\b/i.test(trimmed) && /\b(?:lessenaar|halwe|hele dag|dagpas|raadsaal|vergaderkamer|kantoor 14|virtuele|desk|chamber)\b/i.test(trimmed);
  const mixed = /\b(?:ek|wil|graag)\b/i.test(trimmed) && /\b(?:book|bespreek|boek)\b/i.test(trimmed) && /\b(?:desk|lessenaar|room|kantoor|raadsaal|boardroom|chamber)\b/i.test(trimmed);
  const raad = /\b(?:raadsaal|die raadsaal|vergaderkamer|village chamber|\bchamber\b)\b/i.test(trimmed) && /\b(?:bespreek|book|boek|wil)\b/i.test(trimmed) && !hasWhen;
  const priceAsk = /\b(?:how much|what would|what(?:'s| is) the (?:price|cost)|wat kos|hoeveel (?:kos|sou))\b/i.test(trimmed) && /\b(?:boardroom|raadsaal|chamber)\b/i.test(trimmed) && /\b(?:hours?|ure|uur)\b/i.test(trimmed);
  const workshopN = (trimmed.match(/\b(?:workshop|event|funksie)\b[^.]{0,30}\b(\d{1,2})\b/i) || [])[1];
  const bigWorkshop = Boolean(workshopN && Number(workshopN) > 12);
  const wants = explicit || apply || afBook || mixed || raad || priceAsk || bigWorkshop || (start && !hasWhen);
  if (!draft && !wants) return null;
  if (!draft) draft = blank();
  if (opts.lang === 'af' || /\b(?:ek|asseblief|graag|halwe|lessenaar|raadsaal|los dit|vergeet dit|openingstye)\b/i.test(trimmed)) draft.lang = 'af';
  const lang = draft.lang || opts.lang || 'en';
  if (/^(?:never mind|nevermind|forget it|forget that|cancel|stop that|los dit|vergeet dit|kanselleer)\b/i.test(trimmed)) {
    const left = lang === 'af' ? 'Geen probleem. Ek los die bespreking.' : 'No problem. I have left that booking.';
    if (/\b(waar is julle|waar is die|julle adres|street address)\b/i.test(trimmed)) {
      const where = lang === 'af'
        ? 'Ons is op die 1ste vloer, The Foundry, Sauvignon Street, Nooitgedacht Village, Stellenbosch 7600.'
        : 'We are on the 1st Floor, The Foundry, Sauvignon Street, Nooitgedacht Village, Stellenbosch 7600.';
      return { reply: left + '\n\n' + where, draft: null, abandoned: true, lang };
    }
    if (/\b(opening hours|openingstye|openingstyd|what time (?:do you|are you) open|julle ure|oop ure|tot hoe laat|wanneer is julle oop)\b/i.test(trimmed)) {
      const hours = lang === 'af'
        ? 'Die ontvangs is Maandag tot Vrydag oop, 08:00-17:00. Raadsale kan 07:00-20:00 bespreek word.'
        : 'The front desk is open Monday to Friday, 08:00-17:00. Boardrooms can be booked from 07:00 to 20:00.';
      return { reply: left + '\n\n' + hours, draft: null, abandoned: true, lang };
    }
    return { reply: left, draft: null, abandoned: true, lang };
  }
  const aside = sideAnswer(draft, trimmed, lang);
  if (aside && draft.kind) return { reply: aside, draft };
  if (draft.confirmed && saidYes(trimmed) && !isChange(trimmed)) {
    const again = done.get(idemKey(draft));
    const ref = again && again.reference;
    if (draft.kind === 'virtual') {
      return { reply: lang === 'af' ? 'Daardie aansoek is reeds ontvang. \'n Tweede ja stuur dit nie weer nie.' : 'That application is already in. A second yes does not send it again.', draft, already: true };
    }
    return { reply: ref
      ? (lang === 'af' ? `Daardie bespreking is reeds in: ${ref}. 'n Tweede ja bespreek dit nie weer nie.` : `That booking is already in: ${ref}. A second yes does not book it again.`)
      : (lang === 'af' ? 'Daardie bespreking is reeds in.' : 'That booking is already in.'), draft, already: true };
  }
  if (opts.files && opts.files.length) {
    draft.files = (draft.files || []).concat(opts.files.map((f) => ({ name: f.name, mime: f.mime || f.type, bytes: f.data ? String(f.data).length : (f.bytes || 0) })));
  }
  const before = [draft.date, draft.duration_minutes, draft.start, draft.guests, draft.plan, draft.email, draft.product, draft.half].join('|');
  if (isChange(trimmed) || (draft.summaryShown && (clockIn(trimmed) || hoursIn(trimmed) || Live.parseDate(trimmed, now)))) applyChange(draft, trimmed, now);
  grab(draft, trimmed, now);
  const changed = before !== [draft.date, draft.duration_minutes, draft.start, draft.guests, draft.plan, draft.email, draft.product, draft.half].join('|');
  const today = Live.sastToday(now);
  if (draft.kind === 'desk' && draft.date && draft.date > Live.addDays(today, D.BOOK_AHEAD_DAYS)) {
    const saved = draft.date;
    draft.date = '';
    return { reply: lang === 'af'
      ? `${saved} is meer as 90 dae vooruit. Ons neem lessenaarbesprekings tot drie maande vooruit. Kies 'n vroeër datum.`
      : `${saved} is more than 90 days ahead. We take desk bookings up to three months ahead. Please choose an earlier date.`, draft };
  }
  if (draft.date && draft.date < today) {
    const passed = draft.date;
    draft.date = '';
    return { reply: lang === 'af' ? `${passed} is verby. Kies 'n datum van vandag af.` : `${passed} has already passed. Pick a date from today onwards.`, draft };
  }
  if (draft.date && ((Live.publicHoliday(draft.date)) || (draft.kind === 'boardroom' && B.isClosedDate(draft.date) && !isWeekend(draft.date)))) {
    return closedReply(draft, lang);
  }
  if (draft.kind === 'desk' && draft.date && isWeekend(draft.date) && !Live.publicHoliday(draft.date)) {
    const saved = draft.date;
    draft.date = '';
    return { reply: lang === 'af' ? `${saved} is 'n naweek. Lessenaars is toe op Saterdae en Sondae. Kies 'n weeksdag.` : `${saved} is a weekend. Desks are closed on Saturdays and Sundays. Pick a weekday.`, draft };
  }
  if (needsQuote(draft)) return quoteReply(draft, lang);
  if (draft.quoted && !needsQuote(draft)) draft.quoted = false;
  if (priceAsk) {
    const nextQ = ask(draft, lang, false);
    const offer = lang === 'af' ? 'Ek kan dit vir jou bespreek.' : 'I can book that if you want.';
    draft.pending = missingKey(draft);
    return { reply: (lang === 'af' ? 'Dit kos ' : 'That is ') + priceLine(draft, lang) + '.\n\n' + offer + (nextQ ? '\n\n' + nextQ : ''), draft };
  }
  if (draft.switchedToHalf) {
    draft.switchedToHalf = false;
    draft.pending = 'half';
    draft.misses = 0;
    return { reply: lang === 'af'
      ? 'Vier ure is \'n halwe dag (4 uur), en dit is goedkoper as vier ure teen die uurtarief. Oggend (08:00-12:00) of middag (13:00-17:00)?'
      : 'Four hours is a half day (4 hours), and it costs less than four hours at the hourly rate. Morning (08:00-12:00) or afternoon (13:00-17:00)?', draft };
  }
  const key = missingKey(draft);
  if (key && draft.pending === key && !changed) draft.misses = (draft.misses || 0) + 1;
  else draft.misses = 0;
  if (key && draft.misses >= 2 && !changed) {
    draft.pending = key;
    return { handoff: true, draft, reply: '' };
  }
  const next = ask(draft, lang, draft.misses >= 1);
  if (next) {
    draft.pending = key;
    return { reply: next, draft };
  }
  const agreeing = /^i agree|^yes, i agree|ek stem saam/i.test(trimmed);
  if (!draft.summaryShown || agreeing || changed) {
    draft.summaryShown = true;
    draft.confirmed = false;
    draft.pending = '';
    return { reply: summary(draft), draft };
  }
  if (!saidYes(trimmed) || isChange(trimmed)) {
    return { reply: lang === 'af' ? 'Antwoord ja as die opsomming reg is, of sê wat ek moet verander.' : 'Reply yes when the summary is right, or tell me what to change.', draft };
  }
  if (needsQuote(draft)) return quoteReply(draft, lang);
  draft.confirmed = true;
  if (draft.kind === 'virtual') {
    const names = (draft.files || []).map((f) => f.name).filter(Boolean).join(', ') || (lang === 'af' ? 'nog geen' : 'none yet');
    return { reply: lang === 'af'
      ? `Aansoek ontvang vir ${draft.plan}. Lêers: ${names}. Die span kyk daarna. Niks is uit hierdie toets gestuur nie.`
      : `Application noted for ${draft.plan}. Files received: ${names}. The team reviews it. Nothing was emailed from this dry run.`, draft };
  }
  const receipt = await place(draft);
  if (receipt.error) return { reply: receipt.error, draft: { ...draft, confirmed: false, summaryShown: false } };
  if (receipt.quote) return quoteReply(draft, lang);
  const when = holdText(receipt.hold_expires_at, lang);
  const pay = receipt.dry
    ? (lang === 'af' ? 'Dit is \'n toets, so niks is na Spacebring gestuur nie en geen faktuur is uit nie.' : 'This is a dry run, so nothing was sent to Spacebring and no invoice went out.')
    : (lang === 'af' ? 'Die betaalskakel is op die faktuur wat ons jou e-pos. Betaling bevestig die bespreking.' : 'The payment link is on the invoice we email you. Paying it confirms the booking.');
  const told = receipt.dry ? '' : (lang === 'af' ? '\n\nDie span is ingelig.' : '\n\nThe team has been told.');
  const reply = lang === 'af'
    ? `Bespreek. Verwysing ${receipt.reference}.\n\n${pay}\n\nDie houvas verval ${when}. As dit nie teen daardie tyd betaal is nie, verval die bespreking.${told}`
    : `Booked. Reference ${receipt.reference}.\n\n${pay}\n\nThe hold expires at ${when}. If it is not paid by then, the booking lapses.${told}`;
  return { reply, draft, receipt };
}

function resetBookingsForTests() { done.clear(); }

module.exports = { bookingTurn, grab, blank, resetBookingsForTests, saidYes, shortRef, holdText, priceLine };
