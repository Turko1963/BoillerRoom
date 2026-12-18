// The signal log: every stage-1 setup the scanner finds, once, with its time, price, rule@version and hash, regime and
// reasons; then graded forward against its market's benchmark, after our assumed costs. Append-only with a hash chain
// (table signals; the database refuses UPDATE and DELETE), like the prediction log. This is where an edge is measured or
// not: every result here is forward (logged before the outcome existed), per rule version.
//
// Logged only from completed sessions: while a market is open its last daily candle is still moving, so a setup seen then
// is shown but not logged; the scan after the close logs it. One signal per name, rule and session date, however many scans
// see it. Allowed and blocked setups are both logged, so the regime filter itself can be judged.
import { hashOf } from './predictions.js';
import { excessOf, COSTS } from './scoreboard.js';

export const SIGNAL = {
  horizon: { value: 10, why: 'Two trading weeks: the trader horizon the setups are meant for, and the one the room grades on.' },
  minSample: { value: 30, why: 'Under about 30 signals the average excess return of a rule swings too much on a few trades to read.' }
};
const DAY = 864e5, r2 = v => (v == null || !Number.isFinite(v) ? null : +v.toFixed(2)), dateOf = t => new Date(t).toISOString().slice(0, 10);
const mean = a => a.reduce((t, v) => t + v, 0) / (a.length || 1);

/** The rows a scan adds (pure): one per setup on a name whose last session is complete; and what was skipped, and why. */
export function signalRows(out, now = Date.now()) {
  const rows = [], skipped = { open: 0, coins: 0, unknownSession: 0 };
  for (const k of out.candidates || []) {
    if (!k.setups?.length) continue;
    const st = k.data?.session?.state;
    if (k.kind === 'crypto') { skipped.coins += k.setups.length; continue; }
    if (st === 'open') { skipped.open += k.setups.length; continue; }
    if (!st || st === 'unknown' || !k.data?.candles?.last) { skipped.unknownSession += k.setups.length; continue; }
    const g = out.regimes?.[k.market] || {};
    for (const s of k.setups) rows.push({
      createdAt: new Date(now).toISOString(), universe: out.universe?.id || 'custom', market: k.market, symbol: k.symbol, rule: s.rule, ruleHash: s.hash, side: s.side,
      allowed: !!s.allowed, regime: g.label || 'unknown', candleDate: k.data.candles.last.slice(0, 10), price: k.price, priceAsOf: k.data.price.asOf, source: k.data.price.source,
      currency: k.currency, benchmark: g.benchmark || null, horizon: SIGNAL.horizon.value, why: s.why
    });
  }
  return { rows, skipped };
}

export const chainRow = r => ({ createdAt: r.createdAt, symbol: r.symbol, rule: r.rule, ruleHash: r.ruleHash, side: r.side, allowed: !!r.allowed, regime: r.regime, candleDate: r.candleDate, price: r.price, benchmark: r.benchmark || null, horizon: r.horizon, why: r.why || null });

/** Recompute the chain: { ok, n, brokenAt }. */
export function verifySignals(rows) {
  let prev = 'genesis';
  for (const r of rows) { const h = hashOf(prev, chainRow(r)); if (r.prevHash !== prev || r.hash !== h) return { ok: false, n: rows.length, brokenAt: r.id }; prev = r.hash; }
  return { ok: true, n: rows.length, brokenAt: null };
}

/** Log a scan's signals into the store: { logged, duplicates, skipped }. */
export function logScan(store, out, now = Date.now()) {
  const { rows, skipped } = signalRows(out, now);
  let logged = 0;
  for (const r of rows) if (store.logSignal(r)) logged++;
  return { logged, duplicates: rows.length - logged, skipped, total: store.signalCount() };
}

/**
 * Grade the signals whose horizon has passed: the close `horizon` sessions after the signal's session, against the
 * benchmark over the same dates, after assumed costs. Only candles after the signal's session are read (no look-ahead).
 * A name with no prices long after its horizon is recorded as no-data (survivorship), never dropped.
 */
export async function gradeSignals({ store, market, now = Date.now() }) {
  const due = store.ungradedSignals(dateOf(now - SIGNAL.horizon.value * DAY));
  if (!due.length || !market.history) return { graded: 0, noData: 0 };
  const cache = new Map(), load = async k => { if (!cache.has(k)) cache.set(k, await market.history(k, 'stock').catch(() => null)); return cache.get(k); };
  let graded = 0, noData = 0;
  for (const s of due) {
    const c = await load(s.symbol), b = s.benchmark ? await load(s.benchmark) : null;
    if (!c?.length) { if (now - Date.parse(s.candleDate) > (s.horizon * 1.6 + 10) * DAY) { store.saveSignalOutcome({ signalId: s.id, gradedAt: new Date(now).toISOString(), status: 'no-data' }); noData++; } continue; }
    const after = c.filter(k => dateOf(k.t) > s.candleDate);
    if (after.length < s.horizon) continue; // not enough sessions yet
    const path = after.slice(0, s.horizon), exit = path.at(-1), exitDate = dateOf(exit.t);
    if (!(exit.t > Date.parse(s.candleDate))) throw new Error(`look-ahead: signal ${s.id} graded on a candle before its session`);
    const dir = s.side === 'short' ? -1 : 1, ret = (exit.c / s.price - 1) * 100;
    const bAt = d => { const x = (b || []).filter(k => dateOf(k.t) <= d); return x.at(-1)?.c ?? null; }, b0 = bAt(s.candleDate), b1 = bAt(exitDate);
    const benchRet = b0 && b1 ? (b1 / b0 - 1) * 100 : null;
    if (s.benchmark && benchRet == null && now - Date.parse(exitDate) < 30 * DAY) continue; // the benchmark did not load this time: tried again, not written off
    const excess = excessOf({ dir, ret, benchRet, horizon: s.horizon, assetClass: 'stock' });
    const worst = Math.min(...path.map(k => dir * ((dir > 0 ? k.l : k.h) / s.price - 1) * 100));
    store.saveSignalOutcome({ signalId: s.id, gradedAt: new Date(now).toISOString(), status: benchRet == null ? 'no-benchmark' : 'graded', exitDate, exitPrice: exit.c, ret: r2(dir * ret), benchRet: r2(benchRet), excess, cost: r2(COSTS.stock + (dir < 0 ? COSTS.borrowPerYear * s.horizon / 252 : 0)), worst: r2(worst) });
    graded++;
  }
  return { graded, noData };
}

/** Per rule version (and allowed vs blocked): sample size, hit rate, average win and loss, expectancy, drawdown, intervals. */
export function ruleStats(rows, { minSample = SIGNAL.minSample.value } = {}) {
  const groups = new Map();
  for (const r of rows.filter(r => r.status === 'graded' && r.excess != null)) for (const key of [`${r.rule}|all`, `${r.rule}|${r.allowed ? 'allowed' : 'blocked'}`]) groups.set(key, [...(groups.get(key) || []), r]);
  return [...groups.entries()].map(([key, a]) => {
    const [rule, which] = key.split('|'), x = a.map(r => r.excess), n = x.length, m = mean(x), sd = n > 1 ? Math.sqrt(x.reduce((t, v) => t + (v - m) ** 2, 0) / (n - 1)) : null;
    const wins = x.filter(v => v > 0), losses = x.filter(v => v <= 0), p = wins.length / n, z = 1.96;
    let cum = 0, peak = 0, dd = 0; for (const r of [...a].sort((u, v) => u.candleDate.localeCompare(v.candleDate))) { cum += r.excess; peak = Math.max(peak, cum); dd = Math.min(dd, cum - peak); }
    const ci = n >= 2 && sd != null ? [r2(m - z * sd / Math.sqrt(n)), r2(m + z * sd / Math.sqrt(n))] : null;
    const w = n ? (() => { const d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d; return [Math.round((c - h) * 100), Math.round((c + h) * 100)]; })() : null;
    const verdict = n < minSample ? 'not enough data' : ci[1] < 0 ? 'below the benchmark' : ci[0] > 0 ? 'beats the benchmark' : 'no evidence either way';
    return { rule, which, n, hitRate: r2(p * 100), hitInterval: w, avgWin: wins.length ? r2(mean(wins)) : null, avgLoss: losses.length ? r2(mean(losses)) : null,
      expectancy: r2(m), interval: ci, maxDrawdown: r2(dd), costDrag: r2(mean(a.map(r => r.cost || 0))), verdict, minSample };
  }).sort((u, v) => u.rule.localeCompare(v.rule) || u.which.localeCompare(v.which));
}

/** Rules whose allowed signals have a full sample and an interval wholly below the benchmark: demoted (blocked in scans). */
// A demoted rule logs its signals as blocked from then on, so it is let back in when all of its signals together beat the benchmark.
export const demotedRules = stats => Object.fromEntries(stats.filter(s => s.which === 'allowed' && s.verdict === 'below the benchmark'
  && stats.find(a => a.rule === s.rule && a.which === 'all')?.verdict !== 'beats the benchmark').map(s => [s.rule, s]));

/**
 * The clock: one cheap scan of every universe (no AI, free sources), logging what it finds. Run on a timer on the server,
 * so the log grows whether or not anyone opens the room. Repeats are harmless: a signal is logged once per session.
 */
export async function clockScan({ store, market, universes, scan, demotedFrom = () => ({}), now = Date.now() }) {
  const out = [];
  for (const u of universes) {
    try { const r = await scan({ symbols: u.symbols, sources: market.scanSources, universe: u, demoted: demotedFrom(), now }); out.push({ universe: u.id, ...logScan(store, r, now) }); }
    catch (e) { out.push({ universe: u.id, error: e.message }); }
  }
  return out;
}
