// Kisi door access for paid desk bookings (v25, 17 Dec 2026).
//
// Each paid desk booking gets one Kisi access link ("group link") that opens the
// doors in one Kisi group, from an hour before the booking to an hour after it.
// The link goes in the booking confirmation email and the Wi-Fi WhatsApp.
// Spacebring's own Kisi integration still gives the same booker access through
// the Village app, so the link is a shortcut, not the only way in.
//
// Settings: wa_settings.wifi_booking_config.kisi
//   { mode: "off" | "dry_run" | "live", group_id: 819763, buffer_minutes: 60,
//     resource_types: ["hotDesk"] }
//   off      nothing happens (also when the key is missing)
//   dry_run  the window is worked out and stored, no Kisi call, no link sent
//   live     the link is created at Kisi and sent
// API key: Supabase Vault secret kisi_api_key (read via wifi_get_secret).
//
// The functions below that do not take a key are pure, so tests import them directly.

export const KISI_API = "https://api.kisi.io";
export const KISI_LINK_BASE = "https://web.kisi.io/grouplinks/";
const TZ = "Africa/Johannesburg";
// Marius, 17 Dec 2026: where the main light switch is, and switch off when last out.
export const LIGHTS = "The main light switch is straight ahead as you come up the stairs, just to the left by the window. Please switch the lights on when you arrive, and off again if you're the last to leave.";
export const LIGHTS_SHORT = "Main lights: straight ahead at the top of the stairs, just left by the window. Last to leave? Please switch them off.";
const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

export function kisiSettings(cfg) {
  const k = cfg?.kisi ?? {};
  const mode = k.mode === "live" || k.mode === "dry_run" ? k.mode : "off";
  const buf = Number(k.buffer_minutes);
  return {
    mode,
    groupId: Number(k.group_id) > 0 ? Number(k.group_id) : null,
    buffer: Number.isFinite(buf) && k.buffer_minutes !== null && k.buffer_minutes !== "" ? Math.max(0, Math.min(180, Math.round(buf))) : 60,
    types: Array.isArray(k.resource_types) && k.resource_types.length ? k.resource_types.map(String) : ["hotDesk"],
  };
}

/** Does this booking get a door link at all? */
export function kisiApplies(s, resourceType) {
  return s.mode !== "off" && !!s.groupId && s.types.includes(String(resourceType ?? ""));
}

/** From buffer minutes before the start to buffer minutes after the end, as ISO strings (UTC). */
export function accessWindow(start, end, bufferMinutes) {
  const b = Number(bufferMinutes) * 60000;
  return { from: new Date(new Date(start).getTime() - b).toISOString(), until: new Date(new Date(end).getTime() + b).toISOString() };
}

export function linkUrl(secret) {
  const s = clean(secret);
  return /^[A-Za-z0-9_-]{8,}$/.test(s) ? KISI_LINK_BASE + s : null;
}

/** Shown in Kisi's dashboard and event history, so the team can see whose link opened a door. */
export function linkName(bookingId, member, reference) {
  return clean(`VH booking ${reference || String(bookingId).slice(0, 8)} ${member || ""}`).slice(0, 100);
}

function dayText(d) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(new Date(d)).replace(",", "");
}
function timeText(d) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(d));
}

/** "Thursday 18 December, 05:30 to 22:00", or with both days when it runs past midnight. */
export function windowText(from, until) {
  const a = dayText(from), b = dayText(until);
  return a === b ? `${a}, ${timeText(from)} to ${timeText(until)}` : `${a}, ${timeText(from)} to ${b}, ${timeText(until)}`;
}

/** WhatsApp: appended to the variable that carries the Wi-Fi code. One space only (Meta rejects newlines and runs of spaces). */
export function doorNote(url, window) {
  if (!url) return "";
  return ` 🔓 For door access, tap here to open the front door: ${url}${window ? ` (access ${clean(window)})` : ""} 💡 ${LIGHTS_SHORT}`;
}
export function withDoorLink(vars, url, window) {
  const note = doorNote(url, window);
  if (!note || !vars) return vars;
  const out = { ...vars };
  for (const key of ["wifi_line", "wifi_code", "arrival_info", "arrival_info_warm", "arrival_extra"]) {
    if (typeof out[key] === "string" && !out[key].includes(url)) out[key] += note;
  }
  return out;
}

// ---------- network (needs the key) ----------
async function kisiFetch(key, method, path, body) {
  const r = await fetch(KISI_API + path, {
    method,
    headers: { authorization: `KISI-LOGIN ${key}`, "content-type": "application/json", accept: "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(12000),
  });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}

/** Creates the link. Returns { id, url }. Never returns or logs the secret on its own. */
export async function createLink(key, s, { name, from, until }) {
  const r = await kisiFetch(key, "POST", "/group_links", { group_link: { name, group_id: s.groupId, valid_from: from, valid_until: until } });
  if (!r.ok) throw new Error(`kisi ${r.status}: ${clean(r.data?.message ?? r.data?.error ?? "create failed").slice(0, 160)}`);
  const url = linkUrl(r.data?.secret);
  if (!r.data?.id || !url) throw new Error("kisi: no link in the response");
  return { id: String(r.data.id), url };
}

/** Removes a link (booking cancelled). A link Kisi no longer has counts as removed. */
export async function deleteLink(key, id) {
  const r = await kisiFetch(key, "DELETE", `/group_links/${encodeURIComponent(id)}`);
  if (!r.ok && r.status !== 404) throw new Error(`kisi ${r.status}: delete failed`);
  return true;
}

/** Key check: the group's name and how many doors it opens. */
export async function probe(key, groupId) {
  const r = await kisiFetch(key, "GET", `/groups/${encodeURIComponent(groupId)}`);
  if (!r.ok) return { ok: false, status: r.status };
  return { ok: true, group: clean(r.data?.name), locks: r.data?.locks_count ?? null };
}
