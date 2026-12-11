// Astrid's live answers and reading of a message.
//
//   parseDate      "tomorrow", "Friday", "15 Dec", "môre", "2026-12-15" -> YYYY-MM-DD (SAST)
//   parseTimeRange "10-12", "09:00 till 13:00", "2pm to 4pm" -> { start_min, end_min }
//   productOf      boardroom / desk / office / virtual / visit, from the words used
//   language       en or af, from the words used
//   signals        frustration, price negotiation, asks for a person, buying interest
//   lookup         real availability for a boardroom or a hot desk on one day, read from
//                  Spacebring through the same engines the booking pages use, plus a
//                  direct booking link for that exact day
//
// Only times, counts and public prices leave this module. Never who booked.

const B = require('./_boardroom');
const BA = require('./_boardroom_availability');
const D = require('./_deskday');
const DA = require('./_deskday_availability');

const SITE = 'https://www.villagehub.co.za';
const LOOKUP_TIMEOUT_MS = 2500;
// The desk calendar reads seven desk resources, two member lists and our own bookings: give it longer.
const DESK_TIMEOUT_MS = 5000;

const WEEKDAYS = {
  sunday: 0, sun: 0, sondag: 0,
  monday: 1, mon: 1, maandag: 1,
  tuesday: 2, tue: 2, tues: 2, dinsdag: 2,
  wednesday: 3, wed: 3, woensdag: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4, donderdag: 4,
  friday: 5, fri: 5, vrydag: 5,
  saturday: 6, sat: 6, saterdag: 6,
};
const MONTHS = {
  jan: 1, january: 1, januarie: 1, feb: 2, february: 2, februarie: 2, mar: 3, march: 3, maart: 3,
  apr: 4, april: 4, may: 5, mei: 5, jun: 6, june: 6, junie: 6, jul: 7, july: 7, julie: 7,
  aug: 8, august: 8, augustus: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, okt: 10, oktober: 10,
  nov: 11, november: 11, dec: 12, december: 12, des: 12, desember: 12,
};

function sastToday(now) { return D.sastDate(now); }
function addDays(date, n) {
  const t = Date.parse(date + 'T12:00:00Z') + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}
function pad(n) { return String(n).padStart(2, '0'); }
function validYmd(y, m, d) {
  const s = `${y}-${pad(m)}-${pad(d)}`;
  const t = new Date(s + 'T12:00:00Z');
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null;
}
// A day and month with no year means the next time that date comes round.
function nextOf(month, day, today) {
  const y = Number(today.slice(0, 4));
  const s = validYmd(y, month, day);
  if (s && s >= today) return s;
  return validYmd(y + 1, month, day);
}

// "Goeie môre" is a greeting, not "tomorrow".
function withoutGreeting(text) {
  return String(text || '')
    .replace(/\bgoeie\s*m[ôo]re\b/gi, ' ')
    .replace(/^\s*m[ôo]re\s*(?:[,!.]+|$)/i, ' ');
}

function parseDate(text, now = new Date()) {
  const t = ' ' + withoutGreeting(text).toLowerCase().replace(/[’']/g, '').replace(/[.,!?;()]/g, ' ') + ' ';
  const today = sastToday(now);
  if (/\b(day after tomorrow|oormôre|oormore)\b/.test(t)) return addDays(today, 2);
  if (/\b(today|vandag|this (morning|afternoon)|vanmiddag|vanoggend)\b/.test(t)) return today;
  if (/\b(tomorrow|tmrw|môre|more oggend|môreoggend)\b/.test(t) || /\bmore\b/.test(t) && /\b(vir|is|op|n|nog|beskikbaar|plek)\b/.test(t)) return addDays(today, 1);

  let m = t.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}|\d{2}))?\b/);
  if (m) {
    const day = +m[1], month = +m[2];
    if (m[3]) return validYmd(m[3].length === 2 ? 2000 + +m[3] : +m[3], month, day);
    return nextOf(month, day, today);
  }
  const monthWords = Object.keys(MONTHS).join('|');
  m = t.match(new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th|ste|de)?\\s+(?:of\\s+|van\\s+)?(' + monthWords + ')\\b(?:\\s+(20\\d{2}))?'));
  if (m) return m[3] ? validYmd(+m[3], MONTHS[m[2]], +m[1]) : nextOf(MONTHS[m[2]], +m[1], today);
  m = t.match(new RegExp('\\b(' + monthWords + ')\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:\\s+(20\\d{2}))?'));
  if (m) return m[3] ? validYmd(+m[3], MONTHS[m[1]], +m[2]) : nextOf(MONTHS[m[1]], +m[2], today);

  m = t.match(/\b(next|this|coming|volgende|hierdie|aanstaande)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sondag|maandag|dinsdag|woensdag|donderdag|vrydag|saterdag|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b/);
  if (m) {
    const want = WEEKDAYS[m[2]];
    const cur = D.weekday(today);
    let diff = (want - cur + 7) % 7;
    if (m[1] === 'next' || m[1] === 'volgende') diff = diff === 0 ? 7 : diff;
    return addDays(today, diff);
  }
  return null;
}

// A time window in a message: "10-12", "10:00-12:00", "from 09:00 till 13:00", "2pm to 4pm", "9 tot 1".
// Hours without am/pm before 07:00 are read as afternoon (meetings run 07:00-20:00).
function parseTimeRange(text) {
  const t = String(text || '').toLowerCase().replace(/[–—]/g, '-').replace(/\b(?:between|tussen)\s+(\S+)\s+(?:and|en)\s+(\S+)/g, '$1-$2');
  const re = /(?:^|[^\d\-\/:])(\d{1,2})(?:[:h.](\d{2}))?\s*(am|pm)?\s*(?:-|to|till|until|til|tot)\s*(\d{1,2})(?:[:h.](\d{2}))?\s*(am|pm)?(?![\d\-\/])(?!\s*(?:people|pax|persons|guests|mense|gaste|seats|plekke|hours|ure|days|dae))/;
  const m = t.match(re);
  if (!m) return null;
  const toMin = (h, mm, ap, other) => {
    let hour = +h;
    if (ap === 'pm' && hour < 12) hour += 12;
    if (ap === 'am' && hour === 12) hour = 0;
    if (!ap && !other && hour < 7) hour += 12;
    return hour * 60 + (mm ? +mm : 0);
  };
  const start = toMin(m[1], m[2], m[3], null);
  let end = toMin(m[4], m[5], m[6] || (m[3] === 'pm' && +m[4] < 12 ? 'pm' : null), null);
  if (end <= start && end < 12 * 60) end += 12 * 60;
  if (start < 0 || end > 24 * 60 || end <= start || end - start > 14 * 60) return null;
  return { start_min: start, end_min: end };
}

function productOf(text) {
  const t = String(text || '').toLowerCase();
  if (/board ?rooms?|meeting ?rooms?|vergaderkamer|raadsa(a)?l|chamber|meeting space|\bmeeting\b|vergadering/.test(t)) return 'boardroom';
  if (/virtual office|virtuele kantoor|business address|registered address|besigheidsadres|\bvirtual\b|virtuele/.test(t)) return 'virtual';
  if (/private offices?|privaat kantore?|\boffices? for\b|\b\d+[- ]?seater\b|kantore?\b|\boffices?\b/.test(t)) return 'office';
  if (/day ?pass(es)?|hot ?desks?|\bdesks?\b|lessenaars?|dagpas|werkplek|cowork|co-work|half day|by the hour|\bseats?\b|workspace/.test(t)) return 'desk';
  if (/\bvisit\b|\btour\b|come (in|by|see)|kom kyk|besoek|toer|viewing/.test(t)) return 'visit';
  return null;
}

const AF_WORDS = ['ek', 'jy', 'julle', 'ons', 'die', 'nie', 'het', 'hoeveel', 'kos', 'asseblief', 'dankie', 'goeie', 'môre', 'middag', 'kantoor',
  'lessenaar', 'beskikbaar', 'graag', 'wil', 'is', 'dit', 'vir', 'hoe', 'wat', 'baie', 'kan', 'ook', 'nog', 'maar', 'sal', 'moet', 'hallo', 'goeiemôre',
  'goeiemiddag', 'more', 'ken', 'weet', 'praat', 'plek', 'bespreek', 'vandag', 'waar', 'wanneer', 'mens', 'my', 'n', 'van', 'met', 'een', 'twee', 'prys'];
const AF_STRONG = /\b(nie|asseblief|dankie|hoeveel|beskikbaar|julle|graag|goeiemôre|goeiemiddag|môre|lessenaar|kantoor|bespreek|vandag|wanneer|baie dankie|is daar|kan ek|ek wil|ek soek)\b/;
const EN_STRONG = /\b(the|please|thanks|thank you|how much|available|would|could|you|what|when|where|price|book|desk|office)\b/g;

function language(text) {
  const words = String(text || '').toLowerCase().replace(/[^a-zà-ÿ' ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return 'en';
  const af = words.filter(w => AF_WORDS.includes(w)).length;
  const en = (String(text || '').toLowerCase().match(EN_STRONG) || []).length;
  if (AF_STRONG.test(String(text || '').toLowerCase()) && af >= en) return 'af';
  return af >= 2 && af > en ? 'af' : 'en';
}

const FRUSTRATED = /(frustrat|annoy|ridiculous|unacceptable|terrible|awful|worst|useless|still (no|waiting|haven)|nobody (has )?(replied|answered|called)|not happy|unhappy|disappointed|complain|fed up|rude|angry|bad service|klag|kla oor|kwaad|teleurgestel|swak diens|onaanvaarbaar|belaglik|gatvol|nie gelukkig|niemand.*(antwoord|terug))/i;
const NEGOTIATE = /(discount|cheaper|better (price|rate|deal)|negotiat|too expensive|expensive|price match|match (the|a|their) price|special (rate|price|deal)|lower (the )?price|can you do|best price|korting|goedkoper|te duur|duur|beter prys|spesiale prys)/i;
const PERSON = /(speak to|talk to|real person|a human|manager|call me|phone me|ring me|praat met|regte persoon|met n mens|bestuurder|bel my)/i;
const ADMIN = /\b(quote|quotation|invoice|billing|refund|contract|cancel|cancellation|lease|kwotasie|faktuur|rekening|terugbetaling|kontrak|kanselleer)\b/i;
const BUYING = /(free|open|tomorrow|today|môre|vandag|vry|book|reserve|sign ?up|join|availab|tour|visit|view|start|move in|rent|need|looking for|interested|want|bespreek|beskikbaar|besoek|wil|soek|huur|belangstel|benodig|nodig)/i;

function signals(text) {
  const t = String(text || '');
  return {
    frustrated: FRUSTRATED.test(t),
    negotiating: NEGOTIATE.test(t),
    wants_person: PERSON.test(t),
    admin: ADMIN.test(t),
    buying: BUYING.test(t) && Boolean(productOf(t) || /desk|office|room|space|plek|kantoor/i.test(t)),
  };
}

function money(n) {
  const fixed = Number(n).toFixed(2).replace(/\.00$/, '');
  const [whole, cents] = fixed.split('.');
  return 'R' + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (cents ? '.' + cents : '');
}
// "R390 per hour excl VAT (R448.50 incl VAT)": the site's price plus what the client actually pays.
function withVat(n) { return `${money(n)} excl VAT (${money(Math.round(n * 115) / 100)} incl VAT)`; }
// Next weekday after a date (skips Saturday and Sunday).
function nextWeekday(date) {
  let d = addDays(date, 1);
  for (let i = 0; i < 4 && [0, 6].includes(D.weekday(d)); i++) d = addDays(d, 1);
  return d;
}
// South African public holidays (Public Holidays Act): fixed dates, Good Friday and Family Day
// from Easter, and a holiday on a Sunday moves to the Monday. Astrid treats these like weekends.
const FIXED_HOLIDAYS = {
  '01-01': "New Year's Day", '03-21': 'Human Rights Day', '04-27': 'Freedom Day', '05-01': "Workers' Day",
  '06-16': 'Youth Day', '08-09': "National Women's Day", '09-24': 'Heritage Day', '12-16': 'Day of Reconciliation',
  '12-25': 'Christmas Day', '12-26': 'Day of Goodwill',
};
function easterSunday(y) { // anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${pad(month)}-${pad(day)}`;
}
function publicHoliday(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const y = Number(date.slice(0, 4));
  const easter = easterSunday(y);
  if (date === addDays(easter, -2)) return 'Good Friday';
  if (date === addDays(easter, 1)) return 'Family Day';
  const fixed = FIXED_HOLIDAYS[date.slice(5)];
  if (fixed) return fixed;
  // Sunday holiday -> the Monday is off too.
  const yesterday = addDays(date, -1);
  if (D.weekday(date) === 1 && FIXED_HOLIDAYS[yesterday.slice(5)]) return FIXED_HOLIDAYS[yesterday.slice(5)] + ' (observed)';
  return null;
}
// Open for Astrid: the booking engine's own rules, plus public holidays.
function deskOpen(date) { return D.isOpenDay(date) && !publicHoliday(date); }
function roomOpen(date) { const w = D.weekday(date); return w >= 1 && w <= 5 && !B.isClosedDate(date) && !publicHoliday(date); }
function nextOpen(date, open) {
  let d = addDays(date, 1);
  for (let i = 0; i < 40 && !open(d); i++) d = addDays(d, 1);
  return d;
}
// Next day the coworking floor is open (skips weekends and public holidays).
function nextOpenDay(date) { return nextOpen(date, deskOpen); }
function whyClosed(date, what) {
  const hol = publicHoliday(date);
  if (hol) return `${dayText(date)} is a public holiday (${hol}), so the ${what} closed.`;
  if ([0, 6].includes(D.weekday(date))) return `${dayText(date)} is a weekend day, so the ${what} closed.`;
  return `${dayText(date)}: the ${what} closed that day.`;
}

// Free windows between open and close, after removing busy intervals.
function freeWindows(busy, fromMin, toMin) {
  const out = [];
  let at = fromMin;
  for (const b of busy.slice().sort((x, y) => x.start_min - y.start_min)) {
    if (b.end_min <= at) continue;
    if (b.start_min > at) out.push([at, Math.min(b.start_min, toMin)]);
    at = Math.max(at, b.end_min);
    if (at >= toMin) break;
  }
  if (at < toMin) out.push([at, toMin]);
  return out.filter(([s, e]) => e - s >= 60);
}

function dayText(date) {
  try { return D.dayText(date); } catch { return date; }
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); })])
    .finally(() => clearTimeout(timer));
}

async function boardroomBlock(date, now, io, want) {
  if (date < B.sastDate(now)) return null;
  const lines = [];
  let day = date;
  // A closed day (weekend, public holiday, holiday closure) needs no calendar read.
  if (!roomOpen(date)) {
    lines.push(whyClosed(date, 'boardrooms are') + (B.isClosedDate(date) && !publicHoliday(date) && ![0, 6].includes(D.weekday(date)) ? ' (' + B.closedMessage().split('.')[0] + ').' : ''));
    day = nextOpen(date, roomOpen);
    lines.push('Next bookable day instead:');
  }
  const result = await BA.busy(day, io.boardroom());
  const view = BA.dayView(day, result, now);
  if (!view.bookable_online) return { product: 'boardroom', date, live: result.live, text: lines.join('\n'), actions: [] };
  const link = `${SITE}/book-boardroom?date=${day}`;
  lines.push(`Boardrooms on ${dayText(day)} (${result.live ? 'live from the booking calendar' : 'calendar not reachable, check the link'}):`);
  const from = Math.max(B.OPEN_MIN, view.earliest_minutes || 0);
  const ask = want && day === date ? want : null;
  for (const room of view.rooms) {
    const free = freeWindows(room.busy, from, B.CLOSE_MIN);
    const text = free.length ? free.map(([s, e]) => `${B.hhmm(s)}-${B.hhmm(e)}`).join(', ') : 'fully booked';
    let asked = '';
    if (ask) {
      const inHours = ask.start_min >= from && ask.end_min <= B.CLOSE_MIN;
      const clash = room.busy.some((b) => b.start_min < ask.end_min && b.end_min > ask.start_min);
      asked = ` Requested ${B.hhmm(ask.start_min)}-${B.hhmm(ask.end_min)}: ${!inHours ? 'outside bookable hours (07:00-20:00)' : clash ? 'TAKEN' : 'FREE'}.`;
    }
    lines.push(`- ${room.title} (up to ${room.capacity} people, ${withVat(room.rate)} per hour, 1-hour minimum): free ${text}.${asked} Book: ${link}&room=${room.key}`);
  }
  return {
    product: 'boardroom', date: day, live: result.live, text: lines.join('\n'),
    actions: [{ label: 'Book a boardroom for ' + dayText(day), url: link }],
  };
}

function closedLine(date) {
  return whyClosed(date, 'coworking floor is') + ' Desks are open Monday to Friday, 08:00-17:00, except public holidays.';
}

async function deskBlock(date, now, io) {
  if (date < D.sastDate(now)) return null;
  const lines = [];
  let day = date;
  // A closed day needs no calendar read: go straight to the next open day.
  if (!deskOpen(date)) {
    lines.push(closedLine(date));
    day = nextOpenDay(date);
    lines.push('Next open day instead:');
  }
  const result = await DA.busy(day, io.desk());
  const view = DA.dayView(day, result, now);
  if (!view.bookable_online) return { product: 'desk', date, live: result.live, text: lines.concat(closedLine(day)).join('\n'), actions: [] };
  const link = `${SITE}/hot-desk-stellenbosch?plan=day&date=${day}#book`;
  lines.push(`Hot desks on ${dayText(day)} (${result.live ? 'live from the booking calendar' : 'calendar not reachable, check the link'}):`);
  lines.push(`- Seats still free for the full day: ${view.remaining} of ${D.FLOOR_SEATS}.`);
  lines.push(`- Full day (Village Nomad day pass): ${view.day.free ? 'available' : 'fully booked'}, R287.50 incl VAT. Book: ${link}`);
  const halves = view.half.options.filter(o => o.free).map(o => o.label);
  lines.push(`- Half day, 4 hours (${withVat(150)}): ${halves.length ? halves.join(', ') : 'none left'}.`);
  lines.push(`- By the hour (${withVat(60)} per hour): ${view.hour.starts.length ? 'from ' + view.hour.starts[0].start : 'none left'}.`);
  return {
    product: 'desk', date: day, live: result.live, text: lines.join('\n'),
    actions: view.day.free ? [{ label: 'Book a day pass for ' + dayText(day), url: link }] : [{ label: 'See desk times', url: link }],
  };
}

// io: { boardroom(): availability io, desk(): availability io }
async function lookup(text, now = new Date(), io, opts = {}) {
  const product = opts.product || productOf(text);
  if (product !== 'boardroom' && product !== 'desk') return null;
  const date = opts.date || parseDate(text, now);
  if (!date || !io) return null;
  try {
    const run = product === 'boardroom' ? boardroomBlock(date, now, io, opts.time || parseTimeRange(text)) : deskBlock(date, now, io);
    return await withTimeout(run, opts.timeoutMs || (product === 'desk' ? DESK_TIMEOUT_MS : LOOKUP_TIMEOUT_MS));
  } catch (err) {
    console.error('astrid live lookup failed:', String(err && err.message || err).slice(0, 160));
    const closed = product === 'desk' ? !deskOpen(date) : !roomOpen(date);
    const day = closed ? (product === 'desk' ? nextOpenDay(date) : nextOpen(date, roomOpen)) : date;
    const link = product === 'desk' ? `${SITE}/hot-desk-stellenbosch?plan=day&date=${day}#book` : `${SITE}/book-boardroom?date=${day}`;
    return { product, date: day, live: false,
      text: (closed ? (product === 'desk' ? closedLine(date) : whyClosed(date, 'boardrooms are')) + '\n' : '') + `Live availability for ${dayText(day)} could not be read just now. Give the booking link for that day (${link}) and offer to have the team confirm.`,
      actions: [{ label: (product === 'desk' ? 'See desk times for ' : 'See boardroom times for ') + dayText(day), url: link }] };
  }
}

module.exports = { publicHoliday, deskOpen, roomOpen, withoutGreeting, nextOpenDay, parseDate, parseTimeRange, productOf, language, signals, lookup, freeWindows, money, withVat, SITE };
