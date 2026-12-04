/* HD-55 homepage effects. Vanilla JS, homepage only. */
(function () {
  'use strict';
  var w = window, d = document;
  var reduced = w.matchMedia && w.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var fine = w.matchMedia && w.matchMedia('(hover: hover) and (pointer: fine)').matches;
  var TREE = 'M289 466.4 C302 464.5 322.8 459.2 333.8 455 C338.4 453.2 342 451.6 341.8 451.5 C341.6 451.3 339.5 451.6 337 452 C334.5 452.5 329.1 452.9 324.9 453 C300.3 453.1 281.8 436.6 274.6 408 C270.9 393.6 269.4 373.6 270.8 360.3 C272.5 344.6 277.5 328.3 281.4 325.8 C282 325.4 286.6 325 291.5 325 C296.4 324.9 310.4 324.3 322.5 323.6 C335.2 322.9 345.8 322.7 347.5 323.1 C355.2 325.3 366.9 326.2 374.5 325 C391.9 322.4 403.7 316.5 416.1 304.1 C423.1 297.1 425.5 293.9 428.8 287 C431 282.3 433 277.6 433.2 276.5 C434.1 271 406.5 268 390.9 271.9 C375 275.9 361.6 284.3 346 300.1 L337.5 308.8 L318.5 310.4 C308.1 311.3 297.3 312.3 294.6 312.6 L289.7 313.2 L297.1 304.7 C301.2 300.1 306.7 293.7 309.3 290.6 L314.1 285 L318.1 287.1 C336.1 296.3 358.2 280.9 355.5 261.1 L354.9 256.3 L370.4 246.2 L386 236 L391.7 237.5 C403.9 240.7 414.1 234.9 418 222.6 C420.5 214.7 416.7 205 409.1 200 C405.5 197.5 403.6 197 398.9 197 C392 197 388.5 198.2 384.7 201.8 C380 206.2 377.6 211.8 377.6 218.5 L377.5 224.5 L362.5 234.4 C349 243.3 347.4 244.1 345.5 242.9 C339.6 239.1 336.3 238 330.5 238 C320.1 238 312.1 243.2 306.7 253.4 C305.1 256.5 304.6 259.3 304.5 265.2 L304.5 272.8 L297.5 280.2 C293.6 284.2 285.1 293.7 278.6 301.3 C272.1 308.8 266.5 315 266.3 315 C266.2 315 266 303.4 266 289.2 L266.1 263.5 L271.2 259.8 C287.5 248 302 233.1 313.1 216.7 C316.5 211.6 319.4 207.4 319.6 207.2 C319.7 207 323.3 205.9 327.6 204.9 C336.8 202.5 346.7 197.7 353.8 192.1 C369.7 179.5 381.7 156 380.8 139.1 L380.5 133.5 L371.1 133.2 C359.9 132.9 353.5 134 345 138.1 C322.7 148.6 309.1 170.1 309 194.7 C309 201.8 309 201.8 303.2 209.7 C293.6 222.5 277.2 239.4 268 246 L265 248.1 L265 239.4 L265 230.8 L271.1 224.2 C280.4 214.2 285.8 206.5 291.1 195.5 C297.3 182.4 300 171.4 300.7 157 C301.6 136.6 297.1 119.3 286.8 103.5 C281.6 95.4 263.5 76.6 259.9 75.5 C257.5 74.7 243.8 85.1 236.2 93.5 C224.5 106.3 216.3 124.4 214 142.5 C210.3 170.8 222.2 203.3 243.9 224.5 L249 229.4 L249 239.8 L249 250.1 L245.8 247.8 C240.3 244 222.2 226 215.7 218 C207.8 208.2 195.6 189.7 189 177.5 C184.7 169.6 183.9 167.4 184.8 166.1 C192.2 155.8 191.5 146.2 182.8 140 C169.4 130.2 149.6 141.9 152.5 157.9 C153.9 165.8 160.4 171.9 169.3 173.5 C172.8 174.2 173.4 174.9 180.1 186.6 C199.1 219.8 217.2 242.1 239.8 259.9 L249 267.2 L249 288.7 L249 310.1 L235.8 297.3 C228.5 290.2 215.8 278 207.5 270.3 C199.2 262.6 187.9 251.5 182.2 245.6 L172 235 L172 226.7 C171.9 207.1 165.5 192 150.2 175.8 C138 162.9 121.4 153.8 105.8 151.6 C100.5 150.8 100.8 150.4 98.9 161 C97.7 168.3 98.3 178.8 100.6 187.7 C106.9 212.4 127.9 233.2 152.5 239.4 C156.4 240.4 160.5 241.7 161.6 242.3 C162.8 243 171.3 251.6 180.6 261.5 C189.8 271.4 198 280.1 198.9 280.8 C200.3 281.9 200.2 282 198 281.6 C196.6 281.3 191.1 280.6 185.7 279.9 L175.9 278.7 L167.8 271.3 C157.3 261.7 148.9 255.8 139.8 251.6 C121.1 242.9 103.7 241.5 85.8 247.1 C82 248.3 79 249.9 79 250.6 C79 252.7 85.8 265 89.7 269.9 C94.5 276 98.1 279.2 106.6 284.9 C117.2 292 125.9 294.5 139.5 294.5 C149.3 294.4 151.5 294.1 159.9 291.1 L169.3 287.8 L185.4 291.5 C201.2 295.1 212.6 299.2 211.5 301 C211.2 301.4 203.3 306 193.9 311.1 L176.8 320.3 L173.2 318.6 C163.3 313.8 152.5 317 146.2 326.5 C143 331.2 142.8 331.9 143.2 338.6 C143.4 344 144.1 346.5 145.9 349.2 C158.1 367 184 357.7 184 335.5 L184 329.4 L203.1 319.6 L222.2 309.8 L225.2 312.6 C229.4 316.7 236.6 326.9 239 332.4 C243.4 342.3 245.3 354.3 245.4 373 C245.5 397.7 242.2 413.7 234.3 426.8 C221.4 448.1 199.8 456.8 175.7 450.4 C172.9 449.7 170.5 449.2 170.3 449.4 C169.7 449.9 191.1 457.8 200.3 460.4 C228.6 468.5 259.9 470.6 289 466.4Z M254.7 210.3 C250.8 196.3 249.7 186.2 250.4 168 C250.9 150.8 252 142.3 255.5 126.5 C257.6 117.3 257.8 117.6 261.1 132.8 C263.7 145.1 264.8 175.3 263.1 188.5 C261.9 197.5 258.5 212.2 257.1 214.8 C256.6 215.7 255.7 214.1 254.7 210.3Z';

  function logoSVG(cls) {
    // no background rect: a filled square flashed cream/white before the ring/tree drew
    return '<svg class="vh-tree ' + (cls || '') + '" viewBox="0 0 512 512" aria-hidden="true" focusable="false">' +
      '<g class="vh-tree__sway">' +
      '<circle class="vh-tree__ring" cx="258.1" cy="254.7" r="223.8" pathLength="1"/>' +
      '<g class="vh-tree__grow"><path fill="currentColor" fill-rule="evenodd" d="' + TREE + '"/></g>' +
      '</g></svg>';
  }

  /* ---------- animated logo: header + hero ---------- */
  function logos() {
    var trees = [];
    // Keep the painted header mark. Swapping it for an SVG re-rendered the header.
    var navTree = d.querySelector('.vh-nav__brand .vh-tree');
    if (navTree) trees.push(navTree);
    var hero = d.getElementById('top');
    var emblem = hero ? hero.querySelector('.vh-hero-tree') : null;
    if (hero && !emblem) {
      emblem = d.createElement('div');
      emblem.className = 'vh-hero-tree';
      emblem.setAttribute('aria-hidden', 'true');
      emblem.innerHTML = logoSVG('vh-tree--hero');
      // sit above the photo + overlay, below the copy block (copy is z-index: 2)
      hero.appendChild(emblem);
    }
    if (emblem) trees.push(emblem.querySelector('svg'));
    function grow(svg, host) {
      if (reduced) { svg.classList.add('is-grown'); if (host) host.classList.add('is-grown'); return; }
      svg.classList.add('is-growing'); if (host) host.classList.add('is-growing');
      setTimeout(function () { svg.classList.remove('is-growing'); svg.classList.add('is-grown'); if (host) { host.classList.remove('is-growing'); host.classList.add('is-grown'); } }, 2700);
    }
    // nav mark is already painted as a static image; grow only the hero watermark
    trees.forEach(function (el) {
      var host = el.closest && el.closest('.vh-hero-tree');
      if (host) grow(el, host);
      else { el.classList.add('is-grown'); }
    });

    // tap / click on the header logo: rustle the branches
    var brand = d.querySelector('.vh-nav__brand');
    if (brand && !reduced) {
      brand.addEventListener('pointerdown', function () {
        var t = brand.querySelector('.vh-tree'); if (!t) return;
        t.classList.remove('is-rustle'); void t.getBoundingClientRect(); t.classList.add('is-rustle');
        setTimeout(function () { t.classList.remove('is-rustle'); }, 1300);
      }, { passive: true });
    }
    if (emblem && !reduced && fine) {
      // pointer near the emblem leans the tree away from it (desktop)
      var sway = emblem.querySelector('.vh-tree__sway');
      hero.addEventListener('pointermove', function (e) {
        var r = emblem.getBoundingClientRect();
        var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        var dx = (e.clientX - cx) / r.width, dy = (e.clientY - cy) / r.height;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 1.2) {
          var lean = Math.max(-5, Math.min(5, -dx * 6));
          sway.style.transition = 'transform .25s ease-out';
          sway.style.transform = 'rotate(' + lean.toFixed(2) + 'deg)';
        } else if (sway.style.transform) {
          sway.style.transition = 'transform 1.2s ease-out';
          sway.style.transform = '';
        }
      }, { passive: true });
    }
  }

  /* ---------- drifting background ---------- */
  function background() {
    var mobileBg = w.matchMedia && w.matchMedia('(max-width: 1023px)').matches;
    var sels = mobileBg
      ? ['#finder', '#reviews', '#interest']
      : ['#your-desk-2027', '#finder', '#gallery', '#spaces', '#stay', '.hd-space', '#reviews', '#faq', '#interest', '.vh-ticker.bg-cream'];
    var els = [];
    sels.forEach(function (s) { d.querySelectorAll(s).forEach(function (e) { e.classList.add('vh-fx-bg'); els.push(e); }); });
    if ('IntersectionObserver' in w) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) { en.target.classList.toggle('vh-fx-off', !en.isIntersecting); });
      }, { rootMargin: '80px 0px' });
      els.forEach(function (e) { io.observe(e); });
    }
    d.addEventListener('visibilitychange', function () {
      d.documentElement.classList.toggle('vh-fx-hidden', d.hidden);
    });
    // Pause ticker tracks while they are off screen.
    var tickers = d.querySelectorAll('.vh-ticker');
    if (tickers.length && 'IntersectionObserver' in w) {
      var tio = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) { en.target.classList.toggle('is-off', !en.isIntersecting); });
      }, { rootMargin: '40px 0px' });
      tickers.forEach(function (tk) { tio.observe(tk); });
    }
    // pointer nudges the pattern gently — desktop only (touch scroll fires pointermove)
    if (!reduced && fine) {
      var px = 0, py = 0, raf = 0;
      var apply = function () {
        raf = 0;
        d.documentElement.style.setProperty('--vh-px', px.toFixed(1) + 'px');
        d.documentElement.style.setProperty('--vh-py', py.toFixed(1) + 'px');
      };
      w.addEventListener('pointermove', function (e) {
        var nx = (e.clientX / w.innerWidth - .5), ny = (e.clientY / w.innerHeight - .5);
        px = -nx * 26; py = -ny * 26;
        if (!raf) raf = requestAnimationFrame(apply);
      }, { passive: true });
    }
  }

  /* ---------- leaf blooms + ripple rings on tap / cursor ---------- */
  function leaves() {
    if (reduced) return;
    var mobile = !fine;
    var c = null, ctx = null;
    var dpr = mobile ? 1 : Math.min(w.devicePixelRatio || 1, 1.5);
    var W = 0, H = 0;
    var scrolling = false, scrollTimer = 0;
    function ensureCanvas() {
      if (c) return;
      c = d.createElement('canvas');
      c.className = 'vh-fx-leaves'; c.setAttribute('aria-hidden', 'true');
      d.body.appendChild(c);
      ctx = c.getContext('2d');
      size();
      w.addEventListener('resize', size, { passive: true });
    }
    function size() {
      if (!c) return;
      W = w.innerWidth; H = w.innerHeight;
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (!mobile) ensureCanvas();

    var parts = [], rings = [], running = false, last = 0;
    var COLORS = ['#8A9A5B', '#6F7A45', '#C9A24B', '#E3C878', '#A3B37A', '#6B4423'];

    function leaf(x, y, burst) {
      var a = Math.random() * Math.PI * 2;
      var sp = burst ? (70 + Math.random() * 130) : (14 + Math.random() * 26);
      parts.push({
        x: x, y: y,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - (burst ? 30 : 10),
        rot: Math.random() * Math.PI * 2, vr: (Math.random() - .5) * (burst ? 5 : 2),
        s: (burst ? 11 : 7) + Math.random() * 8,
        life: 0, max: burst ? 1.6 + Math.random() * .7 : 1.8 + Math.random() * .8,
        col: COLORS[(Math.random() * COLORS.length) | 0],
        sway: Math.random() * 6
      });
    }
    function bloom(x, y, n) {
      rings.push({ x: x, y: y, life: 0, max: 1.2, seeds: 7 });
      for (var i = 0; i < n; i++) leaf(x, y, true);
      start();
    }
    function drawLeaf(p, alpha) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      var s = p.s;
      ctx.globalAlpha = alpha;
      if (sprite.complete && sprite.naturalWidth) {
        ctx.drawImage(sprite, -s, -s, s * 2, s * 2);
      } else {
        ctx.fillStyle = p.col;
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.quadraticCurveTo(s * .75, -s * .25, 0, s);
        ctx.quadraticCurveTo(-s * .75, -s * .25, 0, -s);
        ctx.fill();
      }
      ctx.restore();
    }
    function frame(t) {
      if (!running) return;
      if (scrolling || d.hidden) { running = false; return; }
      var dt = Math.min(.05, (t - last) / 1000 || .016); last = t;
      ctx.clearRect(0, 0, W, H);
      for (var i = rings.length - 1; i >= 0; i--) {
        var r = rings[i]; r.life += dt;
        var k = r.life / r.max;
        if (k >= 1) { rings.splice(i, 1); continue; }
        var ease = 1 - Math.pow(1 - k, 3);
        ctx.globalAlpha = (1 - k) * .6;
        ctx.strokeStyle = '#C9A24B';
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(r.x, r.y, 6 + ease * 54, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = (1 - k) * .25;
        ctx.beginPath(); ctx.arc(r.x, r.y, 6 + ease * 84, 0, Math.PI * 2); ctx.stroke();
      }
      for (var j = parts.length - 1; j >= 0; j--) {
        var p = parts[j]; p.life += dt;
        var q = p.life / p.max;
        if (q >= 1) { parts.splice(j, 1); continue; }
        p.vy += 26 * dt; // gentle gravity, leaves settle
        p.vx *= (1 - 1.2 * dt); p.vy *= (1 - .6 * dt);
        p.x += (p.vx + Math.sin(p.life * 3 + p.sway) * 14) * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        var grow = Math.min(1, p.life / .18); // bloom in
        var alpha = (q < .7 ? 1 : 1 - (q - .7) / .3) * .85;
        var ss = p.s; p.s = ss * (.4 + .6 * grow);
        drawLeaf(p, alpha);
        p.s = ss;
      }
      ctx.globalAlpha = 1;
      if (!parts.length && !rings.length) { running = false; ctx.clearRect(0, 0, W, H); return; }
      requestAnimationFrame(frame);
    }
    function start() {
      if (running || d.hidden || scrolling) return;
      ensureCanvas();
      running = true; last = performance.now(); requestAnimationFrame(frame);
    }
    d.addEventListener('visibilitychange', function () { if (d.hidden) running = false; else if (parts.length || rings.length) start(); });
    w.addEventListener('scroll', function () {
      scrolling = true;
      if (running) running = false;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(function () {
        scrolling = false;
        if (parts.length || rings.length) start();
      }, 160);
    }, { passive: true });

    // leaves only on gold/sage buttons, max 4, drawn from a pre-rendered sprite
    var sprite = new Image();
    sprite.src = '/assets/vh-leaf-sprite.webp';
    d.addEventListener('pointerdown', function (e) {
      var btn = e.target.closest && e.target.closest('.btn-gold, .btn-sage');
      if (!btn) return;
      bloom(e.clientX, e.clientY, 4);
    }, { passive: true });

    // no cursor trail
    if (false && fine) {
      var lx = -999, ly = -999, lt = 0;
      w.addEventListener('pointermove', function (e) {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        var dx = e.clientX - lx, dy = e.clientY - ly;
        var now = performance.now();
        if (dx * dx + dy * dy > 140 * 140 && now - lt > 90) {
          lx = e.clientX; ly = e.clientY; lt = now;
          if (parts.length < 30) { leaf(e.clientX, e.clientY, false); start(); }
        }
      }, { passive: true });
    }
  }

  /* ---------- shared: random-direction, scroll-scrubbed card entrances ---------- */
  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function poseRandom(els, spread) {
    spread = spread == null ? 1 : spread;
    // one of each direction, then shuffled, so a load never piles every card on the same side
    var dirs = [
      { x: -1,    y: 0,    r: -1 },   // left
      { x: 1,     y: 0,    r: 1 },    // right
      { x: 0,     y: -1,   r: -0.35 },// top
      { x: 0,     y: 1,    r: 0.45 }, // bottom
      { x: -0.85, y: -0.75, r: -1 },  // top-left
      { x: 0.85,  y: -0.75, r: 1 },   // top-right
      { x: -0.85, y: 0.8,  r: -0.9 }, // bottom-left
      { x: 0.85,  y: 0.8,  r: 0.9 }   // bottom-right
    ];
    shuffle(dirs);
    els.forEach(function (el, i) {
      var d = dirs[i % dirs.length];
      var distX = (52 + Math.random() * 22) * spread; // 52–74px
      var distY = (44 + Math.random() * 22) * spread; // 44–66px
      var rot = (6 + Math.random() * 6) * (d.r || (Math.random() < 0.5 ? -1 : 1));
      var fs = 0.05 + Math.random() * 0.06;           // start scale 0.89–0.95
      el.style.setProperty('--fx', Math.round(d.x * distX) + 'px');
      el.style.setProperty('--fy', Math.round(d.y * distY) + 'px');
      el.style.setProperty('--fr', rot.toFixed(1) + 'deg');
      el.style.setProperty('--fs', fs.toFixed(3));
      el.style.setProperty('--fan', '0');
    });
  }

  function visBottom() {
    var vh = w.innerHeight;
    var promo = d.querySelector('.vh-promo.is-in');
    if (promo) {
      var pr = promo.getBoundingClientRect();
      if (pr.height > 0 && pr.top < vh) vh = pr.top;
    }
    return vh;
  }

  function scrubItem(el) {
    var r = el.getBoundingClientRect();
    var vis = visBottom();
    // 0 = just arriving at the visible bottom; 1 = the card is fully visible above the promo
    var start = vis * 0.98;
    var end = vis - Math.max(r.height, 80) - 16;
    if (end < vis * 0.40) end = vis * 0.40;
    var p = (start - r.top) / (start - end);
    p = Math.max(0, Math.min(1, p));
    p = p * p * (3 - 2 * p);
    el.style.setProperty('--fan', p.toFixed(3));
  }

  function scrubber(rootEl, items) {
    var ticking = false, visible = false, io;
    function upd() {
      ticking = false;
      if (!visible) return;
      for (var i = 0; i < items.length; i++) scrubItem(items[i]);
    }
    function onScroll() {
      if (!ticking && visible) { ticking = true; requestAnimationFrame(upd); }
    }
    if ('IntersectionObserver' in w) {
      io = new IntersectionObserver(function (en) {
        visible = en[0].isIntersecting;
        if (visible) upd();
      }, { rootMargin: '220px 0px' });
      io.observe(rootEl);
    } else {
      visible = true;
    }
    w.addEventListener('scroll', onScroll, { passive: true });
    w.addEventListener('resize', onScroll, { passive: true });
    upd();
    return function () {
      w.removeEventListener('scroll', onScroll);
      w.removeEventListener('resize', onScroll);
      if (io) io.disconnect();
    };
  }

  /* ---------- offerings: fly in from random directions, scrubbed to scroll ---------- */
  var mobileMotion = w.matchMedia && w.matchMedia('(max-width: 1023px), (pointer: coarse)').matches;

  function oneShot(rootEl) {
    function play() { rootEl.classList.add('vh-fly-in'); }
    if (!('IntersectionObserver' in w)) { play(); return function () {}; }
    var io = new IntersectionObserver(function (en) {
      if (!en[0].isIntersecting) return;
      play();
      io.disconnect();
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    io.observe(rootEl);
    return function () { io.disconnect(); };
  }

  function fan() {
    /* Offerings use CSS scroll-driven vine rows (vhRowIn). No JS pose or scroll scrub. */
  }


  /* ---------- plan finder: same scroll-scrubbed random entrance on step-one options ---------- */
  function planFly() {
    if (reduced || mobileMotion) return;
    var root = d.querySelector('#finder [data-plan-finder]') || d.querySelector('[data-plan-finder]');
    if (!root) return;
    var stop = null;
    function arm() {
      var opts = root.querySelector('.pf__opts');
      if (!opts || !opts.querySelector('[data-who]')) return;
      var btns = [].slice.call(opts.children);
      if (opts.classList.contains('vh-fly') && btns[0] && btns[0].style.getPropertyValue('--fx')) return;
      if (stop) { stop(); stop = null; }
      poseRandom(btns, 0.9);
      opts.classList.add('vh-fly');
      stop = mobileMotion ? oneShot(opts) : scrubber(opts, btns);
    }
    arm();
    if ('MutationObserver' in w) {
      new MutationObserver(function () { arm(); }).observe(root, { childList: true });
    }
  }

  /* header emblem rustles once when the interest form or plan finder succeeds */
  function rustleOnSuccess() {
    if (reduced || !('MutationObserver' in w)) return;
    var done = false;
    function rustle() {
      if (done) return;
      var brand = d.querySelector('.vh-nav__brand');
      if (!brand) return;
      done = true;
      brand.classList.remove('is-rustle'); void brand.offsetWidth; brand.classList.add('is-rustle');
      setTimeout(function () { brand.classList.remove('is-rustle'); }, 1300);
    }
    var ok = d.getElementById('form-success');
    var finder = d.querySelector('#finder');
    var mo = new MutationObserver(function () {
      if (ok && !ok.classList.contains('hidden')) rustle();
      if (finder && finder.querySelector('.pf__result')) rustle();
    });
    if (ok) mo.observe(ok, { attributes: true, attributeFilter: ['class'] });
    if (finder) mo.observe(finder, { childList: true, subtree: true });
  }

  function init() { logos(); background(); leaves(); fan(); planFly(); rustleOnSuccess(); }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', init); else init();
})();
