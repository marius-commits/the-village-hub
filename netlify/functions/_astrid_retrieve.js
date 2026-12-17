// Retrieval for Astrid. Scores short passages from the site and the knowledge base
// and returns the best few for this question, instead of truncating the whole base.
// Postgres full-text (assistant_chunks) is filled by astrid-kb-refresh when that
// migration is applied. Until then this in-function ranker is the source of truth.

const fs = require('fs');
const path = require('path');

const PAGES = [
  ['llms.txt', '/llms.txt'],
  ['pricing.html', '/pricing'],
  ['hot-desk-stellenbosch.html', '/hot-desk-stellenbosch'],
  ['book-boardroom.html', '/book-boardroom'],
  ['boardroom-hire-stellenbosch.html', '/boardroom-hire-stellenbosch'],
  ['private-offices-stellenbosch.html', '/private-offices-stellenbosch'],
  ['virtual-office-stellenbosch.html', '/virtual-office-stellenbosch'],
  ['accommodation.html', '/accommodation'],
  ['privacy.html', '/privacy'],
  ['terms.html', '/terms'],
  ['index.html', '/'],
];

const ROOTS = [process.cwd(), path.join(process.cwd(), '..'), '/var/task', path.join(__dirname, '../..')];

function readPage(name) {
  for (const root of ROOTS) {
    const file = path.join(root, name);
    try { if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8'); } catch { /* next root */ }
  }
  return '';
}

function textOf(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&ndash;/g, '-').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function chunk(source, url, text) {
  const words = text.split(' ');
  const out = [];
  for (let i = 0; i < words.length; i += 140) {
    const content = words.slice(i, i + 160).join(' ').trim();
    if (content.length > 80) out.push({ source, url, title: source, content, priority: 1 });
  }
  return out;
}

let cached = null;
function siteChunks() {
  if (cached) return cached;
  const all = [];
  for (const [file, url] of PAGES) {
    const raw = readPage(file);
    if (raw) all.push(...chunk(file, 'https://www.villagehub.co.za' + url, textOf(raw)));
  }
  cached = all;
  return all;
}

function tokens(s) {
  return new Set(String(s || '').toLowerCase().match(/[a-zà-ÿ0-9]{3,}/g) || []);
}

function score(query, item) {
  const q = tokens(query);
  if (!q.size) return 0;
  const hay = tokens((item.title || '') + ' ' + (item.content || '') + ' ' + (item.url || ''));
  let n = 0;
  q.forEach((w) => { if (hay.has(w)) n++; });
  return n / q.size + (item.priority || 0) / 1000;
}

// Top passages for this question. Lessons are not ranked here: the prompt always includes them.
function retrieve(query, kb, limit = 8) {
  const fromKb = (kb || []).filter((item) => item && item.content && item.category !== 'page').map((item) => ({
    source: item.slug || item.title || 'kb', url: item.url || '', title: item.title || '', content: String(item.content), priority: item.priority || 0,
  }));
  const pool = fromKb.concat(siteChunks());
  const office2 = String(process.env.ASTRID_LIST_OFFICE2 || '').toLowerCase() === 'true';
  const ranked = pool
    .map((item) => ({ item, score: score(query, item) }))
    .filter((row) => row.score > 0 && (office2 || !/\boffice\s*2\b|\b5-seater\b/i.test(row.item.content)))
    .sort((a, b) => b.score - a.score);
  const seen = new Set();
  const out = [];
  for (const row of ranked) {
    const key = row.item.content.slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row.item);
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = { retrieve, siteChunks, score, textOf };
