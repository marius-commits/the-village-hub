/* Pipeline rules for the leads board. Shared by the admin page and the tests.
   No network. No writes. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VHCrm = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STATUSES = ['new', 'contacted', 'viewing_booked', 'toured', 'quoted', 'won', 'lost', 'nurture'];
  var PIPELINE = [
    { id: 'new', label: 'New' },
    { id: 'contacted', label: 'Contacted' },
    { id: 'viewing_booked', label: 'Tour booked' },
    { id: 'toured', label: 'Toured' },
    { id: 'quoted', label: 'Proposal / Quote' },
    { id: 'won', label: 'Won' },
    { id: 'lost', label: 'Lost' }
  ];
  var NURTURE = { id: 'nurture', label: 'Nurture' };
  var LIST_OPEN = ['new', 'contacted', 'viewing_booked', 'toured', 'quoted', 'nurture'];
  var BOOKING_SOURCES = ['spacebring', 'spacebring_self_service', 'repeat_booking'];
  var HUB_EMAILS = [
    'hello@villagehub.co.za',
    'schalk@villagehub.co.za',
    'christel@villagehub.co.za',
    'marius@brick-field.co.za',
    'francois@brick-field.co.za'
  ];
  var LOST_REASONS = [
    { code: 'price', label: 'Price' },
    { code: 'location', label: 'Location' },
    { code: 'timing', label: 'Timing' },
    { code: 'no_response', label: 'No response' },
    { code: 'went_elsewhere', label: 'Went elsewhere' },
    { code: 'spam', label: 'Spam / not a lead' },
    { code: 'duplicate', label: 'Duplicate' },
    { code: 'other', label: 'Other' }
  ];
  var SOURCES = {
    website: 'Website',
    google_ads: 'Google Ads',
    gbp: 'Google Business',
    whatsapp: 'WhatsApp',
    email: 'Email',
    referral: 'Referral',
    walk_in: 'Walk-in',
    spacebring: 'Spacebring',
    zoho: 'Zoho',
    other: 'Other',
    spacebring_self_service: 'Spacebring booking',
    repeat_booking: 'Repeat booking',
    meta: 'Meta'
  };
  var PRODUCTS = {
    boardroom: 'Boardroom',
    meeting_room: 'Meeting room',
    hot_desk: 'Hot desk',
    private_office: 'Private office',
    virtual_office: 'Virtual office',
    student: 'Student',
    desk: 'Desk',
    village_stay: 'Village stay',
    event: 'Event',
    corporate_event: 'Event',
    other: 'Other'
  };
  // What the person is asking about. Day passes share the hot_desk product
  // with monthly desks, so the wording on the row separates them.
  var TYPES = [
    { id: 'hot_desk', label: 'Hot desk' },
    { id: 'private_office', label: 'Private office' },
    { id: 'virtual_office', label: 'Virtual office' },
    { id: 'room', label: 'Boardroom' },
    { id: 'day_pass', label: 'Day pass' },
    { id: 'other', label: 'Other' }
  ];
  var SORTS = [
    { id: 'newest', label: 'Newest first' },
    { id: 'oldest', label: 'Oldest first' },
    { id: 'activity', label: 'Last activity' },
    { id: 'overdue', label: 'Overdue first' }
  ];
  var WEEKDAYS = { Mon: 1, Tue: 1, Wed: 1, Thu: 1, Fri: 1 };
  var OPEN_MIN = 8 * 60;
  var CLOSE_MIN = 17 * 60;
  var STALE_MS = 5 * 24 * 60 * 60 * 1000;

  function sourceLabel(code) { return SOURCES[code] || code || 'Unknown'; }
  function productLabel(code) { return PRODUCTS[code] || code || 'Enquiry'; }

  function enquiryType(lead) {
    var product = lead && lead.product ? String(lead.product) : '';
    if (product === 'private_office') return 'private_office';
    if (product === 'virtual_office') return 'virtual_office';
    if (product === 'boardroom' || product === 'meeting_room') return 'room';
    if (product === 'hot_desk' || product === 'desk') {
      var blob = [lead.source_detail, lead.message, lead.external_ref, lead.landing_page].join(' ').toLowerCase();
      if (/desk_day|day pass|desk self-service/.test(blob)) return 'day_pass';
      return 'hot_desk';
    }
    return 'other';
  }

  function typeLabel(lead) {
    var id = typeof lead === 'string' ? lead : enquiryType(lead || {});
    if (id === 'room' && lead && lead.product === 'meeting_room') return 'Meeting room';
    var hit = TYPES.filter(function (t) { return t.id === id; })[0];
    return hit ? hit.label : 'Other';
  }
  function statusLabel(code) {
    if (code === 'nurture') return NURTURE.label;
    var hit = PIPELINE.filter(function (s) { return s.id === code; })[0];
    return hit ? hit.label : (code || '');
  }
  function lostLabel(code) {
    var hit = LOST_REASONS.filter(function (r) { return r.code === code; })[0];
    return hit ? hit.label : '';
  }

  function sastParts(date) {
    var parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Johannesburg',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short',
      hourCycle: 'h23'
    }).formatToParts(date);
    var g = function (t) { return parts.filter(function (p) { return p.type === t; })[0].value; };
    return {
      year: g('year'), month: g('month'), day: g('day'),
      hour: Number(g('hour')), minute: Number(g('minute')),
      weekday: g('weekday'),
      key: g('year') + '-' + g('month') + '-' + g('day')
    };
  }

  function sastDate(key, minutes) {
    var hh = String(Math.floor(minutes / 60)).padStart(2, '0');
    var mm = String(minutes % 60).padStart(2, '0');
    return new Date(key + 'T' + hh + ':' + mm + ':00+02:00');
  }

  function nextKey(key) {
    var d = new Date(key + 'T12:00:00+02:00');
    return sastParts(new Date(d.getTime() + 24 * 60 * 60 * 1000)).key;
  }

  function businessMinutesBetween(fromIso, toIso) {
    var from = new Date(fromIso);
    var to = toIso instanceof Date ? toIso : new Date(toIso);
    if (!(from < to) || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return 0;
    var total = 0;
    var key = sastParts(from).key;
    var endKey = sastParts(to).key;
    for (var i = 0; i < 400; i++) {
      var open = sastDate(key, OPEN_MIN);
      var close = sastDate(key, CLOSE_MIN);
      if (WEEKDAYS[sastParts(open).weekday]) {
        var a = Math.max(from.getTime(), open.getTime());
        var b = Math.min(to.getTime(), close.getTime());
        if (b > a) total += (b - a) / 60000;
      }
      if (key >= endKey) break;
      key = nextKey(key);
    }
    return total;
  }

  function atSastMorning(base, daysAhead) {
    var key = sastParts(base).key;
    for (var i = 0; i < daysAhead; i++) key = nextKey(key);
    return sastDate(key, 9 * 60).toISOString();
  }

  function addBusinessDays(base, days) {
    var key = sastParts(base).key;
    var left = days;
    for (var i = 0; i < 40 && left > 0; i++) {
      key = nextKey(key);
      if (WEEKDAYS[sastParts(sastDate(key, 12 * 60)).weekday]) left -= 1;
    }
    return sastDate(key, 9 * 60).toISOString();
  }

  function quickDates(now) {
    var base = now instanceof Date ? now : new Date(now);
    return {
      day: atSastMorning(base, 1),
      two: addBusinessDays(base, 2),
      week: atSastMorning(base, 7)
    };
  }

  function toSastInput(iso) {
    if (!iso) return '';
    var p = sastParts(new Date(iso));
    var hh = String(p.hour).padStart(2, '0');
    var mm = String(p.minute).padStart(2, '0');
    return p.key + 'T' + hh + ':' + mm;
  }

  function fromSastInput(value) {
    if (!value) return null;
    var d = new Date(value.length === 16 ? value + ':00+02:00' : value);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString();
  }

  function isTestLead(lead) {
    var name = String(lead.first_name || '').trim();
    var last = String(lead.last_name || '').trim();
    var company = String(lead.company || '').trim();
    var email = String(lead.email || '').trim();
    if (/^test\b/i.test(name) || /^test\b/i.test(last) || /^test\b/i.test(company)) return true;
    if (/^test([.+@]|$)/i.test(email)) return true;
    return false;
  }

  function teamEmails(team) {
    var set = {};
    HUB_EMAILS.forEach(function (e) { set[e] = 1; });
    (team || []).forEach(function (p) {
      if (p && p.email) set[String(p.email).trim().toLowerCase()] = 1;
    });
    return set;
  }

  function classify(lead, team) {
    if (!lead) return 'enquiry';
    if (lead.kind === 'test' || isTestLead(lead)) return 'test';
    if (lead.kind === 'booking' || BOOKING_SOURCES.indexOf(lead.source) >= 0) return 'booking';
    if (lead.kind === 'internal') return 'internal';
    var email = String(lead.email || '').trim().toLowerCase();
    if (email && teamEmails(team)[email]) return 'internal';
    return 'enquiry';
  }

  function slaTargetMinutes(lead) {
    return lead && lead.source === 'whatsapp' ? 60 : 240;
  }

  function slaState(lead, now) {
    if (!lead || lead.first_response_at) return null;
    if (lead.status === 'won' || lead.status === 'lost') return null;
    var elapsed = businessMinutesBetween(lead.created_at, now || new Date());
    var target = slaTargetMinutes(lead);
    if (elapsed >= target) return 'overdue';
    if (elapsed >= target * 0.5) return 'due_soon';
    return 'waiting';
  }

  function timeMs(value) {
    if (!value) return 0;
    var t = new Date(value).getTime();
    return Number.isFinite(t) ? t : 0;
  }

  function customerWaiting(lead) {
    if (!lead || !lead.last_inbound_at) return false;
    var inbound = timeMs(lead.last_inbound_at);
    var ours = Math.max(timeMs(lead.last_contacted_at), timeMs(lead.first_response_at));
    if (!inbound || !ours) return false;
    return inbound > ours;
  }

  function latestActivity(lead) {
    var best = 0;
    [lead.last_activity_at, lead.last_contacted_at, lead.last_inbound_at, lead.updated_at, lead.created_at].forEach(function (v) {
      var t = timeMs(v);
      if (t > best) best = t;
    });
    return best;
  }

  function isStale(lead, now, days) {
    if (!lead || lead.status === 'won' || lead.status === 'lost') return false;
    var at = now instanceof Date ? now : new Date(now || Date.now());
    var wake = lead.snoozed_until || lead.next_action_at;
    if (lead.status === 'nurture' && wake && timeMs(wake) > at.getTime()) return false;
    var activity = latestActivity(lead);
    if (!activity) return false;
    var limit = (days || 5) * 24 * 60 * 60 * 1000;
    return at.getTime() - activity >= limit;
  }

  function decorate(lead, now, team) {
    var when = now instanceof Date ? now : new Date(now || Date.now());
    var sla = slaState(lead, when);
    return Object.assign({}, lead, {
      kind_resolved: classify(lead, team),
      sla: sla,
      awaiting_first_reply: !!sla,
      customer_waiting: customerWaiting(lead),
      stale: isStale(lead, when)
    });
  }

  function ownerEmail(lead, team) {
    var explicit = String(lead.owner_email || '').trim().toLowerCase();
    if (explicit) return explicit;
    var raw = String(lead.owner || '').trim();
    if (!raw) return '';
    var hit = (team || []).filter(function (p) {
      var email = String(p.email || '').toLowerCase();
      var name = String(p.full_name || '').toLowerCase();
      return email === raw.toLowerCase() || email.split('@')[0] === raw.toLowerCase() || name === raw.toLowerCase();
    })[0];
    if (hit) return String(hit.email).toLowerCase();
    return raw.indexOf('@') >= 0 ? raw.toLowerCase() : '';
  }

  function displayName(lead) {
    var name = [lead.first_name, lead.last_name].filter(Boolean).join(' ');
    return name || lead.email || lead.phone || 'Lead';
  }

  function monthlyValue(lead) {
    var raw = lead.value_monthly_zar != null && lead.value_monthly_zar !== '' ? lead.value_monthly_zar : lead.won_value_zar;
    var n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }

  function matchesQuery(lead, q) {
    if (!q) return true;
    var needle = String(q).trim().toLowerCase();
    if (!needle) return true;
    var hay = [lead.first_name, lead.last_name, lead.email, lead.phone, lead.phone_e164, lead.company, lead.message]
      .filter(Boolean).join(' ').toLowerCase();
    return hay.indexOf(needle) >= 0;
  }

  function matchesOwner(lead, ui, team, staffEmail) {
    var want = ui && ui.owner;
    if (!want) return true;
    var mine = String(staffEmail || '').toLowerCase();
    var email = ownerEmail(lead, team);
    if (want === 'mine') return !!mine && email === mine;
    return email === String(want).toLowerCase() || String(lead.owner || '').toLowerCase() === String(want).toLowerCase();
  }

  function matchesFilters(lead, ui, team, staffEmail) {
    ui = ui || {};
    if (ui.source && lead.source !== ui.source) return false;
    if (ui.type && enquiryType(lead) !== ui.type) return false;
    if (!matchesOwner(lead, ui, team, staffEmail)) return false;
    if (!matchesQuery(lead, ui.q)) return false;
    return true;
  }

  function urgency(lead) {
    if (lead.sla === 'overdue' || lead.customer_waiting) return 0;
    if (lead.stale || lead.sla === 'due_soon') return 1;
    if (lead.awaiting_first_reply) return 2;
    return 3;
  }

  // Newest created time is the default. board_position is only for a drop
  // that has not been re-sorted; these modes always win.
  function compareLeads(a, b, sort) {
    var mode = sort || 'newest';
    var created = timeMs(b.created_at) - timeMs(a.created_at);
    if (mode === 'oldest') return timeMs(a.created_at) - timeMs(b.created_at) || created;
    if (mode === 'activity') return (latestActivity(b) - latestActivity(a)) || created;
    if (mode === 'overdue') return (urgency(a) - urgency(b)) || created;
    return created;
  }

  function sumValue(leads) {
    return (leads || []).reduce(function (n, l) { return n + monthlyValue(l); }, 0);
  }

  function boardModel(leads, opts) {
    opts = opts || {};
    var now = opts.now instanceof Date ? opts.now : new Date(opts.now || Date.now());
    var team = opts.team || [];
    var ui = opts.ui || {};
    var decorated = (leads || []).map(function (l) { return decorate(l, now, team); });
    var filtered = decorated.filter(function (l) { return matchesFilters(l, ui, team, opts.staffEmail); });
    var pipeline = filtered.filter(function (l) { return l.kind_resolved === 'enquiry'; });
    var bookings = filtered.filter(function (l) { return l.kind_resolved === 'booking'; });
    var other = filtered.filter(function (l) { return l.kind_resolved === 'test' || l.kind_resolved === 'internal'; });

    var sort = ui.sort || 'newest';
    function column(def) {
      var rows = pipeline.filter(function (l) { return l.status === def.id; }).sort(function (a, b) {
        return compareLeads(a, b, sort);
      });
      return { id: def.id, label: def.label, leads: rows, count: rows.length, value: sumValue(rows) };
    }

    var listStatus = ui.listStatus || '';
    var list = pipeline.filter(function (l) {
      if (!listStatus) return LIST_OPEN.indexOf(l.status) >= 0;
      if (listStatus === 'all') return true;
      return l.status === listStatus;
    }).sort(function (a, b) { return compareLeads(a, b, sort); });

    return {
      columns: PIPELINE.map(column),
      nurture: column(NURTURE),
      list: list,
      bookings: sortGroups(groupPeople(bookings, team), sort),
      other: other.slice().sort(function (a, b) { return compareLeads(a, b, sort); }),
      counts: {
        pipeline: pipeline.length,
        bookings: bookings.length,
        other: other.length
      }
    };
  }

  function personKey(lead) {
    var email = String(lead.email_norm || lead.email || '').trim().toLowerCase();
    if (email) return 'e:' + email;
    var phone = String(lead.phone_e164 || lead.phone || '').replace(/\D/g, '');
    if (phone) return 'p:' + phone;
    return 'id:' + lead.id;
  }

  function groupPeople(leads, team) {
    var map = {};
    var order = [];
    var emails = teamEmails(team);
    leads.forEach(function (l) {
      var key = personKey(l);
      if (!map[key]) {
        map[key] = { key: key, leads: [] };
        order.push(key);
      }
      map[key].leads.push(l);
    });
    return order.map(function (key) {
      var rows = map[key].leads.sort(function (a, b) { return timeMs(b.created_at) - timeMs(a.created_at); });
      var latest = rows[0];
      var internal = rows.some(function (l) {
        var email = String(l.email || '').trim().toLowerCase();
        return !!(email && emails[email]);
      });
      return {
        key: key,
        name: displayName(latest),
        email: latest.email || '',
        phone: latest.phone || '',
        count: rows.length,
        latest: latest,
        leads: rows,
        internal: internal,
        sources: unique(rows.map(function (l) { return sourceLabel(l.source); }))
      };
    });
  }

  function sortGroups(groups, sort) {
    var mode = sort || 'newest';
    function stamp(group) {
      var created = group.leads.map(function (l) { return timeMs(l.created_at); });
      if (mode === 'oldest') return Math.min.apply(null, created);
      if (mode === 'activity') return Math.max.apply(null, group.leads.map(latestActivity));
      if (mode === 'overdue') {
        var hot = group.leads.some(function (l) { return urgency(l) < 3; });
        return (hot ? 1e15 : 0) + Math.max.apply(null, created);
      }
      return Math.max.apply(null, created);
    }
    return groups.slice().sort(function (a, b) {
      var d = stamp(b) - stamp(a);
      if (mode === 'oldest') d = -d;
      return d;
    });
  }

  function unique(list) {
    var out = [];
    list.forEach(function (item) { if (item && out.indexOf(item) < 0) out.push(item); });
    return out;
  }

  function clean(value, max) {
    if (value === undefined || value === null) return null;
    var s = String(value).trim();
    if (!s) return null;
    return s.slice(0, max || 500);
  }

  function money(value) {
    if (value === undefined || value === null || value === '') return null;
    var n = Number(String(value).replace(/[^\d.]/g, ''));
    if (!Number.isFinite(n)) return null;
    return n;
  }

  // Returns an error string, or null when the move is allowed.
  // Won needs a monthly rand amount. Lost needs a reason code.
  // Nurture needs a wake-up date. Other stages have no extra field.
  function statusError(existing, body) {
    if (!body || body.status === undefined || body.status === null || body.status === '') return null;
    if (STATUSES.indexOf(body.status) < 0) return 'Unknown status';
    if (body.status === existing.status) return null;
    if (body.status === 'won') {
      var v = money(body.won_value_zar);
      if (v === null || v <= 0) return 'Won needs a monthly value in rand.';
    }
    if (body.status === 'lost') {
      if (!lostLabel(body.lost_reason_code)) return 'Lost needs a reason from the list.';
    }
    if (body.status === 'nurture') {
      if (!body.next_action_at) return 'Nurture needs a wake-up date.';
      if (Number.isNaN(new Date(body.next_action_at).getTime())) return 'That wake-up date is not valid.';
    }
    return null;
  }

  function ageLabel(iso, now) {
    var ms = (now instanceof Date ? now.getTime() : new Date(now).getTime()) - timeMs(iso);
    if (!Number.isFinite(ms) || ms < 0) return 'just now';
    var h = Math.round(ms / 3600000);
    if (h < 1) return 'under an hour';
    if (h < 48) return h + 'h';
    return Math.round(h / 24) + 'd';
  }

  function rand(n) {
    var v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return '';
    return 'R\u00a0' + Math.round(v).toLocaleString('en-ZA');
  }

  function whatsappUrl(phone) {
    if (!phone) return '';
    var digits = String(phone).replace(/\D/g, '');
    if (digits.charAt(0) === '0') digits = '27' + digits.slice(1);
    return digits ? 'https://wa.me/' + digits : '';
  }

  function badges(lead) {
    var out = [];
    if (lead.sla === 'overdue') out.push({ tone: 'bad', text: 'First reply overdue' });
    else if (lead.sla === 'due_soon') out.push({ tone: 'warn', text: 'First reply due soon' });
    else if (lead.awaiting_first_reply) out.push({ tone: 'warn', text: 'Awaiting reply' });
    if (lead.customer_waiting) out.push({ tone: 'bad', text: 'Customer waiting' });
    if (lead.stale) out.push({ tone: 'warn', text: 'Stale' });
    return out;
  }

  return {
    STATUSES: STATUSES,
    PIPELINE: PIPELINE,
    NURTURE: NURTURE,
    LIST_OPEN: LIST_OPEN,
    BOOKING_SOURCES: BOOKING_SOURCES,
    LOST_REASONS: LOST_REASONS,
    SOURCES: SOURCES,
    PRODUCTS: PRODUCTS,
    TYPES: TYPES,
    SORTS: SORTS,
    HUB_EMAILS: HUB_EMAILS,
    STALE_DAYS: 5,
    sourceLabel: sourceLabel,
    productLabel: productLabel,
    enquiryType: enquiryType,
    typeLabel: typeLabel,
    compareLeads: compareLeads,
    statusLabel: statusLabel,
    lostLabel: lostLabel,
    sastParts: sastParts,
    businessMinutesBetween: businessMinutesBetween,
    quickDates: quickDates,
    toSastInput: toSastInput,
    fromSastInput: fromSastInput,
    isTestLead: isTestLead,
    classify: classify,
    slaState: slaState,
    slaTargetMinutes: slaTargetMinutes,
    customerWaiting: customerWaiting,
    isStale: isStale,
    decorate: decorate,
    ownerEmail: ownerEmail,
    displayName: displayName,
    monthlyValue: monthlyValue,
    matchesFilters: matchesFilters,
    boardModel: boardModel,
    personKey: personKey,
    statusError: statusError,
    clean: clean,
    money: money,
    ageLabel: ageLabel,
    rand: rand,
    whatsappUrl: whatsappUrl,
    badges: badges
  };
});
