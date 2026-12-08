/* Astrid, the Village Hub's AI assistant. One bubble on every public page. */
(function () {
  if (window.__vhAstrid) return;
  window.__vhAstrid = true;
  var path = location.pathname;
  if (path.indexOf('/admin') === 0 || path === '/ads-dashboard' || path === '/ads-dashboard.html') return;

  var d = document;
  var css = document.createElement('style');
  css.id = 'vh-astrid-css';
  css.textContent = [
    '.vh-astrid{position:fixed;z-index:880;right:1.25rem;bottom:6.25rem;font-family:Inter,system-ui,sans-serif;color:#1F1D1A}',
    'body.vh-promo-on .vh-astrid{bottom:10.25rem}',
    '@media(max-width:640px){body.vh-promo-on .vh-astrid{bottom:8.75rem}}',
    '.vh-astrid__btn{width:56px;height:56px;border-radius:999px;border:0;cursor:pointer;background:#6B4423;color:#F8F1E5;box-shadow:0 16px 30px -16px rgba(31,29,26,.7);display:flex;align-items:center;justify-content:center}',
    '.vh-astrid__btn svg{width:26px;height:26px}',
    '.vh-astrid__panel{position:absolute;right:0;bottom:4.2rem;width:min(22.5rem,calc(100vw - 1.5rem));height:min(32rem,calc(100dvh - 16rem));background:#fff;border-radius:1.15rem;box-shadow:0 24px 48px -16px rgba(31,29,26,.35);display:flex;flex-direction:column;overflow:hidden}',
    '.vh-astrid__panel[hidden]{display:none}',
    '.vh-astrid__head{background:#1F1D1A;color:#F8F1E5;padding:.85rem 1rem;display:flex;align-items:center;justify-content:space-between;gap:.5rem}',
    '.vh-astrid__head b{font-family:Fraunces,Georgia,serif;font-weight:500;font-size:1.15rem}',
    '.vh-astrid__head span{display:block;font-size:.72rem;color:#E3C878;letter-spacing:.04em}',
    '.vh-astrid__x{background:transparent;border:0;color:#F8F1E5;font-size:1.4rem;cursor:pointer;line-height:1;padding:.2rem .35rem}',
    '.vh-astrid__log{flex:1;overflow:auto;padding:.85rem;display:flex;flex-direction:column;gap:.55rem;background:#F8F1E5}',
    '.vh-astrid__msg{max-width:88%;padding:.6rem .75rem;border-radius:1rem;line-height:1.45;font-size:.92rem}',
    '.vh-astrid__msg--me{white-space:pre-wrap}',
    '.vh-astrid__msg p{margin:0 0 .55rem}',
    '.vh-astrid__msg p:last-child{margin:0}',
    '.vh-astrid__msg ul{margin:0 0 .55rem;padding-left:1.15rem}',
    '.vh-astrid__msg li{margin:0 0 .15rem}',
    '.vh-astrid__msg a{color:#6B4423}',
    '.vh-astrid__msg--bot{background:#fff;align-self:flex-start;border-bottom-left-radius:.3rem}',
    '.vh-astrid__msg--me{background:#6B4423;color:#F8F1E5;align-self:flex-end;border-bottom-right-radius:.3rem}',
    '.vh-astrid__msg--me a{color:#E3C878}',
    '.vh-astrid__typing{align-self:flex-start;background:#fff;border-radius:1rem;padding:.55rem .75rem;display:flex;gap:.28rem}',
    '.vh-astrid__typing i{width:.42rem;height:.42rem;border-radius:50%;background:#8A9A5B;animation:vhAstridDot 1s infinite}',
    '.vh-astrid__typing i:nth-child(2){animation-delay:.15s}.vh-astrid__typing i:nth-child(3){animation-delay:.3s}',
    '@keyframes vhAstridDot{0%,80%,100%{opacity:.25}40%{opacity:1}}',
    '.vh-astrid__chips{display:flex;gap:.4rem;flex-wrap:wrap;padding:.35rem .75rem 0}',
    '.vh-astrid__chips button{border:1px solid #E8D9C5;background:#fff;color:#6B4423;border-radius:999px;padding:.35rem .7rem;font:600 .78rem Inter,system-ui,sans-serif;cursor:pointer}',
    '.vh-astrid__form{display:flex;gap:.4rem;padding:.65rem .75rem .35rem}',
    '.vh-astrid__form input{flex:1;border:1px solid #E8D9C5;border-radius:999px;padding:.65rem .85rem;font:inherit;font-size:16px}',
    '.vh-astrid__form button{border:0;border-radius:999px;background:#8A9A5B;color:#fff;font-weight:700;padding:.55rem .9rem;cursor:pointer}',
    '.vh-astrid__note{margin:0;padding:0 .9rem .7rem;font-size:.7rem;color:rgba(31,29,26,.55)}'
  ].join('');
  d.head.appendChild(css);

  var root = d.createElement('div');
  root.className = 'vh-astrid';
  root.id = 'vh-astrid';
  root.innerHTML = '<button type="button" class="vh-astrid__btn" aria-expanded="false" aria-controls="vh-astrid-panel" aria-label="Chat with Astrid">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 6.5A3.5 3.5 0 018.5 3h7A3.5 3.5 0 0119 6.5V12a3.5 3.5 0 01-3.5 3.5H12l-4.2 3v-3H8.5A3.5 3.5 0 015 12V6.5z"/><path d="M8.5 9h7M8.5 12h4"/></svg></button>' +
    '<section class="vh-astrid__panel" id="vh-astrid-panel" hidden role="dialog" aria-label="Astrid, the Village Hub\'s AI assistant">' +
    '<header class="vh-astrid__head"><div><b>Astrid</b><span>The Village Hub</span></div><button type="button" class="vh-astrid__x" aria-label="Close chat">×</button></header>' +
    '<div class="vh-astrid__log" id="vh-astrid-log"></div>' +
    '<div class="vh-astrid__chips"><button type="button" data-chip="Hot desk">Hot desk</button><button type="button" data-chip="Boardroom">Boardroom</button><button type="button" data-chip="Private office">Private office</button><button type="button" data-chip="Virtual office">Virtual office</button></div>' +
    '<form class="vh-astrid__form"><input name="q" maxlength="2000" autocomplete="off" placeholder="Ask about desks, rooms, offices…" aria-label="Message Astrid"><button type="submit">Send</button></form>' +
    '<p class="vh-astrid__note">AI assistant – our team sees every chat.</p></section>';
  d.body.appendChild(root);

  var btn = root.querySelector('.vh-astrid__btn');
  var panel = root.querySelector('.vh-astrid__panel');
  var log = root.querySelector('#vh-astrid-log');
  var form = root.querySelector('form');
  var input = form.querySelector('input');
  var opened = false;
  var busy = false;

  function sessionRef() {
    var key = 'vh-astrid-ref';
    try {
      var cur = localStorage.getItem(key);
      if (cur && cur.length < 80) return cur;
      var next = 'web-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      localStorage.setItem(key, next);
      return next;
    } catch (e) {
      return 'web-session';
    }
  }

  function esc(text) {
    return String(text).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function withLinks(escaped) {
    return escaped.replace(/https?:\/\/[^\s<]+/g, function (url) {
      var clean = url.replace(/[),.;]+$/, '');
      return '<a href="' + clean + '" target="_blank" rel="noopener">' + clean + '</a>' + url.slice(clean.length);
    });
  }
  function render(text) {
    var html = [];
    var items = [];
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
  function paint(el, text) {
    el.setAttribute('data-raw', text);
    el.innerHTML = el.classList.contains('vh-astrid__msg--me') ? withLinks(esc(text)) : render(text);
    log.scrollTop = log.scrollHeight;
  }

  function addMsg(role, text) {
    var el = d.createElement('div');
    el.className = 'vh-astrid__msg vh-astrid__msg--' + (role === 'me' ? 'me' : 'bot');
    paint(el, text);
    log.appendChild(el);
    return el;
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
    log.scrollTop = log.scrollHeight;
  }

  function openPanel() {
    panel.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    if (!opened) {
      opened = true;
      addMsg('bot', "Hi, I'm Astrid, the Village Hub's AI assistant. How can I help?");
    }
    input.focus();
  }
  function closePanel() {
    panel.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    btn.focus();
  }
  btn.addEventListener('click', function () { panel.hidden ? openPanel() : closePanel(); });
  root.querySelector('.vh-astrid__x').addEventListener('click', closePanel);

  async function send(text) {
    text = String(text || '').trim();
    if (!text || busy) return;
    busy = true;
    addMsg('me', text);
    input.value = '';
    typing(true);
    var bubble = null;
    try {
      var res = await fetch('/.netlify/functions/astrid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
        body: JSON.stringify({
          channel: 'web',
          external_ref: sessionRef(),
          message: text,
          page_url: location.href,
          stream: true,
          is_test: false,
          contact: {}
        })
      });
      typing(false);
      if (!res.ok) {
        addMsg('bot', "Sorry, I couldn't reply just then. You can WhatsApp us on 063 260 3513.");
        return;
      }
      var type = res.headers.get('content-type') || '';
      if (type.indexOf('application/json') !== -1 || !res.body) {
        var data = await res.json();
        addMsg('bot', data.reply || "Sorry, I couldn't reply just then.");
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
          var ev = 'message';
          var dataLine = '';
          block.split('\n').forEach(function (line) {
            if (line.indexOf('event:') === 0) ev = line.slice(6).trim();
            if (line.indexOf('data:') === 0) dataLine += line.slice(5).trim();
          });
          if (!dataLine) return;
          var payload = {};
          try { payload = JSON.parse(dataLine); } catch (e) { return; }
          if (ev === 'delta' && payload.text) {
            if (!bubble) bubble = addMsg('bot', '');
            paint(bubble, (bubble.getAttribute('data-raw') || '') + payload.text);
          }
          if (ev === 'done' && payload.reply) {
            if (!bubble) bubble = addMsg('bot', '');
            paint(bubble, payload.reply);
          }
        });
      }
      if (!bubble) addMsg('bot', "Sorry, I couldn't reply just then. You can WhatsApp us on 063 260 3513.");
    } catch (err) {
      typing(false);
      addMsg('bot', "Sorry, I couldn't reply just then. You can WhatsApp us on 063 260 3513.");
    } finally {
      busy = false;
    }
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); send(input.value); });
  root.querySelectorAll('[data-chip]').forEach(function (chip) {
    chip.addEventListener('click', function () { openPanel(); send(chip.getAttribute('data-chip')); });
  });
})();
