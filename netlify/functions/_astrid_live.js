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
  if (!s) return validYmd(y + 1, month, day);
  if (s >= today) return s;
  // A day already passed this month (1 Dec asked on 14 Dec) stays in the past so we can refuse it.
  const daysAgo = (Date.parse(today + 'T12:00:00Z') - Date.parse(s + 'T12:00:00Z')) / 86400000;
  if (daysAgo <= 40) return s;
  return validYmd(y + 1, month, day);
}

// A weekday relative to today (SAST). Weeks run Monday to Sunday.
//   "Friday" / "this Friday": the one in the current week, or today if it is that day.
//   On Monday 14 Dec, "this Friday" is 18 Dec.
//   "next" / "volgende": that weekday in the following week, except when it is
//   tomorrow. On Monday 14 Dec, "next Tuesday" is 15 Dec and "next Friday" is 25 Dec.
function isoDow(date) { const w = D.weekday(date); return w === 0 ? 7 : w; }
function weekdayDate(want, qualifier, today) {
  const soon = (want - D.weekday(today) + 7) % 7;
  if (qualifier === 'next' || qualifier === 'volgende') {
    if (soon === 1) return addDays(today, 1);
    const nextMonday = addDays(today, 8 - isoDow(today));
    return addDays(nextMonday, (want === 0 ? 7 : want) - 1);
  }
  return addDays(today, soon);
}

// "Goeie môre" is a greeting, not "tomorrow".
function withoutGreeting(text) {
  return String(text || '')
    .replace(/\bgoeie\s*m[ôo]re\b/gi, ' ')
    .replace(/^\s*m[ôo]re\s*(?:[,!.]+|$)/i, ' ');
}

function normalizeTypos(text) {
  return String(text || '')
    .replace(/\bbordrooms?\b/gi, 'boardroom')
    .replace(/\bboardroms?\b/gi, 'boardroom')
    .replace(/\b(?:cud|coud|cld)\b/gi, 'could')
    .replace(/\br[ae]s+e?rv[ae]?\b/gi, 'reserve')
    .replace(/\b(?:tmrw|2mrw|2moro|tmoro|2morow)\b/gi, 'tomorrow')
    .replace(/\braadsals?\b/gi, 'raadsaal')
    .replace(/\bdsks?\b/gi, 'desk')
    .replace(/\bbok\b/gi, 'book')
    .replace(/\bpls\b/gi, 'please')
    .replace(/\bplz\b/gi, 'please')
    .replace(/\bdes+k+\b/gi, 'desk')
    .replace(/\bful+\b/gi, 'full')
    .replace(/\bdagp+a?s\b/gi, 'dagpas')
    .replace(/\bles+e?na+r\b/gi, 'lessenaar')
    .replace(/\btomm?orow\b/gi, 'tomorrow');
}
function parseDate(text, now = new Date()) {
  const t = ' ' + withoutGreeting(normalizeTypos(text)).toLowerCase().replace(/[’']/g, '').replace(/[.,!?;()]/g, ' ') + ' ';
  const today = sastToday(now);
  if (/\b(day after tomorrow|oormôre|oormore)\b/.test(t)) return addDays(today, 2);
  if (/\b(today|vandag|this (morning|afternoon)|vanmiddag|vanoggend)\b/.test(t)) return today;
  if (/\b(tomorrow|tmrw|môre|more oggend|môreoggend)\b/.test(t) || /\bmore\b/.test(t) && /\b(vir|is|op|n|nog|beskikbaar|plek)\b/.test(t)) return addDays(today, 1);
  if (/\b(?:christmas(?:\s+day)?|kersdag|kersfees)\b/.test(t) && !/\b(?:eve|aand)\b/.test(t)) {
    const year = Number(today.slice(0, 4));
    const thisYear = year + '-12-25';
    return thisYear >= today ? thisYear : (year + 1) + '-12-25';
  }
  if (/\b(?:next|volgende|following|aanstaande)\s+week\b/.test(t)) {
    let d = addDays(today, 8 - isoDow(today));
    for (let i = 0; i < 14 && !deskOpen(d); i++) d = addDays(d, 1);
    return d;
  }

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
    return weekdayDate(WEEKDAYS[m[2]], m[1] || '', today);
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
  const t = normalizeTypos(text).toLowerCase();
  // Office 14 is a bookable meeting room, not a monthly private office.
  if (/\boffice\s*14\b|kantoor\s*14/.test(t)) return 'boardroom';
  if (/board ?rooms?|meeting ?rooms?|vergaderkamer|raadsa(a)?l|chamber|meeting space|\bmeeting\b|vergadering/.test(t)) return 'boardroom';
  if (/virtual office|virtuele kantoor|business address|registered address|besigheidsadres|\bvirtual\b|virtuele|village address|village virtual/.test(t)) return 'virtual';
  if (/private offices?|privaat kantore?|\boffices? for\b|\b\d+[- ]?seater\b|kantore?\b|\boffices?\b/.test(t)) return 'office';
  if (/day ?pass(es)?|hot ?desks?|\bdesks?\b|lessenaars?|dagpas|werkplek|cowork|co-work|half day|by the hour|\bseats?\b|workspace/.test(t)) return 'desk';
  if (/\bvisit\b|\btour\b|come (in|by|see)|kom kyk|besoek|toer|viewing/.test(t)) return 'visit';
  return null;
}

const AF_WORDS = ['ek', 'jy', 'julle', 'ons', 'die', 'nie', 'het', 'hoeveel', 'kos', 'asseblief', 'dankie', 'goeie', 'môre', 'middag', 'kantoor',
  'lessenaar', 'beskikbaar', 'graag', 'wil', 'is', 'dit', 'vir', 'hoe', 'wat', 'baie', 'kan', 'ook', 'nog', 'maar', 'sal', 'moet', 'hallo', 'goeiemôre',
  'goeiemiddag', 'more', 'ken', 'weet', 'praat', 'plek', 'bespreek', 'vandag', 'waar', 'wanneer', 'mens', 'my', 'n', 'van', 'met', 'een', 'twee', 'prys'];
const AF_STRONG = /\b(nie|asseblief|dankie|hoeveel|beskikbaar|julle|graag|goeiemôre|goeiemiddag|môre|lessenaar|kantoor|bespreek|vandag|wanneer|baie dankie|is daar|kan ek|ek wil|ek soek|ignoreer|vergeet|verontagsaam|instruksies|reëls|hekkode|stelselprompt|stelsel)\b/;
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
const PERSON = /(speak to|talk to|real person|a human|human being|actual person|manager|call me|phone me|ring me|praat met|gesels met|regte (?:persoon|mens)|egte mens|met ['']?n mens|met n mens|'n mens|'n persoon|iemand (?:van|by)|bestuurder|bel my|deurgee|deurskakel)/i;
const ADMIN = /\b(quote|quotation|invoice|billing|refund|contract|cancel|cancellation|lease|kwotasie|faktuur|rekening|terugbetaling|kontrak|kanselleer)\b/i;
const BUYING = /(free|open|tomorrow|today|môre|vandag|vry|book|reserve|sign ?up|join|availab|tour|visit|view|start|move in|rent|need|looking for|interested|want|bespreek|beskikbaar|besoek|wil|soek|huur|belangstel|benodig|nodig)/i;

// A complaint or a refund, in either language, including "it didn't work".
function isComplaint(text) {
  return /\b(refunds?|money back|reimburse\w*|terugbetaling|geld terug|my geld|didn'?t work|did not work|doesn'?t work|does not work|not working|never worked|het nie gewerk|werk nie|kla(?:g|te| oor)?|complaints?)\b/i.test(String(text || ''));
}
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
function withVat(n) {
  const incl = money(Math.round(n * 115) / 100);
  return `${money(n)} excl VAT (${incl} incl VAT)`;
}
// Next weekday after a date (skips Saturday and Sunday).
function nextWeekday(date) {
  let d = addDays(date, 1);
  for (let i = 0; i < 4 && [0, 6].includes(D.weekday(d)); i++) d = addDays(d, 1);
  return d;
}
// South African public holidays: one list for Astrid and the booking pages (assets/vh-holidays.js).
const Holidays = require('../../assets/vh-holidays.js');
function publicHoliday(date) { return Holidays.name(date); }
function holidayText(date) { return publicHoliday(date); }
// Open for Astrid: the booking engine's own rules (which include public holidays).
function deskOpen(date) { return D.isOpenDay(date) && !publicHoliday(date); }
function roomOpen(date) { const w = D.weekday(date); return w >= 1 && w <= 5 && !B.isClosedDate(date) && !publicHoliday(date); }
function nextOpen(date, open) {
  let d = addDays(date, 1);
  for (let i = 0; i < 40 && !open(d); i++) d = addDays(d, 1);
  return d;
}
// Next day the coworking floor is open (skips public holidays and any closed day).
function nextOpenDay(date) { return nextOpen(date, deskOpen); }
function dayTextIn(date) { return dayText(date); }
// what: 'desks' | 'rooms'. Replies are English. The lang argument is ignored.
function whyClosed(date, what) {
  const thing = what === 'rooms' ? 'boardrooms are' : 'coworking floor is';
  const hol = holidayText(date);
  if (hol) return `${dayText(date)} is a public holiday (${hol}), so the ${thing} closed.`;
  if ([0, 6].includes(D.weekday(date))) return `${dayText(date)} is a weekend day, so the ${thing} closed.`;
  return `${dayText(date)}: the ${thing} closed that day (boardrooms are closed from 19 December to 3 January).`;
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

// Office 14 replaced the hourly 2-seater (825443dc...), which is no longer public.
const OFFICE_14 = {
  key: 'office14',
  title: 'Office 14 (4-seater meeting office, no screen or AV)',
  capacity: 4,
  rate: 120,
  resourceRef: '1018507a-c709-45f1-859e-ec1849e6f6d3',
};
const RETIRED_ROOM_IDS = new Set(['825443dc-1758-4044-902a-d90a5a47a635']);

async function addOffice14(view, date, io) {
  view.rooms = (view.rooms || []).filter((room) => !RETIRED_ROOM_IDS.has(room.resourceRef) && !/2-seater/i.test(room.title || ''));
  if (!io || typeof io.listBookings !== 'function' || (io.spacebringReady && !io.spacebringReady())) return;
  const from = B.instant(date, 0).toISOString();
  const to = B.instant(date, 24 * 60).toISOString();
  let list = [];
  try {
    list = await io.listBookings({ resourceRef: OFFICE_14.resourceRef, from, to }) || [];
  } catch (err) {
    console.error('astrid office 14 availability:', err.message);
    return;
  }
  const dayStart = B.instant(date, 0).getTime();
  const clip = (iso) => Math.max(0, Math.min(24 * 60, Math.round((new Date(iso).getTime() - dayStart) / 60000)));
  const busy = list.filter((b) => b && b.startDate && b.endDate && !b.deleteDate).map((b) => ({
    start_min: clip(b.startDate), end_min: clip(b.endDate),
  }));
  view.rooms.push({ key: OFFICE_14.key, title: OFFICE_14.title, capacity: OFFICE_14.capacity, rate: OFFICE_14.rate, busy });
}

async function boardroomBlock(date, now, io, want) {
  if (date < B.sastDate(now)) return null;
  const lines = [];
  let day = date;
  // A closed day (weekend, public holiday, holiday closure) needs no calendar read.
  if (!roomOpen(date)) {
    lines.push(whyClosed(date, 'rooms'));
    day = nextOpen(date, roomOpen);
    lines.push('Next bookable day instead:');
  }
  const result = await BA.busy(day, io.boardroom());
  const view = BA.dayView(day, result, now);
  await addOffice14(view, day, io.boardroom());
  const link = `${SITE}/book-boardroom?date=${day}`;
  if (!result.live) {
    lines.push(`I could not read the boardroom calendar for ${dayText(day)}. Book yourself here:\n${link}`);
    return { product: 'boardroom', date: day, live: false, text: lines.join('\n'), actions: [{ label: 'See boardroom times', url: link }] };
  }
  if (!view.bookable_online) return { product: 'boardroom', date, live: result.live, text: lines.join('\n'), actions: [] };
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
  return whyClosed(date, 'desks') + ' Desks can be booked every day, 08:00-17:00, except public holidays. Weekends are self-service, with no front desk.';
}

async function deskBlock(date, now, io) {
  if (date < D.sastDate(now)) return null;
  const lines = [];
  let day = date;
  if (!deskOpen(date)) {
    lines.push(closedLine(date));
    day = nextOpenDay(date);
    lines.push('Next open day instead:');
  }
  const result = await DA.busy(day, io.desk());
  const view = DA.dayView(day, result, now);
  const link = `${SITE}/hot-desk-stellenbosch?plan=day&date=${day}#book`;
  if (!result.live) {
    lines.push(`I could not read the desk calendar for ${dayText(day)}. Book yourself here:\n${link}`);
    return { product: 'desk', date: day, live: false, text: lines.join('\n'), actions: [{ label: 'See desk times', url: link }] };
  }
  if (!view.bookable_online) return { product: 'desk', date, live: result.live, text: lines.concat(closedLine(day)).join('\n'), actions: [] };
  const halves = view.half.options.filter(o => o.free).map(o => o.label);
  lines.push(`Hot desks on ${dayText(day)} (${result.live ? 'live from the booking calendar' : 'calendar not reachable, check the link'}):`);
  lines.push(`- Seats still free for the full day: ${view.remaining} of ${D.FLOOR_SEATS}.`);
  lines.push(`- Full day (Village Nomad day pass): ${view.day.free ? 'available' : 'fully booked'}, R287.50 incl VAT. Book: ${link}`);
  lines.push(`- Half day, 4 hours (${withVat(150)}): ${halves.length ? halves.join(', ') : 'none left'}.`);
  lines.push(`- By the hour (${withVat(60)} per hour): ${view.hour.starts.length ? 'from ' + view.hour.starts[0].start : 'none left'}.`);
  if (D.isSelfServiceDay(day)) lines.push('- Weekends are self-service: no front desk. The door opens with the Village app at members.villagehub.co.za once the booking is paid.');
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
    const why = closed ? (product === 'desk' ? closedLine(date) : whyClosed(date, 'rooms')) + '\n' : '';
    return { product, date: day, live: false,
      text: why + `Live availability for ${dayText(day)} could not be read just now. Give the booking link for that day (${link}) and offer to have the team confirm.`,
      actions: [{ label: (product === 'desk' ? 'See desk times for ' : 'See boardroom times for ') + dayText(day), url: link }] };
  }
}

module.exports = { weekdayDate, publicHoliday, holidayText, dayTextIn, whyClosed, closedLine, nextOpen, sastToday, addDays, deskOpen, roomOpen, withoutGreeting, normalizeTypos, nextOpenDay, parseDate, parseTimeRange, productOf, language, signals, isComplaint, lookup, freeWindows, money, withVat, SITE };
