/* Lead drawer: contact, source, timeline, owner, next action, notes.
   Read-only timeline. Nothing here sends a message. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VHCrmDrawer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function crm() { return typeof VHCrm !== 'undefined' ? VHCrm : null; }

  function row(label, value) {
    if (value === undefined || value === null || String(value).trim() === '') return '';
    return '<p><strong>' + esc(label) + ':</strong> ' + esc(value) + '</p>';
  }

  function owners(lead, team) {
    var C = crm();
    var current = C ? C.ownerEmail(lead, team) : (lead.owner_email || '');
    var html = '<option value="">Unassigned</option>';
    (team || []).forEach(function (p) {
      var email = p.email || '';
      html += '<option value="' + esc(email) + '"' + (email.toLowerCase() === current ? ' selected' : '') + '>' + esc(p.full_name || email) + '</option>';
    });
    if (lead.owner && !(team || []).some(function (p) { return (p.email || '').toLowerCase() === String(lead.owner).toLowerCase() || (p.email || '').split('@')[0].toLowerCase() === String(lead.owner).toLowerCase(); })) {
      html += '<option value="' + esc(lead.owner) + '" selected>' + esc(lead.owner) + '</option>';
    }
    return html;
  }

  function attribution(lead) {
    var C = crm();
    var html = '<div class="crm-attr">';
    html += row('Source', C ? C.sourceLabel(lead.source) : lead.source);
    html += row('Detail', lead.source_detail);
    html += row('Landing page', lead.landing_page);
    html += row('UTM source', lead.utm_source);
    html += row('UTM medium', lead.utm_medium);
    html += row('UTM campaign', lead.utm_campaign);
    html += row('UTM term', lead.utm_term);
    html += row('UTM content', lead.utm_content);
    html += row('gclid', lead.gclid);
    html += row('gbraid', lead.gbraid);
    html += row('wbraid', lead.wbraid);
    if (html === '<div class="crm-attr">') html += '<p class="small muted">No campaign details on this lead.</p>';
    return html + '</div>';
  }

  function activity(events) {
    var C = crm();
    var rows = (events || []).filter(function (e) { return e.kind === 'note' || e.kind === 'status_change' || e.kind === 'owner' || e.kind === 'contact' || e.kind === 'next_action'; });
    if (!rows.length) return '<p class="small muted">No notes or stage changes from the page yet.</p>';
    return '<div class="crm-activity">' + rows.map(function (e) {
      var when = C ? C.toSastInput(e.at).replace('T', ' ') : (e.at || '');
      var text = e.detail || '';
      if (!text && e.kind === 'status_change') text = (C ? C.statusLabel(e.from_status) : e.from_status) + ' → ' + (C ? C.statusLabel(e.to_status) : e.to_status);
      return '<p><span class="small muted">' + esc(when) + ' · ' + esc(e.actor || '') + '</span><br>' + esc(text || e.kind) + '</p>';
    }).join('') + '</div>';
  }

  function html(lead, opts) {
    opts = opts || {};
    var C = crm();
    var team = opts.team || [];
    var name = C ? C.displayName(lead) : (lead.first_name || 'Lead');
    var wa = C ? C.whatsappUrl(lead.phone) : '';
    var value = C ? C.rand(C.monthlyValue(lead)) : '';
    var quick = C ? C.quickDates(opts.now || new Date()) : { day: '', two: '', week: '' };
    var stage = C ? C.statusLabel(lead.status) : lead.status;
    return '<div class="crm-drawer" role="dialog" aria-modal="true" aria-label="Lead details">' +
      '<div class="crm-panel" data-drawer="' + esc(lead.id) + '">' +
      '<button class="linkish" type="button" data-close-drawer>Close</button>' +
      '<h2>' + esc(name) + '</h2>' +
      '<p class="small muted" style="margin-top:0">' + esc(lead.company || '') +
        (lead.company ? ' · ' : '') + esc(C ? C.productLabel(lead.product) : (lead.product || '')) +
        ' · ' + esc(stage) + (value ? ' · ' + esc(value) + '/mo' : '') + '</p>' +
      '<div class="row">' +
        (lead.phone ? '<a class="btn btn-ghost" href="tel:' + esc(lead.phone) + '">Call</a>' : '') +
        (wa ? '<a class="btn btn-ghost" href="' + esc(wa) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
        (lead.email ? '<a class="btn btn-ghost" href="mailto:' + esc(lead.email) + '">Email</a>' : '') +
      '</div>' +
      '<p class="small" style="margin:8px 0 0">' + esc(lead.phone || 'No phone') + (lead.email ? ' · ' + esc(lead.email) : '') + '</p>' +
      '<div class="crm-k">Source</div>' + attribution(lead) +
      (lead.preferred_date ? '<p class="small">Preferred date: ' + esc(lead.preferred_date) + '</p>' : '') +
      (lead.message ? '<div class="crm-k">Message</div><p class="msg">' + esc(lead.message) + '</p>' : '') +
      '<div class="crm-k">Owner</div>' +
      '<select class="field" data-drawer-owner>' + owners(lead, team) + '</select>' +
      '<div class="crm-k">Next action</div>' +
      '<input class="field" data-drawer-next placeholder="What happens next" value="' + esc(lead.next_action || '') + '">' +
      '<input class="field" style="margin-top:6px" type="datetime-local" data-drawer-next-at value="' + esc(C ? C.toSastInput(lead.next_action_at) : '') + '">' +
      '<div class="crm-quick">' +
        '<button class="btn btn-ghost" type="button" data-quick="day" data-when="' + esc(quick.day) + '">+1 day</button>' +
        '<button class="btn btn-ghost" type="button" data-quick="two" data-when="' + esc(quick.two) + '">+2 business days</button>' +
        '<button class="btn btn-ghost" type="button" data-quick="week" data-when="' + esc(quick.week) + '">+1 week</button>' +
      '</div>' +
      '<button class="btn btn-bark" type="button" data-save-next style="margin-top:8px">Save next action</button>' +
      '<div class="crm-k">Notes</div>' +
      (lead.notes ? '<p class="note">' + esc(lead.notes) + '</p>' : '') +
      '<div class="row" style="margin-top:8px"><input class="field" style="flex:1" data-drawer-note placeholder="Add a note"><button class="btn btn-ghost" type="button" data-save-note>Save</button></div>' +
      '<div class="crm-k">Communication</div>' +
      '<div data-timeline><p class="tl-empty">Loading history…</p></div>' +
      '<div class="crm-k">On this lead</div>' +
      '<div data-events>' + (opts.events ? activity(opts.events) : '<p class="small muted">Loading notes…</p>') + '</div>' +
      '<div class="crm-k">Stage</div>' +
      '<button class="btn btn-sage crm-move" type="button" data-move="' + esc(lead.id) + '">Move to…</button>' +
      '</div></div>';
  }

  function fillTimeline(root, payload) {
    var box = root.querySelector('[data-timeline]');
    if (!box) return;
    var Timeline = typeof VHLeadTimeline !== 'undefined' ? VHLeadTimeline : null;
    if (payload && payload.error) {
      box.innerHTML = '<p class="tl-gap">' + esc(payload.error) + '</p>';
      return;
    }
    box.innerHTML = Timeline ? Timeline.render(payload || { items: [] }) : '<p class="tl-empty">Timeline is not loaded.</p>';
  }

  function fillEvents(root, events) {
    var box = root.querySelector('[data-events]');
    if (box) box.innerHTML = activity(events || []);
  }

  return { esc: esc, html: html, fillTimeline: fillTimeline, fillEvents: fillEvents, activity: activity };
});
