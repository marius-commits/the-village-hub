/* ==========================================================================
   The Village Hub - shared interaction layer
   Loads after the DOM. Progressive: every feature is optional and no-JS safe.
   ========================================================================== */
/* Google tag (AW-18265049370): load once on pages that don't already include it inline. */
(function () {
  if (typeof window.gtag === 'function' || document.querySelector('script[src*="googletagmanager.com/gtag/js"]')) return;
  if (/^\/admin(\/|$)/.test(location.pathname)) return;
  var s = document.createElement('script');
  s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=AW-18265049370';
  document.head.appendChild(s);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { window.dataLayer.push(arguments); };
  window.gtag('js', new Date());
  window.gtag('config', 'AW-18265049370');
})();
/* Lead attribution: remember utm_* / gclid / gbraid / wbraid (first touch, 90 days)
   and the landing page, add them as hidden fields to every form, and append them
   to submit-lead posts (the lead forms build their own request bodies, so hidden
   inputs alone are not sent). Booking pages merge VHAttribution() into their
   own JSON payload, and the current URL wins when a key is present. */
(function () {
  if (/^\/admin(\/|$)/.test(location.pathname)) return;
  var KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'gbraid', 'wbraid'];
  var store = {};
  try { store = JSON.parse(localStorage.getItem('vh_attr') || '{}') || {}; } catch (e) { store = {}; }
  if (store.t && Date.now() - store.t > 90 * 864e5) store = {};
  var q = new URLSearchParams(location.search), fresh = {};
  KEYS.forEach(function (k) { var v = q.get(k); if (v) fresh[k] = v.slice(0, 200); });
  if (Object.keys(fresh).length) { store = fresh; store.landing_page = location.pathname; store.t = Date.now(); }
  if (!store.landing_page) { store.landing_page = location.pathname; store.t = Date.now(); }
  try { localStorage.setItem('vh_attr', JSON.stringify(store)); } catch (e) {}
  var fields = KEYS.concat(['landing_page']);
  window.VHAttribution = function () { var o = {}; fields.forEach(function (k) { if (store[k]) o[k] = store[k]; }); return o; };
  /* Stored click ids, then whatever this page's URL carries. fbclid is not
     stored; it is kept only when it is on the current URL. */
  window.VHBookingUtm = function () {
    var out = {}, stored = {};
    try { stored = window.VHAttribution() || {}; } catch (e) { stored = {}; }
    KEYS.forEach(function (k) { if (stored[k]) out[k] = String(stored[k]).slice(0, 200); });
    var q = new URLSearchParams(location.search);
    KEYS.concat(['fbclid']).forEach(function (k) { var v = q.get(k); if (v) out[k] = v.slice(0, 200); });
    return Object.keys(out).length ? out : null;
  };
  function addHidden() {
    Array.prototype.forEach.call(document.querySelectorAll('form'), function (f) {
      fields.forEach(function (k) {
        if (!store[k] || f.querySelector('input[name="' + k + '"]')) return;
        var i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = store[k]; f.appendChild(i);
      });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addHidden); else addHidden();
  if (typeof window.fetch === 'function') {
    var orig = window.fetch;
    window.fetch = function (url, opts) {
      try {
        if (String(url).indexOf('/.netlify/functions/submit-lead') !== -1 && opts && typeof opts.body === 'string') {
          var b = new URLSearchParams(opts.body), a = window.VHAttribution();
          Object.keys(a).forEach(function (k) { if (!b.get(k)) b.set(k, a[k]); });
          opts = Object.assign({}, opts, { body: b.toString() });
        }
      } catch (e) {}
      var p = orig.apply(this, [url, opts]);
      /* Google Ads "Website lead form" conversion, fired once per successful enquiry
         or application (submit-lead / complete-application). Bookings fire VHBookingConversion
         on the page instead. A body with vh_conv=0 opts out. */
      try {
        var u = String(url), isLead = u.indexOf('/.netlify/functions/submit-lead') !== -1, isApp = u.indexOf('/.netlify/functions/complete-application') !== -1;
        if ((isLead || isApp) && opts && opts.method && opts.method.toUpperCase() === 'POST') {
          var body = typeof opts.body === 'string' ? opts.body : '';
          /* vh_conv=0 (form body) or "vh_conv":0 (JSON body) opts out: the page fires
             its own conversion with the exact plan value and reference. */
          if (!/vh_conv"?\s*[=:]\s*"?0/.test(body)) {
            p.then(function (res) {
              if (!res || !res.ok) return;
              window.VHLeadConversion(body + ' ' + location.pathname);
            }).catch(function () {});
          }
        }
      } catch (e) {}
      return p;
    };
  }
  window.VHLeadConversion = function (hint, value, transactionId) {
    var t = '', v = 500;
    try { t = decodeURIComponent(String(hint || '')).toLowerCase(); } catch (e) { t = String(hint || '').toLowerCase(); }
    if (/apply-virtual-office|virtual pro/.test(t)) v = 1695; else if (/virtual|address/.test(t)) v = 1095;
    else if (/corporate|saturday/.test(t)) v = 5000; else if (/boardroom|meeting/.test(t)) v = 2500;
    else if (/student/.test(t)) v = 795; else if (/office/.test(t)) v = 7500;
    else if (/50% off|your-desk-2027/.test(t)) v = 1500;
    else if (/desk|cowork|founding/.test(t)) v = 1750;
    if (typeof hint === 'number' && hint > 0) v = hint;
    if (Number(value) > 0) v = Number(value);
    var conv = { 'send_to': 'AW-18265049370/nZtxCMHin7MdEJqSuoVE', 'value': v, 'currency': 'ZAR' };
    if (transactionId) conv.transaction_id = String(transactionId);
    try { gtag('event', 'conversion', conv); } catch (e) {}
    try { gtag('event', 'generate_lead', { 'value': v, 'currency': 'ZAR' }); } catch (e) {}
  };
  /* "Booking created" — only for a real desk or boardroom booking / plan sign-up.
     Enquiry forms use VHLeadConversion (Website lead form) above. */
  window.VHBookingConversion = function (value, transactionId) {
    var v = Number(value);
    if (!isFinite(v) || v <= 0) v = 1;
    var conv = { 'send_to': 'AW-18265049370/bJFsCKy-2cIdEJqSuoVE', 'value': v, 'currency': 'ZAR' };
    if (transactionId) conv.transaction_id = String(transactionId);
    try { gtag('event', 'conversion', conv); } catch (e) {}
    try { gtag('event', 'generate_lead', { 'value': v, 'currency': 'ZAR', 'lead_type': 'booking_created' }); } catch (e) {}
  };
})();
(function () {
  'use strict';
  var d = document, w = window;
  var fxForced = d.documentElement.classList.contains('fx-forced');   /* ?fx=1: preview motion even when the OS asks for reduced motion */
  var reduced = !fxForced && !!(w.matchMedia && w.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var fine = w.matchMedia && w.matchMedia('(hover: hover) and (pointer: fine)').matches;
  var WA = 'https://wa.me/27632603513';
  var SB = 'https://members.villagehub.co.za/suite/organizations/e54f9f0c-df10-4943-aadc-fd378c74bd11';
  var path = location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';

  function $(s, c) { return (c || d).querySelector(s); }
  function $$(s, c) { return Array.prototype.slice.call((c || d).querySelectorAll(s)); }
  function el(tag, cls, html) { var e = d.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function wa(text) { return WA + '?text=' + encodeURIComponent(text); }
  function R(n) { return 'R' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }

  /* ---------- NAV + FOOTER ---------- */
  var NAV_LINKS = [
    ['/#spaces', 'Spaces', '/'],
    ['/coworking-stellenbosch', 'Coworking', '/coworking-stellenbosch'],
    ['/virtual-office-stellenbosch', 'Virtual Office', '/virtual-office-stellenbosch'],
    ['/student-study-space-stellenbosch', 'Students', '/student-study-space-stellenbosch'],
    ['/pricing', 'Pricing', '/pricing'],
    ['/accommodation', 'Stay', '/accommodation'],
    ['/#reviews', 'Reviews', null],
    ['/#contact', 'Contact', null]
  ];
  function navHTML() {
    var links = NAV_LINKS.map(function (l) {
      var cur = l[2] && l[2] === path ? ' aria-current="page"' : '';
      return '<a class="vh-nav__link" href="' + l[0] + '"' + cur + '>' + l[1] + '</a>';
    }).join('');
    // "Book a desk" leads the menu (desktop) and sits in the bar beside the burger (mobile).
    var BOOK = '<a class="btn btn-gold btn-sm vh-nav__book" href="/hot-desk-stellenbosch">Book a desk</a>';
    var mobile = [
      ['/coworking-stellenbosch', 'Coworking Stellenbosch'],
      ['/hot-desk-stellenbosch', 'Coworking desks <span class="vh-tag vh-tag--gold">50% off</span>'],
      ['/#spaces', 'Spaces'], ['/virtual-office-stellenbosch', 'Virtual Office <span class="vh-tag vh-tag--sage">New</span>'],
      ['/student-study-space-stellenbosch', 'Students'], ['/pricing', 'All pricing'],
      ['/accommodation', 'Village Stay'], ['/#reviews', 'Reviews'], ['/#faq', 'FAQ'], ['/#contact', 'Contact']
    ].map(function (l) { return '<a href="' + l[0] + '">' + l[1] + '</a>'; }).join('');
    return '<header class="vh-nav" id="vh-nav"><nav class="vh-nav__in" aria-label="Main">' +
      '<a class="vh-nav__brand" href="/" aria-label="The Village Hub home"><img src="/images/web/perf/logo-mark.webp" alt="The Village Hub logo" width="46" height="46" decoding="async"><span>The Village Hub</span></a>' +
      '<div class="vh-nav__links">' + BOOK + links + '<a class="btn btn-sage btn-sm" href="' + wa("Hi Village Hub, I'd like to book a tour of the coworking space") + '">Book a Free Tour</a></div>' +
      '<a class="btn btn-gold btn-sm vh-nav__book vh-nav__book--m" href="/hot-desk-stellenbosch">Book a desk</a>' +
      '<button type="button" class="vh-nav__burger" aria-controls="vh-mobile" aria-expanded="false" aria-label="Menu">' +
      '<svg class="ic-open" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" d="M4 7h16M4 12h16M4 17h16"/></svg>' +
      '<svg class="ic-close" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg></button></nav>' +
      '<div class="vh-nav__mobile" id="vh-mobile">' + mobile + '<div class="vh-nav__mobile-cta"><a class="btn btn-wa btn-sm" href="' + wa("Hi Village Hub, I'd like to book a tour") + '">WhatsApp</a><a class="btn btn-bark btn-sm" href="/pricing#enquire">Enquire</a></div></div></header>';
  }
  function footerHTML() {
    return '<footer class="vh-footer"><div class="vh-footer__in"><div class="vh-footer__grid"><div>' +
      '<a class="vh-footer__brand" href="/"><img src="/images/web/perf/logo-mark-white.webp" alt="The Village Hub logo" width="46" height="46" decoding="async" onerror="this.src=\'/images/web/logo-white.png\'"><span>The Village Hub</span></a>' +
      '<p>Stellenbosch’s premium coworking space at Nooitgedacht Village. Hot desks, private offices, boardrooms, virtual office, student study passes, event space and boutique stays. A Brickfield Spaces location.</p>' +
      '<address>1st Floor, The Foundry, Sauvignon Street<br>Nooitgedacht Village, Stellenbosch 7600<br><a href="tel:+27632603513">+27 63 260 3513</a> · <a href="' + WA + '">WhatsApp</a><br><a href="mailto:hello@villagehub.co.za">hello@villagehub.co.za</a></address>' +
      '<div class="vh-footer__social"><a href="https://www.facebook.com/profile.php?id=61559197625598" target="_blank" rel="noopener" aria-label="Facebook"><svg fill="currentColor" viewBox="0 0 24 24"><path d="M22 12a10 10 0 10-11.6 9.9v-7H7.9V12h2.5V9.8c0-2.5 1.5-3.9 3.8-3.9 1.1 0 2.2.2 2.2.2v2.5h-1.3c-1.2 0-1.6.8-1.6 1.6V12h2.8l-.4 2.9h-2.4v7A10 10 0 0022 12z"/></svg></a>' +
      '<a href="https://www.instagram.com/thevillagehub_/" target="_blank" rel="noopener" aria-label="Instagram"><svg fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor"/></svg></a>' +
      '<a href="https://www.linkedin.com/company/villagehub-co-working" target="_blank" rel="noopener" aria-label="LinkedIn"><svg fill="currentColor" viewBox="0 0 24 24"><path d="M20.4 2H3.6A1.6 1.6 0 002 3.6v16.8A1.6 1.6 0 003.6 22h16.8a1.6 1.6 0 001.6-1.6V3.6A1.6 1.6 0 0020.4 2zM8 19H5V9h3v10zM6.5 7.7a1.7 1.7 0 110-3.4 1.7 1.7 0 010 3.4zM19 19h-3v-4.9c0-1.2 0-2.7-1.6-2.7s-1.9 1.3-1.9 2.6V19h-3V9h2.9v1.4h.1a3.2 3.2 0 012.8-1.6c3 0 3.6 2 3.6 4.6V19z"/></svg></a></div></div>' +
      '<div class="vh-footer__cols"><details class="vh-footer__col" open><summary><h3>Workspaces</h3></summary><ul><li><a href="/coworking-stellenbosch">Coworking Stellenbosch</a></li><li><a href="/hot-desk-stellenbosch">Hot desks</a></li><li><a href="/private-offices-stellenbosch">Private offices</a></li><li><a href="/boardroom-hire-stellenbosch">Boardroom hire</a></li><li><a href="/meeting-rooms-stellenbosch">Meeting rooms</a></li><li><a href="/event-space-stellenbosch">Event space</a></li><li><a href="/boardroom-hire-stellenbosch#saturday-events">Saturday corporate events</a></li><li><a href="/workshop-training-venue-stellenbosch">Workshop venue</a></li><li><a href="/pricing">All pricing</a></li></ul></details>' +
      '<details class="vh-footer__col" open><summary><h3>New</h3></summary><ul><li><a href="/hot-desk-stellenbosch">50% off coworking</a></li><li><a href="/virtual-office-stellenbosch">Virtual office</a></li><li><a href="/registered-business-address-stellenbosch">Registered business address</a></li><li><a href="/change-registered-address-cipc">Change a CIPC address</a></li><li><a href="/virtual-office-vs-home-address-stellenbosch">Virtual office vs home address</a></li><li><a href="/student-study-space-stellenbosch">Student study space</a></li><li><a href="/private-office-small-team-stellenbosch">Office for a small team</a></li><li><a href="/accommodation">The Village Stay</a></li><li><a href="/work-and-stay-stellenbosch">Work and stay</a></li></ul></details>' +
      '<details class="vh-footer__col" open><summary><h3>Guides</h3></summary><ul><li><a href="/coworking-stellenbosch-guide">Coworking in Stellenbosch</a></li><li><a href="/stellenbosch-coworking-compared">Coworking compared</a></li><li><a href="/office-space-to-rent-techno-park-stellenbosch">Techno Park office space</a></li><li><a href="/office-space-to-rent-stellenbosch">Office space to rent</a></li><li><a href="/hot-desk-cost-stellenbosch">What a hot desk costs</a></li><li><a href="/boardroom-hire-stellenbosch-guide">Boardroom hire guide</a></li><li><a href="/coworking-with-parking-stellenbosch">Coworking with parking</a></li><li><a href="/nooitgedacht-village-stellenbosch">Nooitgedacht Village</a></li><li><a href="/stellenbosch-tech-hub-2026">Stellenbosch tech hub</a></li></ul></details>' +
      '<details class="vh-footer__col" open><summary><h3>Visit</h3></summary><ul><li><a href="/#about">About</a></li><li><a href="/#floor">Explore the floor</a></li><li><a href="/#gallery">Gallery</a></li><li><a href="/#reviews">Reviews (5.0 ★)</a></li><li><a href="/#faq">FAQ</a></li><li><a href="/#contact">Contact</a></li><li><a href="https://members.villagehub.co.za/">Member app</a></li></ul><h3>Hours</h3><ul><li>Front desk: Mon – Fri 08:00 – 17:00</li><li>24/7 tag access for private offices, Village Resident dedicated desks, and student All-Access and Night Owl plans</li></ul></details></div></div>' +
      '<div class="vh-footer__bottom"><p>© <span data-year>2026</span> The Village Hub · Brickfield Spaces (Pty) Ltd · Coworking in Stellenbosch. Hub prices exclude VAT; student prices include VAT.</p><p class="links"><a href="/privacy">Privacy</a><a href="/terms">Terms</a></p></div></div></footer>';
  }
  function mountChrome() {
    var n = $('[data-vh-nav]'); if (n && !document.getElementById('vh-nav')) { n.outerHTML = navHTML(); }
    var f = $('[data-vh-footer]'); if (f) { f.outerHTML = footerHTML(); }
    var nav = $('#vh-nav');
    if (nav) {
      var b = $('.vh-nav__burger', nav);
      b.addEventListener('click', function () { var open = nav.classList.toggle('is-open'); b.setAttribute('aria-expanded', open ? 'true' : 'false'); });
      $$('.vh-nav__mobile a', nav).forEach(function (a) { a.addEventListener('click', function () { nav.classList.remove('is-open'); b.setAttribute('aria-expanded', 'false'); }); });
      var onS = function () { nav.classList.toggle('is-scrolled', w.scrollY > 20); };
      w.addEventListener('scroll', onS, { passive: true }); onS();
    }
    $$('[data-year]').forEach(function (y) { y.textContent = new Date().getFullYear(); });
    // The floating WhatsApp button and its nudge were retired: Astrid's launcher sits bottom-right instead.
    mountHolidayNotice();
    mountPromo();
    footerAccordion();
    openHashDetails();
  }

  function footerAccordion() {
    var cols = $$('.vh-footer__col');
    if (!cols.length || !w.matchMedia) return;
    var mq = w.matchMedia('(min-width: 768px)');
    var apply = function () { cols.forEach(function (c) { c.open = mq.matches; }); };
    apply();
    if (mq.addEventListener) mq.addEventListener('change', apply);
    else if (mq.addListener) mq.addListener(apply);
  }

  function openHashDetails() {
    var open = function () {
      var id = (location.hash || '').slice(1);
      if (!id) return;
      var target = document.getElementById(id);
      if (!target) return;
      var node = target;
      while (node) {
        if (node.tagName === 'DETAILS') node.open = true;
        node = node.parentElement;
      }
      /* If the anchor wraps a collapsed catalogue, open it so the linked content is visible. */
      if (target.tagName !== 'DETAILS') {
        var inner = target.querySelector(':scope > details.hd-collapse');
        if (inner) inner.open = true;
      }
    };
    var realign = function () {
      var id = (location.hash || '').slice(1);
      var target = id && document.getElementById(id);
      if (!target) return;
      var off = (d.body.getAttribute('data-anchor-offset') | 0) || 96;
      if (d.body.classList.contains('vh-notice-on')) {
        var noticeH = parseFloat(getComputedStyle(d.documentElement).getPropertyValue('--vh-notice-h'));
        if (noticeH) off += noticeH;
      }
      var root = d.documentElement;
      var prev = root.style.scrollBehavior;
      root.style.scrollBehavior = 'auto';
      w.scrollTo(0, target.getBoundingClientRect().top + w.scrollY - off);
      root.style.scrollBehavior = prev;
    };
    open();
    var userMoved = false;
    var mark = function () { userMoved = true; };
    ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(function (ev) { w.addEventListener(ev, mark, { passive: true }); });
    var settle = function () {
      var last = -1, stable = 0, tries = 0;
      userMoved = false;
      var tick = function () {
        var y = Math.round(w.scrollY);
        if (y === last) stable++; else { stable = 0; last = y; }
        tries++;
        if (userMoved) return;
        if (stable >= 3 || tries > 40) { realign(); return; }
        setTimeout(tick, 100);
      };
      setTimeout(tick, 100);
    };
    w.addEventListener('hashchange', function () { open(); if (location.hash) settle(); });
    /* The browser's own hash scroll animates (html { scroll-behavior: smooth })
       and stops short when collapsed catalogues open above the target. Once it
       settles, realign instantly to the same 96px offset used by anchor clicks. */
    if (location.hash) {
      if (d.readyState === 'complete') settle();
      else w.addEventListener('load', settle);
    }
  }


  /* ---------- holiday notice: live now through 3 Jan 2027 23:59 SAST ----------
     Self-service period is Sat 19 Dec 2026 to Sun 3 Jan 2027 (back Mon 4 Jan). The banner
     goes up ahead of it so people can plan, and removes itself from 4 Jan 00:00 SAST with
     no deploy needed. Nothing is inserted outside the window, so it takes no space after.
     Africa/Johannesburg is UTC+2 all year (no daylight saving). */
  function holidayNoticeOpen(now) {
    var start = Date.parse('2026-12-17T00:00:00+02:00');
    var end = Date.parse('2027-01-04T00:00:00+02:00');
    return now >= start && now < end;
  }

  function mountHolidayNotice() {
    var KEY = 'vh-notice-holidays-2026';
    if (!holidayNoticeOpen(Date.now())) return;
    if (d.body.hasAttribute('data-no-promo') || /^\/admin/.test(location.pathname)) return;
    if ($('.vh-notice')) return;
    try { if (sessionStorage.getItem(KEY) === '1') return; } catch (e) {}

    var astridWa = wa('Hi Astrid, I need help over the holidays.');
    var bar = el('div', 'vh-notice');
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Festive season: self-service from 19 December to 3 January');
    // Decorative festive layer behind the copy: tree line, twinkling stars, drifting snow and a
    // gold sleigh that flies across when the banner opens. Transform/opacity animations only.
    var REINDEER = function (x) {
      return '<g transform="translate(' + x + ' 0)">' +
        '<ellipse cx="20" cy="30" rx="14" ry="6.5"/>' +
        '<path d="M29 27 L37 14 L42 16 L35 31 Z"/><ellipse cx="42" cy="14.5" rx="5.5" ry="3.4"/>' +
        '<path class="l" d="M40 11 L37 3 M38.3 7 L34 5 M42.5 11 L46 3 M44.6 7 L49 5.5"/>' +
        '<path class="l" d="M10 34 L3 41 M14 35 L11 45 M27 35 L35 42 M30 34 L39 39"/>' +
        '<path d="M6 28 L1 25 L5 30 Z"/></g>';
    };
    var sleigh =
      '<svg class="vh-xmas__sleigh" viewBox="0 -1 250 51" aria-hidden="true" focusable="false">' +
        '<path class="l" d="M84 27 Q120 24 150 28 Q175 24 200 28 Q215 24 240 22"/>' +
        '<circle cx="22" cy="19" r="7.5"/>' +
        // Santa: red suit and hat with white trim, beard, waving arm.
        '<g class="vh-xmas__santa">' +
          '<path class="r" d="M34 26 Q33 12 42 11.5 Q51 12 50 26 Z"/>' +
          '<path class="w" d="M34.2 21 L49.8 21 L49.8 23 L34.2 23 Z"/>' +
          '<path class="r arm" d="M47 15 L55 6.5 L57.6 8.6 L49.6 17.6 Z"/><circle class="w" cx="57" cy="6.6" r="2.2"/>' +
          '<circle class="s" cx="42" cy="9.6" r="3.8"/>' +
          '<path class="w" d="M38.2 9.6 Q38.6 17.8 42 18.4 Q45.4 17.8 45.8 9.6 Q42 12.4 38.2 9.6 Z"/>' +
          '<path class="r" d="M38.6 7 Q40 1 45 0.6 Q49.5 1 51 5.2 L47.6 6.6 Q46 4.2 45.6 7 Z"/>' +
          '<path class="w" d="M38 6.4 L46.2 6.4 L46.2 8.2 L38 8.2 Z"/><circle class="w" cx="51" cy="5.6" r="1.8"/>' +
        '</g>' +
        '<path d="M8 21 Q10 38 30 38 L70 38 Q79 38 81 29 L84 20 L71 25 L20 25 Z"/>' +
        '<path class="l" d="M2 44 L72 44 Q86 44 88 34 M22 38 L22 44 M58 38 L58 44"/>' +
        REINDEER(96) + REINDEER(148) + REINDEER(200) +
      '</svg>';
    var tree = function (x, s, o) {
      return '<g transform="translate(' + x + ' ' + (120 - 120 * s) + ') scale(' + s + ')" opacity="' + o + '">' +
        '<path d="M30 0 L44 28 L37 28 L52 56 L43 56 L60 92 L0 92 L17 56 L8 56 L23 28 L16 28 Z"/>' +
        '<rect x="26" y="92" width="8" height="12"/></g>';
    };
    var trees =
      '<svg class="vh-xmas__trees" viewBox="0 0 560 120" preserveAspectRatio="xMaxYMax meet" aria-hidden="true" focusable="false">' +
        tree(20, .55, .5) + tree(70, .8, .7) + tree(140, .62, .55) + tree(200, 1, .9) + tree(275, .7, .6) +
        tree(335, .9, .8) + tree(410, .58, .5) + tree(460, .78, .7) +
        '<path class="vh-xmas__star" d="M230 2 L233 10 L241 10 L234.5 15 L237 23 L230 18 L223 23 L225.5 15 L219 10 L227 10 Z" transform="translate(0 -4)"/>' +
      '</svg>';
    var snow = '';
    for (var i = 0; i < 22; i++) {
      snow += '<i style="left:' + (Math.random() * 100).toFixed(1) + '%;--d:' + (7 + Math.random() * 7).toFixed(1) + 's;--s:' +
        (2 + Math.random() * 2.5).toFixed(1) + 'px;animation-delay:-' + (Math.random() * 12).toFixed(1) + 's"></i>';
    }
    var stars = '';
    for (var j = 0; j < 12; j++) {
      stars += '<b style="left:' + (Math.random() * 100).toFixed(1) + '%;top:' + (Math.random() * 70).toFixed(1) + '%;animation-delay:-' + (Math.random() * 4).toFixed(1) + 's"></b>';
    }
    bar.innerHTML =
      '<div class="vh-xmas" aria-hidden="true">' + stars + '<div class="vh-xmas__snow">' + snow + '</div>' + trees +
        '<div class="vh-xmas__fly">' + sleigh + '<span class="vh-xmas__trail"></span></div></div>' +
      '<div class="vh-notice__in">' +
        '<div class="vh-notice__copy">' +
          '<span class="vh-notice__tag">Festive season</span>' +
          '<p class="vh-notice__head">We&rsquo;re self-service from Sat 19 Dec to Sun 3 Jan.</p>' +
          '<p class="vh-notice__txt">Desks and private offices stay open with digital access, and you can still book a desk online. ' +
            'There&rsquo;s no front-desk support, printing or other services, and boardrooms are closed. ' +
            'Need help? WhatsApp Astrid on 063&nbsp;260&nbsp;3513, or <a href="#astrid" class="vh-notice__chat">chat to her here</a>. We&rsquo;re back on <b>Monday 4 January 2027</b>.</p>' +
          '<p class="vh-notice__wish">Wishing you and your family a blessed festive season.</p>' +
        '</div>' +
        '<div class="vh-notice__cta">' +
          '<a class="vh-notice__btn vh-notice__btn--wa" href="' + astridWa + '" target="_blank" rel="noopener">WhatsApp Astrid</a>' +
          '<a class="vh-notice__btn vh-notice__btn--ghost" href="/hot-desk-stellenbosch">Book a desk</a>' +
        '</div>' +
      '</div>' +
      '<button type="button" class="vh-notice__x" aria-label="Dismiss this notice">&times;</button>';
    d.body.insertBefore(bar, d.body.firstChild);

    /* The banner sits at the top of the page and scrolls away; the fixed nav rides
       just below it until it has gone, then sticks to the top as normal. */
    var h = 0;
    function place() {
      h = bar.offsetHeight;
      d.documentElement.style.setProperty('--vh-notice-h', h + 'px');
      onScroll();
    }
    function onScroll() {
      d.documentElement.style.setProperty('--vh-notice-top', Math.max(0, h - (w.scrollY || 0)) + 'px');
    }
    place();
    d.body.classList.add('vh-notice-on');
    var onResize = function () { if (bar.isConnected) place(); };
    w.addEventListener('resize', onResize);
    w.addEventListener('scroll', onScroll, { passive: true });
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { bar.classList.add('is-in'); place(); });
    });
    // Opens Astrid's web chat; on a page without the widget, falls back to WhatsApp.
    $('.vh-notice__chat', bar).addEventListener('click', function (e) {
      e.preventDefault();
      if (w.VHAstrid && w.VHAstrid.open) {
        if ((w.scrollY || 0) < h) { w.scrollTo(0, h); onScroll(); } // give the chat the full screen
        w.VHAstrid.open();
      }
      else w.open(astridWa, '_blank', 'noopener');
    });
    $('.vh-notice__x', bar).addEventListener('click', function () {
      bar.classList.remove('is-in');
      d.body.classList.remove('vh-notice-on');
      d.documentElement.style.removeProperty('--vh-notice-h');
      d.documentElement.style.removeProperty('--vh-notice-top');
      w.removeEventListener('resize', onResize);
      w.removeEventListener('scroll', onScroll);
      try { sessionStorage.setItem(KEY, '1'); } catch (e) {}
      setTimeout(function () { if (bar.parentNode) bar.parentNode.removeChild(bar); }, 400);
    });
  }

  /* ---------- 50% off coworking promo banner ----------
     No end date. Stays up while the 15-desk offer is on the site. */
  function mountPromo() {
    var PROMO_PATH = '/hot-desk-stellenbosch';
    var PROMO_KEY  = 'vh-promo-50-off';

    if (location.pathname.indexOf(PROMO_PATH) === 0) return;
    // Never on application flows: the bar sits over their fixed Continue/Submit buttons.
    if (/^\/(apply-|admin)/.test(location.pathname)) return;
    if (d.body.hasAttribute('data-no-promo')) return;
    if ($('.vh-promo')) return;
    try { if (localStorage.getItem(PROMO_KEY) === '1') return; } catch (e) {}

    var bar = el('div', 'vh-promo');
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', '50% off coworking offer');
    bar.innerHTML =
      '<div class="vh-promo__in">' +
        '<span class="vh-promo__tag">50% off</span>' +
        '<span class="vh-promo__txt"><b>50% off coworking for 12 months.</b> Only 15 desks, from <i>R1&nbsp;500</i>/mo excl. VAT.</span>' +
        '<a class="vh-promo__cta" href="' + PROMO_PATH + '">Sign up</a>' +
      '</div>' +
      '<button class="vh-promo__x" aria-label="Dismiss this offer">&times;</button>';
    d.body.appendChild(bar);
    d.body.classList.add('vh-promo-on');
    var syncPromoPad = function () {
      if (!d.body.classList.contains('vh-promo-on') || !bar.isConnected) {
        d.body.style.removeProperty('--vh-promo-h');
        return;
      }
      d.body.style.setProperty('--vh-promo-h', Math.ceil(bar.getBoundingClientRect().height) + 'px');
    };
    syncPromoPad();
    w.addEventListener('resize', syncPromoPad, { passive: true });

    requestAnimationFrame(function () {
      requestAnimationFrame(function () { bar.classList.add('is-in'); });
    });

    $('.vh-promo__x', bar).addEventListener('click', function () {
      bar.classList.remove('is-in');
      d.body.classList.remove('vh-promo-on');
      d.body.style.removeProperty('--vh-promo-h');
      try { localStorage.setItem(PROMO_KEY, '1'); } catch (e) {}
      setTimeout(function () { if (bar.parentNode) bar.parentNode.removeChild(bar); }, 500);
    });
  }

  /* ---------- page transitions ---------- */
  function transitions() {
    d.body.classList.add('vh-page');
    requestAnimationFrame(function () { requestAnimationFrame(function () { d.body.classList.add('vh-ready'); }); });
    w.addEventListener('pageshow', function (e) { if (e.persisted) d.body.classList.remove('vh-leaving'); });
    /* Cross-document view transitions handle the fade (@view-transition). No click delay. */
  }

  /* ---------- scroll progress + glow ---------- */
  function progress() {
    /* Replaced by the scroll-driven gold vine line (CSS animation-timeline: scroll(root)).
       Do not attach a scroll listener that writes width. */
    if (d.querySelector('.vh-vine-line')) return;
    // Only where the homepage effects stylesheet is loaded: elsewhere the vine and its leaf
    // markers would render unstyled (large black leaf shapes on pricing/accommodation).
    if (!d.querySelector('link[href*="vh-fx.css"]')) return;
    var line = el('div', 'vh-vine-line');
    line.setAttribute('aria-hidden', 'true');
    line.innerHTML = '<span class="vh-vine-line__fill"></span>';
    d.body.appendChild(line);
    // Leaf nodes: anchored to page sections so each pops as its section scrolls into view (CSS view()).
    var leaf = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 1 C13 4 14 10 8 15 C2 10 3 4 8 1Z"/></svg>';
    ['#finder', '#gallery', '#spaces', '#stay', '#reviews', '#interest'].forEach(function (sel, i) {
      var s = d.querySelector(sel);
      if (!s) return;
      var n = d.createElement('span');
      n.className = 'vh-vine-node' + (i % 2 ? ' vh-vine-node--alt' : '');
      n.setAttribute('aria-hidden', 'true');
      n.innerHTML = leaf;
      s.appendChild(n);
    });
  }
  function glow() {
    if (!fine || reduced) return;
    var g = el('div', 'vh-glow'); d.body.appendChild(g);
    var x = w.innerWidth / 2, y = w.innerHeight / 2, tx = x, ty = y, on = false;
    d.addEventListener('mousemove', function (e) { tx = e.clientX; ty = e.clientY; if (!on) { on = true; d.body.classList.add('vh-glow-on'); } }, { passive: true });
    d.addEventListener('mouseleave', function () { on = false; d.body.classList.remove('vh-glow-on'); });
    (function loop() { x += (tx - x) * .12; y += (ty - y) * .12; g.style.transform = 'translate(' + x + 'px,' + y + 'px)'; requestAnimationFrame(loop); })();
  }

  /* ---------- anchors with header offset ---------- */
  function anchors() {
    d.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href^="#"], a[href^="/#"]'); if (!a) return;
      var href = a.getAttribute('href'); var hash = href.indexOf('#') >= 0 ? href.slice(href.indexOf('#')) : '';
      if (href.charAt(0) === '/' && path !== '/') return;
      if (!hash || hash === '#') return;
      var t = $(hash); if (!t) return;
      e.preventDefault();
      var node = t;
      while (node) {
        if (node.tagName === 'DETAILS') node.open = true;
        node = node.parentElement;
      }
      if (t.tagName !== 'DETAILS') {
        var inner = t.querySelector(':scope > details.hd-collapse');
        if (inner) inner.open = true;
      }
      var off = (d.body.getAttribute('data-anchor-offset') | 0) || 96;
      if (d.body.classList.contains('vh-notice-on')) {
        var noticeH = parseFloat(getComputedStyle(d.documentElement).getPropertyValue('--vh-notice-h'));
        if (noticeH) off += noticeH;
      }
      w.scrollTo({ top: t.getBoundingClientRect().top + w.scrollY - off, behavior: reduced ? 'auto' : 'smooth' });
      var nav = $('#vh-nav'); if (nav) nav.classList.remove('is-open');
    });
  }

  /* ---------- reveal / words / counters ---------- */
  function countLabel(c) {
    var end = parseFloat(c.getAttribute('data-count')), dec = (c.getAttribute('data-decimals') | 0), suf = c.getAttribute('data-suffix') || '', pre = c.getAttribute('data-prefix') || '';
    return pre + end.toFixed(dec) + suf;
  }
  function reveal() {
    var els = $$('.reveal, .reveal-stagger, .mask-reveal, .vh-words');
    var cnt = $$('[data-count]');
    if (!('IntersectionObserver' in w) || reduced) { els.forEach(function (e) { e.classList.add('in'); }); cnt.forEach(function (c) { c.textContent = countLabel(c); }); return; }
    // Decode images inside an element before its entrance runs, so the animation never waits on a decode.
    function decoded(elm) {
      var imgs = elm.matches('img') ? [elm] : [].slice.call(elm.querySelectorAll('img'));
      var jobs = imgs.filter(function (im) { return im.decode && !im.complete; }).map(function (im) { return im.decode().catch(function () {}); });
      if (!jobs.length) return Promise.resolve();
      return Promise.race([Promise.all(jobs), new Promise(function (r) { setTimeout(r, 400); })]);
    }
    // Start entrances only once the element is inside the visible band: the fixed 50%-off promo bar
    // covers the bottom ~140px on phones, and a +20% margin started (and finished) reveals below it.
    var promoH = 0;
    try { promoH = parseFloat(getComputedStyle(d.body).getPropertyValue('--vh-promo-h')) || 0; } catch (e) {}
    if (!promoH && $('.vh-promo') && d.body.classList.contains('vh-promo-on')) promoH = $('.vh-promo').getBoundingClientRect().height;
    var inset = Math.round((promoH ? promoH + 16 : 24) + (w.innerWidth < 1024 ? w.innerHeight * .2 : 40));
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        io.unobserve(en.target);
        var elm = en.target;
        decoded(elm).then(function () { elm.classList.add('in'); });
      });
    }, { rootMargin: '0px 0px -' + inset + 'px 0px', threshold: 0 });
    els.forEach(function (e) { io.observe(e); });
    setTimeout(function () { els.forEach(function (e) { e.classList.add('in'); }); }, 8000);
    var io2 = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return; io2.unobserve(en.target);
        var c = en.target, end = parseFloat(c.getAttribute('data-count')), dec = (c.getAttribute('data-decimals') | 0), suf = c.getAttribute('data-suffix') || '', pre = c.getAttribute('data-prefix') || '';
        var t0 = null, dur = 1600;
        (function step(ts) { if (!t0) t0 = ts; var p = Math.min(1, (ts - t0) / dur); p = 1 - Math.pow(1 - p, 3); c.textContent = pre + (end * p).toFixed(dec) + suf; if (p < 1) requestAnimationFrame(step); else c.setAttribute('data-counted', '1'); })(performance.now());
      });
    }, { threshold: 0.5 });
    cnt.forEach(function (c) { io2.observe(c); });
    setTimeout(function () { cnt.forEach(function (c) { if (c.getAttribute('data-counted') !== '1') c.textContent = countLabel(c); }); }, 2500);
  }
  function words() {
    $$('.vh-words').forEach(function (h) {
      if (h.getAttribute('data-split') === '1') return; h.setAttribute('data-split', '1');
      var html = '';
      Array.prototype.forEach.call(h.childNodes, function (n) {
        if (n.nodeType === 3) { html += n.textContent.split(/(\s+)/).map(function (t) { return /^\s+$/.test(t) ? ' ' : (t ? '<span class="w"><span>' + t + '</span></span>' : ''); }).join(''); }
        else if (n.nodeName === 'BR') html += '<br>';
        else { var inner = n.textContent.split(/(\s+)/).map(function (t) { return /^\s+$/.test(t) ? ' ' : (t ? '<span class="w"><span>' + t + '</span></span>' : ''); }).join(''); var c = n.cloneNode(false); c.innerHTML = inner; html += c.outerHTML; }
      });
      h.innerHTML = html;
      var i = 0; $$('.w > span', h).forEach(function (s) { s.style.transitionDelay = (i++ * 70) + 'ms'; });
    });
  }

  /* ---------- magnetic buttons + tilt + parallax ---------- */
  function magnetic() {
    if (!fine || reduced) return;
    $$('.btn').forEach(function (b) {
      b.addEventListener('mousemove', function (e) {
        var r = b.getBoundingClientRect(); var dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
        b.style.setProperty('--mx', ((e.clientX - r.left) / r.width * 100) + '%'); b.style.setProperty('--my', ((e.clientY - r.top) / r.height * 100) + '%');
        b.style.transform = 'translate(' + dx * .18 + 'px,' + (dy * .18 - 2) + 'px)';
      });
      b.addEventListener('mouseleave', function () { b.style.transform = ''; });
    });
  }
  function tilt() {
    if (!fine || reduced) return;
    $$('[data-tilt]').forEach(function (c) {
      if (getComputedStyle(c).position === 'static') c.style.position = 'relative';
      if (!$('.tilt-shine', c)) c.appendChild(el('span', 'tilt-shine'));
      var max = parseFloat(c.getAttribute('data-tilt')) || 6;
      c.addEventListener('mousemove', function (e) {
        var r = c.getBoundingClientRect(); var px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
        c.classList.add('is-tilting');
        c.style.transform = 'perspective(900px) rotateX(' + ((.5 - py) * max) + 'deg) rotateY(' + ((px - .5) * max) + 'deg) translateY(-4px)';
        c.style.setProperty('--sx', (px * 100) + '%'); c.style.setProperty('--sy', (py * 100) + '%');
      });
      c.addEventListener('mouseleave', function () { c.classList.remove('is-tilting'); c.style.transform = ''; });
    });
  }
  function parallax() {
    var items = $$('[data-parallax]'); if (!items.length || reduced) return;
    if (w.matchMedia && w.matchMedia('(max-width: 1023px), (pointer: coarse)').matches) return;
    var tick = false;
    function upd() {
      tick = false; var vh = w.innerHeight;
      items.forEach(function (it) {
        var r = it.getBoundingClientRect(); if (r.bottom < 0 || r.top > vh) return;
        var sp = parseFloat(it.getAttribute('data-parallax')) || .15; var c = (r.top + r.height / 2) - vh / 2;
        it.style.transform = 'translate3d(0,' + (-c * sp) + 'px,0)';
      });
    }
    w.addEventListener('scroll', function () { if (!tick) { tick = true; requestAnimationFrame(upd); } }, { passive: true }); upd();
  }

  /* ---------- drag scroll ---------- */
  function drag() {
    $$('.vh-drag').forEach(function (s) {
      var down = false, sx = 0, sl = 0, moved = false;
      s.addEventListener('mousedown', function (e) { down = true; moved = false; sx = e.pageX; sl = s.scrollLeft; });
      w.addEventListener('mouseup', function () { down = false; s.classList.remove('is-dragging'); });
      s.addEventListener('mouseleave', function () { down = false; s.classList.remove('is-dragging'); });
      s.addEventListener('mousemove', function (e) { if (!down) return; var dx = e.pageX - sx; if (Math.abs(dx) > 4) { moved = true; s.classList.add('is-dragging'); } s.scrollLeft = sl - dx; });
      s.addEventListener('click', function (e) { if (moved) { e.preventDefault(); e.stopPropagation(); } }, true);
      var prev = $('[data-drag-prev="' + s.id + '"]'), next = $('[data-drag-next="' + s.id + '"]');
      if (prev) prev.addEventListener('click', function () { s.scrollBy({ left: -s.clientWidth * .8, behavior: 'smooth' }); });
      if (next) next.addEventListener('click', function () { s.scrollBy({ left: s.clientWidth * .8, behavior: 'smooth' }); });
    });
  }

  /* ---------- lightbox ---------- */
  function lightbox() {
    var items = $$('[data-lightbox]'); if (!items.length) return;
    var lb = el('div', 'vh-lightbox'); lb.setAttribute('role', 'dialog'); lb.setAttribute('aria-modal', 'true');
    lb.innerHTML = '<button class="vh-lightbox__close" aria-label="Close">&times;</button><button class="vh-lightbox__nav vh-lightbox__prev" aria-label="Previous">&#8249;</button><img alt=""><button class="vh-lightbox__nav vh-lightbox__next" aria-label="Next">&#8250;</button><div class="vh-lightbox__cap"></div>';
    d.body.appendChild(lb);
    var img = $('img', lb), cap = $('.vh-lightbox__cap', lb), i = 0;
    function show(n) { i = (n + items.length) % items.length; var it = items[i]; var im = it.tagName === 'IMG' ? it : $('img', it); img.src = it.getAttribute('data-lightbox') || im.currentSrc || im.src; img.alt = im.alt; cap.textContent = im.alt; }
    function open(n) { show(n); lb.classList.add('is-open'); d.body.style.overflow = 'hidden'; }
    function close() { lb.classList.remove('is-open'); d.body.style.overflow = ''; }
    items.forEach(function (it, n) { it.style.cursor = 'zoom-in'; it.addEventListener('click', function (e) { e.preventDefault(); open(n); }); });
    $('.vh-lightbox__close', lb).addEventListener('click', close);
    $('.vh-lightbox__prev', lb).addEventListener('click', function () { show(i - 1); });
    $('.vh-lightbox__next', lb).addEventListener('click', function () { show(i + 1); });
    lb.addEventListener('click', function (e) { if (e.target === lb) close(); });
    d.addEventListener('keydown', function (e) { if (!lb.classList.contains('is-open')) return; if (e.key === 'Escape') close(); if (e.key === 'ArrowLeft') show(i - 1); if (e.key === 'ArrowRight') show(i + 1); });
  }

  /* ---------- countdown ---------- */
  function countdown() {
    $$('[data-countdown]').forEach(function (c) {
      var t = new Date(c.getAttribute('data-countdown')).getTime(); if (isNaN(t)) return;
      // Expired countdown (e.g. student "Exam season starts in" 26 Oct): hide it and its label instead of showing zeros.
      if (t <= Date.now() && c.hasAttribute('data-countdown-hide-expired')) {
        var wrap = c.parentElement;
        if (wrap && wrap.querySelectorAll('[data-countdown]').length === 1 && wrap.children.length <= 2) wrap.hidden = true;
        else c.hidden = true;
        return;
      }
      if (c.hasAttribute('data-countdown-hide-expired') && c.parentElement) c.parentElement.hidden = false;
      c.innerHTML = '<div><b data-d>0</b><small>days</small></div><div><b data-h>0</b><small>hrs</small></div><div><b data-m>0</b><small>min</small></div><div><b data-s>0</b><small>sec</small></div>';
      var nodes = { d: $('[data-d]', c), h: $('[data-h]', c), m: $('[data-m]', c), s: $('[data-s]', c) };
      var timer = null;
      // Only touch the DOM when a value actually changes (text-node replacement forced layout every second).
      function set(n, v) { v = String(v); if (n && n.textContent !== v) n.textContent = v; }
      function tick() {
        var diff = Math.max(0, t - Date.now()); var s = Math.floor(diff / 1000);
        set(nodes.d, Math.floor(s / 86400)); set(nodes.h, Math.floor(s % 86400 / 3600)); set(nodes.m, Math.floor(s % 3600 / 60)); set(nodes.s, s % 60);
        if (diff === 0 && timer) { clearInterval(timer); timer = null; }
      }
      tick();
      if (t > Date.now()) timer = setInterval(tick, 1000);
    });
  }

  /* ---------- billing toggle (monthly / annual) ---------- */
  function toggles() {
    $$('[data-toggle-group]').forEach(function (g) {
      var btns = $$('button', g), scope = g.getAttribute('data-toggle-group');
      btns.forEach(function (b) { b.addEventListener('click', function () {
        btns.forEach(function (x) { x.classList.remove('on'); }); b.classList.add('on');
        var mode = b.getAttribute('data-mode');
        $$('[data-price][data-scope="' + scope + '"]').forEach(function (p) {
          var base = parseFloat(p.getAttribute('data-price')); var v = mode === 'annual' ? Math.round(base * .9) : base;
          p.textContent = R(v);
        });
        $$('[data-mode-text][data-scope="' + scope + '"]').forEach(function (t) { t.textContent = t.getAttribute('data-' + mode); });
      }); });
    });
  }

  /* ---------- live status chip ---------- */
  function status() {
    $$('[data-open-status]').forEach(function (s) {
      var now = new Date(); var day = now.getDay(), h = now.getHours() + now.getMinutes() / 60;
      // Festive self-service: no front desk 19 Dec 2026 00:00 to 4 Jan 2027 00:00 SAST.
      var t = Date.now();
      var holiday = t >= Date.parse('2026-12-19T00:00:00+02:00') && t < Date.parse('2027-01-04T00:00:00+02:00');
      var open = !holiday && (day >= 1 && day <= 5 && h >= 8 && h < 17);
      s.innerHTML = '<span class="dot" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:' + (open ? '#8A9A5B' : '#C9A24B') + ';box-shadow:0 0 0 4px ' + (open ? 'rgba(138,154,91,.25)' : 'rgba(201,162,75,.25)') + ';margin-right:.5rem"></span>' + (open ? 'Front desk open now' : holiday ? 'Self-service until 4 Jan · members 24/7' : 'Front desk closed · members 24/7');
    });
  }

  /* ---------- PLAN FINDER ---------- */
  var PLANS = {
    moment: { n: 'Village Moment', p: 'R60', u: '/ hour excl. VAT', f: ['Any hot desk, pay as you need', 'Power and fast Wi-Fi', 'Coffee included'], cta: ['Book an hour', '/hot-desk-stellenbosch?option=hour#book'] },
    drifter: { n: 'Village Drifter', p: 'R150', u: '/ half day excl. VAT', f: ['4 hours at any hot desk', 'Power and fast Wi-Fi', 'Coffee included'], cta: ['Book a half day', '/hot-desk-stellenbosch?option=half#book'] },
    nomad: { n: 'Village Nomad', p: 'R250', u: '/ day excl. VAT', f: ['Any hot desk, business hours', 'Fast Wi-Fi, printing at member rates', 'Coffee included, Village Table discounts'], cta: ['Book a day', '/hot-desk-stellenbosch?option=day#book'] },
    wanderer: { n: 'Village Wanderer', p: '<s>R1 000</s> R700', u: '/ month excl. VAT · 5 days · 30% off for 12 months', f: ['5 desk days a month (R140 a day)', 'No minimum commitment', 'Any hot desk, priority booking', 'Member rates on boardrooms'], cta: ['Sign up', '/hot-desk-stellenbosch?plan=wanderer#book'] },
    visitor: { n: 'Village Visitor', p: '<s>R1 600</s> R1 120', u: '/ month excl. VAT · 10 days · 30% off for 12 months', f: ['10 desk days a month (R112 a day)', 'No minimum commitment', 'Pick your favourite seat', 'Member rates on boardrooms'], cta: ['Sign up', '/hot-desk-stellenbosch?plan=visitor#book'] },
    local: { n: 'Village Local', p: '<s>R3 000</s> R1 500', u: '/ month excl. VAT · unlimited · 50% off for 12 months', f: ['Unlimited weekdays, any hot desk', 'Printing credits, community perks', 'Member rates on boardrooms'], cta: ['Sign up', '/hot-desk-stellenbosch?plan=local#book'] },
    resident: { n: 'Village Resident', p: '<s>R3 500</s> R1 750', u: '/ month excl. VAT · dedicated desk · 50% off for 12 months', f: ['A desk that is yours, leave your setup', '24/7 tag access', 'Printing credits, member rates on boardrooms'], cta: ['Sign up', '/hot-desk-stellenbosch?plan=resident#book'] },
    o12: { n: 'Village Personal Office', p: 'R8 100', u: '/ month, excl VAT · 2 seats · 3-month minimum, then month-to-month', f: ['Furnished, move-in ready', '24/7 secure access, dedicated Wi-Fi', 'Cleaning, printing credits, reception'], cta: ['Enquire about this office', wa("I'm interested in the Village Personal Office (2 seater)")] },
    o4: { n: 'Village Team Office', p: 'R15 070', u: '/ month, excl VAT · 4 seats · 3-month minimum, then month-to-month', f: ['Dedicated high-speed Wi-Fi', 'Lounge access, meeting room credits', 'Premium coffee service'], cta: ['Enquire about this office', wa("I'm interested in the Village Team Office (4 seater)")] },
    o6: { n: 'Village Executive Office', p: 'R22 630', u: '/ month, excl VAT · 6 seats · 3-month minimum, then month-to-month', f: ['Spacious private suite', 'All utilities and amenities included', 'Dedicated team concierge'], cta: ['Enquire about this office', wa("I'm interested in the Village Executive Office (6 seater)")] },
    big: { n: 'Combined offices', p: 'On quote', u: 'for 7+ people', f: ['Two adjoining offices or an office plus dedicated desks', 'Volume pricing for teams of 3+', 'We map it on the floorplan with you'], cta: ['Talk to Christel', wa('Hi Christel, we are a team of 7+ looking at offices at The Village Hub')] },
    va: { n: 'Village Address', p: 'R595', u: '/ month excl. VAT', f: ['Nooitgedacht Village business address', 'Mail and parcels, same-day WhatsApp photo', '1 hot desk day a month, directory listing'], cta: ['Apply for Village Address', '/apply-virtual-office?plan=address'] },
    vv: { n: 'Village Virtual', p: 'R1 095', u: '/ month excl. VAT', f: ['Everything in Village Address', 'Local phone number forwarded to your mobile', '2 desk days, 1 boardroom hour, mail forwarding'], cta: ['Apply for Village Virtual', '/apply-virtual-office?plan=virtual'] },
    vp: { n: 'Village Virtual Pro', p: 'R1 695', u: '/ month excl. VAT', f: ['Everything in Village Virtual', 'Registered CIPC / SARS address included', '3 desk days, 2 boardroom hours, 10% off offices and events'], cta: ['Apply for Virtual Pro', '/apply-virtual-office?plan=pro'] },
    owl: { n: 'Night Owl', p: 'R495', u: '/ month incl. VAT', f: ['Unlimited weekdays 17:00 to 08:00', 'All day weekends and public holidays', 'Wi-Fi, power, coffee, quiet zone'], cta: ['Apply for Night Owl', '/apply-student?plan=night-owl'] },
    s5: { n: 'Student 5-Day', p: 'R350', u: '/ month incl. VAT', f: ['5 study days a month, any day', '24 hours from check-in', 'R70 a day, coffee included'], cta: ['Apply for 5-Day', '/apply-student?plan=5day'] },
    sall: { n: 'Student All-Access', p: 'R895', u: '/ month incl. VAT', f: ['Unlimited 24/7 access incl. weekends', 'Business directory, monthly Branch Out invite', 'Work next to 180+ businesses'], cta: ['Apply for All-Access', '/apply-student?plan=all-access'] },
    chamber: { n: 'Village Chamber', p: 'R350', u: '/ hour excl. VAT · 10 seats', f: ['Presentation screen, whiteboard, fast Wi-Fi', 'Catering from The Village Table on request', 'Half-day and full-day rates available'], cta: ['See free times and book', '/book-boardroom?room=chamber'] },
    board: { n: 'Village Boardroom', p: 'R390', u: '/ hour excl. VAT · 12 seats', f: ['Executive seating, acoustic treatment', 'Large screen, video-call ready', 'Catering from The Village Table on request'], cta: ['See free times and book', '/book-boardroom?room=boardroom'] },
    event: { n: 'Workshop or training day', p: 'On quote', u: 'workshops, training, evenings', f: ['Classroom, U-shape or pods', 'Full A/V, catering, free parking', 'Village Gathering (2h min) or Assembly (4h min)'], cta: ['Request a quote', wa('Workshop or training enquiry')] },
    stay: { n: 'The Village Stay', p: 'Nightly', u: 'boutique studio suites', f: ['Two singles convertible to a king, kitchenette', 'Walk-in shower, Smart TV, fibre', '20% off Village Hub coworking while you stay'], cta: ['See suites and rates', '/accommodation'] }
  };

  function kenInView() {
    if (reduced || !('IntersectionObserver' in w)) return;
    var els = $$('#gallery .img-zoom img, .hd-gallery .img-zoom img');
    if (!els.length) return;
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { en.target.classList.toggle('is-ken', en.isIntersecting); });
    }, { threshold: 0.45, rootMargin: '0px' });
    els.forEach(function (el) { io.observe(el); });
  }

  function planFinder() {
    $$('[data-plan-finder]').forEach(function (root) {
      root.className += ' pf';
      var state = { step: 0, who: null, days: 8, team: 2, vo: null, stu: null, ppl: 8, own: null };
      function render() {
        var steps = state.who === 'stay' ? 1 : (state.who === 'solo' ? 3 : 2);
        var done = state.step >= steps;
        var html = '<div class="pf__steps">' + Array.apply(null, Array(Math.max(steps, 2))).map(function (_, i) { return '<span class="' + (i <= state.step ? 'on' : '') + '"></span>'; }).join('') + '</div>';
        if (state.step === 0) {
          html += '<p class="eyebrow" style="color:var(--vh-gold)">Plan finder · 20 seconds</p><h3 class="pf__q">What brings you to the Hub?</h3><div class="pf__opts">' +
            [['solo', 'A desk for me', 'Freelancer, remote worker, founder'], ['team', 'An office for my team', '1 to 8 people'], ['vo', 'A business address', 'Virtual office, mail, phone'], ['stu', "I'm a student", 'Study plans from R350 incl. VAT'], ['room', 'A boardroom or meeting room', 'Meetings, workshops, training'], ['stay', 'A place to stay', 'Village Stay suites']]
              .map(function (o) { return '<button class="pf__opt' + (state.who === o[0] ? ' on' : '') + '" data-who="' + o[0] + '"><b>' + o[1] + '</b><small>' + o[2] + '</small></button>'; }).join('') + '</div>';
        } else if (!done) {
          if (state.who === 'solo' && state.step === 1) html += '<h3 class="pf__q">How many days a month will you come in?</h3><p class="pf__val">' + state.days + ' <span style="font-size:1rem;color:rgba(248,241,229,.6)">days</span></p><input class="pf__range" type="range" min="1" max="22" value="' + state.days + '" data-days aria-label="Days per month">';
          if (state.who === 'solo' && state.step === 2) html += '<h3 class="pf__q">Any seat, or your own desk?</h3><div class="pf__opts">' + [['any', 'Any seat is fine', 'I travel light'], ['own', 'My own desk, 24/7', 'Two screens, my chair, my coffee mug']].map(function (o) { return '<button class="pf__opt" data-own="' + o[0] + '"><b>' + o[1] + '</b><small>' + o[2] + '</small></button>'; }).join('') + '</div>';
          if (state.who === 'team') html += '<h3 class="pf__q">How many people?</h3><p class="pf__val">' + state.team + (state.team >= 8 ? '+' : '') + '</p><input class="pf__range" type="range" min="1" max="8" value="' + state.team + '" data-team aria-label="Team size">';
          if (state.who === 'vo') html += '<h3 class="pf__q">What does your business need?</h3><div class="pf__opts">' + [['va', 'An address and my mail handled', 'Website, invoices, Google profile'], ['vv', 'Address plus a local phone number', 'And a desk when I come to town'], ['vp', 'Registered CIPC / SARS address', 'The full virtual presence']].map(function (o) { return '<button class="pf__opt" data-vo="' + o[0] + '"><b>' + o[1] + '</b><small>' + o[2] + '</small></button>'; }).join('') + '</div>';
          if (state.who === 'stu') html += '<h3 class="pf__q">When do you want to study here?</h3><div class="pf__opts">' + [['owl', 'Evenings and weekends', 'Lectures by day'], ['s5', 'A few days a month', 'When the room is too loud'], ['sall', 'Every day', 'Postgrad, honours, thesis']].map(function (o) { return '<button class="pf__opt" data-stu="' + o[0] + '"><b>' + o[1] + '</b><small>' + o[2] + '</small></button>'; }).join('') + '</div>';
          if (state.who === 'room') html += '<h3 class="pf__q">How many people are you hosting?</h3><p class="pf__val">' + state.ppl + (state.ppl >= 40 ? '+' : '') + '</p><input class="pf__range" type="range" min="2" max="40" value="' + state.ppl + '" data-ppl aria-label="People">';
          html += '<div class="pf__nav"><button class="pf__back" data-back>← Back</button>' + ((state.who === 'solo' && state.step === 1) || state.who === 'team' || state.who === 'room' ? '<button class="btn btn-gold btn-sm" data-next>Show my plan →</button>' : '') + '</div>';
        } else {
          var rec = recommend();
          var p = PLANS[rec[0]], a = PLANS[rec[1]];
          html += '<p class="eyebrow" style="color:var(--vh-gold)">Our recommendation</p><div class="pf__result"><div class="pf__card"><span class="eyebrow" style="color:var(--vh-sage-deep)">Best fit</span><h4>' + p.n + '</h4><p class="pf__price">' + p.p + ' <span style="font-size:.9rem;font-family:Inter,sans-serif;font-weight:500;color:rgba(31,29,26,.6)">' + p.u + '</span></p><ul>' + p.f.map(function (f) { return '<li>' + f + '</li>'; }).join('') + '</ul><a class="btn btn-bark" style="margin-top:1.25rem;width:100%" href="' + p.cta[1] + '">' + p.cta[0] + '</a></div>' +
            '<div><div class="pf__alt"><h5>Why this one</h5><p>' + rec[2] + '</p></div>' + (a ? '<div class="pf__alt" style="margin-top:.75rem"><h5>Also consider</h5><p><b style="color:#fff">' + a.n + '</b> · ' + a.p + ' ' + a.u + '. <a href="' + a.cta[1] + '" style="color:var(--vh-gold);text-decoration:underline">' + a.cta[0] + '</a></p></div>' : '') +
            '<div class="pf__nav"><button class="pf__back" data-restart>↺ Start again</button><a class="btn btn-ghost btn-sm" href="' + wa('Hi Christel, the plan finder suggested ' + p.n + ' for me. Can we chat?') + '">Ask Christel</a></div></div></div>';
        }
        var bind = function () {
        $$('[data-who]', root).forEach(function (b) { b.addEventListener('click', function () { state.who = b.getAttribute('data-who'); state.step = 1; render(); }); });
        $$('[data-own]', root).forEach(function (b) { b.addEventListener('click', function () { state.own = b.getAttribute('data-own'); state.step = 3; render(); }); });
        $$('[data-vo]', root).forEach(function (b) { b.addEventListener('click', function () { state.vo = b.getAttribute('data-vo'); state.step = 2; render(); }); });
        $$('[data-stu]', root).forEach(function (b) { b.addEventListener('click', function () { state.stu = b.getAttribute('data-stu'); state.step = 2; render(); }); });
        var r = $('input[type=range]', root); if (r) r.addEventListener('input', function () { var v = parseInt(r.value, 10); if (r.hasAttribute('data-days')) state.days = v; if (r.hasAttribute('data-team')) state.team = v; if (r.hasAttribute('data-ppl')) state.ppl = v; var val = $('.pf__val', root); if (val) val.innerHTML = v + (r.hasAttribute('data-days') ? ' <span style="font-size:1rem;color:rgba(248,241,229,.6)">days</span>' : ((r.hasAttribute('data-team') && v >= 8) || (r.hasAttribute('data-ppl') && v >= 40) ? '+' : '')); });
        var nx = $('[data-next]', root); if (nx) nx.addEventListener('click', function () { state.step += 1; render(); });
        var bk = $('[data-back]', root); if (bk) bk.addEventListener('click', function () { state.step = Math.max(0, state.step - 1); render(); });
        var rs = $('[data-restart]', root); if (rs) rs.addEventListener('click', function () { state.step = 0; state.who = null; render(); });
        if (fine && !reduced) magnetic();
        };
        var first = !root.getAttribute('data-ready');
        var paint = function () {
          root.innerHTML = html;
          root.setAttribute('data-ready', '1');
          root.classList.remove('pf--out');
          if (!reduced && !first) root.classList.add('pf--in');
          bind();
        };
        if (!first && !reduced) {
          root.classList.remove('pf--in');
          root.classList.add('pf--out');
          setTimeout(paint, 150);
        } else paint();
      }
      function recommend() {
        if (state.who === 'solo') {
          if (state.own === 'own') return ['resident', 'local', 'You want to leave your setup and walk in at 06:00 or 22:00. Only the dedicated desk gives you both: R1 750 a month on the 50% offer, R250 more than unlimited any-desk.'];
          var dd = state.days;
          if (dd <= 2) return ['nomad', 'drifter', dd + ' day' + (dd > 1 ? 's' : '') + ' a month is cheapest as day passes: ' + R(dd * 250) + ' versus R700 for the 5-day plan on the current offer.'];
          if (dd <= 5) return ['wanderer', 'nomad', 'At ' + dd + ' days the 5-day plan works out to R140 a day on the current offer (30% off for 12 months), well below the R250 day pass.'];
          if (dd <= 10) return ['visitor', 'wanderer', dd + ' days a month costs ' + R(dd * 250) + ' in day passes. Visitor gives you 10 days for R1 120 on the current offer, so R112 a day.'];
          if (dd <= 15) return ['local', 'visitor', 'Above 10 days, unlimited any-desk at R1 500 a month (50% off for 12 months) beats stacking day passes (' + R(dd * 250) + '), and you stop counting.'];
          return ['resident', 'local', 'At ' + dd + ' days you are here most of the month. For R250 more than unlimited (R1 750 a month on the 50% offer), a dedicated desk means you never pack up.'];
        }
        if (state.who === 'team') {
          var t = state.team;
          if (t <= 2) return ['o12', 'resident', 'A 2 seater at R8 100 excl VAT gives you a door, 24/7 access and a business address. Two dedicated desks would be R3 500 on the current offer, without the door. Private offices are a 3-month minimum, then month-to-month.'];
          if (t === 3) return ['o4', 'o6', 'There is no 3-seater. Three people take the 4-seater Village Team Office at R15 070 excl VAT, with room for one more. Private offices are a 3-month minimum, then month-to-month.'];
          if (t === 4) return ['o4', 'o6', 'Four seats, dedicated Wi-Fi and meeting room credits. The 6-seater buys growing room. Private offices are a 3-month minimum, then month-to-month.'];
          if (t <= 6) return ['o6', 'o4', 'The Village Executive Office seats six comfortably with a team concierge.'];
          return ['big', 'o6', 'Above six we combine adjoining offices or add dedicated desks next door. Christel will map it on the floorplan with you.'];
        }
        if (state.who === 'vo') {
          if (state.vo === 'va') return ['va', 'vv', 'Address, mail handling with same-day WhatsApp photos and one desk day. Everything a home-based business needs to look established.'];
          if (state.vo === 'vv') return ['vv', 'vp', 'The local number forwarded to your mobile plus two desk days and a boardroom hour is the best balance for most businesses.'];
          return ['vp', 'vv', 'Pro includes the registered CIPC and SARS address. On Address and Virtual it is a R250/month excl. VAT add-on with a 12-month minimum. Pro also adds three desk days and two boardroom hours.'];
        }
        if (state.who === 'stu') {
          var m = { owl: ['owl', 's5', 'Night Owl never competes with daytime members, so it is the cheapest unlimited plan we offer.'], s5: ['s5', 'owl', 'Five days for R350 is R70 a day, any day of the week, 24 hours from check-in.'], sall: ['sall', 'owl', 'Unlimited 24/7 with the business directory and a monthly Branch Out invite: a postgrad’s desk two minutes from home.'] };
          return m[state.stu];
        }
        if (state.who === 'room') {
          var n = state.ppl;
          if (n <= 10) return ['chamber', 'board', n + ' people fit the 10-seat Village Chamber at R350 an hour. Members get discounted rates.'];
          if (n <= 12) return ['board', 'event', 'Twelve seats, acoustic treatment and a large screen: the Village Boardroom at R390 an hour.'];
          return ['event', 'board', 'Above 12 people, a workshop or training day in classroom, U-shape or pods with full A/V and catering is the better fit. Quoted per session.'];
        }
        return ['stay', null, 'Five boutique suites steps from your desk, with 20% off coworking while you stay.'];
      }
      render();
    });
  }

  /* ---------- FLOOR EXPLORER ---------- */
  var SPOTS = [
    { id: 'board', t: 'Village Boardroom', x: 1.27, y: 73.7, w: 14.04, h: 24.5, img: '/images/web/village-boardroom.jpg', meta: ['12 seats', 'R390 / hour', 'Video-call ready'], d: 'Executive seating for twelve under acoustic treatment, a large screen and whiteboard. Catering from The Village Table on request. Members get discounted rates.', link: ['Book the Boardroom', '/book-boardroom?room=boardroom'] },
    { id: 'chamber', t: 'Village Chamber', x: 1.27, y: 46.5, w: 14.04, h: 20.6, img: '/images/web/village-chamber.jpg', meta: ['10 seats', 'R350 / hour', 'Presentation screen'], d: 'The ten-seat meeting room where strategy meets synergy. Screen, whiteboard, fast Wi-Fi, and the lawn outside the window.', link: ['Book the Chamber', '/book-boardroom?room=chamber'] },
    { id: 'hot', t: 'Hot desk hall', x: 15.9, y: 26.6, w: 18.1, h: 40.5, img: '/images/web/hotdesks-1.jpg', meta: ['24 desks', 'From R60 / hour', 'Power at every seat'], d: 'The main hall under the timber trusses: twenty-four desks in pods of four, natural light from the arches, and the quiet hum of people getting things done.', link: ['Hot desk plans', '/hot-desk-stellenbosch'] },
    { id: 'focus', t: 'Focus desks', x: 40.9, y: 26.6, w: 8.4, h: 40.5, img: '/images/web/hotdesks-3.jpg', meta: ['12 desks', 'Quiet zone', 'Dedicated desks'], d: 'A quieter run of desks beside the atrium. Village Residents keep their setups here; it is also where students on the Exam Pass settle in for the day.', link: ['Dedicated desk R1 750 (50% off)', '/hot-desk-stellenbosch?plan=resident#book'] },
    { id: 'bar', t: 'Atrium bar seating', x: 61.6, y: 21.3, w: 5.6, h: 51.1, img: '/images/web/hotdesks-4.jpg', meta: ['10 seats', 'Day passes', 'Overlooks the atrium'], d: 'Bar-height seating along the atrium void, looking down into The Foundry. The favourite spot for a half-day pass and a laptop.', link: ['Day pass R250', SB + '/desks'] },
    { id: 'pods', t: 'Private office pods', x: 70, y: 18.6, w: 15.3, h: 49.8, img: '/images/web/office-2.jpg', meta: ['Six offices', '2 to 4 seats', '24/7 access'], d: 'Six glass-fronted offices in the centre of the floor, two to four seats each, with the arched windows behind them. Furnished, cleaned and connected.', link: ['Private offices from R8 100 excl VAT', '/private-offices-stellenbosch'] },
    { id: 'offices', t: 'Private offices, east wing', x: 88.1, y: 2, w: 10.9, h: 96.3, img: '/images/web/offices.jpg', meta: ['Six offices', '2, 4 and 6 seats', '3-month minimum'], d: 'The east wing: a run of private offices from a quiet two-seater to the six-seat Village Executive Office, each with its own door and tag access.', link: ['See the offices', '/private-offices-stellenbosch'] },
    { id: 'office1', t: 'Corner office', x: 25.6, y: 2, w: 14.4, h: 17.9, img: '/images/web/office.jpg', meta: ['Private office', '2, 4, 6 or 8 seats', '3-month minimum'], d: 'A corner office by the main stair. Private offices are 2, 4, 6 and 8 seaters. There is no 3-seater. 3-month minimum, then month-to-month.', link: ['See the offices', '/private-offices-stellenbosch'] },
    { id: 'lounge1', t: 'Members’ lounge', x: 1.27, y: 25.9, w: 14.04, h: 19.9, img: '/images/web/foundry.jpg', meta: ['Soft seating', 'Calls welcome', 'Coffee'], d: 'Sofas, a couple of desks and a round table for the conversations that do not need a boardroom.', link: ['Book a tour', wa("Hi Village Hub, I'd like to book a tour of the coworking space")] },
    { id: 'reception', t: 'Reception', x: 1.27, y: 2, w: 14.04, h: 22.5, img: '/images/web/reception-hub.jpg', meta: ['Front desk', 'Mail desk', 'Printing'], d: 'Where Don signs you in, your virtual office mail lands, and the printer lives. Day passes and tags are issued here.', link: ['Virtual office mail desk', '/virtual-office-stellenbosch'] },
    { id: 'kitchen', t: 'Coffee bar & kitchen', x: 70, y: 2, w: 15.3, h: 11.3, img: '/images/web/kitchen.jpg', meta: ['Filter coffee', 'Fridge, microwave', 'Round tables'], d: 'Bottomless filter coffee, tea, a fridge and microwave, and two round tables that turn into the lunch spot at one o’clock.', link: ['What is included', '/pricing'] },
    { id: 'lounge2', t: 'Atrium lounge', x: 67.2, y: 77, w: 18.1, h: 19.9, img: '/images/web/open-area.jpg', meta: ['Soft seating', 'Events', 'Branch Out'], d: 'The open lounge at the foot of the atrium stair. This is where Branch Out networking evenings and workshops spill out.', link: ['Host an event', '/event-space-stellenbosch'] },
    { id: 'lounge3', t: 'Reading corner', x: 38.4, y: 77, w: 9.7, h: 19.9, img: '/images/web/lobby-stair.jpg', meta: ['Armchairs', 'Quiet', 'Phone calls'], d: 'Two armchairs and a sofa in the corner for a call, a book, or ten minutes away from the screen.', link: ['Explore the gallery', '/#gallery'] }
  ];
  function floor() {
    $$('[data-floor]').forEach(function (root) {
      root.className += ' floor';
      var map = el('div', 'floor__map'); map.innerHTML = '<img src="/the-village-hub-1st-floor.svg" alt="Floorplan of The Village Hub, first floor of The Foundry" width="2528" height="1190" loading="lazy">';
      SPOTS.forEach(function (s) { var b = el('button', 'floor__spot'); b.type = 'button'; b.setAttribute('data-spot', s.id); b.setAttribute('aria-label', s.t); b.style.cssText = 'left:' + s.x + '%;top:' + s.y + '%;width:' + s.w + '%;height:' + s.h + '%'; b.innerHTML = '<span class="floor__pin"></span><span class="floor__label">' + s.t + '</span>'; map.appendChild(b); });
      var panel = el('div', 'floor__panel'); var legend = el('div', 'floor__legend');
      SPOTS.forEach(function (s) { var b = el('button', '', s.t); b.type = 'button'; b.setAttribute('data-spot', s.id); legend.appendChild(b); });
      var side = el('div'); side.appendChild(panel); side.appendChild(legend);
      root.innerHTML = ''; root.appendChild(map); root.appendChild(side);
      function pick(id, scroll) {
        var s = SPOTS.filter(function (x) { return x.id === id; })[0]; if (!s) return;
        $$('[data-spot]', root).forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-spot') === id); });
        panel.innerHTML = '<div class="fade"><img src="' + s.img + '" alt="' + s.t + '" loading="lazy"><div class="floor__panel-body"><h4>' + s.t + '</h4><p>' + s.d + '</p><div class="floor__meta">' + s.meta.map(function (m) { return '<span>' + m + '</span>'; }).join('') + '</div><a class="btn btn-bark btn-sm" style="margin-top:1.1rem" href="' + s.link[1] + '">' + s.link[0] + ' →</a></div></div>';
        if (scroll && w.innerWidth < 1024) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if (fine && !reduced) magnetic();
      }
      $$('[data-spot]', root).forEach(function (b) { b.addEventListener('click', function () { pick(b.getAttribute('data-spot'), true); }); });
      pick('hot', false);
    });
  }

  /* ---------- WhatsApp conversion tracking (once) ---------- */
  function tracking() {
    if (w.__vhWaTracked) return; w.__vhWaTracked = true;
    d.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href*="wa.me"]') : null; if (!a) return;
      try { gtag('event', 'conversion', { 'send_to': 'AW-18265049370/n8xeCNDIuNMcEJqSuoVE', 'value': 1.0, 'currency': 'ZAR' }); } catch (err) {}
    }, true);
  }

  /* ---------- Flow help: desk, day pass, virtual office, boardroom ----------
     A small brand button on the self-service pages. The prefilled WhatsApp
     message names the flow and the step in view. No chatbot. */
  function flowHelp() {
    if (!d.documentElement.hasAttribute('data-vh-flow')) return;
    var root = d.documentElement;

    function flowName() { return root.getAttribute('data-vh-flow') || 'booking'; }
    function shown(el) { return el && !el.closest('[hidden]'); }
    function current() {
      var list = $$('[data-vh-step]').filter(shown);
      var step = { n: '1', name: 'this step' };
      if (!list.length) return step;
      var line = Math.min(280, w.innerHeight * 0.45);
      var best = list[0];
      list.forEach(function (node) {
        if (node.getBoundingClientRect().top <= line) best = node;
      });
      var num = best.querySelector('.step-n');
      step.n = (num && num.textContent.trim()) || best.getAttribute('data-vh-step') || '1';
      step.name = best.getAttribute('data-vh-step-name') || 'this step';
      return step;
    }
    function message() {
      var c = current();
      return 'Hi, I need help with my ' + flowName() + ' (step ' + c.n + ': ' + c.name + ').';
    }
    function track(channel, placement) {
      var c = current();
      try {
        gtag('event', 'need_help', {
          flow: flowName(),
          step: String(c.n),
          step_name: c.name,
          channel: channel,
          placement: placement
        });
      } catch (err) {}
    }

    // The floating "Need help? WhatsApp us" pill was retired: Astrid is the first point of contact.
    // Inline help links next to form errors still use placeIn().

    function placeIn(target) {
      if (!target) return;
      var a = target.querySelector('a.vh-help-inline');
      if (!a) {
        var row = el('p', 'vh-help-inline-row');
        a = el('a', 'vh-help-inline', 'Need help? WhatsApp us');
        a.target = '_blank';
        a.rel = 'noopener';
        row.appendChild(a);
        target.appendChild(row);
        a.addEventListener('click', function () { track('whatsapp', 'error'); });
      }
      a.href = wa(message());
    }
    w.VHNeedHelp = { message: message, href: function () { return wa(message()); }, placeIn: placeIn };
  }


  /* ---------- auto-advance horizontal photo strips / swipe rows ----------
     Android Chrome often ignores scrollTo({behavior:'smooth'}) when
     scroll-snap is on, and a sticky :hover after a tap can pause forever.
     Reduced-motion still advances, with a shorter slide. */
  function scrollRail(rail, x, instant) {
    if (!rail) return;
    x = Math.max(0, Math.round(x));
    var snap = rail.style.scrollSnapType;
    var beh = rail.style.scrollBehavior;
    rail.style.scrollSnapType = 'none';
    rail.style.scrollBehavior = 'auto';
    var from = rail.scrollLeft;
    var reduce = w.matchMedia && w.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var dur = instant ? 0 : (reduce ? 200 : 300);
    if (dur < 20 || Math.abs(x - from) < 2) {
      rail.scrollLeft = x;
      requestAnimationFrame(function () {
        rail.style.scrollSnapType = snap;
        rail.style.scrollBehavior = beh;
      });
      return;
    }
    var t0 = (w.performance && performance.now()) || Date.now();
    function frame(now) {
      var t = Math.min(1, (now - t0) / dur);
      var e = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
      rail.scrollLeft = from + (x - from) * e;
      if (t < 1) requestAnimationFrame(frame);
      else {
        rail.scrollLeft = x;
        rail.style.scrollSnapType = snap;
        rail.style.scrollBehavior = beh;
      }
    }
    requestAnimationFrame(frame);
  }

  function autoSlide() {
    var defaultTickMs = 750, idleMs = 6000;
    var fineHover = w.matchMedia && w.matchMedia('(hover: hover) and (pointer: fine)').matches;

    function kids(rail) {
      var sel = rail.getAttribute('data-autoslide-items');
      if (sel) return [].slice.call(rail.querySelectorAll(sel));
      return [].filter.call(rail.children, function (el) {
        return el.nodeType === 1 && !el.matches('button, script, style, .look-dots, .look-nav');
      });
    }
    function padOf(rail) {
      var cs = getComputedStyle(rail);
      return parseFloat(cs.scrollPaddingInline || cs.scrollPaddingLeft) || 0;
    }
    function indexOf(rail, items) {
      if (!items.length) return 0;
      var pad = padOf(rail), left = rail.scrollLeft + pad, i = 0, origin = rail.offsetLeft;
      var g = parseFloat(getComputedStyle(rail).gap) || 0;
      items.forEach(function (el, n) { if (el.offsetLeft - origin - g / 2 <= left) i = n; });
      return i;
    }
    function overflowing(rail) { return rail.scrollWidth - rail.clientWidth > 8; }
    function goTo(rail, items, i, instant) {
      if (!items.length) return;
      i = ((i % items.length) + items.length) % items.length;
      var pad = padOf(rail);
      var x = items[i].getBoundingClientRect().left - rail.getBoundingClientRect().left + rail.scrollLeft - pad;
      scrollRail(rail, x, instant);
      var root = rail.closest('.look, .vo-carousel') || rail.parentElement;
      if (!root) return;
      var dots = root.querySelectorAll('.look-dots button, #vo-dots button, .vo-dot');
      dots.forEach(function (b, n) {
        if (n === i) b.setAttribute('aria-current', 'true');
        else b.removeAttribute('aria-current');
        if (b.classList.contains('vo-dot') || b.classList.contains('active') || b.parentElement && b.parentElement.id === 'vo-dots') {
          b.classList.toggle('active', n === i);
        }
      });
    }

    function bind(rail) {
      if (!rail || rail.getAttribute('data-autoslide-bound')) return;
      // Mobile gallery is swipe-only ("cellar door"); no auto-advance timer.
      if (rail.id === 'gal' && w.matchMedia && w.matchMedia('(max-width: 1023px)').matches) return;
      rail.setAttribute('data-autoslide-bound', '1');
      var timer = null, idle = null, visible = false, hovering = false, focused = false;

      function canPlay() {
        return visible && !hovering && !focused && !d.hidden && overflowing(rail) && kids(rail).length > 1;
      }
      function stop() { if (timer) { clearInterval(timer); timer = null; } }
      var tickMs = parseInt(rail.getAttribute('data-autoslide-ms'), 10) || defaultTickMs;
      function start() {
        stop();
        if (!canPlay()) return;
        timer = setInterval(function () {
          if (!canPlay()) { stop(); return; }
          var els = kids(rail); if (els.length < 2) return;
          var i = indexOf(rail, els);
          var wrap = i >= els.length - 1;
          goTo(rail, els, wrap ? 0 : i + 1, wrap);
        }, tickMs);
      }
      function bumpIdle() {
        stop();
        if (idle) clearTimeout(idle);
        idle = setTimeout(function () { idle = null; start(); }, idleMs);
      }

      if ('IntersectionObserver' in w) {
        var io = new IntersectionObserver(function (es) {
          var e = es[0];
          visible = !!(e && e.isIntersecting);
          if (visible) start(); else stop();
        }, { threshold: 0.1, rootMargin: '80px 0px' });
        io.observe(rail);
      } else { visible = true; start(); }

      rail.addEventListener('pointerdown', bumpIdle);
      rail.addEventListener('touchstart', bumpIdle, { passive: true });
      rail.addEventListener('wheel', function (e) { if (Math.abs(e.deltaX) > 1) bumpIdle(); }, { passive: true });
      rail.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') bumpIdle();
      });
      /* Mouse hover-pause only. A tap on Android can stick :hover and never fire mouseleave. */
      if (fineHover) {
        rail.addEventListener('mouseenter', function () { hovering = true; stop(); });
        rail.addEventListener('mouseleave', function () { hovering = false; bumpIdle(); });
      }
      rail.addEventListener('focusin', function () { focused = true; stop(); });
      rail.addEventListener('focusout', function () { focused = false; bumpIdle(); });
      d.addEventListener('visibilitychange', function () { if (d.hidden) stop(); else start(); });
      w.addEventListener('resize', function () { if (canPlay() || overflowing(rail)) start(); else stop(); }, { passive: true });
      rail.querySelectorAll('img').forEach(function (img) {
        if (!img.complete) img.addEventListener('load', function () { if (visible) start(); }, { once: true });
      });
      var root = rail.closest('.look, .vo-carousel, section') || rail.parentElement;
      if (root) {
        root.querySelectorAll('.look-nav button, .look-dots button, #vo-prev, #vo-next, #vo-dots button, .vo-dot, [data-drag-prev], [data-drag-next]').forEach(function (el) {
          el.addEventListener('click', bumpIdle);
          el.addEventListener('pointerdown', bumpIdle);
        });
      }
    }

    ['.look-rail', '.vh-drag', '.vo-track', '.vh-photos', '.suites', '.quotes', '.hub-photos'].forEach(function (sel) {
      $$(sel).forEach(bind);
    });
    $$('[data-autoslide]').forEach(bind);
    w.addEventListener('load', function () {
      ['.look-rail', '.vh-drag', '.vo-track', '.vh-photos', '.suites', '.quotes', '.hub-photos'].forEach(function (sel) {
        $$(sel).forEach(function (rail) {
          if (rail.getAttribute('data-autoslide-bound') && (rail.scrollWidth - rail.clientWidth > 8)) {
            /* kick a start via resize path: dispatch nothing; observe already bound */
          }
        });
      });
    });
  }

  function astrid() {
    if (d.getElementById('vh-astrid') || d.querySelector('script[src*="vh-astrid.js"]')) return;
    if (location.pathname.indexOf('/admin') === 0 || location.pathname.indexOf('/ads-dashboard') === 0) return;
    var s = d.createElement('script');
    s.src = '/assets/vh-astrid.js?v=8';
    s.defer = true;
    d.body.appendChild(s);
  }
  function boot() {
    mountChrome(); transitions(); progress(); glow(); anchors(); words(); reveal(); magnetic(); tilt(); parallax(); drag(); lightbox(); countdown(); toggles(); status(); planFinder(); floor(); tracking(); flowHelp(); autoSlide(); kenInView(); astrid();
  }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', boot); else boot();
  w.VH = { wa: wa, plans: PLANS, scrollRail: scrollRail };
})();
