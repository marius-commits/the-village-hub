const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'kiosk.html'), 'utf8');
const toml = fs.readFileSync(path.join(__dirname, '..', 'netlify.toml'), 'utf8');

function section(name) {
  const start = html.indexOf('data-slide="' + name + '"');
  assert.ok(start > 0, name + ' slide exists');
  const next = html.indexOf('<section', start + 1);
  return html.slice(start, next === -1 ? html.length : next);
}

test('front desk intro keeps the published wording', () => {
  assert.match(html, /<h1>Work\. Meet\. Stay\.<\/h1>/);
  assert.match(html, /Coworking desks, boardrooms, private offices and boutique suites at Nooitgedacht Village, Stellenbosch\. Tap a photo to find out more, or ask us at the front desk\./);
  assert.match(html, /Questions\? Ask us at the front desk or WhatsApp 063 260 3513/);
});

test('welcome hint sits after the cards, not inside a photo', () => {
  const welcome = section('welcome');
  const cardsEnd = welcome.indexOf('</div>\n          <div class="welcome-navline">');
  const hint = welcome.indexOf('class="swipe-hint"');
  const lastLabel = welcome.lastIndexOf('class="card-label"');
  assert.ok(cardsEnd > lastLabel, 'hint row follows the cards');
  assert.ok(hint > cardsEnd, 'swipe hint is in the row under the cards');
  assert.doesNotMatch(welcome.slice(0, cardsEnd), /swipe-hint/);
});

test('each detail slide pairs two landscape photos', () => {
  ['desks', 'offices', 'boardrooms', 'stay'].forEach(function (name) {
    const block = section(name);
    const photos = block.match(/<img /g) || [];
    assert.equal(photos.length, 2, name + ' has two photos');
    assert.match(block, /class="photo-stack"/);
  });
  assert.match(html, /aspect-ratio:\s*16\s*\/\s*9/);
  assert.match(html, /object-fit:\s*cover/);
});

test('office, desk, room and stay prices match the public pages', () => {
  const offices = section('offices');
  assert.match(offices, /A private office for your team/);
  assert.match(offices, /R7,500/);
  assert.match(offices, /R13,950/);
  assert.match(offices, /R20,950/);
  const desks = section('desks');
  assert.match(desks, /R60/);
  assert.match(desks, /R150/);
  assert.match(desks, /R250/);
  assert.match(desks, /R3,000/);
  assert.match(desks, /R3,500/);
  assert.match(desks, /R1,500/);
  assert.match(desks, /R1,750/);
  const rooms = section('boardrooms');
  assert.match(rooms, /R350/);
  assert.match(rooms, /R390/);
  assert.match(section('stay'), /R1,350/);
});

test('the kiosk keeps its own URL and stays out of search', () => {
  assert.match(html, /noindex, nofollow/);
  assert.match(toml, /from = "\/kiosk\.html"\s+to = "\/kiosk"/);
});
