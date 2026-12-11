// The weekly "what Astrid got wrong, and what the knowledge base is missing" report.
// Pure: build() takes rows, html() renders the staff email. load() reads the last N days.

import L from "./_lib.js";

type Row = Record<string, any>;

const GAP_REASON = /knowledge base|fallback|unsure|replaced a reply|could not read|not in the knowledge|beyond the knowledge|needs a person/i;
const PRODUCT_LABEL: Record<string, string> = {
  hot_desk: "Hot desk / day pass", boardroom: "Boardroom", meeting_room: "Meeting room", private_office: "Private office",
  virtual_office: "Virtual office", student: "Student", village_stay: "Village Stay", event: "Event", other: "Other",
};

export function build(input: { conversations: Row[]; messages: Row[]; lessons: Row[]; leads: Row[]; days: number; now?: Date }) {
  const convById = new Map(input.conversations.map((c) => [c.id, c]));
  const real = (m: Row) => { const c = convById.get(m.conversation_id); return c && !c.is_test; };
  const msgs = input.messages.filter(real);
  const assistant = msgs.filter((m) => m.role === "assistant");
  const userById = new Map<string, Row[]>();
  for (const m of msgs.filter((x) => x.role === "user")) {
    const list = userById.get(m.conversation_id) || [];
    list.push(m);
    userById.set(m.conversation_id, list);
  }
  const questionFor = (a: Row) => {
    const list = (userById.get(a.conversation_id) || []).filter((u) => u.created_at <= a.created_at);
    return list.length ? list[list.length - 1].body : "";
  };
  const byChannel: Record<string, number> = {};
  const convs = input.conversations.filter((c) => !c.is_test);
  for (const c of convs) byChannel[c.channel] = (byChannel[c.channel] || 0) + 1;
  const latencies = assistant.map((a) => Number(a.meta && a.meta.latency_ms)).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  const handovers: Record<string, number> = {};
  for (const c of convs.filter((c) => c.escalated)) {
    const k = c.handover_category || "other";
    handovers[k] = (handovers[k] || 0) + 1;
  }
  const topics: Record<string, number> = {};
  for (const a of assistant) {
    const p = a.meta && a.meta.lead_fields && a.meta.lead_fields.product;
    if (p) topics[PRODUCT_LABEL[p] || p] = (topics[PRODUCT_LABEL[p] || p] || 0) + 1;
  }
  const wrong = input.lessons
    .filter((l) => l.staff_action === "edit" || l.staff_action === "reject")
    .map((l) => ({ id: l.id, action: l.staff_action, question: l.question, staff_answer: l.answer, note: l.notes, status: l.status, by: l.reviewed_by }));
  const gaps = assistant
    .filter((a) => (typeof a.confidence === "number" && a.confidence < 0.6) || GAP_REASON.test(a.reason || ""))
    .map((a) => ({ question: questionFor(a), reason: a.reason || "low confidence", confidence: a.confidence, conversation_id: a.conversation_id }))
    .filter((g) => g.question);
  // Same question asked more than once is the strongest signal of a missing KB row.
  const seen = new Map<string, { question: string; reason: string; count: number }>();
  for (const g of gaps) {
    const key = String(g.question).toLowerCase().replace(/[^a-z0-9à-ÿ ]/g, "").replace(/\s+/g, " ").slice(0, 80);
    const cur = seen.get(key);
    if (cur) cur.count++; else seen.set(key, { question: g.question, reason: g.reason, count: 1 });
  }
  return {
    days: input.days,
    generated_at: (input.now || new Date()).toISOString(),
    totals: {
      conversations: convs.length,
      by_channel: byChannel,
      replies: assistant.length,
      escalated: convs.filter((c) => c.escalated || c.escalated_at).length,
      open_handovers: convs.filter((c) => c.status === "escalated" && !c.resolved_at).length,
      drafts_waiting: assistant.filter((a) => a.delivery === "suggested").length,
      approved: assistant.filter((a) => a.delivery === "approved").length,
      edited: assistant.filter((a) => a.delivery === "edited").length,
      rejected: assistant.filter((a) => a.delivery === "rejected").length,
      leads_created: input.leads.length,
      median_latency_ms: latencies.length ? latencies[Math.floor(latencies.length / 2)] : null,
      pending_lessons: input.lessons.filter((l) => l.status === "pending").length,
    },
    handovers,
    topics,
    wrong: wrong.slice(0, 25),
    gaps: [...seen.values()].sort((a, b) => b.count - a.count).slice(0, 25),
  };
}

const esc = (s: unknown) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

export function html(r: ReturnType<typeof build>, adminBase = "https://www.villagehub.co.za"): string {
  const t = r.totals;
  const rows = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)}: ${v}`).join("<br>") || "None";
  const wrong = r.wrong.length
    ? r.wrong.map((w) => `<li><b>${w.action === "reject" ? "Rejected" : "Edited"}</b> (${esc(w.status)}): "${esc(String(w.question).slice(0, 160))}"${w.staff_answer ? `<br>Team answer: ${esc(String(w.staff_answer).slice(0, 300))}` : ""}</li>`).join("")
    : "<li>Nothing rejected or edited this week.</li>";
  const gaps = r.gaps.length
    ? r.gaps.map((g) => `<li>${g.count > 1 ? `<b>${g.count}x</b> ` : ""}"${esc(String(g.question).slice(0, 180))}" <span style="color:#777">(${esc(g.reason)})</span></li>`).join("")
    : "<li>No gaps spotted.</li>";
  return `<div style="font-family:Inter,Arial,sans-serif;color:#1F1D1A;line-height:1.5">
<p><b>Astrid, the last ${r.days} days</b></p>
<p>${t.conversations} conversations (${rows(t.by_channel).replace(/<br>/g, ", ")})<br>${t.replies} replies, ${t.escalated} handed to the team, ${t.open_handovers} still open<br>
Drafts: ${t.approved} approved, ${t.edited} edited, ${t.rejected} rejected, ${t.drafts_waiting} waiting<br>
New leads from Astrid: ${t.leads_created}<br>Median reply time: ${t.median_latency_ms ? (t.median_latency_ms / 1000).toFixed(1) + " s" : "n/a"}</p>
<p><b>What Astrid got wrong</b></p><ul>${wrong}</ul>
<p><b>Gaps in the knowledge base</b> (add a KB row or approve a lesson for each)</p><ul>${gaps}</ul>
<p><b>Why people were handed over</b><br>${rows(r.handovers)}</p>
<p><b>What people asked about</b><br>${rows(r.topics)}</p>
<p>${t.pending_lessons} lesson(s) wait for a yes/no: <a href="${esc(adminBase)}/admin/astrid">open the Astrid tab</a>.</p></div>`;
}

export async function load(days = 7, now = new Date()) {
  const since = encodeURIComponent(new Date(now.getTime() - days * 86400000).toISOString());
  const [conversations, messages, lessons, leads] = await Promise.all([
    L.selectRows("assistant_conversations", `last_message_at=gte.${since}&select=id,channel,is_test,escalated,escalated_at,status,resolved_at,handover_category&limit=2000`),
    L.selectRows("assistant_messages", `created_at=gte.${since}&select=id,conversation_id,role,body,confidence,reason,delivery,meta,created_at&order=created_at.asc&limit=5000`),
    L.selectRows("assistant_lessons", `created_at=gte.${since}&select=id,question,answer,staff_action,status,notes,reviewed_by&order=created_at.desc&limit=200`),
    L.selectRows("leads", `created_at=gte.${since}&source_detail=like.astrid_*&select=id&limit=500`),
  ]);
  return build({ conversations: conversations || [], messages: messages || [], lessons: lessons || [], leads: leads || [], days, now });
}
