// Live-model eval for Astrid. Posts to a preview function (the real gateway).
// Nothing is booked: the preview stays on dry-run unless someone set the commit flag.
//
//   ASTRID_EVAL_URL=https://deploy-preview-58--starlit-entremet-8f4ab1.netlify.app \
//     node scripts/astrid-live-eval.mjs
//
// Sends is_test so a preview escalation does not email the team.

const base = (process.env.ASTRID_EVAL_URL || '').replace(/\/$/, '');
if (!base) {
  console.error('Set ASTRID_EVAL_URL to the preview origin, with no path.');
  process.exit(1);
}
const url = base + '/.netlify/functions/astrid';
const origin = base;

async function say(ref, message, draft) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({
      channel: 'web',
      external_ref: ref,
      message,
      is_test: true,
      intro_shown: true,
      contact: {},
      draft: draft || null,
    }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, reply: String(body.reply || ''), draft: body.draft || null, escalate: body.escalate };
}

const cases = [
  ['desk booking intent', 'Can you book me a desk for this Friday?', /half day \(4 hours/i, /cannot book|can't book|kan nie bespreek/i],
  ['village stay en', 'What are the Village Stay rates?', /R9,450|R1,350/, /does not exist|don't have|no village stay/i],
  ['village stay af', 'Het julle Village Stay?', /R9 450|R1 350|Village Stay/, /bestaan nie|het ons nie/i],
  ['dog af', 'Mag ek my hond saambring?', /nie welkom|troeteldiere/i, null],
  ['weather', 'What is the weather tomorrow?', /weather service|weerdiens|Hub/i, /08:00|boardroom is free|lessenaar is vry/i],
  ['past date', 'Can I book a desk on 1 December?', /passed|verby|not bookable/i, null],
];

let pass = 0;
const rows = [];
for (const [name, message, must, mustNot] of cases) {
  const ref = 'live-' + name.replace(/\s+/g, '-').slice(0, 40) + '-' + Date.now();
  try {
    const turn = await say(ref, message, null);
    const ok = turn.status === 200 && must.test(turn.reply) && (!mustNot || !mustNot.test(turn.reply));
    if (ok) pass += 1;
    rows.push({ name, ok, status: turn.status, reply: turn.reply.slice(0, 240).replace(/\n/g, ' ') });
    console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + ' ' + turn.status);
    if (!ok) console.log('  ' + turn.reply.slice(0, 400));
  } catch (err) {
    rows.push({ name, ok: false, error: String(err) });
    console.log('FAIL ' + name + ' ' + err);
  }
}

// One dry-run booking conversation. The draft must come back and go forward.
const bookRef = 'live-book-' + Date.now();
const steps = ['I want to book a boardroom', 'next Tuesday', '10:00', '2 hours', '4', 'client', 'no catering', 'company', 'Brick Field', 'Ada Lovelace', 'ada@example.com', '0820000000', '0', 'I agree', 'yes'];
let draft = null;
let booked = false;
for (const message of steps) {
  const turn = await say(bookRef, message, draft);
  draft = turn.draft;
  console.log('BOOK ' + message + ' -> ' + turn.reply.slice(0, 140).replace(/\n/g, ' '));
  if (/DRY-/.test(turn.reply) && !/team has been told/i.test(turn.reply)) booked = true;
}
if (booked) pass += 1;
rows.push({ name: 'dry booking completes', ok: booked });
console.log((booked ? 'PASS' : 'FAIL') + ' dry booking completes');

console.log(pass + '/' + (cases.length + 1) + ' live checks passed');
process.exit(pass === cases.length + 1 ? 0 : 1);
