// GET  /.netlify/functions/staff-leads[?status=<s>|all]
// GET  /.netlify/functions/staff-leads?view=board
// GET  /.netlify/functions/staff-leads?id=<uuid>
// POST /.netlify/functions/staff-leads
//   { id, status?, note?, lost_reason?, lost_reason_code?, won_value_zar?,
//     owner?, contact?: call|whatsapp|email, next_action?, next_action_at?,
//     board_position? }
//
// view=board returns every lead (the page splits enquiries, bookings and
// tests). The default GET stays the open list the older page asked for.
//
// Won needs a monthly value. Lost needs a reason from the list. Nurture
// needs a wake-up date. Columns added by the Phase 1 migration are optional:
// a missing column is stripped and the save is retried. Toured and Nurture
// return a clear error until those enum values exist.

const L = require('./_lib');
const CRM = require('../../assets/vh-crm');

const CHANNELS = ['call', 'whatsapp', 'email'];
const OPEN = ['new', 'contacted', 'viewing_booked', 'quoted'];
const COLS = [
  'id', 'created_at', 'updated_at', 'source', 'source_detail', 'landing_page', 'product',
  'first_name', 'last_name', 'company', 'email', 'phone', 'preferred_date', 'message',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'gclid', 'gbraid', 'wbraid', 'status', 'owner',
  'first_response_at', 'won_value_zar', 'lost_reason', 'notes', 'won_at',
  'last_contacted_at', 'last_contact_channel', 'next_action', 'next_action_at',
].join(',');
const CRM_COLS = [
  'kind', 'owner_email', 'stage_changed_at', 'board_position', 'value_monthly_zar',
  'lost_reason_code', 'phone_e164', 'email_norm', 'snoozed_until', 'last_inbound_at',
  'last_activity_at', 'utm_content', 'spacebring_customer_ref',
].join(',');
const EXT_COLS = COLS + ',' + CRM_COLS;
const BASE_COLS = COLS.split(',').filter(function (c) {
  return !/last_contacted_at|last_contact_channel|next_action|gbraid|wbraid/.test(c);
}).join(',');
const OPTIONAL = {
  owner_email: 1, stage_changed_at: 1, board_position: 1, value_monthly_zar: 1,
  lost_reason_code: 1, phone_e164: 1, snoozed_until: 1, last_activity_at: 1,
  last_inbound_at: 1, kind: 1, spacebring_customer_ref: 1, utm_content: 1, email_norm: 1,
};

function sortLeads(rows) {
  const rank = (l) => {
    const open = OPEN.includes(l.status);
    const silent = open && !l.first_response_at;
    const age = Date.now() - new Date(l.created_at).getTime();
    const old = silent && age > 24 * 3600 * 1000;
    if (old) return 0;
    if (silent) return 1;
    if (open) return 2;
    return 3;
  };
  return rows.slice().sort((a, b) => {
    const d = rank(a) - rank(b);
    if (d) return d;
    return new Date(a.created_at) - new Date(b.created_at);
  });
}

function columnError(err) {
  return /column|schema cache/i.test(err && err.message || '');
}

function enumError(err) {
  return /invalid input value for enum|enum lead_status/i.test(err && err.message || '');
}

async function selectLeads(lib, filter) {
  const attempts = [EXT_COLS, COLS, BASE_COLS];
  let last;
  for (let i = 0; i < attempts.length; i++) {
    try {
      const rows = await lib.selectRows('leads', `${filter}&select=${attempts[i]}&order=created_at.asc&limit=400`);
      return { rows: rows || [], columns: i === 0, followUp: i < 2 };
    } catch (err) {
      last = err;
      if (!columnError(err)) throw err;
    }
  }
  throw last;
}

async function stagesReady(lib) {
  try {
    await lib.selectRows('leads', 'status=eq.toured&select=id&limit=1');
    return true;
  } catch (err) {
    if (enumError(err) || /toured/i.test(err.message || '')) return false;
    throw err;
  }
}

function missingColumn(err) {
  const msg = err && err.message || '';
  const quoted = /could not find the '([^']+)' column/i.exec(msg)
    || /column "([^"]+)"/i.exec(msg)
    || /'([a-z0-9_]+)' column/i.exec(msg);
  return quoted && quoted[1];
}

async function updateLead(lib, id, patch) {
  let current = Object.assign({}, patch);
  let last;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (!Object.keys(current).length) {
      const empty = new Error('Those fields are waiting on the database migration.');
      empty.code = 'migration';
      throw empty;
    }
    try {
      return await lib.updateRows('leads', `id=eq.${id}`, current);
    } catch (err) {
      last = err;
      if (enumError(err)) {
        const blocked = new Error('That stage is waiting on the database migration. New, Contacted, Tour booked, Proposal / Quote, Won and Lost still save.');
        blocked.code = 'migration';
        throw blocked;
      }
      const col = missingColumn(err);
      if (col && OPTIONAL[col] && Object.prototype.hasOwnProperty.call(current, col)) {
        delete current[col];
        continue;
      }
      if (columnError(err)) {
        const slim = {};
        Object.keys(current).forEach((key) => {
          if (!OPTIONAL[key]) slim[key] = current[key];
        });
        if (Object.keys(slim).length && Object.keys(slim).length < Object.keys(current).length) {
          current = slim;
          continue;
        }
        if (/last_contacted_at|next_action/.test(err.message || '')) {
          const blocked = new Error('The leads migration has not been applied yet.');
          blocked.code = 'migration';
          throw blocked;
        }
      }
      throw err;
    }
  }
  throw last || new Error('Could not update the lead');
}

function applyStatus(existing, body, patch) {
  const err = CRM.statusError(existing, body);
  if (err) return err;
  if (body.status === undefined || body.status === existing.status) return null;
  patch.status = body.status;
  if (body.status === 'won') {
    const v = CRM.money(body.won_value_zar);
    patch.won_value_zar = v;
    patch.value_monthly_zar = v;
  }
  if (body.status === 'lost') {
    patch.lost_reason_code = body.lost_reason_code;
    const label = CRM.lostLabel(body.lost_reason_code);
    const extra = CRM.clean(body.lost_reason, 300);
    patch.lost_reason = extra ? `${label}: ${extra}` : label;
  }
  if (body.status === 'nurture') {
    patch.next_action_at = new Date(body.next_action_at).toISOString();
    patch.next_action = CRM.clean(body.next_action, 300) || existing.next_action || 'Wake up';
    patch.snoozed_until = patch.next_action_at;
  }
  return null;
}

async function run(event, deps) {
  const lib = deps.lib;
  if (!['GET', 'POST'].includes(event.httpMethod)) return lib.bad('Method Not Allowed', 405);
  if (!lib.configured()) return lib.bad('Not configured', 503);

  const gate = await lib.guard(event);
  if (gate.response) return gate.response;
  const staff = gate.staff;

  try {
    if (event.httpMethod === 'GET') {
      const qs = event.queryStringParameters || {};
      const status = lib.clean(qs.status, 30);
      const id = lib.clean(qs.id, 60);
      const board = qs.view === 'board';

      if (id) {
        if (!/^[0-9a-f-]{36}$/i.test(id)) return lib.bad('Missing lead id');
        const found = await selectLeads(lib, `id=eq.${id}`);
        const lead = found.rows[0];
        if (!lead) return lib.bad('Not found', 404);
        let events = [];
        try {
          events = await lib.selectRows('lead_events', `lead_id=eq.${id}&select=id,at,kind,from_status,to_status,actor,detail&order=at.desc&limit=80`);
        } catch (err) {
          events = [];
        }
        return lib.ok({ lead, events: events || [], migration: found.followUp, crm: { columns: found.columns } });
      }

      let filter = 'status=in.(new,contacted,viewing_booked,quoted)';
      if (board || status === 'all') filter = 'id=not.is.null';
      else if (CRM.STATUSES.includes(status) && OPEN.includes(status)) filter = `status=eq.${status}`;
      else if (status && CRM.STATUSES.includes(status)) filter = `status=eq.${status}`;

      let found;
      try {
        found = await selectLeads(lib, filter);
      } catch (err) {
        // A status value the database does not know yet (toured, nurture).
        if (!enumError(err)) throw err;
        found = await selectLeads(lib, 'status=in.(new,contacted,viewing_booked,quoted)');
      }

      let stages = false;
      try { stages = await stagesReady(lib); } catch (err) { stages = false; }

      const team = await lib.selectRows(
        'staff_access',
        'status=eq.approved&active=is.true&select=email,full_name,role&order=full_name.asc'
      ).catch(() => []);

      return lib.ok({
        leads: board ? (found.rows || []) : sortLeads(found.rows || []),
        team: team || [],
        migration: found.followUp,
        crm: { columns: found.columns, stages },
        staff: { email: staff.email, role: staff.role, full_name: staff.full_name },
      });
    }

    let body;
    try { body = JSON.parse(event.body || '{}'); } catch { return lib.bad('Bad JSON'); }
    const id = lib.clean(body.id, 60);
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return lib.bad('Missing lead id');

    const found = await selectLeads(lib, `id=eq.${id}`);
    const existing = found.rows[0];
    if (!existing) return lib.bad('Not found', 404);

    const team = await lib.selectRows(
      'staff_access',
      'status=eq.approved&active=is.true&select=email,full_name,role'
    ).catch(() => []);

    const patch = {};
    const statusMessage = applyStatus(existing, body, patch);
    if (statusMessage) return lib.bad(statusMessage);

    if (body.lost_reason !== undefined && body.status !== 'lost') {
      patch.lost_reason = lib.clean(body.lost_reason, 300);
    }
    if (body.won_value_zar !== undefined && body.status !== 'won' && body.won_value_zar !== null && body.won_value_zar !== '') {
      const v = CRM.money(body.won_value_zar);
      if (v === null || v < 0) return lib.bad('Won value must be a number');
      patch.won_value_zar = v;
      patch.value_monthly_zar = v;
    }
    if (body.owner !== undefined) {
      const owner = lib.clean(body.owner, 180);
      if (!owner) {
        patch.owner = null;
        patch.owner_email = null;
      } else {
        const person = (team || []).find((p) => String(p.email).toLowerCase() === owner.toLowerCase()
          || String(p.email).split('@')[0].toLowerCase() === owner.toLowerCase());
        if (person) {
          patch.owner = person.email;
          patch.owner_email = person.email;
        } else if (!team || !team.length) {
          patch.owner = owner;
        } else {
          return lib.bad('Pick an owner from the team.');
        }
      }
    }
    if (body.next_action !== undefined && patch.next_action === undefined) patch.next_action = lib.clean(body.next_action, 300);
    if (body.next_action_at !== undefined && patch.next_action_at === undefined) {
      if (body.next_action_at === null || body.next_action_at === '') patch.next_action_at = null;
      else {
        const when = new Date(body.next_action_at);
        if (Number.isNaN(when.getTime())) return lib.bad('Next action date is not valid');
        patch.next_action_at = when.toISOString();
      }
    }
    if (body.board_position !== undefined && body.board_position !== null && body.board_position !== '') {
      const pos = Number(body.board_position);
      if (!Number.isFinite(pos)) return lib.bad('Board position must be a number');
      patch.board_position = pos;
    }

    const contact = body.contact ? String(body.contact) : null;
    if (contact) {
      if (!CHANNELS.includes(contact)) return lib.bad('Unknown contact channel');
      const now = new Date().toISOString();
      patch.last_contacted_at = now;
      patch.last_contact_channel = contact;
      if (!existing.first_response_at && !patch.first_response_at) patch.first_response_at = now;
      if ((patch.status || existing.status) === 'new') patch.status = 'contacted';
    }

    const note = lib.clean(body.note, 2000);
    if (!Object.keys(patch).length && !note) return lib.bad('Nothing to change');

    if (Object.keys(patch).length) patch.last_activity_at = new Date().toISOString();

    let lead = existing;
    const statusChanged = patch.status && patch.status !== existing.status;
    if (Object.keys(patch).length) {
      let rows;
      try {
        rows = await updateLead(lib, id, patch);
      } catch (err) {
        if (err && err.code === 'migration') return lib.bad(err.message, 503, 'migration');
        throw err;
      }
      lead = rows && rows[0];
      if (!lead) return lib.bad('Not found', 404);
      if (statusChanged) {
        await lib.sb(`/rest/v1/lead_events?lead_id=eq.${id}&kind=eq.status_change&actor=eq.system&at=gte.${encodeURIComponent(new Date(Date.now() - 60000).toISOString())}`, {
          method: 'PATCH', body: JSON.stringify({ actor: staff.email }),
        }).catch((e) => console.error('actor patch failed:', e.message));
      }
    }

    if (contact) {
      const label = { call: 'Called', whatsapp: 'WhatsApped', email: 'Emailed' }[contact];
      await lib.insertRow('lead_events', {
        lead_id: id,
        kind: 'contact',
        actor: staff.email,
        detail: `${label} (${contact})`,
      });
    }

    if (body.owner !== undefined && patch.owner !== existing.owner) {
      await lib.insertRow('lead_events', {
        lead_id: id,
        kind: 'owner',
        actor: staff.email,
        detail: patch.owner ? `Owner set to ${patch.owner}` : 'Owner cleared',
      });
    }

    if (body.next_action !== undefined || body.next_action_at !== undefined || patch.next_action_at) {
      const bits = [];
      if (patch.next_action) bits.push(patch.next_action);
      if (patch.next_action_at) bits.push(new Date(patch.next_action_at).toISOString());
      if (!patch.next_action && !patch.next_action_at && (body.next_action !== undefined || body.next_action_at !== undefined)) {
        bits.push('cleared');
      }
      if (bits.length) {
        await lib.insertRow('lead_events', {
          lead_id: id,
          kind: 'next_action',
          actor: staff.email,
          detail: bits.join(' · '),
        });
      }
    }

    if (note) {
      await lib.insertRow('lead_events', { lead_id: id, kind: 'note', actor: staff.email, detail: note });
      const prevRows = await lib.selectRows('leads', `id=eq.${id}&select=notes`);
      const prev = prevRows && prevRows[0] && prevRows[0].notes;
      const stamp = new Date().toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', timeZone: 'Africa/Johannesburg' });
      const rows = await updateLead(lib, id, {
        notes: `${stamp} ${staff.email.split('@')[0]}: ${note}${prev ? '\n' + prev : ''}`.slice(0, 8000),
        last_activity_at: new Date().toISOString(),
      });
      lead = (rows && rows[0]) || lead;
    }

    return lib.ok({ lead });
  } catch (err) {
    console.error('staff-leads failed:', err.message);
    return lib.bad('Could not update the lead', 500);
  }
}

exports.handler = function (event) {
  return run(event, { lib: L });
};
exports.run = run;
exports.CRM = CRM;
