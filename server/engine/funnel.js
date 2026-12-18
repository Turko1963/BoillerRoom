// The auto-trader's funnel (the owner's decision, 2026-12-19: "very important for learning"). Every name with an allowed
// setup is logged at each stage it reached, passed or dropped and why: setup (did it become an alert: fit, open check),
// review (did the AI put it up for a debate), debate (did the Rules debate agree), order (preview, size, value, sent).
// Ten sessions later each row is graded in its setup's direction against its market's benchmark, so the record shows
// whether a stage drops names that would have paid (too strict) or saves money (right). Append-only; no AI, no paid source.
import { excessOf } from './scoreboard.js';

export const FUNNEL = { horizon: 10, minSample: 20, stages: ['setup', 'review', 'debate', 'chief', 'order'] };
export const BENCH = { US: 'SPY', TASE: 'TA35.TA' };
const DAY = 864e5, dateOf = t => new Date(t).toISOString().slice(0, 10), r2 = v => (v == null ? null : +(+v).toFixed(2));

/** One row a stage. */
export function logFunnel(store, { market, symbol, side, stage, passed, reason, price, now = Date.now() }) {
  if (!(price > 0) || !symbol || !FUNNEL.stages.includes(stage)) return false;
  return store.funnelLog({ at: new Date(now).toISOString(), date: dateOf(now), market, symbol, side: side === 'short' ? 'short' : 'long', stage, passed: !!passed, reason: reason ? String(reason).slice(0, 300) : null, price, benchmark: BENCH[market] || null });
}

/** Grade rows whose 10 sessions have passed, from the daily closes after the decision's day (never the day itself). */
export async function gradeFunnel({ store, market, now = Date.now() }) {
  const due = store.funnelUngraded(dateOf(now - FUNNEL.horizon * DAY));
  if (!due.length || !market.history) return { graded: 0 };
  const cache = new Map(), load = async k => { if (!cache.has(k)) cache.set(k, await market.history(k, 'stock').catch(() => null)); return cache.get(k); };
  let graded = 0;
  for (const f of due) {
    const c = await load(f.symbol), b = f.benchmark ? await load(f.benchmark) : null;
    if (!c?.length) { if (now - Date.parse(f.date) > 30 * DAY) store.funnelOutcome({ funnelId: f.id, gradedAt: new Date(now).toISOString(), status: 'no-data' }); continue; }
    const after = c.filter(k => dateOf(k.t) > f.date);
    if (after.length < FUNNEL.horizon) continue;
    const exit = after[FUNNEL.horizon - 1], exitDate = dateOf(exit.t), dir = f.side === 'short' ? -1 : 1, ret = (exit.c / f.price - 1) * 100;
    const bAt = d => (b || []).filter(k => dateOf(k.t) <= d).at(-1)?.c ?? null, b0 = bAt(f.date), b1 = bAt(exitDate);
    const benchRet = b0 && b1 ? (b1 / b0 - 1) * 100 : null;
    if (f.benchmark && benchRet == null && now - Date.parse(exitDate) < 30 * DAY) continue; // the benchmark did not load this time: tried again, not written off
    store.funnelOutcome({ funnelId: f.id, gradedAt: new Date(now).toISOString(), status: benchRet == null ? 'no-benchmark' : 'graded', exitDate, ret: r2(dir * ret), benchRet: r2(benchRet),
      excess: benchRet == null ? null : excessOf({ dir, ret, benchRet, horizon: FUNNEL.horizon, assetClass: 'stock' }) });
    graded++;
  }
  return { graded };
}

/** Per market and stage: passed against dropped, how many graded, the share that beat the benchmark and the average excess. */
export function funnelStats(rows) {
  const out = [];
  for (const m of [...new Set(rows.map(r => r.market))]) for (const stage of FUNNEL.stages) {
    const a = rows.filter(r => r.market === m && r.stage === stage); if (!a.length) continue;
    const part = ok => { const x = a.filter(r => !!r.passed === ok), g = x.filter(r => r.status === 'graded' && r.excess != null), e = g.map(r => r.excess);
      return { n: x.length, graded: g.length, beat: g.length ? r2(e.filter(v => v > 0).length / g.length * 100) : null, avgExcess: g.length ? r2(e.reduce((t, v) => t + v, 0) / g.length) : null }; };
    const passed = part(true), dropped = part(false), enough = passed.graded >= FUNNEL.minSample && dropped.graded >= FUNNEL.minSample;
    out.push({ market: m, stage, passed, dropped, verdict: !enough ? `Not enough graded yet (passed ${passed.graded}, dropped ${dropped.graded}; ${FUNNEL.minSample} each before judging).`
      : dropped.avgExcess > passed.avgExcess ? `The names this stage dropped did better (${dropped.avgExcess}% against ${passed.avgExcess}%): it may be too strict.`
      : `The names this stage passed did better (${passed.avgExcess}% against ${dropped.avgExcess}%): it earns its place.` });
  }
  return out;
}
