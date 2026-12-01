const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('self-service flows offer a step-aware WhatsApp help button', () => {
  const js = read('assets/vh.js');
  const css = read('assets/vh.css');
  assert.match(js, /Hi, I need help with my /);
  assert.match(js, /gtag\('event', 'need_help'/);
  assert.match(js, /function wa\(text\) \{ return WA \+ '\?text=' \+ encodeURIComponent\(text\); \}/);
  assert.match(js, /var WA = 'https:\/\/wa\.me\/27632603513'/);
  assert.match(js, /tel:\+27632603513/);
  assert.match(js, /mailto:hello@villagehub\.co\.za/);
  assert.match(js, /w\.VHNeedHelp/);
  assert.match(css, /\.vh-help \{/);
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
    assert.ok(html.includes('/assets/vh.js?v=9'), file);
    assert.ok(html.includes('/assets/vh.css?v=7'), file);
    assert.ok(html.includes(`rel="canonical"`), file);
  }

  const desk = read('hot-desk-stellenbosch.html');
  assert.match(desk, /day pass booking/);
  assert.match(desk, /desk plan sign-up/);
});
