// Astrid books by collecting the same fields as the website forms, one at a time,
// then calling the existing desk and boardroom parsers. A real pipeline call
// (holds, invoice, confirmation) happens only when ASTRID_BOOKING_COMMIT=true.
// Until then, and on every preview, ASTRID_BOOKING_DRY_RUN defaults to true:
// the price and the hold time come from the form rules, and nothing is sent.

const D = require('./_deskday');
const B = require('./_boardroom');
const Live = require('./_astrid_live.js');
const Intent = require('./_astrid_intent.js');
const cfg = {
  dryRun() { return String(process.env.ASTRID_BOOKING_DRY_RUN || 'true').toLowerCase() !== 'false'; },
  commit() { return String(process.env.ASTRID_BOOKING_COMMIT || '').toLowerCase() === 'true'; },
};

const done = new Map();

function blank() {
  return { kind: '', product: '', date: '', start: '', duration_minutes: '', half: '', guests: '', room: '',
    meeting_type: '', catering: '', needs: [], billing: '', company_name: '', first_name: '', last_name: '',
    email: '', phone: '', notes: '', gate_codes: '', terms_accepted: false, popia_consent: false, confirmed: false,
    plan: '', files: [], lang: '', summaryShown: false, pending: '', misses: 0, quoted: false, desk_count: '', member: false, dateRefused: false, pivoted: false };
}

function saidYes(text) {
  return /^(yes|yep|yeah|ok|okay|confirm|book it|ja|ja dankie|bevestig)\b/i.test(String(text || '').trim());
}

const HOUR_WORDS = { one: 1, een: 1, two: 2, twee: 2, three: 3, drie: 3, four: 4, vier: 4 };
function pad(n) { return String(Number(n)).padStart(2, '0'); }
function hoursIn(text) {
  const t = String(text || '').trim();
  const hm = !/\d\s*h\s*\d/.test(t) && t.match(/\b(\d{1,2})\s*h\b/i);
  if (hm) return Number(hm[1]);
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
function businessTime(named, hour, minute) {
  let h = hour;
  if (named >= 1 && named <= 7 && h >= 0 && h <= 7) h += 12;
  if (h > 23) return null;
  return pad(h) + ':' + pad(minute);
}
function clockIn(text) {
  const t = String(text || '').toLowerCase();
  let m = t.match(/\bhalf past ([a-z]+|\d{1,2})\b/);
  if (m) { const h = wordHour(m[1]); if (h) return businessTime(h, h, 30); }
  m = t.match(/\b(?:quarter to|kwart voor) ([a-z]+|\d{1,2})\b/);
  if (m) { const h = wordHour(m[1]); if (h) return businessTime(h, h === 1 ? 12 : h - 1, 45); }
  m = t.match(/\b(?:quarter past|kwart oor) ([a-z]+|\d{1,2})\b/);
  if (m) { const h = wordHour(m[1]); if (h) return businessTime(h, h, 15); }
  m = t.match(/\bhalf (?!past\b)([a-z]+|\d{1,2})\b/);
  if (m) { const h = wordHour(m[1]); if (h) return businessTime(h, h === 1 ? 12 : h - 1, 30); }
  const hourWord = 'een|twee|drie|vier|vyf|ses|sewe|agt|nege|tien|elf|twaalf|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\\d{1,2}';
  m = t.match(new RegExp('\\b(' + hourWord + ')-uur\\b'));
  if (m) { const h = wordHour(m[1]); if (h) return businessTime(h, h, 0); }
  m = t.match(new RegExp('\\b(' + hourWord + ')\\s+uur\\b'));
  if (m) { const h = wordHour(m[1]); if (h) return businessTime(h, h, 0); }
  m = t.match(/\b([a-z]+|\d{1,2})\s*o'?clock\b/);
  if (m) { const h = wordHour(m[1]); if (h) return businessTime(h, h, 0); }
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
  return /\b(?:actually|change|make it|rather|instead|second thought|verander|eerder|maak dit|eintlik|liewer|nee wag|extend|longer|shorter|lengthen|stretch|langer|korter|verleng)\b/i.test(String(text || ''));
}
function keepsBooking(text) {
  return /\b(?:nee wag|eerder|liewer|rather|instead|halwe dag|half day|halwe)\b/i.test(String(text || ''));
}
function statedHourCount(text) {
  const t = String(text || '');
  return /\b(?:\d{1,2}|one|een|two|twee|three|drie|four|vier|five|vyf|six|ses|seven|sewe|eight|agt)\s*(?:hours?|hrs?|ure|uur)\b/i.test(t)
    || (/\b\d{1,2}\s*h\b/i.test(t) && !/\d\s*h\s*\d/.test(t));
}
function withoutStartClause(text) {
  return String(text || '')
    .replace(/\b(?:om|vanaf|van|from|at|teen|begin(?:s)?|starting|starts)\s+\d{1,2}(?::\d{2})?(?:\s*(?:uur|am|pm))?\b/gi, ' ')
    .replace(/\b(?:om|vanaf|van|from|at|teen)\s+(?:een|twee|drie|vier|vyf|ses|sewe|agt|nege|tien|elf|twaalf|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*uur\b/gi, ' ');
}
function choosingHourly(text) {
  return /\b(?:by the hour|per hour|per uur|hourly|uurliks)\b/i.test(String(text || '')) && !statedHourCount(withoutStartClause(text));
}
function explicitStart(text) {
  const t = String(text || '');
  if (/\b(?:om|vanaf|van|from|at|teen|begin(?:s)?|start(?:s|ing)?)\b/i.test(t) || /\b\d{1,2}\s*:\s*\d{2}\b/.test(t) || /\b\d{1,2}\s*(?:am|pm)\b/i.test(t)) return clockIn(t) || '';
  return '';
}
function lengthRevision(text) {
  return /\b(?:extend|extension|longer|shorter|shorten|lengthen|stretch|langer|korter|verleng|verkort)\b/i.test(String(text || '')) && Boolean(hoursIn(text));
}
function looseClock(text) {
  const t = String(text || '');
  return /\b(?:\d{1,2}|een|twee|drie|vier|vyf|ses|sewe|agt|nege|tien|elf|twaalf|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+uur\b/i.test(t)
    && !/\b\d{1,2}\s*:\s*\d{2}\b/.test(t) && !/\b(?:am|pm)\b/i.test(t) && !/\b\d{1,2}\s*h\s*\d{2}\b/.test(t);
}
function meetingOf(text) {
  const t = String(text || '');
  if (/workshop|werkswinkel|training/i.test(t)) return 'workshop';
  if (/interview|onderhoud/i.test(t)) return 'interviews';
  if (/video/i.test(t)) return 'video_call';
  if (/strategy|strategie|planning/i.test(t)) return 'strategy';
  if (/\bboard\b|direksie|bestuur/i.test(t)) return 'board_meeting';
  if (/client|klient|kliënt|pitch/i.test(t)) return 'client_meeting';
  if (/event|funksie|corporate/i.test(t)) return 'corporate_event';
  return 'other';
}
function cateringOf(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(?:own|ourselves|ons eie|bring|self|ons self)\b/.test(t)) return 'own';
  if (/\b(?:no|none|geen|nee|nothing|skip|without|don'?t|do not|nie|nope)\b/.test(t)) return 'none';
  if (/\b(?:yes|ja|please|asseblief|village table|lunch|coffee|koffie)\b/.test(t)) return 'village_table';
  return '';
}
function answersMeeting(text) {
  const t = String(text || '').trim();
  if (lengthRevision(t) || (hoursIn(t) && /\b(?:hours?|hrs?|ure|uur)\b/i.test(t) && !/\b(?:meeting|vergader|bespreking|workshop|client|board)\b/i.test(t))) return false;
  if (/^(ok|okay|thanks|thank you|hello|hi|hey|cheers|sure|yes|no|ja|nee|hmm|um)\b[.!?]*$/i.test(t)) return false;
  return /[A-Za-zÀ-ÿ]{3,}/.test(t);
}
function productMention(text) {
  return /\b(?:half day|halwe dag|full day|hele dag|day pass|dagpas|by the hour|per hour|per uur|hourly|uurliks|boardroom|raadsaal|chamber|office 14|kantoor 14|virtual pro|village virtual|village address)\b/i.test(String(text || ''));
}
function splitAbandon(text) {
  const m = String(text || '').match(/^(?:(?:ok|okay|well|agh|ag|sorry|jammer)[, ]+)?(?:never\s*mind|nevermind|forget\s+(?:about\s+)?(?:it|that|this)|cancel(?:\s+(?:that|it|this))?|stop(?:\s+(?:that|it|this))?|drop\s+(?:it|that|this)|scratch\s+that|leave\s+it|los(?:\s+(?:dit|maar))?|vergeet(?:\s+(?:dit|maar))?|kanselleer(?:\s+maar)?|toemaar|nee\s+wat|laat\s+staan)(?:\s+(?:maar|but))?\b[\s,.:;\-–—]*/i);
  if (!m) return null;
  return { rest: String(text).slice(m[0].length).trim() };
}
function bareName(text) {
  const m = String(text || '').trim().match(/^([A-ZÀ-Ý][A-Za-zÀ-ÿ'’-]{1,})(?:\s+([A-ZÀ-Ý][A-Za-zÀ-ÿ'’-]{1,}))?$/);
  if (!m) return null;
  return { first: m[1], last: m[2] || '' };
}
function splitName(raw) {
  const parts = String(raw || '').trim().split(/\s+/).filter((w) => /^[A-Za-zÀ-ÿ'’-]{2,}$/.test(w)).slice(0, 3);
  if (!parts.length) return null;
  const titled = parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  return { first: titled[0], last: titled.slice(1).join(' ') };
}
function nameFrom(text) {
  const t = String(text || '').trim();
  const intro = t.match(/\b(?:my name is|i am|i'm|ek is|naam is|call me|this is|dit is|ek heet)\s+([A-Za-zÀ-ÿ'’-]{2,}(?:\s+[A-Za-zÀ-ÿ'’-]{2,}){0,2})/i);
  if (intro) return splitName(intro[1]);
  if (/\b(?:workshop|werkswinkel|meeting|vergadering|catering|spys|strategy|interview|people|hours|uur|desk|boardroom|quote|yes|no|personal|persoonlik|company|maatskappy)\b/i.test(t)) return null;
  if (/^[A-Za-zÀ-ÿ'’-]{2,}(?:\s+[A-Za-zÀ-ÿ'’-]{2,}){0,2}$/.test(t)) return splitName(t);
  return null;
}
function applyRouteSlots(draft, slots, overwrite) {
  if (!slots || typeof slots !== 'object') return;
  const product = String(slots.product || '').toLowerCase();
  if ((!draft.kind || overwrite) && product) {
    if (/board|room|raad|chamber/.test(product)) draft.kind = 'boardroom';
    else if (/desk|hot|day|pass/.test(product)) draft.kind = draft.kind || 'desk';
  }
  if (draft.kind === 'desk' && (!draft.product || overwrite)) {
    if (/full|day pass|\bday\b/.test(product)) draft.product = draft.product || 'day';
    else if (/half/.test(product)) draft.product = 'half';
    else if (/hour/.test(product)) draft.product = 'hour';
  }
  if (slots.date && /^\d{4}-\d{2}-\d{2}$/.test(String(slots.date)) && (overwrite || !draft.date)) {
    draft.date = String(slots.date);
    draft.dateRefused = false;
  }
  if (slots.start && /^\d{2}:\d{2}$/.test(String(slots.start)) && (overwrite || !draft.start)) draft.start = String(slots.start);
  const hours = Number(slots.duration_hours);
  if (hours >= 1 && hours <= 12 && (overwrite || !draft.duration_minutes)) draft.duration_minutes = String(hours * 60);
  const peopleN = Number(slots.people);
  if (peopleN >= 1 && peopleN <= 80 && draft.pending !== 'phone' && draft.pending !== 'email' && (overwrite || !draft.guests)) draft.guests = String(peopleN);
  if (slots.name && !draft.first_name && draft.pending === 'name') {
    const who = nameFrom(String(slots.name));
    if (who) { draft.first_name = who.first; if (who.last) draft.last_name = who.last; }
  }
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
  if (draft.dateRefused && !draft.date) return 'date';
  if (!draft.kind) return 'kind';
  if (draft.kind === 'virtual' && !draft.plan) return 'plan';
  if (draft.kind === 'virtual' && (!draft.files || draft.files.length < 1)) return 'files';
  if (draft.kind === 'virtual') return '';
  if (draft.kind === 'desk' && !draft.product) return 'product';
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) return 'half';
  if (draft.kind === 'desk' && draft.product === 'hour' && !draft.duration_minutes) return 'duration';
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
  const many = t.match(/\b(\d{1,2})\s+desks?\b/i) || t.match(/\bdesks?\s+for\s+(\d{1,2})\b(?!\s*(?:hours?|hrs?|h\b|uur|ure|days?|dae|weeks?|weke|months?|maande|am\b|pm\b|[:h.]\d))/i);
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
    // "tomorrow morning" / "make it the afternoon": remember the part of day for the half-day question.
    if (!draft.product && !clockIn(t)) {
      if (/afternoo?n|afernoon|middag/i.test(t)) draft.partOfDay = 'afternoon';
      else if (/mornin|morning|oggend/i.test(t)) draft.partOfDay = 'morning';
      if (draft.partOfDay) draft.half = draft.partOfDay;
    }
  }
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half && draft.partOfDay) draft.half = draft.partOfDay;
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) {
    if (/afternoo?n|afernoon|middag/i.test(t)) draft.half = 'afternoon';
    else if (/mornin|morning|oggend/i.test(t)) draft.half = 'morning';
  }
  if (now) {
    const parsed = Live.parseDate(t, now);
    if (parsed && (!draft.date || /\d{4}-\d{2}-\d{2}|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|maandag|dinsdag|woensdag|donderdag|vrydag|saterdag|sondag)\b/i.test(t))) {
      draft.date = parsed;
      draft.dateRefused = false;
    }
  }
  const clock = clockIn(t);
  const range = Live.parseTimeRange(t);
  if (range && draft.kind === 'boardroom' && !draft.start && key !== 'duration' && key !== 'gate') {
    draft.start = pad(Math.floor(range.start_min / 60)) + ':' + pad(range.start_min % 60);
    if (!draft.duration_minutes) draft.duration_minutes = String(range.end_min - range.start_min);
  }
  if (clock && !draft.start && draft.product !== 'day' && draft.kind !== 'virtual' && key !== 'duration' && key !== 'gate' && key !== 'guests' && (key === 'start' || key === '' || key === 'kind' || key === 'date')) draft.start = clock;
  if (key !== 'start' && !draft.duration_minutes && draft.kind === 'boardroom' && /\b(?:hours?|ure|uur)\b/i.test(t)) {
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
  if (key === 'phone') {
    const only = t.match(/^(?:\+27|0)\d{8,10}$/);
    if (only) draft.phone = only[0];
    return draft;
  }
  const people = t.match(/\b(\d{1,2})\s*(?:people|guests|mense|persone)\b/i);
  if (people && !draft.guests && key !== 'phone') draft.guests = people[1];
  else if (draft.kind === 'boardroom' && !draft.guests && /^\d{1,2}$/.test(t) && key === 'guests') draft.guests = t;
  if (draft.kind === 'boardroom' && !draft.meeting_type && key === 'meeting' && answersMeeting(t)) draft.meeting_type = meetingOf(t);
  if (draft.kind === 'boardroom' && !draft.catering && key === 'catering' && !lengthRevision(t)) {
    const food = cateringOf(t);
    if (food) draft.catering = food;
  }
  const introName = t.match(/\b(?:my name is|i am|i'm|ek is|naam is)\s+([A-Za-zÀ-ÿ]{2,})(?:\s+([A-Za-zÀ-ÿ]{2,}))?/i);
  if (introName && !draft.first_name) {
    draft.first_name = introName[1];
    if (introName[2]) draft.last_name = introName[2];
  }
  const named = bareName(t);
  if (named && key === 'name') {
    draft.first_name = named.first;
    if (named.last) draft.last_name = named.last;
  }
  if ((draft.quoted || Number(draft.guests) > 12) && !draft.first_name) {
    const who = nameFrom(t);
    if (who) { draft.first_name = who.first; if (who.last) draft.last_name = who.last; }
  }
  if (!draft.billing && /\b(?:personal|myself|persoonlik|ek self)\b/i.test(t) && t.split(/\s+/).length <= 4) {
    draft.billing = 'personal';
    if (/^(?:personal|persoonlik|myself)$/i.test(draft.first_name || '')) draft.first_name = '';
  }
  if (!draft.billing && /\b(?:company|maatskappy)\b/i.test(t) && t.split(/\s+/).length <= 4 && key !== 'name') draft.billing = 'company';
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
  if (draft.kind === 'desk' && /\b(?:by the hour|per hour|hourly|per uur|uurliks)\b/i.test(t)) {
    draft.product = 'hour';
    draft.half = '';
  }
  if (draft.kind === 'desk' && h && h >= 1 && h <= 3 && /\b(?:hours?|hrs?|ure|uur|\d\s*h\b)/i.test(t)) {
    draft.product = 'hour';
    draft.half = '';
    draft.duration_minutes = String(h * 60);
  }
  if (draft.kind === 'desk' && (draft.product === 'half' || /\b(?:half day|halwe dag)\b/i.test(t)) && /\b(?:afternoon|morning|middag|oggend|afternoo?n|mornin)\b/i.test(t) && !/\b(?:by the hour|per hour|hourly|per uur)\b/i.test(t)) {
    draft.product = 'half';
    draft.duration_minutes = '';
    if (/afternoon|middag|afternoo?n/i.test(t)) draft.half = 'afternoon';
    else if (/morning|oggend|mornin/i.test(t)) draft.half = 'morning';
  }
  if (draft.kind === 'desk' && /\b(?:half day|halwe dag)\b/i.test(t) && !h) {
    draft.product = 'half';
    draft.duration_minutes = '';
    if (/afternoon|middag/i.test(t)) draft.half = 'afternoon';
    else if (/morning|oggend/i.test(t)) draft.half = 'morning';
  }
  if (draft.kind === 'desk' && /\b(?:full day|hele dag|day pass|dagpas)\b/i.test(t) && draft.product !== 'hour') {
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
  if (clock && draft.kind !== 'virtual' && draft.product !== 'day' && !(draft.start && looseClock(t))) draft.start = clock;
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

function ask(draft, _lang, examples) {
  if (draft.dateRefused && !draft.date) return examples
    ? 'I still need a different date. For example this Friday, or 20 January.'
    : 'Which date should I use instead? For example Monday, or 20 January.';
  if (!draft.kind) return 'What should I book: a hot desk, a boardroom, or a virtual office application?';
  if (draft.kind === 'virtual' && !draft.plan) return examples
    ? 'Which plan should I put on the application: Village Address, Village Virtual, or Village Virtual Pro?'
    : 'A virtual office is an application the team approves. Which plan: Village Address, Village Virtual, or Village Virtual Pro?';
  if (draft.kind === 'virtual' && (!draft.files || draft.files.length < 1)) return 'Please upload your CIPC certificate, director ID and proof of address with the paperclip.';
  if (draft.kind === 'virtual') return '';
  if (draft.kind === 'desk' && !draft.product && draft.partOfDay) return draft.partOfDay === 'afternoon'
    ? 'For the afternoon: a half day (13:00-17:00, ' + Live.withVat(150) + '), or by the hour? Reply "half day", or tell me how many hours.'
    : 'For the morning: a half day (08:00-12:00, ' + Live.withVat(150) + '), or by the hour? Reply "half day", or tell me how many hours.';
  if (draft.kind === 'desk' && !draft.product) return examples
    ? 'Say which one: "half day", "full day", or "by the hour". A half day is 4 hours.'
    : 'A hot desk can be by the hour, a half day (4 hours, morning or afternoon) or a full day. Which one?';
  if (draft.kind === 'desk' && draft.product === 'half' && !draft.half) return 'A half day is 4 hours. Morning (08:00-12:00) or afternoon (13:00-17:00)?';
  if (draft.kind === 'desk' && draft.product === 'hour' && !draft.duration_minutes) return 'How many hours? One, two or three. Longer than that, the half day (4 hours) is cheaper.';
  if (!draft.date) return examples
    ? 'I still need the date. For example this Friday, next Friday, or 2027-01-20.'
    : 'Which date? For example tomorrow, this Friday, or 20 January.';
  if ((draft.kind === 'desk' && draft.product === 'hour' && !draft.start) || (draft.kind === 'boardroom' && !draft.start)) return examples
    ? 'I still need a start time. For example 10:00, 10am or 10h00.'
    : (draft.kind === 'boardroom' ? 'What time does the meeting start?' : 'What time should the hour start? (08:00 to 16:00)');
  if (draft.kind === 'desk' && draft.product === 'hour' && !draft.duration_minutes) return 'How many hours? One, two or three. Longer than that, the half day (4 hours) is cheaper.';
  if (draft.kind === 'boardroom' && !draft.duration_minutes) return examples
    ? 'How many hours is the meeting? For example 2 hours, or just 2.'
    : 'How long, in hours? The minimum is 1 hour.';
  if (draft.kind === 'boardroom' && !draft.guests) return 'How many people?';
  if (draft.kind === 'boardroom' && !draft.meeting_type) return 'What kind of meeting: board, client, strategy, workshop, interviews or video call?';
  if (draft.kind === 'boardroom' && !draft.catering) return 'Catering is available through The Village Table. Would you like that, or no catering?';
  if (!draft.billing) return 'Should the invoice be personal or a company?';
  if (draft.billing === 'company' && !draft.company_name) return 'What is the company name for the invoice?';
  if (!draft.first_name) return 'Your first and last name?';
  if (!draft.email) return 'Your email? The invoice goes there.';
  if (!draft.phone) return 'Your mobile number? The Wi-Fi code comes by WhatsApp on this number.';
  if (draft.gate_codes === '') return 'How many estate gate access codes do you need? 0 if none.';
  if (!draft.terms_accepted) return 'Please confirm you accept the booking terms and that we may use your details for this booking (POPIA). Reply "I agree".';
  return '';
}

function groupMoney(n) {
  const rounded = Math.round(Number(n) * 100) / 100;
  const [w, c] = String(rounded).split('.');
  return w.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (c ? '.' + c.padEnd(2, '0') : '');
}
function priceLine(draft, lang) {
  const af = false;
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
  return '';
}

function quoteReply(draft, lang) {
  const af = false;
  const who = [draft.first_name, draft.last_name].filter(Boolean).join(' ');
  const reach = [who, draft.company_name, draft.email, draft.phone].filter(Boolean).join(', ');
  const why = needsQuote(draft) === 'guests'
    ? (af ? `${draft.guests} mense` : `${draft.guests} people`)
    : (af ? "'n naweek" : 'a weekend');
  draft.quoted = true;
  draft.summaryShown = false;
  draft.confirmed = false;
  const fullName = [draft.first_name, draft.last_name].filter(Boolean).join(' ');
  const named = fullName ? fullName + ', ' : '';
  const when = [draft.date, draft.start].filter(Boolean).join(' at ');
  const reply = `${named}${named ? 'this' : 'This'} one needs a quote from the team (${why}). The boardroom holds 12.${when ? ' The date I have is ' + (/^\d{4}-\d{2}-\d{2}$/.test(when) ? Live.dayTextIn(when) : when) + '.' : ''}${reach ? ' I will pass on ' + reach + '.' : ' I will hand it to the team.'}`;
  return { reply, draft, escalate: true, quote: true };
}

function summary(draft) {
  const af = false;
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
    ? `${Live.dayTextIn(draft.date)}, ${af ? 'halwe dag (4 uur)' : 'half day (4 hours)'}, ${halfWord}`
    : draft.kind === 'desk' && draft.product === 'day'
      ? `${Live.dayTextIn(draft.date)}, ${af ? 'hele dag' : 'full day'}`
      : `${Live.dayTextIn(draft.date)}, ${draft.start || ''}${end ? '-' + end : ''} (${hoursN} ${hourWord})`;
  const count = Number(draft.desk_count) || 1;
  const what = draft.kind === 'desk'
    ? (af ? 'Warm lessenaar, ' : 'Hot desk, ') + (count > 1 ? count + ' × ' : '') + (draft.product === 'half' ? (af ? 'halwe dag (4 uur)' : 'half day (4 hours)') : draft.product === 'day' ? (af ? 'hele dag' : 'full day') : draft.product === 'hour' ? (af ? 'per uur' : 'by the hour') : draft.product)
    : room.title;
  if (af) return `Gaan asseblief dit na voor ek bespreek.\n\n- Vertrek: ${what}\n- Wanneer: ${when}\n- Mense: ${draft.guests || '1'}\n- ${who}, ${draft.email}, ${draft.phone}\n- Faktuur: ${bill}${draft.company_name ? ', ' + draft.company_name : ''}\n- Hekkodes: ${draft.gate_codes}\n- Prys: ${priceLine(draft, 'af')}\n\n'n Onbetaalde houvas duur tot die tyd op jou faktuur, dan verval die bespreking as dit nie betaal is nie. Antwoord ja om te bespreek.`;
  const hoursBooked = draft.kind === 'desk' && draft.product === 'hour' ? Number(draft.duration_minutes) / 60 : 0;
  const cheaper = hoursBooked * 60 > 250
    ? '\n\nA full day is R250 excl VAT, which costs less.'
    : hoursBooked * 60 > 150
      ? '\n\nA half day (4 hours) is R150 excl VAT, which costs less.'
      : '';
  const selfService = draft.kind === 'desk' && D.isSelfServiceDay(draft.date)
    ? '\n\nWeekends are self-service: there is no front desk. Download the Village app at members.villagehub.co.za so you can open the door once your booking is confirmed.'
    : '';
  return `Please check this before I book it.\n\n- Room: ${what}\n- When: ${when}\n- People: ${draft.guests || '1'}\n- ${who}, ${draft.email}, ${draft.phone}\n- Invoice: ${draft.billing}${draft.company_name ? ', ' + draft.company_name : ''}\n- Gate codes: ${draft.gate_codes}\n- Price: ${priceLine(draft, 'en')}${cheaper}${selfService}\n\nAn unpaid hold lasts until the time on your invoice, then the booking lapses if it is not paid. Reply yes to book.`;
}

function sideAnswer(draft, text, lang) {
  const t = String(text || '').toLowerCase();
  const af = false;
  const cont = af ? 'Wil jy voortgaan met die bespreking?' : 'Shall I carry on with the booking?';
  if (/\b(opening hours|what time (?:do you|are you) open|hours are you|julle ure|oop ure|wanneer is julle oop)\b/.test(t)) {
    const hours = af
      ? 'Die ontvangs is Maandag tot Vrydag oop, 08:00-17:00. Raadsale kan 07:00-20:00 bespreek word.'
      : 'The front desk is open Monday to Friday, 08:00-17:00. Hot desks can also be booked on Saturdays and Sundays, self-service. Boardrooms can be booked from 07:00 to 20:00 on weekdays.';
    return hours + '\n\n' + cont;
  }
  if (draft.kind === 'desk' && /\b(?:quiet(?:er)?|private|privacy|stil(?:ler)?|rustig)\b/.test(t) && /\b(?:space|room|spot|place|area|call|meeting|plek|kamer)\b/.test(t)) {
    const rooms = B.isClosedDate(draft.date || '') ? ' A private room is not available that day: the boardrooms are closed from 19 December to 3 January.' : ' For a fully private room, the boardroom can be booked by the hour on weekdays.';
    return 'The hot desk floor has a quiet zone, which suits an online call.' + rooms + '\n\n' + cont;
  }
  if (/\b(how much is that|how much (?:is|does) (?:it|this)|what(?:'s| is) the price|wat kos dit|hoeveel kos dit|hoeveel is dit)\b/.test(t)) {
    return (af ? 'Dit kos ' : 'That comes to ') + priceLine(draft, lang) + '.\n\n' + cont;
  }
  return '';
}

function closedReply(draft) {
  const saved = draft.date;
  draft.date = '';
  draft.dateRefused = true;
  const why = Live.publicHoliday(saved)
    ? Live.whyClosed(saved, draft.kind === 'boardroom' ? 'rooms' : 'desks')
    : (draft.kind === 'boardroom' ? B.closedMessage(saved) : Live.dayTextIn(saved) + ' is closed for this booking.');
  return { reply: why + '\n\nAnother date is fine if you would like one. Which date would suit you? For example Monday, or 20 January.', draft };
}

// Returns a reply when this message is part of a booking, otherwise null.
async function bookingTurn(message, draftIn, opts = {}) {
  const out = await bookingTurnInner(message, draftIn, opts);
  if (out && out.draft && out.draft.pivotNote) {
    const note = out.draft.pivotNote;
    delete out.draft.pivotNote;
    if (out.reply && !/boardrooms are closed/i.test(out.reply)) out.reply = note + '\n\n' + out.reply;
  }
  return out;
}

async function bookingTurnInner(message, draftIn, opts = {}) {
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
  if (draft && draft.member && !draft.kind) {
    if (Intent.bookingRequest(trimmed) || Live.parseDate(trimmed, now) || Intent.memberSelf(trimmed)) {
      return { reply: 'Book it in the member app:\nhttps://members.villagehub.co.za/', draft: { member: true }, member: true };
    }
    return { draft: { member: true }, passthrough: true };
  }
  if (Intent.memberSelf(trimmed)) {
    return { reply: 'Book it in the member app:\nhttps://members.villagehub.co.za/', draft: { member: true }, member: true };
  }
  const explicit = /\b(?:can|could|will) you book me\b|\bplease book me\b|\bek wil (?:graag )?bespreek\b/i.test(trimmed);
  const start = /^(?:i want to book|i'd like to book|please book|ek wil bespreek|bespreek asseblief)\b/i.test(trimmed);
  const hasWhen = /\b(?:tomorrow|today|tonight|friday|monday|tuesday|wednesday|thursday|saturday|sunday|free|available|beskikbaar|môre|vandag|vrydag)\b/i.test(trimmed);
  const apply = (/\b(?:apply for|application for) (?:a |the )?virtual office\b/i.test(trimmed) || (/\baansoek\b/i.test(trimmed) && /virtuel/i.test(trimmed)));
  const afBook = /\b(?:bespreek|boek)\b/i.test(trimmed) && /\b(?:lessenaar|halwe|hele dag|dagpas|raadsaal|vergaderkamer|kantoor 14|virtuele|desk|chamber)\b/i.test(trimmed);
  const mixed = /\b(?:ek|wil|graag)\b/i.test(trimmed) && /\b(?:book|bespreek|boek)\b/i.test(trimmed) && /\b(?:desk|lessenaar|room|kantoor|raadsaal|boardroom|chamber)\b/i.test(trimmed);
  const raad = /\b(?:raadsaal|die raadsaal|vergaderkamer|village chamber|\bchamber\b)\b/i.test(trimmed) && /\b(?:bespreek|book|boek|wil)\b/i.test(trimmed) && !hasWhen;
  const priceAsk = /\b(?:how much|what would|what(?:'s| is) the (?:price|cost)|wat kos|hoeveel (?:kos|sou))\b/i.test(trimmed) && /\b(?:boardroom|raadsaal|chamber)\b/i.test(trimmed) && /\b(?:hours?|ure|uur)\b/i.test(trimmed) && Boolean(hoursIn(trimmed));
  const workshopN = (trimmed.match(/\b(?:workshop|event|funksie)\b[^.]{0,30}\b(\d{1,2})\b/i) || [])[1];
  const bigWorkshop = Boolean(workshopN && Number(workshopN) > 12);
  const askingPrice = /\b(?:how much|what(?:'s| is) the (?:price|cost|rate)|wat kos|hoeveel|price|cost)\b/i.test(trimmed);
  const bookProduct = !askingPrice && !/\b(?:tour|viewing|quote)\b/i.test(trimmed) && /\b(?:book|bespreek|boek)\b/i.test(trimmed) && /\b(?:desk|lessenaar|boardroom|raadsaal|chamber|kantoor|office|day pass|dagpas|half|hour|uur)\b/i.test(trimmed) && !/^(?:is|are|do|does|any|kan julle|is daar)\b/i.test(trimmed);
  const hourlyDesk = !askingPrice && /\b(?:desk|lessenaar)\b/i.test(trimmed) && /\b(?:by the hour|per hour|per uur|hourly|uurliks)\b/i.test(trimmed);
  const route = opts.route && opts.route.source === 'llm' ? opts.route : null;
  const split = Intent.abandonOf(trimmed) || splitAbandon(trimmed);
  if (split && !keepsBooking(trimmed) && (draft || split.rest)) {
    return { reply: draft ? 'No problem. I have left that booking.' : '', draft: null, abandoned: true, remainder: split.rest, faq_topic: (route && route.faq_topic) || '', lang: 'en' };
  }
  if (route && route.intent === 'abandon_then_question' && !keepsBooking(trimmed)) {
    return { reply: draft ? 'No problem. I have left that booking.' : '', draft: null, abandoned: true, remainder: trimmed, faq_topic: route.faq_topic || '', lang: 'en' };
  }
  if (route && route.intent === 'member_self_id') {
    return { reply: 'Book it in the member app:\nhttps://members.villagehub.co.za/', draft: { member: true }, member: true };
  }
  // "Can I rent a desk for 3 months?" is a monthly-plan question, not a day booking.
  if (!draft && /\b(?:\d+|a few|three|six|twelve|drie|ses)\s+(?:months?|maande)\b/i.test(trimmed) && /\b(?:desk|lessenaar)\b/i.test(trimmed) && !Live.parseDate(trimmed, now)) {
    return { draft: null, passthrough: true };
  }
  const wants = explicit || apply || afBook || mixed || raad || priceAsk || bigWorkshop || start || bookProduct || hourlyDesk || Intent.bookingRequest(trimmed) || (route && (route.intent === 'book_new' || route.intent === 'group_quote' || route.intent === 'closed_day' || route.intent === 'modify_booking'));
  if (Live.isComplaint(trimmed)) {
    if (draft) return { draft: null, handoff: true, complaint: true };
    return null;
  }
  if (!draft && !wants) return null;
  if (!draft) draft = blank();
  if (route && route.intent === 'group_quote') {
    draft.kind = draft.kind || 'boardroom';
    if (route.slots && Number(route.slots.people) > 12) draft.guests = String(route.slots.people);
  }
  if (!draft.kind && (Intent.bookingRequest(trimmed) || (route && route.intent === 'book_new'))) {
    const s = Intent.slotsOf(trimmed);
    if (s.room) draft.kind = 'boardroom';
    else if (s.desk || s.half || s.full || s.hourly) {
      draft.kind = 'desk';
      if (s.full) draft.product = 'day';
      else if (s.half) draft.product = 'half';
      else if (s.hourly) draft.product = 'hour';
      if (s.period) draft.half = s.period;
    }
  }
  draft.lang = 'en';
  const lang = 'en';
  const aside = sideAnswer(draft, trimmed, lang);
  if (aside && draft.kind && !(opts && opts.seeded)) return { reply: aside, draft };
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
  const startBefore = draft.start || '';
  const pendingBefore = missingKey(draft);
  const before = [draft.date, draft.duration_minutes, draft.start, draft.guests, draft.plan, draft.email, draft.product, draft.half].join('|');
  const durBefore = draft.duration_minutes;
  const wasMeeting = draft.pending === 'meeting';
  const priorKind = draft.kind;
  if (isChange(trimmed) || (priorKind && productMention(trimmed)) || Intent.hasRevision(trimmed, draft) || (draft.product === 'half' && /\b(?:afternoon|morning|middag|oggend)\b/i.test(trimmed)) || (draft.summaryShown && (clockIn(trimmed) || hoursIn(trimmed) || Live.parseDate(trimmed, now)))) {
    applyChange(draft, trimmed, now);
    Intent.applyRevision(draft, trimmed);
  }
  grab(draft, trimmed, now);
  const durAfterGrab = draft.duration_minutes;
  if (route) applyRouteSlots(draft, route.slots, route.intent === 'modify_booking');
  if (/\b(?:half day|halwe dag)\b/i.test(trimmed)) applyChange(draft, trimmed, now);
  const spokenStart = explicitStart(trimmed) || (pendingBefore === 'start' ? (clockIn(trimmed) || '') : '');
  if (spokenStart && draft.kind === 'desk') draft.start = spokenStart;
  else if (draft.kind === 'desk' && !explicitStart(trimmed)) draft.start = startBefore;
  // "1 hour 11-12" for a desk by the hour: the range gives the start.
  if (draft.kind === 'desk' && !draft.start && draft.product !== 'day' && draft.product !== 'half') {
    const span = Live.parseTimeRange(trimmed);
    if (span && span.start_min >= 8 * 60 && span.start_min < 17 * 60) draft.start = pad(Math.floor(span.start_min / 60)) + ':' + pad(span.start_min % 60);
  }
  const durSource = withoutStartClause(trimmed);
  if (draft.kind === 'desk' && draft.product === 'hour' && statedHourCount(durSource)) {
    const said = hoursIn(durSource);
    if (said === 4) {
      draft.product = 'half';
      draft.duration_minutes = '';
      draft.switchedToHalf = true;
    } else if (said && said >= 1 && said <= 12) draft.duration_minutes = String(said * 60);
  } else if (draft.kind === 'desk' && choosingHourly(trimmed)) draft.duration_minutes = '';
  else if (draft.kind === 'desk' && draft.product === 'hour') draft.duration_minutes = durAfterGrab;
  if (draft.kind === 'boardroom' && wasMeeting && lengthRevision(trimmed) && !draft.meeting_type) draft.meeting_type = 'other';
  const changed = before !== [draft.date, draft.duration_minutes, draft.start, draft.guests, draft.plan, draft.email, draft.product, draft.half].join('|');
  const noted = draft.kind === 'boardroom' && durBefore && draft.duration_minutes && durBefore !== draft.duration_minutes;
  const prior = before.split('|');
  const deskNote = draft.kind === 'desk' && draft.product === 'half' && (prior[6] !== 'half' || (prior[7] || '') !== (draft.half || ''));
  const halfWord = draft.half === 'afternoon' ? 'afternoon (13:00-17:00)' : draft.half === 'morning' ? 'morning (08:00-12:00)' : 'morning or afternoon';
  const lead = noted
    ? `Updated to ${Number(draft.duration_minutes) / 60} hours, ${priceLine(draft, 'en')}.\n\n`
    : deskNote
      ? `Updated to a half day, ${halfWord}.\n\n`
      : '';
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
  if (needsQuote(draft) || draft.quoted) return quoteReply(draft, lang);
  // Rooms closed (holiday closure) but desks open that day: offer a hot desk in the quiet zone and carry
  // the date, time and length over, instead of asking for another date (first WhatsApp client, 21 Dec 2026).
  if (draft.kind === 'boardroom' && draft.date && !Live.publicHoliday(draft.date) && B.isClosedDate(draft.date) && !isWeekend(draft.date)
    && Live.deskOpen(draft.date) && !draft.pivoted) {
    const nextRoom = Live.nextOpen(draft.date, Live.roomOpen);
    draft.kind = 'desk';
    draft.room = '';
    draft.pivoted = true;
    draft.meeting_type = '';
    const mins = Number(draft.duration_minutes || 0);
    if (!draft.product && mins) draft.product = mins >= 300 ? 'day' : 'hour';
    if (draft.product === 'day') { draft.start = ''; draft.duration_minutes = ''; }
    draft.pivotNote = Live.whyClosed(draft.date, 'rooms')
      + ' Hot desks are open, with fast fibre Wi-Fi and a quiet zone that suits a call or an online meeting, so I can book you a hot desk instead.'
      + (draft.product === 'hour' && mins ? ' ' + (draft.start ? 'From ' + draft.start + ' for ' : 'For ') + (mins === 60 ? '1 hour' : mins / 60 + ' hours') + ', that is ' + priceLine(draft, 'en') + '.'
        : draft.product === 'day' ? ' A full day is ' + priceLine(draft, 'en') + '.' : '')
      + (nextRoom ? ' If you need a private room, the next day one can be booked is ' + Live.dayTextIn(nextRoom) + '.' : '');
  }
  if (draft.date && ((Live.publicHoliday(draft.date)) || (draft.kind === 'boardroom' && B.isClosedDate(draft.date) && !isWeekend(draft.date)))) {
    return closedReply(draft);
  }
  if (draft.kind === 'boardroom' && draft.date && isWeekend(draft.date) && !Live.publicHoliday(draft.date)) {
    const saved = draft.date;
    draft.date = '';
    draft.dateRefused = true;
    const next = Live.nextOpen(saved, Live.roomOpen);
    return { reply: `${Live.dayTextIn(saved)} is a weekend, and boardrooms are closed on Saturdays and Sundays. Which date should I use instead? The next open day is ${Live.dayTextIn(next)}.`, draft };
  }
  if (draft.kind === 'desk' && draft.date && !Live.deskOpen(draft.date) && !Live.publicHoliday(draft.date)) {
    const saved = draft.date;
    draft.date = '';
    draft.dateRefused = true;
    return { reply: `${Live.dayTextIn(saved)} is not open for desk bookings. Which date should I use instead? The next open day is ${Live.dayTextIn(Live.nextOpenDay(saved))}.`, draft };
  }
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
    if (key === 'meeting') draft.meeting_type = draft.meeting_type || 'other';
    else if (key === 'catering') draft.catering = draft.catering || 'none';
    else {
      draft.pending = key;
      draft.misses = 1;
      return { reply: ask(draft, 'en', true), draft };
    }
    grab(draft, trimmed, now);
    draft.misses = 0;
  }
  if (draft.summaryShown && changed && !key) {
    draft.summaryShown = true;
    draft.confirmed = false;
    draft.pending = '';
    return { reply: lead + summary(draft), draft };
  }
  const next = ask(draft, lang, draft.misses >= 1);
  if (next) {
    draft.pending = missingKey(draft);
    return { reply: lead + next, draft };
  }
  const agreeing = /^i agree|^yes, i agree|ek stem saam/i.test(trimmed);
  if (!draft.summaryShown || agreeing || changed) {
    draft.summaryShown = true;
    draft.confirmed = false;
    draft.pending = '';
    return { reply: lead + summary(draft), draft };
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

function nextAsk(draft) {
  if (!draft) return '';
  return ask({ ...blank(), ...draft }, 'en', false);
}
function resetBookingsForTests() { done.clear(); }

function fillsPending(message, draft) {
  if (!draft || !(draft.kind || draft.pending)) return false;
  const key = draft.pending || missingKey({ ...blank(), ...draft });
  const t = String(message || '').trim();
  if (key === 'catering' && cateringOf(t)) return true;
  if ((key === 'billing' || !draft.billing) && /\b(?:personal|persoonlik|company|maatskappy|myself)\b/i.test(t) && t.split(/\s+/).length <= 4) return true;
  if (key === 'yes' || key === 'terms') return /^(?:yes|ja|ok|i agree)\b/i.test(t);
  return false;
}

module.exports = { bookingTurn, grab, blank, resetBookingsForTests, saidYes, shortRef, holdText, priceLine, nextAsk, fillsPending };
