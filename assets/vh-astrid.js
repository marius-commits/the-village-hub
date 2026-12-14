/* Astrid, the Village Hub's virtual AI assistant. One chat on every public page, and the first point of contact.
   Her launcher sits bottom-right (where the WhatsApp button used to be); the chat opens as a pop-up panel above it.
   Replies stream in as they are written; booking buttons come from live availability.
   The conversation survives page changes (sessionStorage), so a visitor can follow a link and come back. */
(function () {
  if (window.__vhAstrid) return;
  window.__vhAstrid = true;
  var path = location.pathname;
  if (path.indexOf('/admin') === 0 || path === '/ads-dashboard' || path === '/ads-dashboard.html') return;

  var d = document;
  var ENDPOINT = '/.netlify/functions/astrid';
  var STORE = 'vh-astrid-log-v1';
  var WA = "You can WhatsApp us on 063 260 3513.";
  var AVATAR = '/assets/astrid-avatar.webp';
  var CHIPS = [
    { label: 'Day pass', ask: 'I would like a hot desk day pass. What does it cost and is there space today?' },
    { label: 'Boardroom', ask: 'I would like to book a boardroom. What is free tomorrow?' },
    { label: 'Private office', ask: 'I am looking for a private office. What sizes and prices do you have?' },
    { label: 'Virtual office', ask: 'Tell me about the virtual office.' },
    { label: 'Visit us', ask: 'I would like to visit the Hub. Where are you and when can I come by?' }
  ];

  var css = d.createElement('style');
  css.id = 'vh-astrid-css';
  css.textContent = [
    '.vh-astrid{--ab:1.25rem;position:fixed;z-index:880;right:1.25rem;bottom:var(--ab);font-family:Inter,system-ui,sans-serif;color:#1F1D1A}',
    // With the 50%-off bar showing, the launcher sits just above it (the bar's height is measured into --vh-promo-h).
    'body.vh-promo-on .vh-astrid{--ab:calc(var(--vh-promo-h,4.5rem) + .75rem)}',
    '@media(max-width:640px){.vh-astrid{right:1rem}body.vh-promo-on .vh-astrid{--ab:calc(var(--vh-promo-h,3.5rem) + .6rem)}}',
    // Phones: while the chat is open the offer bar slides away, so the pop-up can be taller. It returns on close.
    '@media(max-width:640px){body.vh-astrid-open .vh-promo{transform:translateY(110%)}body.vh-promo-on.vh-astrid-open .vh-astrid{--ab:1.25rem}}',
    // Launcher: Astrid's face in a WhatsApp-style green ring, with a gentle pulse so people know to tap it.
    '.vh-astrid__btn{position:relative;width:60px;height:60px;padding:4px;border-radius:999px;border:0;cursor:pointer;background:#25D366;color:#063B1C;box-shadow:0 14px 28px -12px rgba(6,59,28,.6),0 0 0 3px rgba(255,255,255,.9);display:flex;align-items:center;justify-content:center;transition:transform .2s}',
    '.vh-astrid__btn:hover{transform:translateY(-2px) scale(1.04)}',
    '.vh-astrid__btn:focus-visible{outline:3px solid #063B1C;outline-offset:3px}',
    '.vh-astrid__btn img{width:100%;height:100%;border-radius:50%;display:block;background:#F4EFE2}',
    '.vh-astrid__btn::before{content:"";position:absolute;inset:-5px;border-radius:999px;border:2px solid rgba(37,211,102,.7);animation:vhAstridPulse 2.4s ease-out infinite;pointer-events:none}',
    '@keyframes vhAstridPulse{0%{transform:scale(.9);opacity:1}100%{transform:scale(1.35);opacity:0}}',
    '.vh-astrid--open .vh-astrid__btn::before{display:none}',
    '.vh-astrid__btn b{display:none;font:500 32px/1 Inter,system-ui,sans-serif}',
    '.vh-astrid--open .vh-astrid__btn img{display:none}.vh-astrid--open .vh-astrid__btn b{display:block}',
    '.vh-astrid__hello{position:absolute;right:72px;bottom:12px;white-space:nowrap;background:#fff;color:#1F1D1A;border-radius:999px;padding:.5rem .85rem;font-size:.85rem;font-weight:600;box-shadow:0 12px 24px -14px rgba(31,29,26,.5);cursor:pointer;border:0}',
    '.vh-astrid__hello[hidden]{display:none}',
    // Desktop: a larger pop-up above the launcher.
    '.vh-astrid__panel{position:absolute;right:0;bottom:4.6rem;width:min(26.5rem,calc(100vw - 1.5rem));height:min(44rem,calc(100dvh - var(--ab) - 4.6rem - 84px));background:#fff;border-radius:1.15rem;box-shadow:0 24px 48px -16px rgba(31,29,26,.35);display:flex;flex-direction:column;overflow:hidden}',
    '.vh-astrid__panel[hidden]{display:none}',
    // Phones: still a pop-up (rounded, page visible behind it), now wider and taller, clear of the top nav.
    '@media(max-width:640px){.vh-astrid--open .vh-astrid__panel{position:fixed;left:.5rem;right:.5rem;width:auto;bottom:calc(var(--ab) + 60px + .6rem);height:min(80dvh,calc(100dvh - var(--ab) - 60px - .6rem - 84px));border-radius:1.15rem;box-shadow:0 24px 60px -12px rgba(31,29,26,.5)}.vh-astrid--open .vh-astrid__hello{display:none}}',
    '.vh-astrid__head{background:#1F1D1A;color:#F8F1E5;padding:.8rem 1rem;display:flex;align-items:center;gap:.7rem}',
    '.vh-astrid__av{width:42px;height:42px;border-radius:50%;flex:none;display:block;background:#F4EFE2;box-shadow:0 0 0 2px #25D366}',
    '.vh-astrid__who{flex:1;min-width:0}',
    '.vh-astrid__head b{display:block;font-family:Fraunces,Georgia,serif;font-weight:500;font-size:1.1rem;line-height:1.1}',
    '.vh-astrid__head span{display:block;font-size:.72rem;color:#E3C878;letter-spacing:.03em}',
    '.vh-astrid__x{background:transparent;border:0;color:#F8F1E5;font-size:1.6rem;cursor:pointer;line-height:1;padding:.3rem .45rem;min-width:44px;min-height:44px}',
    '.vh-astrid__log{flex:1;overflow:auto;padding:.85rem;display:flex;flex-direction:column;gap:.55rem;background:#F8F1E5;overscroll-behavior:contain}',
    '.vh-astrid__msg{max-width:88%;padding:.6rem .8rem;border-radius:1rem;line-height:1.45;font-size:.93rem;word-wrap:break-word}',
    '.vh-astrid__msg p{margin:0 0 .55rem}.vh-astrid__msg p:last-child{margin:0}',
    '.vh-astrid__msg ul{margin:0 0 .55rem;padding-left:1.15rem}.vh-astrid__msg li{margin:0 0 .15rem}',
    '.vh-astrid__msg a{color:#6B4423;word-break:break-all}',
    // Each of Astrid's messages carries her avatar on the left.
    '.vh-astrid__msg--bot,.vh-astrid__typing{position:relative;margin-left:34px}',
    '.vh-astrid__msg--bot::before,.vh-astrid__typing::before{content:"";position:absolute;left:-34px;bottom:0;width:28px;height:28px;border-radius:50%;background:#F4EFE2 url(/assets/astrid-avatar.webp) center/cover no-repeat}',
    '.vh-astrid__msg--bot{background:#fff;align-self:flex-start;border-bottom-left-radius:.3rem;max-width:calc(88% - 34px)}',
    '.vh-astrid__msg--me{background:#6B4423;color:#F8F1E5;align-self:flex-end;border-bottom-right-radius:.3rem;white-space:pre-wrap}',
    '.vh-astrid__msg--me a{color:#E3C878}',
    '.vh-astrid__acts{display:flex;flex-direction:column;gap:.35rem;align-self:flex-start;max-width:calc(88% - 34px);margin-left:34px}',
    '.vh-astrid__acts a{display:block;text-align:center;background:#8A9A5B;color:#fff;text-decoration:none;font-weight:700;font-size:.85rem;padding:.6rem .9rem;border-radius:999px}',
    '.vh-astrid__typing{align-self:flex-start;background:#fff;border-radius:1rem;padding:.6rem .8rem;display:flex;gap:.28rem}',
    '.vh-astrid__typing i{width:.42rem;height:.42rem;border-radius:50%;background:#8A9A5B;animation:vhAstridDot 1s infinite}',
    '.vh-astrid__typing i:nth-child(2){animation-delay:.15s}.vh-astrid__typing i:nth-child(3){animation-delay:.3s}',
    '@keyframes vhAstridDot{0%,80%,100%{opacity:.25}40%{opacity:1}}',
    // Reduced motion: no pulse, a soft static glow instead.
    '@media(prefers-reduced-motion:reduce){.vh-astrid__typing i{animation:none;opacity:.6}.vh-astrid__btn{transition:none}.vh-astrid__btn::before{animation:none;opacity:.55;transform:none}}',
    '.vh-astrid__chips{display:flex;gap:.4rem;overflow-x:auto;padding:.5rem .75rem 0;scrollbar-width:none;-webkit-overflow-scrolling:touch}',
    '.vh-astrid__chips::-webkit-scrollbar{display:none}',
    '.vh-astrid__chips button{flex:none;border:1px solid #E8D9C5;background:#fff;color:#6B4423;border-radius:999px;padding:.45rem .8rem;font:600 .8rem Inter,system-ui,sans-serif;cursor:pointer;min-height:36px}',
    '.vh-astrid__chips button:hover{background:#F8F1E5}',
    '.vh-astrid__form{display:flex;gap:.4rem;padding:.6rem .75rem .35rem}',
    '.vh-astrid__form input{flex:1;min-width:0;border:1px solid #E8D9C5;border-radius:999px;padding:.7rem .9rem;font:inherit;font-size:16px}',
    '.vh-astrid__form input:focus{outline:2px solid #8A9A5B;outline-offset:1px}',
    '.vh-astrid__form button{border:0;border-radius:999px;background:#6B4423;color:#F8F1E5;font-weight:700;padding:.55rem 1rem;cursor:pointer;min-height:44px}',
    '.vh-astrid__form button:disabled{opacity:.5}',
    '.vh-astrid__note{margin:0;padding:0 .9rem .7rem;padding-bottom:max(.7rem,env(safe-area-inset-bottom));font-size:.7rem;color:rgba(31,29,26,.55)}'
  ].join('');
  d.head.appendChild(css);

  var root = d.createElement('div');
  root.className = 'vh-astrid';
  root.id = 'vh-astrid';
  root.innerHTML =
    '<button type="button" class="vh-astrid__hello" hidden>Questions? Ask Astrid</button>' +
    '<button type="button" class="vh-astrid__btn" aria-expanded="false" aria-controls="vh-astrid-panel" aria-label="Chat with Astrid, the Village Hub\'s virtual AI assistant">' +
    '<img src="' + AVATAR + '" width="52" height="52" alt="" decoding="async"><b aria-hidden="true">&times;</b></button>' +
    '<section class="vh-astrid__panel" id="vh-astrid-panel" hidden role="dialog" aria-modal="false" aria-label="Astrid, the Village Hub\'s virtual AI assistant">' +
    '<header class="vh-astrid__head"><img class="vh-astrid__av" src="' + AVATAR + '" width="42" height="42" alt="Astrid"><div class="vh-astrid__who"><b>Astrid</b><span>The Village Hub · virtual AI assistant · replies instantly</span></div><button type="button" class="vh-astrid__x" aria-label="Close chat">×</button></header>' +
    '<div class="vh-astrid__log" id="vh-astrid-log" aria-live="polite"></div>' +
    '<div class="vh-astrid__chips" role="group" aria-label="Quick questions">' +
    CHIPS.map(function (c, i) { return '<button type="button" data-chip="' + i + '">' + c.label + '</button>'; }).join('') + '</div>' +
    '<form class="vh-astrid__form"><input name="q" maxlength="2000" autocomplete="off" enterkeyhint="send" placeholder="Ask anything, in English or Afrikaans…" aria-label="Message Astrid"><button type="submit">Send</button></form>' +
    '<label class="vh-astrid__note" style="cursor:pointer">Upload CIPC, ID or proof of address <input id="vh-astrid-file" type="file" accept=".pdf,image/*" hidden></label>' +
    '<p class="vh-astrid__note">AI assistant. Our team sees every chat and steps in when needed.</p></section>';
  d.body.appendChild(root);

  var btn = root.querySelector('.vh-astrid__btn');
  var hello = root.querySelector('.vh-astrid__hello');
  var panel = root.querySelector('.vh-astrid__panel');
  var log = root.querySelector('#vh-astrid-log');
  var form = root.querySelector('form');
  var input = form.querySelector('input');
  var sendBtn = form.querySelector('button');
  var busy = false;
  var history = [];

  function savedDraft() {
    try { return JSON.parse(localStorage.getItem('vh-astrid-draft') || 'null'); } catch (e) { return null; }
  }
  function saveDraft(value) {
    try {
      if (value) localStorage.setItem('vh-astrid-draft', JSON.stringify(value));
      else localStorage.removeItem('vh-astrid-draft');
    } catch (e) {}
  }
  function sessionRef() {
    var key = 'vh-astrid-ref';
    try {
      var cur = localStorage.getItem(key);
      if (cur && cur.length < 80) return cur;
      var next = 'web-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      localStorage.setItem(key, next);
      return next;
    } catch (e) { return 'web-session'; }
  }
  function save() {
    try { sessionStorage.setItem(STORE, JSON.stringify(history.slice(-30))); } catch (e) { /* private mode */ }
  }
  function load() {
    try { return JSON.parse(sessionStorage.getItem(STORE) || '[]') || []; } catch (e) { return []; }
  }

  function esc(text) {
    return String(text).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function safeUrl(url) {
    return /^https:\/\/(www\.)?villagehub\.co\.za\/|^https:\/\/members\.villagehub\.co\.za\/|^https:\/\/wa\.me\//.test(url) || /^\//.test(url);
  }
  function withLinks(escaped) {
    return escaped.replace(/https?:\/\/[^\s<]+/g, function (url) {
      var clean = url.replace(/[),.;]+$/, '');
      return '<a href="' + clean + '" target="_blank" rel="noopener">' + clean + '</a>' + url.slice(clean.length);
    });
  }
  function render(text) {
    var html = [], items = [];
    function flush() {
      if (!items.length) return;
      html.push('<ul>' + items.map(function (item) { return '<li>' + withLinks(item) + '</li>'; }).join('') + '</ul>');
      items = [];
    }
    String(text).replace(/\r\n/g, '\n').split('\n').forEach(function (line) {
      var bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      if (bullet) { items.push(esc(bullet[1])); return; }
      flush();
      if (!line.trim()) return;
      html.push('<p>' + withLinks(esc(line)) + '</p>');
    });
    flush();
    return html.join('') || '<p></p>';
  }
  function scroll() { log.scrollTop = log.scrollHeight; }
  function paint(el, text) {
    el.setAttribute('data-raw', text);
    el.innerHTML = el.classList.contains('vh-astrid__msg--me') ? withLinks(esc(text)) : render(text);
    scroll();
  }
  function addMsg(role, text) {
    var el = d.createElement('div');
    el.className = 'vh-astrid__msg vh-astrid__msg--' + (role === 'me' ? 'me' : 'bot');
    paint(el, text);
    log.appendChild(el);
    return el;
  }
  function addActions(actions) {
    var list = (actions || []).filter(function (a) { return a && a.url && a.label && safeUrl(a.url); }).slice(0, 3);
    if (!list.length) return;
    var box = d.createElement('div');
    box.className = 'vh-astrid__acts';
    box.innerHTML = list.map(function (a) {
      return '<a href="' + esc(a.url) + '" data-astrid-action="1">' + esc(a.label) + '</a>';
    }).join('');
    log.appendChild(box);
    scroll();
  }
  function typing(on) {
    var old = log.querySelector('.vh-astrid__typing');
    if (old) old.remove();
    if (!on) return;
    var el = d.createElement('div');
    el.className = 'vh-astrid__typing';
    el.setAttribute('aria-label', 'Astrid is typing');
    el.innerHTML = '<i></i><i></i><i></i>';
    log.appendChild(el);
    scroll();
  }

  function restore() {
    history = load();
    history.forEach(function (h) {
      addMsg(h.role, h.text);
      if (h.actions) addActions(h.actions);
    });
  }

  function openPanel() {
    panel.hidden = false;
    hello.hidden = true;
    root.classList.add('vh-astrid--open');
    d.body.classList.add('vh-astrid-open');
    btn.setAttribute('aria-expanded', 'true');
    btn.setAttribute('aria-label', 'Close chat with Astrid');
    if (!log.children.length) {
      restore();
      if (!history.length) {
        var hi = "Hi, I'm Astrid, the Village Hub's virtual AI assistant.\n\nI can check what's free and help you book a hot desk, the boardroom, a private office or a virtual office. What can I help you with today?";
        addMsg('bot', hi);
      }
    }
    if (window.matchMedia && !matchMedia('(max-width:640px)').matches) input.focus();
    try { if (window.gtag) gtag('event', 'astrid_open'); } catch (e) {}
  }
  function closePanel() {
    panel.hidden = true;
    root.classList.remove('vh-astrid--open');
    d.body.classList.remove('vh-astrid-open');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-label', 'Chat with Astrid, the Village Hub\'s virtual AI assistant');
    btn.focus();
  }
  btn.addEventListener('click', function () { panel.hidden ? openPanel() : closePanel(); });
  hello.addEventListener('click', openPanel);
  root.querySelector('.vh-astrid__x').addEventListener('click', closePanel);
  d.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !panel.hidden) closePanel(); });
  log.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-astrid-action]');
    if (a) { try { if (window.gtag) gtag('event', 'astrid_book_click', { link_url: a.getAttribute('href') }); } catch (er) {} }
  });

  // A gentle hello after a while on the page, once per visit, never on phones mid-scroll.
  try {
    if (!sessionStorage.getItem('vh-astrid-hello') && !load().length) {
      setTimeout(function () {
        if (!panel.hidden) return;
        hello.hidden = false;
        sessionStorage.setItem('vh-astrid-hello', '1');
        setTimeout(function () { hello.hidden = true; }, 9000);
      }, 20000);
    }
  } catch (e) {}

  function fail() {
    addMsg('bot', "Sorry, I couldn't reply just then. " + WA);
  }

  async function send(text, shown) {
    text = String(text || '').trim();
    if (!text || busy) return;
    busy = true;
    sendBtn.disabled = true;
    addMsg('me', shown || text);
    history.push({ role: 'me', text: shown || text });
    save();
    input.value = '';
    typing(true);
    var bubble = null;
    var finalText = '';
    var finalActions = null;
    try {
      var res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
        body: JSON.stringify({ channel: 'web', external_ref: sessionRef(), message: text, page_url: location.href, stream: true, contact: {}, intro_shown: true, draft: savedDraft(), files: pendingFiles || undefined, is_test: /[?&]astrid_test=1(?:&|$)/.test(location.search) })
      });
      if (!res.ok) { typing(false); fail(); return; }
      var type = res.headers.get('content-type') || '';
      if (type.indexOf('application/json') !== -1 || !res.body) {
        var data = await res.json();
        typing(false);
        finalText = data.reply || '';
        finalActions = data.actions;
        if (finalText) addMsg('bot', finalText); else fail();
        addActions(finalActions);
        return;
      }
      var reader = res.body.getReader();
      var dec = new TextDecoder();
      var buf = '';
      while (true) {
        var step = await reader.read();
        if (step.done) break;
        buf += dec.decode(step.value, { stream: true });
        var parts = buf.split('\n\n');
        buf = parts.pop();
        parts.forEach(function (block) {
          var ev = 'message', dataLine = '';
          block.split('\n').forEach(function (line) {
            if (line.indexOf('event:') === 0) ev = line.slice(6).trim();
            if (line.indexOf('data:') === 0) dataLine += line.slice(5).trim();
          });
          if (!dataLine) return;
          var payload = {};
          try { payload = JSON.parse(dataLine); } catch (e) { return; }
          if (ev === 'delta' && payload.text) {
            if (!bubble) { typing(false); bubble = addMsg('bot', ''); }
            paint(bubble, (bubble.getAttribute('data-raw') || '') + payload.text);
          }
          if (ev === 'done' && payload.reply) {
            typing(false);
            if (!bubble) bubble = addMsg('bot', '');
            if (payload.draft) saveDraft(payload.draft); else saveDraft(null);
            finalText = payload.reply;
            finalActions = payload.actions;
            paint(bubble, payload.reply);
            addActions(payload.actions);
          }
        });
      }
      typing(false);
      if (!bubble) fail();
    } catch (err) {
      typing(false);
      fail();
    } finally {
      if (finalText) { history.push({ role: 'bot', text: finalText, actions: finalActions || null }); save(); }
      busy = false;
      sendBtn.disabled = false;
    }
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); send(input.value); });
  var pendingFiles = null;
  var file = root.querySelector('#vh-astrid-file');
  if (file) file.addEventListener('change', function () {
    var f = file.files && file.files[0];
    if (!f) return;
    if (f.size > 4 * 1024 * 1024) {
      addMsg('bot', 'That file is over 4 MB. Please send a smaller PDF or photo.');
      file.value = '';
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var data = String(reader.result || '');
      var comma = data.indexOf(',');
      pendingFiles = [{ name: f.name, mime: f.type || 'application/octet-stream', data: comma >= 0 ? data.slice(comma + 1) : data }];
      send('Uploaded document: ' + f.name);
      pendingFiles = null;
      file.value = '';
    };
    reader.readAsDataURL(f);
  });
  root.querySelectorAll('[data-chip]').forEach(function (chip) {
    chip.addEventListener('click', function () {
      var c = CHIPS[Number(chip.getAttribute('data-chip'))];
      if (panel.hidden) openPanel();
      send(c.ask, c.label);
    });
  });
  // Any page can open Astrid: <a href="#astrid"> or window.VHAstrid.open()
  window.VHAstrid = { open: openPanel, ask: function (q) { openPanel(); send(q); } };
  if (location.hash === '#astrid') openPanel();
})();
