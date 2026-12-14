const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CRM = require('../assets/vh-crm');
global.VHCrm = CRM;
const Board = require('../assets/vh-crm-board');
const { run } = require('../netlify/functions/staff-leads');

const ID = '11111111-1111-4111-8111-111111111111';
const TUE_10 = new Date('2026-12-15T08:00:00.000Z'); // Tuesday 10:00 SAST
const TEAM = [{ email: 'christel@villagehub.co.za', full_name: 'Christel', role: 'admin' }];

function lead(over) {
  return Object.assign({
    id: ID,
    created_at: '2026-12-15T08:00:00.000Z',
    updated_at: '2026-12-15T08:00:00.000Z',
    source: 'website',
    product: 'hot_desk',
    first_name: 'Janice',
    last_name: 'Ndlovu',
    email: 'janice@example.co.za',
    phone: '0765793659',
    status: 'new',
    owner: 'christel',
    first_response_at: null,
  }, over);
}

test('business hours skip the weekend and start at 08:00 SAST', () => {
  const created = new Date('2026-12-11T14:30:00.000Z'); // Friday 16:30 SAST
  const monday = new Date('2026-12-14T07:00:00.000Z'); // Monday 09:00 SAST
  // 30 minutes on Friday plus 60 on Monday.
  assert.equal(CRM.businessMinutesBetween(created, monday), 90);
  const saturday = new Date('2026-12-12T10:00:00.000Z'); // Saturday 12:00 SAST
  const earlyMonday = new Date('2026-12-14T06:30:00.000Z'); // Monday 08:30 SAST
  assert.equal(CRM.businessMinutesBetween(saturday, earlyMonday), 30);
});

test('first-reply SLA is 1 business hour on WhatsApp and 4 on forms', () => {
  const wa = lead({ source: 'whatsapp' });
  assert.equal(CRM.slaState(wa, new Date('2026-12-15T08:40:00.000Z')), 'due_soon');
  assert.equal(CRM.slaState(wa, new Date('2026-12-15T09:00:00.000Z')), 'overdue');
  const form = lead({ source: 'website' });
  assert.equal(CRM.slaState(form, new Date('2026-12-15T09:00:00.000Z')), 'waiting');
  assert.equal(CRM.slaState(form, new Date('2026-12-15T10:00:00.000Z')), 'due_soon');
  assert.equal(CRM.slaState(form, new Date('2026-12-15T12:00:00.000Z')), 'overdue');
  assert.equal(CRM.slaState(lead({ first_response_at: '2026-12-15T08:05:00.000Z' }), TUE_10), null);
});

test('customer waiting needs a reply from us and a later inbound message', () => {
  assert.equal(CRM.customerWaiting(lead({
    first_response_at: '2026-12-10T08:00:00.000Z',
    last_contacted_at: '2026-12-10T08:00:00.000Z',
    last_inbound_at: '2026-12-14T08:00:00.000Z',
  })), true);
  assert.equal(CRM.customerWaiting(lead({
    first_response_at: '2026-12-14T09:00:00.000Z',
    last_contacted_at: '2026-12-14T09:00:00.000Z',
    last_inbound_at: '2026-12-14T08:00:00.000Z',
  })), false);
  assert.equal(CRM.customerWaiting(lead({ last_inbound_at: '2026-12-14T08:00:00.000Z' })), false);
});

test('stale is five days without activity, and a future nurture date holds it', () => {
  const now = new Date('2026-12-15T08:00:00.000Z');
  assert.equal(CRM.isStale(lead({
    status: 'contacted',
    updated_at: '2026-12-09T08:00:00.000Z',
    created_at: '2026-12-01T08:00:00.000Z',
  }), now), true);
  assert.equal(CRM.isStale(lead({
    status: 'contacted',
    updated_at: '2026-12-12T08:00:00.000Z',
    created_at: '2026-12-12T08:00:00.000Z',
  }), now), false);
  assert.equal(CRM.isStale(lead({
    status: 'nurture',
    created_at: '2026-11-01T08:00:00.000Z',
    updated_at: '2026-11-01T08:00:00.000Z',
    next_action_at: '2026-12-20T07:00:00.000Z',
  }), now), false);
  assert.equal(CRM.isStale(lead({ status: 'won', created_at: '2026-01-01T08:00:00.000Z' }), now), false);
});

test('bookings, tests and staff leave the enquiry pipeline before any backfill', () => {
  assert.equal(CRM.classify(lead({ source: 'spacebring_self_service', kind: 'enquiry' }), TEAM), 'booking');
  assert.equal(CRM.classify(lead({ source: 'repeat_booking' }), TEAM), 'booking');
  assert.equal(CRM.classify(lead({ first_name: 'TEST', last_name: 'Booking', source: 'website' }), TEAM), 'test');
  assert.equal(CRM.classify(lead({ email: 'christel@villagehub.co.za', source: 'website' }), TEAM), 'internal');
  assert.equal(CRM.classify(lead({ source: 'whatsapp', phone: '0765793659' }), TEAM), 'enquiry');
  assert.equal(CRM.isTestLead(lead({ first_name: 'Testament' })), false);

  const now = TUE_10;
  const model = CRM.boardModel([
    lead({ id: 'a', first_name: 'Janice', source: 'whatsapp' }),
    lead({ id: 'b', first_name: 'Lizelle', last_name: '', source: 'repeat_booking', email: 'lizelle@example.co.za' }),
    lead({ id: 'c', first_name: 'TEST', source: 'website', email: 'test@example.co.za' }),
    lead({ id: 'd', first_name: 'Christel', source: 'website', email: 'christel@villagehub.co.za' }),
  ], { now, team: TEAM, ui: {} });
  assert.deepEqual(model.columns[0].leads.map((l) => l.first_name), ['Janice']);
  assert.equal(model.bookings.length, 1);
  assert.equal(model.bookings[0].name, 'Lizelle');
  assert.equal(model.other.length, 2);
  assert.equal(model.counts.pipeline, 1);
});

test('search, source and owner filters narrow the board', () => {
  const rows = [
    lead({ id: 'a', first_name: 'Janice', source: 'whatsapp', phone: '0761111111' }),
    lead({ id: 'b', first_name: 'Adrian', source: 'google_ads', owner: 'marius@brick-field.co.za', owner_email: 'marius@brick-field.co.za' }),
  ];
  const team = TEAM.concat([{ email: 'marius@brick-field.co.za', full_name: 'Marius' }]);
  const byPhone = CRM.boardModel(rows, { now: TUE_10, team, ui: { q: '076111' } });
  assert.equal(byPhone.counts.pipeline, 1);
  assert.equal(byPhone.columns[0].leads[0].first_name, 'Janice');
  const bySource = CRM.boardModel(rows, { now: TUE_10, team, ui: { source: 'google_ads' } });
  assert.equal(bySource.columns[0].leads[0].first_name, 'Adrian');
  const mine = CRM.boardModel(rows, {
    now: TUE_10, team, staffEmail: 'marius@brick-field.co.za', ui: { owner: 'mine' },
  });
  assert.equal(mine.columns[0].leads[0].first_name, 'Adrian');
});

test('newest created leads sit on top, and type filters the enquiry', () => {
  const older = lead({ id: 'old', first_name: 'Older', created_at: '2026-12-01T08:00:00.000Z', product: 'private_office' });
  const newer = lead({ id: 'new', first_name: 'Newer', created_at: '2026-12-14T08:00:00.000Z', product: 'hot_desk' });
  const pass = lead({
    id: 'pass', first_name: 'Day', created_at: '2026-12-15T08:00:00.000Z',
    product: 'hot_desk', source_detail: 'Desk self-service day HD-1', external_ref: 'desk_day:HD-1',
    source: 'spacebring_self_service',
  });
  const room = lead({ id: 'room', first_name: 'Room', created_at: '2026-12-10T08:00:00.000Z', product: 'meeting_room' });
  const model = CRM.boardModel([older, newer, room], { now: TUE_10, team: TEAM, ui: {} });
  assert.deepEqual(model.columns[0].leads.map((l) => l.first_name), ['Newer', 'Room', 'Older']);
  const oldest = CRM.boardModel([older, newer], { now: TUE_10, team: TEAM, ui: { sort: 'oldest' } });
  assert.deepEqual(oldest.columns[0].leads.map((l) => l.first_name), ['Older', 'Newer']);
  const desks = CRM.boardModel([older, newer, room], { now: TUE_10, team: TEAM, ui: { type: 'hot_desk' } });
  assert.deepEqual(desks.columns[0].leads.map((l) => l.first_name), ['Newer']);
  assert.equal(CRM.enquiryType(pass), 'day_pass');
  assert.equal(CRM.enquiryType(room), 'room');
  assert.equal(CRM.typeLabel(room), 'Meeting room');
  const bookings = CRM.boardModel([
    lead({ id: 'b1', first_name: 'Early', last_name: '', source: 'repeat_booking', email: 'early@example.co.za', created_at: '2026-11-01T08:00:00.000Z' }),
    lead({ id: 'b2', first_name: 'Late', last_name: '', source: 'repeat_booking', email: 'late@example.co.za', created_at: '2026-12-12T08:00:00.000Z' }),
  ], { now: TUE_10, team: TEAM, ui: {} });
  assert.deepEqual(bookings.bookings.map((g) => g.name), ['Late', 'Early']);
});

test('the list can group by type and the shell offers sort and type', () => {
  const ctx = {
    layout: 'mobile',
    now: TUE_10,
    staff: { email: 'christel@villagehub.co.za' },
    data: {
      leads: [
        lead({ id: 'a', first_name: 'Janice', product: 'hot_desk' }),
        lead({ id: 'b', first_name: 'Adrian', product: 'private_office', created_at: '2026-12-10T08:00:00.000Z' }),
      ],
      team: TEAM,
      crm: { columns: true, stages: true },
    },
    ui: { lane: 'pipeline', view: 'list', stage: 'new', q: '', source: '', owner: '', sort: 'newest', type: '', groupType: true, listStatus: 'all' },
  };
  const html = Board.shellHtml(ctx);
  assert.match(html, /Newest first/);
  assert.match(html, /Overdue first/);
  assert.match(html, /All types/);
  assert.match(html, /Day pass/);
  assert.match(html, /Group by type|Grouped by type/);
  assert.match(html, /crm-typehead/);
  assert.match(html, /Hot desk/);
  assert.match(html, /Private office/);
  const hotAt = html.indexOf('Hot desk');
  const privateAt = html.indexOf('Private office');
  assert.ok(hotAt > 0 && hotAt < privateAt);
});

test('won, lost and nurture each require their field', () => {
  const existing = lead({ status: 'contacted' });
  assert.match(CRM.statusError(existing, { status: 'won' }), /monthly value/);
  assert.match(CRM.statusError(existing, { status: 'won', won_value_zar: '0' }), /monthly value/);
  assert.equal(CRM.statusError(existing, { status: 'won', won_value_zar: '4500' }), null);
  assert.match(CRM.statusError(existing, { status: 'lost' }), /reason/);
  assert.equal(CRM.statusError(existing, { status: 'lost', lost_reason_code: 'location' }), null);
  assert.match(CRM.statusError(existing, { status: 'nurture' }), /wake-up/);
  assert.equal(CRM.statusError(existing, { status: 'nurture', next_action_at: '2026-12-20T07:00:00.000Z' }), null);
  assert.equal(CRM.statusError(existing, { status: 'toured' }), null);
});

test('+2 business days from a Friday lands on Tuesday morning', () => {
  const friday = new Date('2026-12-11T08:00:00.000Z'); // Friday 10:00 SAST
  const dates = CRM.quickDates(friday);
  assert.equal(CRM.sastParts(new Date(dates.two)).key, '2026-12-15');
  assert.equal(CRM.sastParts(new Date(dates.two)).hour, 9);
  assert.equal(CRM.sastParts(new Date(dates.day)).key, '2026-12-12');
});

test('board markup has the stages, a move menu, and keeps bookings off the pipeline', () => {
  const ctx = {
    layout: 'mobile',
    now: TUE_10,
    staff: { email: 'christel@villagehub.co.za' },
    data: {
      leads: [
        lead({ id: 'a', first_name: 'Janice', last_name: '', source: 'whatsapp', created_at: '2026-12-15T06:00:00.000Z' }),
        lead({ id: 'b', first_name: 'Lizelle', last_name: '', source: 'repeat_booking', email: 'lizelle@example.co.za' }),
      ],
      team: TEAM,
      crm: { columns: false, stages: false },
    },
    ui: { lane: 'pipeline', view: 'board', stage: 'new', q: '', source: '', owner: '' },
  };
  const mobile = Board.resultsHtml(ctx);
  assert.match(mobile, /Move to…/);
  assert.match(mobile, /Tour booked/);
  assert.match(mobile, /Janice/);
  assert.doesNotMatch(mobile, /Lizelle/);
  assert.match(mobile, /data-stage-tab="new"/);
  assert.doesNotMatch(mobile, /data-stage="won"/);

  ctx.layout = 'desktop';
  const desktop = Board.resultsHtml(ctx);
  assert.match(desktop, /draggable="true"/);
  assert.match(desktop, /data-stage="toured"/);
  assert.match(desktop, /data-stage="nurture"/);
  assert.match(desktop, /Proposal \/ Quote/);
  assert.match(desktop, /First reply overdue/);
  assert.doesNotMatch(desktop, /Lizelle/);

  ctx.ui.lane = 'bookings';
  const bookings = Board.resultsHtml(ctx);
  assert.match(bookings, /Lizelle/);
  assert.match(bookings, /Repeat booking/);

  ctx.ui.lane = 'pipeline';
  ctx.ui.view = 'list';
  const list = Board.resultsHtml(ctx);
  assert.match(list, /Called/);
  assert.match(list, /WhatsApped/);
  assert.match(list, /Save next action/);
  assert.match(list, /Janice/);
  assert.doesNotMatch(list, /Lizelle/);
});

test('the shell tells staff when the migration is not applied yet', () => {
  const note = Board.banner({ crm: { columns: false, stages: false }, migration: true });
  assert.match(note, /customer-waiting/);
  assert.match(note, /Toured/);
  assert.equal(Board.banner({ crm: { columns: true, stages: true }, migration: true }), '');
});

function fakeLib(rows, opts) {
  const o = opts || {};
  const updates = [];
  const events = [];
  return {
    updates,
    events,
    configured: () => true,
    guard: async () => ({ staff: { email: 'christel@villagehub.co.za', role: 'admin', full_name: 'Christel' } }),
    clean: (value, max = 500) => {
      if (value === undefined || value === null) return null;
      const s = String(value).trim();
      return s ? s.slice(0, max) : null;
    },
    bad: (msg, code, errorCode) => ({ statusCode: code || 400, body: JSON.stringify({ error: msg, code: errorCode }) }),
    ok: (body) => ({ statusCode: 200, body: JSON.stringify(body) }),
    selectRows: async (table, query) => {
      if (table === 'staff_access') return TEAM;
      if (table === 'lead_events') return [];
      if (o.missingKind && /kind/.test(query)) {
        throw new Error("Could not find the 'kind' column of 'leads' in the schema cache");
      }
      if (/status=eq\.toured/.test(query)) {
        throw new Error('invalid input value for enum lead_status: "toured"');
      }
      if (query.includes('id=eq.')) return rows.filter((r) => query.includes(r.id));
      return rows;
    },
    updateRows: async (table, filter, patch) => {
      if (patch.value_monthly_zar !== undefined) {
        throw new Error("Could not find the 'value_monthly_zar' column of 'leads' in the schema cache");
      }
      if (patch.status === 'toured') {
        throw new Error('invalid input value for enum lead_status: "toured"');
      }
      updates.push(Object.assign({}, patch));
      return [Object.assign({}, rows[0], patch)];
    },
    insertRow: async (table, row) => { events.push(row); return row; },
    sb: async () => ({}),
  };
}

test('the board load still returns leads when the new columns are missing', async () => {
  const lib = fakeLib([lead()], { missingKind: true });
  const res = await run({ httpMethod: 'GET', queryStringParameters: { view: 'board' } }, { lib });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.crm.columns, false);
  assert.equal(body.crm.stages, false);
  assert.equal(body.leads.length, 1);
  assert.equal(body.leads[0].first_name, 'Janice');
});

test('won requires a value, lost requires a reason, and a missing column is retried', async () => {
  const lib = fakeLib([lead({ status: 'contacted' })]);
  const won = await run({
    httpMethod: 'POST',
    body: JSON.stringify({ id: ID, status: 'won' }),
  }, { lib });
  assert.equal(won.statusCode, 400);
  assert.match(JSON.parse(won.body).error, /monthly value/);
  assert.equal(lib.updates.length, 0);

  const lost = await run({
    httpMethod: 'POST',
    body: JSON.stringify({ id: ID, status: 'lost', lost_reason_code: 'price' }),
  }, { lib });
  assert.equal(lost.statusCode, 200);
  assert.equal(lib.updates[0].status, 'lost');
  assert.equal(lib.updates[0].lost_reason_code, 'price');
  assert.equal(lib.updates[0].lost_reason, 'Price');
  assert.equal(lib.updates[0].value_monthly_zar, undefined);

  const saved = await run({
    httpMethod: 'POST',
    body: JSON.stringify({ id: ID, status: 'won', won_value_zar: 'R 4 500' }),
  }, { lib });
  assert.equal(saved.statusCode, 200);
  const wonPatch = lib.updates[lib.updates.length - 1];
  assert.equal(wonPatch.status, 'won');
  assert.equal(wonPatch.won_value_zar, 4500);
  assert.equal(wonPatch.value_monthly_zar, undefined);
});

test('Toured reports that the status migration is still waiting', async () => {
  const lib = fakeLib([lead({ status: 'contacted' })]);
  const res = await run({
    httpMethod: 'POST',
    body: JSON.stringify({ id: ID, status: 'toured' }),
  }, { lib });
  assert.equal(res.statusCode, 503);
  const body = JSON.parse(res.body);
  assert.equal(body.code, 'migration');
  assert.match(body.error, /Toured|migration/i);
});

test('a logged call moves New to Contacted', async () => {
  const lib = fakeLib([lead()]);
  const res = await run({
    httpMethod: 'POST',
    body: JSON.stringify({ id: ID, contact: 'call' }),
  }, { lib });
  assert.equal(res.statusCode, 200);
  assert.equal(lib.updates[0].status, 'contacted');
  assert.equal(lib.updates[0].last_contact_channel, 'call');
  assert.equal(lib.events[0].kind, 'contact');
});

test('phase 1 SQL is additive and the WhatsApp change is its own file', () => {
  const root = path.join(__dirname, '..', 'supabase');
  const statuses = fs.readFileSync(path.join(root, 'migrations', '20261214100000_crm_phase1_statuses.sql'), 'utf8');
  const columns = fs.readFileSync(path.join(root, 'migrations', '20261214101000_crm_phase1.sql'), 'utf8');
  const wa = fs.readFileSync(path.join(root, 'migrations', '20261214110000_wa_outbound_sync_lead.sql'), 'utf8');
  const backfill = fs.readFileSync(path.join(root, 'scripts', '20261214_crm_phase1_backfill.sql'), 'utf8');
  for (const sql of [statuses, columns, wa, backfill]) {
    assert.doesNotMatch(sql, /\bdrop\s+table\b/i);
    assert.doesNotMatch(sql, /\bdrop\s+column\b/i);
    assert.doesNotMatch(sql, /\brename\s+(column|table)\b/i);
    assert.doesNotMatch(sql, /\bdelete\s+from\b/i);
  }
  assert.match(statuses, /add value if not exists 'toured'/);
  assert.match(statuses, /add value if not exists 'nurture'/);
  assert.match(columns, /add column if not exists kind/);
  assert.match(columns, /phone_e164/);
  assert.match(columns, /lost_reason_code/);
  assert.match(columns, /first_response_at := now\(\)/);
  assert.match(columns, /won_at := now\(\)/);
  assert.doesNotMatch(columns, /trg_wa_message_sync_lead/);
  assert.match(wa, /direction in \('in', 'out'\)/);
  assert.match(wa, /l\.status = 'new' and last_out_at is not null/);
  assert.match(wa, /wa_hd_norm_phone_za/);
  assert.doesNotMatch(wa, /Backfilled from Hub WhatsApp/);
  assert.match(wa, /drop trigger if exists trg_wa_message_sync_lead/);
  assert.match(backfill, /kind = 'booking'/);
  assert.match(backfill, /kind = 'test'/);
  assert.match(backfill, /kind = 'internal'/);
  assert.match(backfill, /phone_e164/);
  assert.match(backfill, /status not in \('won', 'lost'\)/);
  const page = fs.readFileSync(path.join(__dirname, '..', 'admin', 'command.html'), 'utf8');
  assert.match(page, /vh-crm-board\.js/);
  const toml = fs.readFileSync(path.join(__dirname, '..', 'netlify.toml'), 'utf8');
  const leadsRule = toml.slice(toml.indexOf('from = "/admin/leads"\n'), toml.indexOf('from = "/admin/leads"\n') + 120);
  assert.match(leadsRule, /to = "\/admin\/command\.html"/);
  assert.match(leadsRule, /force = true/);
  assert.match(page, /vh-lead-timeline\.js/);
  assert.match(page, /Fraunces/);
});
