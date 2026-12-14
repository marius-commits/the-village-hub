// Daily AI spend for Astrid. The cap is ZAR and defaults to R30.
// ASTRID_DAILY_CAP_ZAR changes the cap. ASTRID_ZAR_PER_TURN is the estimate
// charged for one model call (the gateway does not return a ZAR price).
// Counts persist in public.astrid_daily_spend when that table exists.

import L from "./_lib.js";

const memory = new Map<string, number>();

export function capZar(): number {
  const n = Number(process.env.ASTRID_DAILY_CAP_ZAR || 30);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

export function zarPerTurn(): number {
  const n = Number(process.env.ASTRID_ZAR_PER_TURN || 0.2);
  return Number.isFinite(n) && n > 0 ? n : 0.2;
}

function dayKey(now = new Date()): string {
  return new Date(now.getTime() + 2 * 3600_000).toISOString().slice(0, 10);
}

async function readZar(day: string): Promise<number> {
  if (memory.has(day)) return memory.get(day) || 0;
  try {
    const rows = await L.selectRows("astrid_daily_spend", `day=eq.${day}&select=zar&limit=1`);
    const zar = rows && rows[0] ? Number(rows[0].zar) : 0;
    if (Number.isFinite(zar)) { memory.set(day, zar); return zar; }
  } catch { /* table not migrated yet: this instance keeps its own count */ }
  return memory.get(day) || 0;
}

export async function spendOpen(now = new Date()): Promise<boolean> {
  const used = await readZar(dayKey(now));
  return used < capZar();
}

export async function recordTurn(now = new Date()): Promise<void> {
  const day = dayKey(now);
  const next = (memory.get(day) || await readZar(day)) + zarPerTurn();
  memory.set(day, next);
  try {
    await L.sb("/rest/v1/astrid_daily_spend?on_conflict=day", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ day, zar: Math.round(next * 100) / 100, calls: Math.round(next / zarPerTurn()), updated_at: now.toISOString() }),
    });
  } catch { /* the in-memory count still stops this instance */ }
}

export function resetSpendForTests() { memory.clear(); }
