const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

// The floating WhatsApp button and its "Need help choosing?" pill were removed: Astrid's launcher
// is now the first point of contact on every page. The step-aware help link inside the booking
// and sign-up forms stays.
test('Astrid replaces the floating WhatsApp button; forms keep a step-aware help link', () => {
  const js = read('assets/vh.js');
  const css = read('assets/vh.css');
  assert.doesNotMatch(js, /className = 'vh-wa'|'vh-wa__btn'|Need help choosing\?/, 'no floating WhatsApp button or pill');
  assert.doesNotMatch(css, /\.vh-wa\b/, 'no floating WhatsApp styles');
  assert.match(js, /\/assets\/vh-astrid\.js\?v=\d+/, 'Astrid loads on every page');
  assert.match(js, /Hi, I need help with my /);
  assert.match(js, /gtag\('event', 'need_help'/);
  assert.match(js, /var WA = 'https:\/\/wa\.me\/27632603513'/);
  assert.match(js, /w\.VHNeedHelp = \{ message: message, href: function/);
  assert.doesNotMatch(js, /crisp\.chat|intercom|tawk\.to/i);

  const pages = [
    ['book-boardroom.html', 'boardroom booking', ['date and guests', 'meeting details', 'invoice details', 'check and confirm']],
    ['hot-desk-stellenbosch.html', 'desk booking', ['what you need', 'when', 'your details', 'confirm']],
    ['apply-virtual-office.html', 'virtual office application', ['choose your package', 'your details', 'about the business', 'documents and consent']],
  ];
  for (const [file, flow, steps] of pages) {
    const html = read(file);
    assert.ok(html.includes(`data-vh-flow="${flow}"`), file);
    for (const name of steps) assert.ok(html.includes(`data-vh-step-name="${name}"`), `${file} ${name}`);
    assert.ok(html.includes('VHNeedHelp.placeIn'), file);
    assert.match(html, /\/assets\/vh\.js\?v=\d+/, file);
    assert.match(html, /\/assets\/vh\.css\?v=\d+/, file);
    assert.doesNotMatch(html, /\.vh-wa\b/, file);
    assert.ok(html.includes(`rel="canonical"`), file);
  }

  const desk = read('hot-desk-stellenbosch.html');
  assert.match(desk, /day pass booking/);
  assert.match(desk, /desk plan sign-up/);
});
