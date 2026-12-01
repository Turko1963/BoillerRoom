// The signal log: what gets logged (completed sessions only, once), the chain, forward grading against the benchmark after
// costs with no look-ahead, the per-rule record with intervals, and demotion. Fake data, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signalRows, logScan, gradeSignals, ruleStats, demotedRules, verifySignals, clockScan, SIGNAL } from '../server/engine/signals.js';
import { setupsFor, features, RULES } from '../server/engine/setups.js';
import { COSTS } from '../server/engine/scoreboard.js';
import { openStore } from '../server/store/db.js';
import { createApp } from '../server/app.js';
import * as demo from '../server/market/demo.js';

const DAY = 864e5, T0 = Date.parse('2026-10-01T20:00:00Z');
const day = i => new Date(T0 + i * DAY).toISOString().slice(0, 10);
const setup = (rule = 'trend-breakout@1', allowed = true) => ({ rule, hash: 'h-' + rule, side: rule.startsWith('trend-breakdown') ? 'short' : 'long', allowed, why: 'test' });
const cand = (symbol, state, setups = [setup()], o = {}) => ({ symbol, kind: o.kind || 'stock', market: o.market || 'US', price: o.price ?? 100, currency: 'USD', setups,
  data: { session: { state }, candles: { last: new Date(T0).toISOString() }, price: { asOf: new Date(T0).toISOString(), source: 'Yahoo Finance' } } });
const scanOut = candidates => ({ universe: { id: 'us-large' }, regimes: { US: { label: 'trend-up', benchmark: 'SPY' } }, candidates });

test('only completed sessions are logged: not while the market is open, not coins, not an unknown session', () => {
  const { rows, skipped } = signalRows(scanOut([cand('DONE', 'closed (session over)'), cand('LIVE', 'open'), cand('BTC', 'always open', [setup()], { kind: 'crypto', market: 'CRYPTO' }), cand('HUH', 'unknown'), cand('NONE', 'closed (session over)', [])]), T0 + 3600e3);
  assert.deepEqual(rows.map(r => r.symbol), ['DONE']);
  assert.deepEqual(skipped, { open: 1, coins: 1, unknownSession: 1 });
  const r = rows[0];
  assert.deepEqual([r.rule, r.ruleHash, r.regime, r.benchmark, r.candleDate, r.price, r.horizon, r.universe], ['trend-breakout@1', 'h-trend-breakout@1', 'trend-up', 'SPY', day(0), 100, SIGNAL.horizon.value, 'us-large']);
});

test('logged once per name, rule and session; append-only with a hash chain', () => {
  const store = openStore(':memory:'), out = scanOut([cand('AAA', 'closed (session over)', [setup(), setup('relative-strength@1', false)])]);
  const a = logScan(store, out, T0 + 3600e3), b = logScan(store, out, T0 + 7200e3);
  assert.deepEqual([a.logged, b.logged, b.duplicates, store.signalCount()], [2, 0, 2, 2], 'a second scan of the same session adds nothing');
  assert.deepEqual(store.signalRows().map(s => [s.rule, s.allowed]), [['trend-breakout@1', true], ['relative-strength@1', false]], 'blocked setups are logged too');
  assert.deepEqual(verifySignals(store.signalRows()), { ok: true, n: 2, brokenAt: null });
  assert.throws(() => store.tryRaw("UPDATE signals SET price = 1"), /append-only/);
  assert.throws(() => store.tryRaw('DELETE FROM signals'), /append-only/);
  const rows = store.signalRows(); rows[1].price = 99;
  assert.equal(verifySignals(rows).ok, false, 'a changed row breaks the chain');
  store.close();
});

test('graded forward: the close 10 sessions later against the benchmark over the same dates, after costs; never before', async () => {
  const store = openStore(':memory:');
  logScan(store, scanOut([cand('UP', 'closed (session over)'), cand('DN', 'closed (session over)', [setup('trend-breakdown@1')])]), T0 + 3600e3);
  // prices from 20 sessions before the signal to 12 after it; the stock ends +5% at session 10, the benchmark +1%
  const series = (end, before = 100) => Array.from({ length: 33 }, (_, i) => { const k = i - 20, c = k <= 0 ? (k === 0 ? 100 : before) : 100 * (1 + (end / 100) * Math.min(k, 10) / 10); return { t: T0 + k * DAY, o: c, h: c * 1.01, l: c * 0.99, c }; });
  const market = { history: async k => (k === 'UP' ? series(5, 1) : k === 'DN' ? series(-4) : series(1)) };
  assert.deepEqual(await gradeSignals({ store, market, now: T0 + 5 * DAY }), { graded: 0, noData: 0 }, 'not due before its horizon');
  const r = await gradeSignals({ store, market, now: T0 + 15 * DAY });
  assert.equal(r.graded, 2);
  const [up, dn] = store.gradedSignals();
  assert.equal(up.exitDate, day(10));
  assert.deepEqual([up.ret, up.benchRet, up.excess], [5, 1, +(5 - COSTS.stock - 1).toFixed(2)], 'the wild prices before the signal are never read');
  assert.equal(dn.ret, 4, 'a short gains when the price falls');
  assert.equal(dn.excess, +(4 - (COSTS.stock + COSTS.borrowPerYear * 10 / 252) - 1).toFixed(2), 'and pays to borrow');
  assert.equal((await gradeSignals({ store, market, now: T0 + 20 * DAY })).graded, 0, 'graded once');
  store.close();
});

test('a name with no prices long after its horizon is counted as no data, not dropped', async () => {
  const store = openStore(':memory:');
  logScan(store, scanOut([cand('GONE', 'closed (session over)')]), T0 + 3600e3);
  assert.deepEqual(await gradeSignals({ store, market: { history: async () => null }, now: T0 + 40 * DAY }), { graded: 0, noData: 1 });
  assert.equal(store.gradedSignals()[0].status, 'no-data');
  store.close();
});

test('the record per rule version: sample size, hit rate with its interval, win and loss, expectancy with its interval, drawdown; demotion', () => {
  const rows = (rule, xs, allowed = true) => xs.map((excess, i) => ({ rule, allowed, status: 'graded', excess, cost: 0.1, candleDate: day(i) }));
  const st = ruleStats([...rows('bad@1', Array.from({ length: 40 }, (_, i) => -1 + (i % 2 ? 0.3 : -0.3))), ...rows('thin@1', [2, 3, -1]), ...rows('bad@1', [5, 5], false)]);
  const bad = st.find(s => s.rule === 'bad@1' && s.which === 'allowed'), thin = st.find(s => s.rule === 'thin@1' && s.which === 'all');
  assert.deepEqual([bad.n, bad.hitRate, bad.expectancy, bad.verdict], [40, 0, -1, 'below the benchmark']);
  assert.ok(bad.interval[1] < 0 && bad.hitInterval[0] === 0);
  assert.equal(bad.maxDrawdown, -40);
  assert.equal(st.find(s => s.rule === 'bad@1' && s.which === 'blocked').n, 2, 'blocked signals are judged apart');
  assert.deepEqual([thin.n, thin.verdict, thin.avgWin, thin.avgLoss], [3, 'not enough data', 2.5, -1]);
  const demoted = demotedRules(st);
  assert.deepEqual(Object.keys(demoted), ['bad@1']);
  // a demoted rule's setups are blocked in the scan, with its record as the reason
  const up = Array.from({ length: 260 }, (_, i) => 100 * 1.002 ** i); up.push(up.at(-1) * 1.04);
  const c = up.map((v, i) => ({ t: T0 + i * DAY, o: i ? up[i - 1] : v, h: v * 1.003, l: v * 0.997, c: v, v: i === up.length - 1 ? 3e6 : 1e6 }));
  const key = RULES.find(r => r.id === 'trend-breakout').key, s = setupsFor(features(c), { label: 'trend-up' }, RULES, { [key]: bad }).find(x => x.rule === key);
  assert.equal(s.allowed, false);
  assert.match(s.blockedBy, /^demoted: 40 graded signals, -1% a signal against the benchmark/);
});

test('API: a scan logs its signals; the log, the record and the chain check are served; the clock scans every universe', async () => {
  const NOW = Date.now(), cl = Array.from({ length: 261 }, (_, i) => 100 * 1.002 ** i); cl[260] = cl[259] * 1.04;
  const candles = cl.map((v, i) => ({ t: NOW - (260 - i) * DAY - 3600e3, o: i ? cl[i - 1] : v, h: v * 1.003, l: v * 0.997, c: v, v: i === 260 ? 3e6 : 1e6 }));
  const closed = { start: NOW - 10 * 3600e3, end: NOW - 3 * 3600e3 };
  const sources = { prices: async k => ({ kind: 'stock', name: k, price: candles.at(-1).c, candles, asOf: NOW - 3 * 3600e3, type: 'EQUITY', currency: 'USD', session: closed, source: 'Yahoo Finance' }) };
  const store = openStore(':memory:'), srv = createApp({ store, market: { ...demo, name: 'live', scanSources: sources }, openRoom: true }).listen(0);
  await new Promise(r => srv.once('listening', r));
  const get = p => fetch(`http://127.0.0.1:${srv.address().port}/api` + p).then(r => r.json());
  try {
    const s = await get('/scan?symbols=AAA,BBB');
    assert.ok(s.log.logged >= 2 && s.log.total === s.log.logged);
    assert.ok((await get('/signals')).signals.every(x => x.rule.includes('@') && x.ruleHash && x.candleDate));
    assert.equal((await get('/signals/verify')).ok, true);
    const st = await get('/signals/stats');
    assert.deepEqual([st.horizon.value, st.minSample.value, st.rules.length], [10, 30, 0], 'nothing graded yet: no record, nothing invented');
  } finally { srv.close(); }
  const r = await clockScan({ store, market: { scanSources: sources }, universes: [{ id: 'u1', symbols: ['CCC'] }], scan: (await import('../server/engine/scanner.js')).scan });
  assert.ok(r[0].logged >= 1 && r[0].universe === 'u1');
  store.close();
});
