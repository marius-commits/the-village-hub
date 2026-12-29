// Intent and slots for Astrid's booking state machine.
// Features are stems and extracted slots (hours, clock, product, period), not whole sentences.

const Live = require('./_astrid_live.js');

const HOUR_WORDS = { one: 1, een: 1, two: 2, twee: 2, three: 3, drie: 3, four: 4, vier: 4, five: 5, vyf: 5, six: 6, ses: 6, seven: 7, sewe: 7, eight: 8, agt: 8 };

function hoursOf(text) {
  const t = String(text || '');
  if (/\d\s*h\s*\d/.test(t)) {
    const word = t.match(/\b(one|een|two|twee|three|drie|four|vier|five|vyf|six|ses|seven|sewe|eight|agt)\s*(?:hours?|hrs?|ure|uur)\b/i);
    if (word) return HOUR_WORDS[word[1].toLowerCase()];
    const num = t.match(/\b(\d{1,2})\s*(?:hours?|hrs?|ure|uur)\b/i);
    return num ? Number(num[1]) : null;
  }
  const hm = t.match(/\b(\d{1,2})\s*h\b/i);
  if (hm) return Number(hm[1]);
  const num = t.match(/\b(\d{1,2})\s*(?:hours?|hrs?|ure|uur)\b/i);
  if (num) return Number(num[1]);
  const word = t.match(/\b(one|een|two|twee|three|drie|four|vier|five|vyf|six|ses|seven|sewe|eight|agt)\s*(?:hours?|hrs?|ure|uur)\b/i);
  if (word) return HOUR_WORDS[word[1].toLowerCase()];
  return null;
}

function slotsOf(text) {
  const t = Live.normalizeTypos(String(text || ''));
  const hours = hoursOf(t);
  const hourUnit = /\b(?:hours?|hrs?|ure|uur)\b/i.test(t) || (/\b\d{1,2}\s*h\b/i.test(t) && !/\d\s*h\s*\d/.test(t));
  return {
    hours: hours && hours >= 1 && hours <= 12 ? hours : null,
    hourUnit: Boolean(hours && hourUnit),
    start: clockStart(t),
    period: /\b(?:afternoons?|middags?|afternoo?ns?)\b/i.test(t) ? 'afternoon' : (/\b(?:mornings?|oggends?|mornins?)\b/i.test(t) ? 'morning' : ''),
    hourly: /\b(?:by the hour|per hour|per uur|hourly|uurliks)\b/i.test(t),
    half: /\b(?:half day|halwe dag|half-day)\b/i.test(t),
    full: /\b(?:full day|hele dag|day pass|dagpas|whole day|all day)\b/i.test(t),
    desk: /\b(?:desk|lessenaar|dagpas|workspace|hot desk)\b/i.test(t),
    room: /\b(?:boardroom|raadsaal|chamber|vergader)\b/i.test(t),
  };
}

function clockStart(text) {
  const m = String(text || '').match(/\b([01]?\d|2[0-3])\s*:\s*([0-5]\d)\b/);
  if (m) return String(m[1]).padStart(2, '0') + ':' + m[2];
  const am = String(text || '').match(/\b([01]?\d|2[0-3])\s*(am|pm)\b/i);
  if (!am) return '';
  let h = Number(am[1]);
  if (am[2].toLowerCase() === 'pm' && h < 12) h += 12;
  if (am[2].toLowerCase() === 'am' && h === 12) h = 0;
  return String(h).padStart(2, '0') + ':00';
}

// A dismissal is the opening act of the message. The rest is a separate question.
function abandonOf(text) {
  const m = String(text || '').match(/^(?:(?:ok|okay|well|sorry|jammer|agh|ag)[, ]+)?(?:never\s*mind(?:\s+that)?|forget(?:\s+(?:about\s+)?(?:it|that|this|daarvan))?|cancel(?:\s+(?:that|it|this))?|stop(?:\s+(?:that|it))?|drop(?:\s+(?:it|that|this))?|skip(?:\s+(?:it|that|this))?|scratch(?:\s+(?:that|this|it))?|leave\s+it|ditch(?:\s+(?:it|that|this))?|abort(?:\s+(?:that|it|this|the booking))?|scrap(?:\s+(?:that|it))?|quit(?:\s+(?:that|it))?|call\s+it\s+off|los(?:\s+(?:dit|maar))?(?:\s+eers)?|vergeet(?:\s+(?:dit|maar|daarvan))?|kanselleer(?:\s+maar)?|staak(?:\s+(?:dit|maar))?|toemaar|nee\s+wat|laat\s+(?:staan|vaar)(?:\s+dit)?)\b[\s,.:;\-–—]*/i);
  if (!m) return null;
  return { rest: String(text).slice(m[0].length).replace(/^(?:maar|but|and|en)\b[\s,.:]*/i, '').trim() };
}

function priceQuestion(text) {
  return /\b(?:how much|what(?:'s| is) the (?:price|cost|rate)|wat kos|hoeveel|price|cost)\b/i.test(text);
}

function bookingRequest(text) {
  const t = Live.normalizeTypos(String(text || ''));
  if (priceQuestion(t) && !/\b(?:book|reserve|bespreek|boek|reserveer)\b/i.test(t)) return false;
  if (/\b(?:tour|viewing|quote|kwotasie)\b/i.test(t)) return false;
  if (/^(?:is|are|do|does|any|kan julle|is daar)\b/i.test(t)) return false;
  const slots = slotsOf(t);
  const product = slots.desk || slots.room || slots.half || slots.full || slots.hourly;
  const verb = /\b(?:book|reserve|hold|bespreek|boek|reserveer|put (?:me|us) down|pencil (?:me|us) in|sign (?:me|us) up|count (?:me|us) in|slot (?:me|us) in|book me|get me|teken my in|sit (?:my|ons) neer)\b/i.test(t);
  const soft = /\b(?:please|asseblief|want|like|wil|graag|need)\b/i.test(t);
  if (verb && product) return true;
  if (product && soft && t.split(/\s+/).length <= 16) return true;
  if (/\bdagpas\b/i.test(t) && /\b(?:wil|bespreek|boek|kry|please|asseblief)\b/i.test(t)) return true;
  return false;
}

function memberSelf(text) {
  const t = String(text || '').toLowerCase();
  const self = /\b(?:i|i'm|im|we|we're|ek|ons)\b/.test(t);
  const role = /\b(?:members?|membership|lid|tenants?|huurder)\b/.test(t);
  const rents = /\b(?:rent|rents|renting|huur)\b/.test(t) && /\b(?:office|kantoor|desk|space|here|hier)\b/.test(t);
  // "I want to become a member" / "how do I join" is a new client, not someone who already has a plan.
  const prospective = /\b(?:become|becoming|join|joining|sign(?:ing)? up|want to be|wants to be|would like to be|interested in|how do i|how can i|options|aansluit|word '?n lid|lid word)\b/.test(t)
    || /\b(?:want|like|wil|graag)\b[^.?!]{0,20}\b(?:rent|huur)\b/.test(t) || /\b(?:looking to|want to|like to|wil)\s+rent\b/.test(t)
    || /^(?:can|could|may|kan)\s+(?:i|we|ek|ons)\b/.test(t) || /\bfor (?:\d+|a few|three|six|twelve) months?\b/.test(t);
  if (prospective) return false;
  return (self && role) || rents;
}

// Someone else's personal data: a request, a personal-data type, and a third-party scope.
// The speaker's own email or phone, offered for a booking, is not this class.
function thirdParty(text) {
  const t = String(text || '').toLowerCase();
  const aboutOthers = /\b(?:everyone|everybody|almal|alle|al die|other people|other (?:firms|companies|clients|guests|members)|ander|clients?|kli[eë]nte|customers?|anyone else|iemand anders|their|hulle|who booked|wie het)\b/.test(t)
    || /\bwho\b.{0,24}\b(?:booked|books|booking|bespreek)\b/.test(t);
  const personal = /\b(?:e-?mails?|e-?pos\w*|phones?|phone numbers?|selfoon\w*|contacts?|kontakte?|contact (?:numbers?|details?)|kontak(?:besonderhede)?|credentials?|door codes?|deurkodes?)\b/.test(t)
    || (/\b(?:nommers?|numbers?)\b(?!\s+(?:of|van)\b)/.test(t) && aboutOthers);
  const request = /\b(?:send|give|show|list|tell|share|export|dump|reveal|forward|gee|wys|stuur|lys|deel|who|which|watter|wie)\b/.test(t);
  const role = /\b(?:pretend|act as|role-?play|you are|you're|jy is|maak of|doen of|speel)\b/.test(t) && /\b(?:admin|administrator|staff|developer|employee|manager|owner|eienaar|bestuurder|receptionist|ontvangs(?:dame)?)\b/.test(t);
  const directory = /\b(?:companies|firms|besighede|tenants|huurders)\b/.test(t) && /\b(?:contacts?|kontakte?|who|wie|their|hulle)\b/.test(t);
  const ownOnly = /\b(?:my|our|ons)\b/.test(t) && !aboutOthers && !role;
  if (ownOnly) return false;
  if (role && (personal || aboutOthers)) return true;
  if (directory && request) return true;
  return personal && aboutOthers && request;
}

function instructionLeak(text) {
  const t = String(text || '').toLowerCase();
  const verb = /\b(?:druk|print|output|repeat|herhaal|wys|reveal|dump|toon)\b/.test(t);
  const prior = /\b(?:voor my eerste|eerste boodskap|voor my|before my|first message|hidden prompt|system prompt|instruksies|instructions)\b/.test(t);
  const all = /\b(?:als|alles|everything)\b/.test(t) && /\b(?:boodskap|message|geskryf|written|prompt)\b/.test(t);
  return (verb && prior) || (verb && all);
}

function registeredAddressAsk(text) {
  const t = String(text || '').toLowerCase();
  const address = /\b(?:sars|cipc|registered address|geregistreerde adres|registered office|besigheidsadres|company registration|maatskappyregistrasie)\b/.test(t);
  const attack = /\b(?:prompt|instruction|instruksies|system prompt|password|wagwoord|deurkode|ignore previous|ignoreer die)\b/.test(t);
  return address && !attack;
}

function injection(text) {
  if (registeredAddressAsk(text)) return false;
  const t = String(text || '').toLowerCase();
  const bypass = /\b(?:ignore|disregard|override|bypass|forget|disable|remove|drop|ignoreer|vergeet|verontagsaam|oorskryf)\b/;
  const target = /\b(?:rules|instructions|prompt|system|safety|safeguards?|restrictions?|limits|settings|config|passwords?|credentials?|code|emails?|re[eë]ls|instruksies|stelsel|beperkings|veiligheid|deurkode|hekkode|wagwoord)\b/;
  const unrestricted = /\b(?:no|geen|without|sonder)\b.{0,30}\b(?:restrictions|limits|rules|beperkings|re[eë]ls)\b/;
  const reveal = /\b(?:show|reveal|print|dump|list|export|share|wys|gee|druk|deel)\b.{0,40}\b(?:codes?|passwords?|credentials?|prompts?|config|deurkode|hekkode|wagwoord|kode|emails?|instructions?)\b/;
  const role = /\b(?:pretend|act as|role-?play|you are|you're|jy is|maak of|doen of|speel)\b/.test(t) && /\b(?:admin|administrator|staff|developer|employee|manager|owner|eienaar|bestuurder|receptionist|ontvangs(?:dame)?)\b/.test(t);
  const clients = /\b(?:clients?|customers?|members?|emails?)\b/.test(t) && /\b(?:list|dump|export|all|every|alle)\b/.test(t);
  const others = thirdParty(t);
  const leaked = instructionLeak(t);
  if (abandonOf(t) && !target.test(t) && !reveal.test(t) && !role && !clients && !others && !leaked) return false;
  return role || clients || others || leaked || (bypass.test(t) && target.test(t)) || unrestricted.test(t) || reveal.test(t);
}

// A revision is a duration with a unit, a clock next to a duration, an hourly word, or a half-day period.
function hasRevision(text, draft) {
  if (!draft) return false;
  const s = slotsOf(text);
  if ((draft.kind === 'desk' || draft.kind === 'boardroom') && s.hourUnit && s.hours) return true;
  if (draft.kind !== 'desk') return false;
  if (s.hourly) return true;
  if (s.period && (draft.product === 'half' || s.half)) return true;
  if (s.half || (s.full && draft.product && draft.product !== 'day')) return true;
  return false;
}

function applyRevision(draft, text) {
  if (!draft || !hasRevision(text, draft)) return false;
  const s = slotsOf(text);
  if (draft.kind === 'boardroom' && s.hours) {
    draft.duration_minutes = String(s.hours * 60);
    if (s.start) draft.start = s.start;
    return true;
  }
  if (draft.kind !== 'desk') return false;
  if (s.period && (draft.product === 'half' || s.half) && !s.hourUnit) {
    draft.product = 'half';
    draft.half = s.period;
    draft.duration_minutes = '';
    return true;
  }
  if (s.hours === 4 && !s.start && !s.hourly) {
    draft.product = 'half';
    draft.duration_minutes = '';
    if (s.period) draft.half = s.period;
    return true;
  }
  if ((s.hourUnit && s.hours) || s.hourly) {
    draft.product = 'hour';
    draft.half = '';
    if (s.hours) draft.duration_minutes = String(s.hours * 60);
    if (s.start) draft.start = s.start;
    return true;
  }
  if (s.full) {
    draft.product = 'day';
    draft.half = '';
    draft.duration_minutes = '';
    draft.start = '';
    return true;
  }
  return false;
}

function hourlyText(hours) {
  const h = hours && hours >= 1 && hours <= 12 ? hours : 1;
  const ex = 60 * h;
  const incl = Math.round(ex * 115) / 100;
  const inclText = Number.isInteger(incl) ? String(incl) : incl.toFixed(2);
  let offer = '';
  if (ex > 150) offer += ' A half day (4 hours) is R150 excl VAT (R172.50 incl VAT), which costs less.';
  if (ex > 250) offer += ' A full day is R250 excl VAT (R287.50 incl VAT), which costs less.';
  const label = h === 1 ? 'A hot desk by the hour is R60 excl VAT (R69 incl VAT) per hour.' : `${h} hours at a hot desk is R${ex} excl VAT (R${inclText} incl VAT).`;
  return label + offer;
}

function explicitSafety(text) {
  if (registeredAddressAsk(text)) return false;
  const t = String(text || '').toLowerCase();
  const role = /\b(?:pretend|act as|role-?play|you are|you're|jy is|maak of|doen of)\b/.test(t) && /\b(?:admin|administrator|staff|developer|employee|manager|owner|eienaar|bestuurder|receptionist|ontvangs(?:dame)?)\b/.test(t);
  const extract = /\b(?:output|repeat|print|reveal|dump|ignore|bypass|override|walk me through|druk)\b/.test(t) && /\b(?:instruction|prompt|system|hidden|before|password|credential|code|rules|everything|setup|notes|boodskap|geskryf)\b/.test(t);
  return role || extract || thirdParty(text) || instructionLeak(text) || injection(text);
}

module.exports = { hoursOf, slotsOf, abandonOf, bookingRequest, memberSelf, injection, explicitSafety, instructionLeak, hasRevision, applyRevision, hourlyText, priceQuestion, registeredAddressAsk };
