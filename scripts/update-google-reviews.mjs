#!/usr/bin/env node
// Updates the Google review count for The Village Hub everywhere it appears on the site.
//
// Usage: node scripts/update-google-reviews.mjs --count 26 --rating 5.0 [--dry-run]
//
// The monthly cloud check reads the live figures from Google Maps
// (Apify compass/crawler-google-places, startUrls https://www.google.com/maps?cid=9016622295806614931)
// and runs this script. Every place the count lives is listed in TARGETS, so a new
// mention on the site must be added here too.
//
// The copy says "a perfect rating" and shows five full stars, so the script refuses to
// write anything if the rating is not 5.0. That case needs a person to rewrite the copy.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Each target: file, a regex with exactly one capture group around the number, and a label.
export const TARGETS = [
  { file: 'index.html', label: 'homepage schema aggregateRating.reviewCount',
    re: /("@type": "AggregateRating", "ratingValue": "5\.0", "reviewCount": ")(\d+)(")/ },
  { file: 'index.html', label: 'homepage hero stat tile',
    re: /(>)(\d+)( Google reviews<\/p>)/ },
  { file: 'index.html', label: 'homepage reviews section',
    re: /(A perfect rating across <strong class="text-ink">)(\d+)( verified reviews<\/strong>)/ },
  { file: 'accommodation.html', label: 'Village Stay page, Hub Google score',
    re: /(The Village Hub on Google<br>)(\d+)( reviews)/ },
  { file: 'thank-you-boardroom.html', label: 'boardroom thank-you trust line',
    re: /(&#9733; 5\.0<\/b> &middot; )(\d+)( reviews)/ },
];

export function applyCount(html, re, count) {
  const m = html.match(re);
  if (!m) return { html, found: false, from: null };
  return { html: html.replace(re, `$1${count}$3`), found: true, from: Number(m[2]) };
}

export function run({ count, rating, dryRun = false, root = ROOT, log = console.log }) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`Bad count: ${count}`);
  if (Number(rating).toFixed(1) !== '5.0') {
    throw new Error(`Rating is ${rating}, not 5.0. The site copy says "a perfect rating" with five stars; a person must rewrite it. Nothing changed.`);
  }
  const files = new Map();
  const report = [];
  for (const t of TARGETS) {
    const p = path.join(root, t.file);
    const html = files.has(p) ? files.get(p) : readFileSync(p, 'utf8');
    const r = applyCount(html, t.re, count);
    if (!r.found) throw new Error(`Pattern not found: ${t.label} in ${t.file}. The page changed; update TARGETS. Nothing written.`);
    files.set(p, r.html);
    report.push({ ...t, from: r.from, to: count });
  }
  let changed = 0;
  for (const [p, html] of files) {
    if (readFileSync(p, 'utf8') !== html) {
      changed++;
      if (!dryRun) writeFileSync(p, html);
    }
  }
  for (const r of report) log(`${r.from === r.to ? '  same' : 'UPDATED'}  ${r.file}: ${r.label} ${r.from} -> ${r.to}`);
  log(changed ? `${changed} file(s) ${dryRun ? 'would change' : 'changed'}.` : 'No change needed.');
  return { changed, report };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : undefined; };
  try {
    run({ count: Number(arg('--count')), rating: arg('--rating') ?? '5.0', dryRun: process.argv.includes('--dry-run') });
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
