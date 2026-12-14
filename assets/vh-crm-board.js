/* Kanban, list, bookings and the mobile Move to menu for /admin/leads. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VHCrmBoard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function C() { return VHCrm; }

  function layoutOf(explicit) {
    if (explicit) return explicit;
    if (typeof window === 'undefined' || !window.matchMedia) return 'desktop';
    return window.matchMedia('(min-width: 900px)').matches ? 'desktop' : 'mobile';
  }

  function banner(data) {
    var crm = (data && data.crm) || {};
    var bits = [];
    if (crm.columns === false) {
      bits.push('Bookings, tests and internal rows are on their own tabs. The customer-waiting badge switches on after the column migration.');
    }
    if (crm.stages === false) {
      bits.push('Saving a lead into Toured or Nurture waits on the status migration. The other stages save now.');
    }
    if (data && data.migration === false) {
      bits.push('Follow-up fields are waiting on the database migration. Status and notes still save.');
    }
    return bits.join(' ');
  }

  function initials(lead, team) {
    var email = C().ownerEmail(lead, team);
    var person = (team || []).filter(function (p) { return String(p.email || '').toLowerCase() === email; })[0];
    var raw = (person && person.full_name) || lead.owner || email || '?';
    var bits = String(raw).replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
    return ((bits[0] || '?').charAt(0) + (bits[1] ? bits[1].charAt(0) : '')).toUpperCase();
  }

  function badgeHtml(lead) {
    if (lead.kind_resolved && lead.kind_resolved !== 'enquiry') return '';
    return '<div class="crm-badges">' + C().badges(lead).map(function (b) {
      return '<span class="pill ' + (b.tone === 'bad' ? 'bad' : 'warn') + '">' + esc(b.text) + '</span>';
    }).join('') + '</div>';
  }

  function cardHtml(lead, team, opts) {
    opts = opts || {};
    var hot = lead.sla === 'overdue' || lead.customer_waiting;
    var warn = !hot && (lead.sla === 'due_soon' || lead.stale || lead.awaiting_first_reply);
    var cls = 'crm-card' + (hot ? ' hot' : (warn ? ' warn' : ''));
    var value = C().rand(C().monthlyValue(lead));
    var nextWhen = lead.next_action_at ? C().toSastInput(lead.next_action_at).replace('T', ' ') : '';
    var next = lead.next_action
      ? '<p class="crm-next"><strong>Next:</strong> ' + esc(lead.next_action) + (nextWhen ? ' · ' + esc(nextWhen) : '') + '</p>'
      : '';
    return '<article class="' + cls + '" data-card="' + esc(lead.id) + '"' + (opts.drag ? ' draggable="true"' : '') + '>' +
      '<div class="crm-card-top" data-open="' + esc(lead.id) + '" role="button" tabindex="0">' +
        '<div class="crm-open">' +
        '<h3>' + esc(C().displayName(lead)) + '</h3>' +
        '<p class="crm-meta">' + esc(C().typeLabel(lead)) + ' · ' + esc(C().sourceLabel(lead.source)) + ' · ' + esc(C().ageLabel(lead.created_at, opts.now || new Date())) +
        (value ? ' · ' + esc(value) + '/mo' : '') + '</p>' +
        badgeHtml(lead) + next +
        '</div><span class="crm-owner" title="' + esc(lead.owner_email || lead.owner || 'Unassigned') + '">' + esc(initials(lead, team)) + '</span></div>' +
      '<button class="btn btn-ghost crm-move" type="button" data-move="' + esc(lead.id) + '">Move to…</button>' +
      '</article>';
  }

  function columnHtml(col, team, opts) {
    var money = col.value > 0 ? ' · ' + C().rand(col.value) : '';
    var body = col.leads.length
      ? col.leads.map(function (l) { return cardHtml(l, team, opts); }).join('')
      : '<p class="crm-col-empty">Nothing in ' + esc(col.label) + '.</p>';
    return '<section class="crm-col' + (col.id === 'nurture' ? ' nurture' : '') + '" data-stage="' + esc(col.id) + '">' +
      '<div class="crm-col-head"><h3>' + esc(col.label) + '</h3><span>' + col.count + money + '</span></div>' +
      body + '</section>';
  }

  function stageChips(model, ui) {
    var cols = model.columns.concat([model.nurture]);
    return '<div class="crm-stages" role="tablist">' + cols.map(function (col, i) {
      var gap = col.id === 'nurture' ? '<span class="gap"></span>' : '';
      return gap + '<button type="button" role="tab" data-stage-tab="' + esc(col.id) + '" class="' + (ui.stage === col.id ? 'on' : '') + '" aria-selected="' + (ui.stage === col.id ? 'true' : 'false') + '">' +
        esc(col.label) + '<small>' + col.count + '</small></button>';
    }).join('') + '</div>';
  }

  function listCard(lead, team, now) {
    var wa = C().whatsappUrl(lead.phone);
    var channel = { call: 'Called', whatsapp: 'WhatsApped', email: 'Emailed' }[lead.last_contact_channel];
    var owners = '<option value="">Unassigned</option>' + (team || []).map(function (p) {
      var selected = C().ownerEmail(lead, team) === String(p.email || '').toLowerCase();
      return '<option value="' + esc(p.email) + '"' + (selected ? ' selected' : '') + '>' + esc(p.full_name || p.email) + '</option>';
    }).join('');
    var buttons = C().PIPELINE.concat([C().NURTURE]).map(function (s) {
      return '<button class="btn ' + (lead.status === s.id ? 'btn-bark' : 'btn-ghost') + '" type="button" data-status="' + s.id + '" data-id="' + esc(lead.id) + '">' + esc(s.label) + '</button>';
    }).join('');
    return '<article class="card" id="lead-' + esc(lead.id) + '">' +
      '<div class="between"><div><h3>' + esc(C().displayName(lead)) + (lead.company ? ' <span class="muted" style="font-weight:500">· ' + esc(lead.company) + '</span>' : '') + '</h3>' +
      '<p class="small muted" style="margin:4px 0">' + esc(C().typeLabel(lead)) + ' · ' + esc(C().sourceLabel(lead.source)) + ' · ' + esc(C().ageLabel(lead.created_at, now)) + ' · ' + esc(C().statusLabel(lead.status)) + '</p>' +
      badgeHtml(lead) +
      (lead.last_contacted_at ? '<p class="small muted" style="margin:6px 0 0">' + esc(channel || 'Contacted') + '</p>' : '') +
      '</div></div>' +
      '<div class="row" style="margin-top:8px">' +
        (lead.phone ? '<a class="btn btn-ghost" href="tel:' + esc(lead.phone) + '">Call</a>' : '') +
        (wa ? '<a class="btn btn-ghost" href="' + esc(wa) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
        (lead.email ? '<a class="btn btn-ghost" href="mailto:' + esc(lead.email) + '">Email</a>' : '') +
        '<button class="btn btn-ghost" type="button" data-open="' + esc(lead.id) + '">Details</button>' +
      '</div>' +
      '<div class="row" style="margin-top:8px">' +
        '<button class="btn btn-sage" type="button" data-contact="call" data-id="' + esc(lead.id) + '">Called</button>' +
        '<button class="btn btn-sage" type="button" data-contact="whatsapp" data-id="' + esc(lead.id) + '">WhatsApped</button>' +
        '<button class="btn btn-sage" type="button" data-contact="email" data-id="' + esc(lead.id) + '">Emailed</button>' +
      '</div>' +
      (lead.message ? '<details class="small" style="margin-top:8px"><summary>Message</summary><p class="msg">' + esc(lead.message) + '</p></details>' : '') +
      (lead.notes ? '<p class="note">' + esc(lead.notes) + '</p>' : '') +
      '<label class="small" style="display:block;margin-top:10px;font-weight:700">Owner</label>' +
      '<select class="field" data-owner="' + esc(lead.id) + '">' + owners + '</select>' +
      '<label class="small" style="display:block;margin-top:10px;font-weight:700">Next action</label>' +
      '<input class="field" data-next="' + esc(lead.id) + '" placeholder="What happens next" value="' + esc(lead.next_action || '') + '">' +
      '<input class="field" style="margin-top:6px" type="datetime-local" data-next-at="' + esc(lead.id) + '" value="' + esc(C().toSastInput(lead.next_action_at)) + '">' +
      '<button class="btn btn-ghost" type="button" data-save-next="' + esc(lead.id) + '" style="margin-top:6px">Save next action</button>' +
      '<div class="row" style="margin-top:10px">' + buttons + '</div>' +
      '<div class="row" style="margin-top:8px"><input class="field" style="flex:1" placeholder="Add a note" data-note="' + esc(lead.id) + '"><button class="btn btn-ghost" type="button" data-save-note="' + esc(lead.id) + '">Save</button></div>' +
      '</article>';
  }

  function resultsHtml(ctx) {
    var data = ctx.data || {};
    var ui = ctx.ui || {};
    var team = data.team || [];
    var now = ctx.now || new Date();
    var layout = layoutOf(ctx.layout);
    var model = C().boardModel(data.leads || [], {
      now: now, team: team, ui: ui, staffEmail: (ctx.staff && ctx.staff.email) || ''
    });
    ctx.model = model;
    if (ui.lane === 'bookings') return bookingsHtml(model);
    if (ui.lane === 'other') return otherHtml(model);
    if (ui.view === 'list') {
      var opts = '<option value="">Open leads</option>' +
        C().PIPELINE.concat([C().NURTURE, { id: 'all', label: 'All' }]).map(function (s) {
          return '<option value="' + s.id + '"' + (ui.listStatus === s.id ? ' selected' : '') + '>' + esc(s.label) + '</option>';
        }).join('');
      var cards = listBody(model.list, team, now, ui.groupType);
      return '<div class="crm-listbar">' +
        '<select class="field" data-list-status>' + opts + '</select>' +
        '<button class="btn ' + (ui.groupType ? 'btn-bark' : 'btn-ghost') + '" type="button" data-group-type>' + (ui.groupType ? 'Grouped by type' : 'Group by type') + '</button>' +
        '</div><div class="stack">' + cards + '</div>';
    }
    var cols = model.columns.concat([model.nurture]);
    var shown = layout === 'mobile'
      ? cols.filter(function (col) { return col.id === (ui.stage || 'new'); })
      : cols;
    if (!shown.length) shown = [model.columns[0]];
    var board = '<div class="crm-board">' + shown.map(function (col) {
      return columnHtml(col, team, { now: now, drag: layout === 'desktop' });
    }).join('') + '</div>';
    return (layout === 'mobile' ? stageChips(model, ui) : '') + board;
  }

  function listBody(leads, team, now, grouped) {
    if (!leads.length) return '<div class="card empty">No leads here.</div>';
    if (!grouped) return leads.map(function (l) { return listCard(l, team, now); }).join('');
    var html = '';
    C().TYPES.forEach(function (type) {
      var rows = leads.filter(function (l) { return C().enquiryType(l) === type.id; });
      if (!rows.length) return;
      html += '<h3 class="crm-typehead">' + esc(type.label) + ' <span>' + rows.length + '</span></h3>';
      html += rows.map(function (l) { return listCard(l, team, now); }).join('');
    });
    return html || '<div class="card empty">No leads here.</div>';
  }

  function bookingsHtml(model) {
    if (!model.bookings.length) return '<div class="card empty">No self-service or repeat bookings in this filter.</div>';
    return '<div class="stack">' + model.bookings.map(function (g) {
      return '<article class="card"><button class="crm-person" type="button" data-open="' + esc(g.latest.id) + '">' +
        '<h3>' + esc(g.name) + '</h3>' +
        '<p class="small muted" style="margin:4px 0">' + g.count + (g.count === 1 ? ' booking' : ' bookings') +
        ' · ' + esc(g.sources.join(', ')) + (g.internal ? ' · Internal' : '') + '</p>' +
        '<p class="small muted">' + esc(g.email || g.phone || '') + '</p></button></article>';
    }).join('') + '</div>';
  }

  function otherHtml(model) {
    if (!model.other.length) return '<div class="card empty">No test or internal rows in this filter.</div>';
    return '<div class="stack">' + model.other.map(function (l) {
      var tag = l.kind_resolved === 'test' ? 'Test' : 'Internal';
      return '<article class="card"><button class="crm-person" type="button" data-open="' + esc(l.id) + '">' +
        '<span class="pill">' + tag + '</span> <strong>' + esc(C().displayName(l)) + '</strong>' +
        '<p class="small muted" style="margin:4px 0">' + esc(C().typeLabel(l)) + ' · ' + esc(C().sourceLabel(l.source)) + ' · ' + esc(C().statusLabel(l.status)) + '</p>' +
        '</button></article>';
    }).join('') + '</div>';
  }

  function sourceOptions(leads, selected) {
    var seen = {};
    (leads || []).forEach(function (l) { if (l.source) seen[l.source] = C().sourceLabel(l.source); });
    var keys = Object.keys(seen).sort(function (a, b) { return seen[a].localeCompare(seen[b]); });
    return '<option value="">All sources</option>' + keys.map(function (k) {
      return '<option value="' + esc(k) + '"' + (selected === k ? ' selected' : '') + '>' + esc(seen[k]) + '</option>';
    }).join('');
  }

  function typeOptions(selected) {
    return '<option value="">All types</option>' + C().TYPES.map(function (t) {
      return '<option value="' + t.id + '"' + (selected === t.id ? ' selected' : '') + '>' + esc(t.label) + '</option>';
    }).join('');
  }

  function sortOptions(selected) {
    var current = selected || 'newest';
    return C().SORTS.map(function (s) {
      return '<option value="' + s.id + '"' + (current === s.id ? ' selected' : '') + '>' + esc(s.label) + '</option>';
    }).join('');
  }

  function ownerOptions(team, selected) {
    var html = '<option value="">All owners</option><option value="mine"' + (selected === 'mine' ? ' selected' : '') + '>Mine</option>';
    (team || []).forEach(function (p) {
      html += '<option value="' + esc(p.email) + '"' + (selected === p.email ? ' selected' : '') + '>' + esc(p.full_name || p.email) + '</option>';
    });
    return html;
  }

  function shellHtml(ctx) {
    var data = ctx.data || {};
    var ui = ctx.ui || {};
    var model = C().boardModel(data.leads || [], {
      now: ctx.now || new Date(),
      team: data.team || [],
      ui: ui,
      staffEmail: (ctx.staff && ctx.staff.email) || ''
    });
    var note = banner(data);
    var counts = model.counts;
    return '<div class="crm-shell">' +
      '<div class="crm-head"><h2 class="crm-title">Leads</h2><span class="small muted">' + counts.pipeline + ' in the pipeline</span></div>' +
      (note ? '<div class="crm-banner">' + esc(note) + '</div>' : '') +
      '<div class="crm-lanes" role="tablist">' +
        laneBtn('pipeline', 'Pipeline', counts.pipeline, ui) +
        laneBtn('bookings', 'Bookings', counts.bookings, ui) +
        laneBtn('other', 'Tests & internal', counts.other, ui) +
      '</div>' +
      (ui.lane === 'pipeline'
        ? '<div class="crm-views"><button type="button" data-view="board" class="' + (ui.view !== 'list' ? 'on' : '') + '">Board</button><button type="button" data-view="list" class="' + (ui.view === 'list' ? 'on' : '') + '">List</button></div>'
        : '') +
      '<div class="crm-filters">' +
        '<input class="field crm-search" id="crmSearch" type="search" placeholder="Search name, phone or email" value="' + esc(ui.q || '') + '" autocomplete="off">' +
        '<select class="field" data-sort aria-label="Sort">' + sortOptions(ui.sort) + '</select>' +
        '<select class="field" data-type aria-label="Type">' + typeOptions(ui.type) + '</select>' +
        '<select class="field" data-source aria-label="Source">' + sourceOptions(data.leads, ui.source) + '</select>' +
        '<select class="field" data-owner-filter aria-label="Owner">' + ownerOptions(data.team, ui.owner) + '</select>' +
      '</div>' +
      '<div class="crm-results">' + resultsHtml(ctx) + '</div>' +
      '<div class="crm-overlay">' + overlayHtml(ctx) + '</div>' +
      '</div>';
  }

  function laneBtn(id, label, count, ui) {
    return '<button type="button" data-lane="' + id + '" class="' + (ui.lane === id ? 'on' : '') + '">' + label + ' <small>' + count + '</small></button>';
  }

  function overlayHtml(ctx) {
    var ui = ctx.ui || {};
    var html = '';
    if (ui.drawer) {
      var lead = findLead(ctx, ui.drawer);
      if (lead) html += VHCrmDrawer.html(decorateLead(ctx, lead), { team: (ctx.data && ctx.data.team) || [], now: ctx.now, events: ui.events || null });
    }
    if (ui.sheet) html += sheetHtml(ctx);
    return html;
  }

  function findLead(ctx, id) {
    return ((ctx.data && ctx.data.leads) || []).filter(function (l) { return l.id === id; })[0] || null;
  }

  function decorateLead(ctx, lead) {
    return C().decorate(lead, ctx.now || new Date(), (ctx.data && ctx.data.team) || []);
  }

  function sheetHtml(ctx) {
    var sheet = ctx.ui.sheet;
    var lead = findLead(ctx, sheet.id);
    if (!lead) return '';
    var name = C().displayName(lead);
    if (sheet.type === 'move') {
      var stages = C().PIPELINE.concat([C().NURTURE]);
      return '<div class="crm-sheet" role="dialog" aria-modal="true" aria-label="Move lead">' +
        '<div class="crm-sheet-panel"><h2>Move ' + esc(name) + '</h2>' +
        stages.filter(function (s) { return s.id !== lead.status; }).map(function (s) {
          return '<button class="btn btn-ghost" type="button" data-pick-stage="' + s.id + '" data-id="' + esc(lead.id) + '" style="width:100%;margin-top:6px;text-align:left">' + esc(s.label) + '</button>';
        }).join('') +
        '<button class="btn btn-bark" type="button" data-close-sheet style="width:100%;margin-top:10px">Cancel</button></div></div>';
    }
    if (sheet.type === 'gate' && sheet.status === 'won') {
      return '<div class="crm-sheet" role="dialog" aria-modal="true" aria-label="Monthly value">' +
        '<div class="crm-sheet-panel"><h2>Won · ' + esc(name) + '</h2>' +
        '<p class="small">Monthly value in rand. This is required.</p>' +
        '<input class="field" data-won-value inputmode="decimal" placeholder="e.g. 4500" value="' + esc(lead.value_monthly_zar || lead.won_value_zar || '') + '">' +
        '<button class="btn btn-bark" type="button" data-confirm-gate style="width:100%;margin-top:8px">Mark won</button>' +
        '<button class="linkish" type="button" data-close-sheet>Cancel</button></div></div>';
    }
    if (sheet.type === 'gate' && sheet.status === 'lost') {
      var reasons = '<option value="">Choose a reason</option>' + C().LOST_REASONS.map(function (r) {
        return '<option value="' + r.code + '">' + esc(r.label) + '</option>';
      }).join('');
      return '<div class="crm-sheet" role="dialog" aria-modal="true" aria-label="Lost reason">' +
        '<div class="crm-sheet-panel"><h2>Lost · ' + esc(name) + '</h2>' +
        '<p class="small">Pick a reason. This is required.</p>' +
        '<select class="field" data-lost-code>' + reasons + '</select>' +
        '<input class="field" data-lost-note style="margin-top:6px" placeholder="Detail, if the reason is Other">' +
        '<button class="btn btn-danger" type="button" data-confirm-gate style="width:100%;margin-top:8px">Mark lost</button>' +
        '<button class="linkish" type="button" data-close-sheet>Cancel</button></div></div>';
    }
    if (sheet.type === 'gate' && sheet.status === 'nurture') {
      return '<div class="crm-sheet" role="dialog" aria-modal="true" aria-label="Wake-up date">' +
        '<div class="crm-sheet-panel"><h2>Nurture · ' + esc(name) + '</h2>' +
        '<p class="small">Wake-up date. This is required.</p>' +
        '<input class="field" type="datetime-local" data-wake value="' + esc(C().toSastInput(lead.next_action_at)) + '">' +
        '<input class="field" data-wake-note style="margin-top:6px" placeholder="What to do when it wakes up" value="' + esc(lead.next_action || '') + '">' +
        '<button class="btn btn-bark" type="button" data-confirm-gate style="width:100%;margin-top:8px">Move to Nurture</button>' +
        '<button class="linkish" type="button" data-close-sheet>Cancel</button></div></div>';
    }
    return '';
  }

  function fullHtml(ctx) { return shellHtml(ctx); }

  function render(root, ctx) {
    var focusSearch = root.querySelector && document.activeElement && document.activeElement.id === 'crmSearch' && root.contains(document.activeElement);
    var caret = focusSearch ? document.activeElement.selectionStart : null;
    var y = typeof window !== 'undefined' ? window.scrollY : 0;
    var board = root.querySelector && root.querySelector('.crm-board');
    var x = board ? board.scrollLeft : 0;
    root.innerHTML = fullHtml(ctx);
    root.__crmCtx = ctx;
    if (typeof window !== 'undefined') watchViewport(root);
    bind(root, ctx);
    if (typeof window !== 'undefined') window.scrollTo(0, y);
    var board2 = root.querySelector('.crm-board');
    if (board2) board2.scrollLeft = x;
    if (focusSearch) {
      var input = root.querySelector('#crmSearch');
      if (input) {
        input.focus();
        if (caret != null && input.setSelectionRange) input.setSelectionRange(caret, caret);
      }
    }
    loadDrawerExtras(root, ctx);
  }

  function loadDrawerExtras(root, ctx) {
    var ui = ctx.ui || {};
    if (!ui.drawer || !root.querySelector('[data-timeline]')) return;
    ui.cache = ui.cache || {};
    var cached = ui.cache[ui.drawer];
    if (cached) {
      VHCrmDrawer.fillTimeline(root, cached.history);
      VHCrmDrawer.fillEvents(root, cached.events);
      return;
    }
    var id = ui.drawer;
    Promise.all([
      ctx.onHistory ? ctx.onHistory(id) : Promise.resolve({ items: [] }),
      ctx.onEvents ? ctx.onEvents(id) : Promise.resolve([])
    ]).then(function (pair) {
      if (!root.querySelector || !root.querySelector('[data-drawer="' + id + '"]')) return;
      ui.cache[id] = { history: pair[0], events: pair[1] };
      VHCrmDrawer.fillTimeline(root, pair[0]);
      VHCrmDrawer.fillEvents(root, pair[1]);
    }).catch(function (err) {
      VHCrmDrawer.fillTimeline(root, { error: (err && err.message) || 'Could not load history.' });
    });
  }

  function watchViewport(root) {
    if (typeof window === 'undefined' || window.__crmResize) return;
    window.__crmResize = true;
    window.addEventListener('resize', function () {
      var ctx = root.__crmCtx;
      if (!ctx || !root.querySelector('.crm-shell')) return;
      var next = layoutOf();
      if (root.dataset.crmLayout === next) return;
      root.dataset.crmLayout = next;
      render(root, ctx);
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      var ctx = root.__crmCtx;
      if (!ctx || !ctx.ui || !root.querySelector('.crm-shell')) return;
      if (ctx.ui.sheet) { ctx.ui.sheet = null; render(root, ctx); }
      else if (ctx.ui.drawer) { ctx.ui.drawer = null; render(root, ctx); }
    });
  }

  function rerender(root, ctx) {
    if (ctx.onLocal) ctx.onLocal();
    else render(root, ctx);
  }

  function bind(root, ctx) {
    root.onclick = function (ev) { onClick(ev, root, ctx); };
    root.onkeydown = function (ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      var opener = ev.target.closest('[data-open]');
      if (!opener || ev.target.closest('button, a, input, select, textarea')) return;
      ev.preventDefault();
      ctx.ui.drawer = opener.getAttribute('data-open');
      ctx.ui.sheet = null;
      rerender(root, ctx);
    };
    root.onchange = function (ev) { onChange(ev, root, ctx); };
    var search = root.querySelector('#crmSearch');
    if (search) search.oninput = function () {
      ctx.ui.q = search.value;
      rerender(root, ctx);
    };
    if (layoutOf(ctx.layout) === 'desktop') bindDrag(root, ctx);
  }

  function onChange(ev, root, ctx) {
    var t = ev.target;
    if (t.hasAttribute('data-sort')) { ctx.ui.sort = t.value || 'newest'; rerender(root, ctx); return; }
    if (t.hasAttribute('data-type')) { ctx.ui.type = t.value; rerender(root, ctx); return; }
    if (t.hasAttribute('data-source')) { ctx.ui.source = t.value; rerender(root, ctx); return; }
    if (t.hasAttribute('data-owner-filter')) { ctx.ui.owner = t.value; rerender(root, ctx); return; }
    if (t.hasAttribute('data-list-status')) { ctx.ui.listStatus = t.value; rerender(root, ctx); return; }
    if (t.hasAttribute('data-owner')) {
      var id = t.getAttribute('data-owner');
      patch(ctx, id, { owner: t.value || null }).catch(function (e) { alert(e.message); });
    }
    if (t.hasAttribute('data-drawer-owner')) {
      patch(ctx, ctx.ui.drawer, { owner: t.value || null }).catch(function (e) { alert(e.message); });
    }
  }

  function onClick(ev, root, ctx) {
    if (ev.target.closest('a, input, select, textarea')) return;
    var ui = ctx.ui;
    var opener = ev.target.closest('[data-open]');
    if (opener && !ev.target.closest('button')) {
      ui.drawer = opener.getAttribute('data-open');
      ui.sheet = null;
      rerender(root, ctx);
      return;
    }
    var t = ev.target.closest('button');
    if (!t) return;
    if (t.hasAttribute('data-lane')) { ui.lane = t.getAttribute('data-lane'); ui.sheet = null; rerender(root, ctx); return; }
    if (t.hasAttribute('data-view')) { ui.view = t.getAttribute('data-view'); rerender(root, ctx); return; }
    if (t.hasAttribute('data-group-type')) { ui.groupType = !ui.groupType; rerender(root, ctx); return; }
    if (t.hasAttribute('data-stage-tab')) { ui.stage = t.getAttribute('data-stage-tab'); rerender(root, ctx); return; }
    if (t.hasAttribute('data-open')) { ui.drawer = t.getAttribute('data-open'); ui.sheet = null; rerender(root, ctx); return; }
    if (t.hasAttribute('data-close-drawer')) { ui.drawer = null; rerender(root, ctx); return; }
    if (t.hasAttribute('data-close-sheet')) { ui.sheet = null; rerender(root, ctx); return; }
    if (t.hasAttribute('data-move')) {
      ui.sheet = { type: 'move', id: t.getAttribute('data-move') };
      rerender(root, ctx);
      return;
    }
    if (t.hasAttribute('data-pick-stage')) {
      startMove(ctx, t.getAttribute('data-id'), t.getAttribute('data-pick-stage'), null);
      rerender(root, ctx);
      return;
    }
    if (t.hasAttribute('data-confirm-gate')) { confirmGate(root, ctx); return; }
    if (t.hasAttribute('data-status')) {
      startMove(ctx, t.getAttribute('data-id'), t.getAttribute('data-status'), null);
      if (ctx.ui.sheet) rerender(root, ctx);
      return;
    }
    if (t.hasAttribute('data-contact')) {
      t.disabled = true;
      patch(ctx, t.getAttribute('data-id'), { contact: t.getAttribute('data-contact') }).catch(function (e) { alert(e.message); t.disabled = false; });
      return;
    }
    if (t.getAttribute('data-save-next')) {
      var id = t.getAttribute('data-save-next');
      var article = document.getElementById('lead-' + id);
      if (!article) return;
      patch(ctx, id, {
        next_action: article.querySelector('[data-next]').value.trim(),
        next_action_at: C().fromSastInput(article.querySelector('[data-next-at]').value)
      }).catch(function (e) { alert(e.message); });
      return;
    }
    if (t.getAttribute('data-save-note')) {
      var nid = t.getAttribute('data-save-note');
      var input = root.querySelector('[data-note="' + nid + '"]');
      if (!input || !input.value.trim()) return;
      t.disabled = true;
      patch(ctx, nid, { note: input.value.trim() }).catch(function (e) { alert(e.message); t.disabled = false; });
      return;
    }
    var panel = t.closest('[data-drawer]');
    if (!panel) return;
    var leadId = panel.getAttribute('data-drawer');
    if (t.hasAttribute('data-quick')) {
      var when = t.getAttribute('data-when');
      var field = panel.querySelector('[data-drawer-next-at]');
      if (field) field.value = C().toSastInput(when);
      return;
    }
    if (t.hasAttribute('data-save-next')) {
      patch(ctx, leadId, {
        next_action: panel.querySelector('[data-drawer-next]').value.trim(),
        next_action_at: C().fromSastInput(panel.querySelector('[data-drawer-next-at]').value)
      }).catch(function (e) { alert(e.message); });
      return;
    }
    if (t.hasAttribute('data-save-note')) {
      var note = panel.querySelector('[data-drawer-note]');
      if (!note || !note.value.trim()) return;
      t.disabled = true;
      patch(ctx, leadId, { note: note.value.trim() }).catch(function (e) { alert(e.message); t.disabled = false; });
    }
  }

  function startMove(ctx, id, status, position) {
    var lead = findLead(ctx, id);
    if (!lead) { ctx.ui.sheet = null; return; }
    if (lead.status === status) {
      ctx.ui.sheet = null;
      if (position != null) patch(ctx, id, { board_position: position }).catch(function (e) { alert(e.message); });
      return;
    }
    if (status === 'won' || status === 'lost' || status === 'nurture') {
      ctx.ui.sheet = { type: 'gate', id: id, status: status, position: position };
      return;
    }
    ctx.ui.sheet = null;
    var payload = { status: status };
    if (position != null) payload.board_position = position;
    patch(ctx, id, payload).catch(function (e) { alert(e.message); });
  }

  function confirmGate(root, ctx) {
    var sheet = ctx.ui.sheet || {};
    var payload = { status: sheet.status };
    if (sheet.position != null) payload.board_position = sheet.position;
    if (sheet.status === 'won') {
      payload.won_value_zar = root.querySelector('[data-won-value]').value;
    } else if (sheet.status === 'lost') {
      payload.lost_reason_code = root.querySelector('[data-lost-code]').value;
      payload.lost_reason = root.querySelector('[data-lost-note]').value.trim();
    } else if (sheet.status === 'nurture') {
      var wake = C().fromSastInput(root.querySelector('[data-wake]').value);
      if (!wake) { alert('Nurture needs a wake-up date.'); return; }
      payload.next_action_at = wake;
      payload.next_action = root.querySelector('[data-wake-note]').value.trim();
    }
    var err = C().statusError(findLead(ctx, sheet.id) || { status: '' }, payload);
    if (err) { alert(err); return; }
    ctx.ui.sheet = null;
    patch(ctx, sheet.id, payload).catch(function (e) { alert(e.message); });
  }

  function patch(ctx, id, payload) {
    if (ctx.ui.cache) delete ctx.ui.cache[id];
    return ctx.onPatch(id, payload);
  }

  function bindDrag(root, ctx) {
    var dragged = null;
    root.addEventListener('dragstart', function (ev) {
      var card = ev.target.closest('[data-card]');
      if (!card || ev.target.closest('button, a, input, select, textarea')) { ev.preventDefault(); return; }
      dragged = card.getAttribute('data-card');
      ev.dataTransfer.setData('text/plain', dragged);
      ev.dataTransfer.effectAllowed = 'move';
    });
    root.addEventListener('dragover', function (ev) {
      var col = ev.target.closest('[data-stage]');
      if (!col) return;
      ev.preventDefault();
      col.classList.add('over');
    });
    root.addEventListener('dragleave', function (ev) {
      var col = ev.target.closest('[data-stage]');
      if (col) col.classList.remove('over');
    });
    root.addEventListener('drop', function (ev) {
      var col = ev.target.closest('[data-stage]');
      if (!col) return;
      ev.preventDefault();
      col.classList.remove('over');
      var id = (ev.dataTransfer && ev.dataTransfer.getData('text/plain')) || dragged;
      if (!id) return;
      var onto = ev.target.closest('[data-card]');
      var before = onto && onto.getAttribute('data-card') !== id ? onto.getAttribute('data-card') : null;
      var stage = col.getAttribute('data-stage');
      var rows = [];
      if (ctx.model) {
        var all = ctx.model.columns.concat([ctx.model.nurture]);
        var match = all.filter(function (c) { return c.id === stage; })[0];
        rows = match ? match.leads : [];
      }
      startMove(ctx, id, stage, positionFor(rows, before));
      if (ctx.ui.sheet) rerender(root, ctx);
    });
  }

  function positionFor(rows, beforeId) {
    if (!beforeId) {
      var max = (rows || []).reduce(function (m, l) {
        var n = Number(l.board_position);
        return Number.isFinite(n) ? Math.max(m, n) : m;
      }, 0);
      return (max || Date.now()) + 1000;
    }
    var idx = (rows || []).findIndex(function (l) { return l.id === beforeId; });
    var next = idx >= 0 ? Number(rows[idx].board_position) : NaN;
    var prev = idx > 0 ? Number(rows[idx - 1].board_position) : NaN;
    if (Number.isFinite(prev) && Number.isFinite(next)) return (prev + next) / 2;
    if (Number.isFinite(next)) return next - 1;
    return Date.now();
  }

  return {
    esc: esc,
    render: render,
    resultsHtml: resultsHtml,
    shellHtml: shellHtml,
    banner: banner,
    cardHtml: cardHtml,
    positionFor: positionFor
  };
});
