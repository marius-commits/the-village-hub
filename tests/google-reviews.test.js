const test = require('node:test');
const assert = require('node:assert');

test('every Google review count target is found on the live pages', async () => {
  const { run } = await import('../scripts/update-google-reviews.mjs');
  const lines = [];
  const { report } = run({ count: 999, rating: '5.0', dryRun: true, log: (l) => lines.push(l) });
  assert.strictEqual(report.length, 5);
  const counts = new Set(report.map((r) => r.from));
  assert.strictEqual(counts.size, 1, `Counts disagree across the site: ${lines.join(' | ')}`);
});

test('refuses to write when the rating is below 5.0', async () => {
  const { run } = await import('../scripts/update-google-reviews.mjs');
  assert.throws(() => run({ count: 30, rating: '4.9', dryRun: true, log: () => {} }), /not 5\.0/);
});
