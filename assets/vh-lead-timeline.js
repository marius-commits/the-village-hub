/* Read-only communication timeline for /admin/leads.
   Renders rows the server already assembled. No send, reply, or compose. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VHLeadTimeline = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function formatSast(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-ZA', {
      timeZone: 'Africa/Johannesburg',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  function channelLabel(channel) {
    if (channel === 'whatsapp') return 'WhatsApp';
    if (channel === 'email') return 'Email';
    return channel ? String(channel) : 'Message';
  }

  function directionLabel(direction) {
    if (direction === 'inbound') return 'In';
    if (direction === 'outbound') return 'Out';
    return direction ? String(direction) : '';
  }

  function icon(channel) {
    if (channel === 'whatsapp') {
      return '<svg class="tl-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.7-1.2A9 9 0 1 0 12 3zm0 2a7 7 0 0 1 0 14 6.9 6.9 0 0 1-3.5-.9l-.3-.2-2.8.7.7-2.7-.2-.3A7 7 0 0 1 12 5zm-2.8 3.6c-.2 0-.4 0-.6.4-.2.3-.7.7-.7 1.7s.7 2 0.8 2.1c.1.2 1.4 2.2 3.4 3 1.7.7 2 .6 2.4.5.4-.1 1.1-.4 1.3-0.9.2-.4.2-.8.1-.9-.1-.1-.3-.2-.6-.3l-1.2-.6c-.2-.1-.4 0-.5.2l-.5.6c-.1.1-.2.2-.4.1s-.8-.3-1.5-1-.9-1.1-1-1.3.1-.3.2-.4l.3-.3c.1-.1.1-.2.2-.4l.1-.5c0-.2 0-.4-.1-.5l-.6-1.4c-.1-.3-.3-.3-.5-.3z"/></svg>';
    }
    return '<svg class="tl-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 6.5A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11zm1.6.3 7.1 4.7a.5.5 0 0 0 .6 0l7.1-4.7a1 1 0 0 0-1-.8h-13a1 1 0 0 0-.8.8z"/></svg>';
  }

  function byNewest(items) {
    return items.slice().sort(function (a, b) {
      var ta = new Date(a.ts).getTime();
      var tb = new Date(b.ts).getTime();
      return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    });
  }

  function itemHtml(row) {
    var preview = row.subject_or_preview || row.body || '(empty message)';
    var body = row.body || '';
    var expandable = body.trim() && body.trim() !== String(preview).trim();
    var text = expandable
      ? '<details class="tl-expand"><summary>' + esc(preview) + '</summary><div class="tl-body">' + esc(body) + '</div></details>'
      : '<p class="tl-preview">' + esc(preview) + '</p>';
    var status = row.status ? '<span class="tl-status">' + esc(row.status) + '</span>' : '';
    return '<article class="tl-item">' +
      '<div class="tl-meta">' +
        '<span class="tl-ch" title="' + esc(channelLabel(row.channel)) + '">' + icon(row.channel) + esc(channelLabel(row.channel)) + '</span>' +
        '<span class="tl-dir tl-' + esc(row.direction) + '">' + esc(directionLabel(row.direction)) + '</span>' +
        '<time datetime="' + esc(row.ts || '') + '">' + esc(formatSast(row.ts)) + '</time>' +
        status +
      '</div>' +
      text +
    '</article>';
  }

  function gapNote(email) {
    if (!email) return '';
    var parts = [];
    if (email.note) parts.push(email.note);
    if (!email.gmail && email.missing && email.missing.length) {
      parts.push('Inbox mail from hello@villagehub.co.za is not connected. Showing what is stored in the Hub database. Missing: ' + email.missing.join('; ') + '.');
    }
    if (!parts.length) return '';
    return '<p class="tl-gap">' + esc(parts.join(' ')) + '</p>';
  }

  function render(payload) {
    var data = payload || {};
    var items = byNewest(Array.isArray(data.items) ? data.items : []);
    var html = '<p class="tl-readonly">Read only. Nothing on this timeline sends a message.</p>';
    html += gapNote(data.email);
    if (!items.length) {
      html += '<p class="tl-empty">No WhatsApp or email on file for this lead yet.</p>';
      return html;
    }
    html += '<div class="tl-list">' + items.map(itemHtml).join('') + '</div>';
    return html;
  }

  return {
    esc: esc,
    formatSast: formatSast,
    render: render,
  };
});
