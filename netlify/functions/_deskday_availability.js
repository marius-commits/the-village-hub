// Which hot desk seats are taken on one day, across the shared 36-desk floor.
//
// Moment, Drifter, Nomad, Wanderer, Visitor, Local and Resident all count
// against the same 36 seats. A slot is free while fewer than 36 seats are
// booked at every moment of it.
//
// Three sources, merged:
//   Spacebring bookings   tentative or confirmed bookings of any floor
//                         resource, with its seat count.
//   Local and Resident    active assignments, counted as a seat for the
//                         whole open day (identities are never exposed).
//   our table             website bookings not yet in Spacebring
//                         (automation off, or the seconds before the hold).
//
// Only times and counts leave this module. Never who booked.

const D = require('./_deskday');

const SOFT_HOLD_HOURS = 48;

// Most seats in use at any moment between start and end.
function seatsUsed(list, start, end) {
  const s = new Date(start).getTime(), e = new Date(end).getTime();
  const points = [];
  for (const b of list || []) {
    const bs = Math.max(new Date(b.start).getTime(), s);
    const be = Math.min(new Date(b.end).getTime(), e);
    if (!(be > bs)) continue;
    const n = Number(b.seats) > 0 ? Number(b.seats) : 1;
    points.push([bs, n], [be, -n]);
  }
  // Ends before starts at the same instant: touching bookings do not overlap.
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0, most = 0;
  for (const [, n] of points) { now += n; if (now > most) most = now; }
  return most;
}

// productKey is kept so existing callers stay the same; capacity is the floor.
function isFree(productKey, list, start, end, seats) {
  return seatsUsed(list, start, end) + (seats || 1) <= D.FLOOR_SEATS;
}

function floorList(result) {
  if (result && Array.isArray(result.floor)) return result.floor;
  const P = (result && result.products) || {};
  return [].concat(P.hour || [], P.half || [], P.day || [], P.other || [], result && result.assigned || []);
}

function assignmentOverlapsDay(a, date) {
  const dayStart = D.instant(date, 0).getTime();
  const dayEnd   = D.instant(date, 24 * 60).getTime();
  const rawStart = a.startDate || a.start_date || a.from || a.start;
  const rawEnd   = a.endDate || a.end_date || a.to || a.end;
  const start = rawStart ? new Date(String(rawStart).length === 10 ? rawStart + 'T00:00:00+02:00' : rawStart).getTime() : 0;
  const end   = rawEnd   ? new Date(String(rawEnd).length   === 10 ? rawEnd   + 'T23:59:59+02:00' : rawEnd).getTime()   : Infinity;
  if (Number.isNaN(start) || Number.isNaN(end)) return true;
  return start < dayEnd && end > dayStart;
}

function assignmentSeats(resource, date) {
  const list = (resource && (resource.assignments || resource.resourceAssignments || [])) || [];
  let n = 0;
  for (const a of list) {
    if (!assignmentOverlapsDay(a, date)) continue;
    n += Number(a.quantity || a.seats || a.units || 1) || 1;
  }
  return n;
}

function pushBookings(target, bookings) {
  for (const b of bookings || []) {
    if (b && b.startDate && b.endDate && !b.deleteDate) {
      target.push({ start: b.startDate, end: b.endDate, seats: b.seats || 1 });
    }
  }
}

// io: { now, select(query), listBookings({resourceRef, from, to}), getResource?({id}), spacebringReady() }
async function busy(date, io) {
  const from = D.instant(date, 0).toISOString();
  const to = D.instant(date, 24 * 60).toISOString();
  const products = {}; for (const k of D.PRODUCT_KEYS) products[k] = [];
  products.other = [];
  const floor = [];
  const assigned = [];

  let live = false;
  if (io.spacebringReady()) {
    try {
      const keys = Object.keys(D.FLOOR_RESOURCES);
      const lists = await Promise.all(keys.map(k => io.listBookings({ resourceRef: D.FLOOR_RESOURCES[k], from, to })));
      keys.forEach((k, i) => {
        const bucket = products[k] || products.other;
        const before = bucket.length;
        pushBookings(bucket, lists[i]);
        floor.push(...bucket.slice(before));
      });
      if (typeof io.getResource === 'function') {
        for (const k of D.ASSIGNMENT_RESOURCES) {
          try {
            const n = assignmentSeats(await io.getResource({ id: D.FLOOR_RESOURCES[k] }), date);
            if (n) {
              const block = { start: from, end: to, seats: n, source: 'assignment' };
              assigned.push(block);
              floor.push(block);
            }
          } catch (err) {
            console.error('desk availability: assignment read failed:', err.message);
          }
        }
      }
      live = true;
    } catch (err) {
      console.error('desk availability: Spacebring read failed:', err.message);
    }
  }

  try {
    const softFrom = new Date(io.now().getTime() - SOFT_HOLD_HOURS * 3600_000).toISOString();
    const own = await io.select(
      `starts_at=lt.${to}&ends_at=gt.${from}&status=in.(received,held,confirmed,needs_attention)` +
      '&select=product,starts_at,ends_at,seats,status,created_at,spacebring');
    for (const r of own || []) {
      const inSpacebring = live && r.spacebring && r.spacebring.booking_id && !String(r.spacebring.booking_id).startsWith('dry-');
      if (inSpacebring) continue;
      const soft = r.status === 'received' || r.status === 'needs_attention';
      if (soft && r.created_at < softFrom) continue;
      const item = { start: r.starts_at, end: r.ends_at, seats: r.seats || 1 };
      if (products[r.product]) products[r.product].push(item);
      else products.other.push(item);
      floor.push(item);
    }
  } catch (err) {
    console.error('desk availability: own bookings read failed:', err.message);
  }
  return { products, floor, assigned, live };
}

// What the page needs for one day. Every option listed can be booked.
function dayView(date, result, now) {
  const open = D.isOpenDay(date);
  const floor = floorList(result);
  const dayStart = D.instant(date, D.OPEN_MIN);
  const dayEnd = D.instant(date, D.CLOSE_MIN);
  const view = {
    date, weekday: D.weekday(date), bookable_online: open, live: result.live,
    open: D.hhmm(D.OPEN_MIN), close: D.hhmm(D.CLOSE_MIN),
    remaining: open ? Math.max(0, D.FLOOR_SEATS - seatsUsed(floor, dayStart, dayEnd)) : 0,
    hour: { rate: D.PRODUCTS.hour.rate, starts: [] },
    half: { price: D.PRODUCTS.half.price, options: [] },
    day: { price: D.PRODUCTS.day.price, free: false },
  };
  if (!open) return view;

  for (let s = D.OPEN_MIN; s + D.PRODUCTS.hour.min <= D.CLOSE_MIN; s += D.STEP_MIN) {
    const ok = D.slotFor({ product: 'hour', date, start: D.hhmm(s), duration_minutes: D.PRODUCTS.hour.min }, now);
    if (ok.error) continue;
    let max = 0;
    for (let d = D.PRODUCTS.hour.min; d <= D.PRODUCTS.hour.max && s + d <= D.CLOSE_MIN; d += D.STEP_MIN) {
      if (!isFree('hour', floor, D.instant(date, s), D.instant(date, s + d))) break;
      max = d;
    }
    if (max) view.hour.starts.push({ start: D.hhmm(s), max_minutes: max });
  }

  for (const h of Object.values(D.HALVES)) {
    const ok = D.slotFor({ product: 'half', date, half: h.key }, now);
    const free = !ok.error && isFree('half', floor, D.instant(date, h.start), D.instant(date, h.end));
    view.half.options.push({ key: h.key, label: h.label, start: D.hhmm(h.start), end: D.hhmm(h.end), free });
  }

  const day = D.slotFor({ product: 'day', date }, now);
  view.day.free = !day.error && isFree('day', floor, D.instant(date, day.startMin), D.instant(date, day.endMin));
  return view;
}

module.exports = { busy, dayView, seatsUsed, isFree, floorList, assignmentSeats, SOFT_HOLD_HOURS };
