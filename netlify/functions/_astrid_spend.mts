// Daily AI spend for Astrid. The cap is ZAR and defaults to R30.
// ASTRID_DAILY_CAP_ZAR changes the cap.
// A real model call is priced from its input and output tokens
// (ASTRID_ZAR_PER_MILLION_IN / ASTRID_ZAR_PER_MILLION_OUT).
// A call with no usage falls back to ASTRID_ZAR_PER_TURN.
// The day's total is incremented atomically in public.astrid_add_spend
// so parallel instances cannot overwrite each other.

import L from "./_lib.js";

const memory = new Map<string, number>();

export function capZar(): number {
  const n = Number(process.env.ASTRID_DAILY_CAP_ZAR || 30);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

export function zarPerTurn(): number {
  const n = Number(process.env.ASTRID_ZAR_PER_TURN || 0.02);
  return Number.isFinite(n) && n > 0 ? n : 0.02;
}

export function zarForUsage(usage?: { input?: number; output?: number; cacheRead?: number; cacheCreate?: number } | null): number {
  const input = Number(usage && usage.input) || 0;
  const output = Number(usage && usage.output) || 0;
  const cacheRead = Number(usage && usage.cacheRead) || 0;
  const cacheCreate = Number(usage && usage.cacheCreate) || 0;
  if (input <= 0 && output <= 0 && cacheRead <= 0 && cacheCreate <= 0) return zarPerTurn();
  // Claude Haiku 5.5 list price, prompts under 100k tokens: $0.10 in, $0.50 out,
  // 5-minute cache write $0.125 (1.25x), cache read $0.01 (0.1x). R18 per US dollar.
  const inRate = Number(process.env.ASTRID_ZAR_PER_MILLION_IN || 1.8);
  const outRate = Number(process.env.ASTRID_ZAR_PER_MILLION_OUT || 9);
  const rin = Number.isFinite(inRate) ? inRate : 18;
  const rout = Number.isFinite(outRate) ? outRate : 90;
  const zar = (input / 1_000_000) * rin
    + (output / 1_000_000) * rout
    + (cacheRead / 1_000_000) * rin * 0.1
    + (cacheCreate / 1_000_000) * rin * 1.25;
  return Math.round(zar * 10000) / 10000;
}

function dayKey(now = new Date()): string {
  return new Date(now.getTime() + 2 * 3600_000).toISOString().slice(0, 10);
}

async function readZar(day: string): Promise<number> {
  try {
    const rows = await L.selectRows("astrid_daily_spend", `day=eq.${day}&select=zar&limit=1`);
    const zar = rows && rows[0] ? Number(rows[0].zar) : (memory.get(day) || 0);
    if (Number.isFinite(zar)) { memory.set(day, zar); return zar; }
  } catch { /* table not migrated yet: this instance keeps its own count */ }
  return memory.get(day) || 0;
}

export async function spendOpen(now = new Date()): Promise<boolean> {
  const used = await readZar(dayKey(now));
  return used < capZar();
}

export async function recordTurn(now = new Date(), usage?: { input?: number; output?: number; cacheRead?: number; cacheCreate?: number } | null): Promise<void> {
  const day = dayKey(now);
  const add = zarForUsage(usage);
  const input = Number(usage && usage.input) || 0;
  const output = Number(usage && usage.output) || 0;
  const cacheRead = Number(usage && usage.cacheRead) || 0;
  const cacheCreate = Number(usage && usage.cacheCreate) || 0;
  memory.set(day, (memory.get(day) || 0) + add);
  const call = (body: Record<string, unknown>) => L.sb("/rest/v1/rpc/astrid_add_spend", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(body),
  });
  const remember = (total: unknown) => {
    const n = typeof total === "number" ? total : Number(total);
    if (Number.isFinite(n)) memory.set(day, n);
  };
  try {
    remember(await call({ p_day: day, p_zar: add, p_in: input, p_out: output, p_cache_read: cacheRead, p_cache_create: cacheCreate }));
  } catch (err) {
    const why = String(err && (err as Error).message || err).slice(0, 300);
    console.error("astrid spend 6-param failed:", why);
    try {
      remember(await call({ p_day: day, p_zar: add, p_in: input, p_out: output }));
      console.error("astrid spend used the 4-param fallback");
    } catch (err2) {
      console.error("astrid spend 4-param failed:", String(err2 && (err2 as Error).message || err2).slice(0, 300));
    }
  }
}

export function resetSpendForTests() { memory.clear(); }
