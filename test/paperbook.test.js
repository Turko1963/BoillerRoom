// The paper account: fills at the next session's open, sizing (fractional US, whole Tel Aviv units), exits, skips with their
// reasons, deposits and time-weighted returns, costs, no duplicates, signals never changed. A SYNTHETIC market (prices and the
// rate 1 USD = 4 ILS are made up); no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paperStep, paperReport, paperSummary, twr, PAPER, VIEWS, costsFrom, feeFor } from '../server/engine/paper.js';
import { PAPER_RULES, loadPaperRules, rulesHash, seriesOf, PAPER_FROZEN } from '../server/engine/paper-rules.js';
import { openStore } from '../server/store/db.js';
import { createApp } from '../server/app.js';
import * as demo from '../server/market/demo.js';

const DAY = 864e5, dateOf = t => new Date(t).toISOString().slice(0, 10);
const DAYS = []; for (let t = Date.parse('2025-12-01T14:30:00Z'); t <= Date.parse('2027-01-15T14:30:00Z'); t += DAY) if (![0, 6].includes(new Date(t).getUTCDay())) DAYS.push(t);
const SIG = '2026-11-05', iSig = DAYS.findIndex(t => dateOf(t) === SIG);
// a series: flat at `base` with independent noise until the signal session, then `after(k)` for the k-th session after it
const lcg = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const series = (base, after, seed, { gapOpen = null, band = 0.01 } = {}) => { const rnd = lcg(seed); let prev = base;
  return DAYS.map((t, i) => { const k = i - iSig, c = k <= 0 ? base * (1 + (rnd() - 0.5) * 0.006) : after(k, base), o = k === 1 && gapOpen != null ? gapOpen : k > 0 ? prev * 1.002 : c; // an open a little above the last close
    prev = c; return { t, o, h: Math.max(o, c) + base * band, l: Math.min(o, c) - base * band, c, v: 1e6 }; }); };
const H = {
  SPY: series(500, k => 500 * (1 + 0.001 * k), 11), 'TA35.TA': series(2000, k => 2000 * (1 + 0.0005 * k), 12),
  'ILSUSD=X': DAYS.map(t => ({ t, o: 0.25, h: 0.25, l: 0.25, c: 0.25 })), 'USDILS=X': DAYS.map(t => ({ t, o: 4, h: 4, l: 4, c: 4 })),
  UPP: series(100, k => 100 + 1.2 * k, 21), DWN: series(100, k => 100 - 1.2 * k, 22), FLT: series(100, () => 100, 23),
  GAP: series(100, () => 90, 24, { gapOpen: 90 }), 'LUMI.TA': series(70, () => 70, 25), 'BIG.TA': series(700, () => 700, 26)
};
const market = { history: async k => H[k] || null, scanSources: { summary: async k => ({ sector: 'Sector ' + k, earningsDate: null }), prices: async () => ({ session: null }) } };
const NOW = Date.parse('2027-01-12T23:00:00Z');
const signal = (id, symbol, o = {}) => ({ id, symbol, market: symbol.endsWith('.TA') ? 'TASE' : 'US', rule: 'trend-breakout@1', side: 'long', allowed: true, candleDate: SIG,
  createdAt: SIG + 'T22:00:00.000Z', price: H[symbol][iSig].c, currency: symbol.endsWith('.TA') ? 'ILS' : 'USD', ...o });
const SIGNALS = [signal(1, 'UPP'), signal(2, 'DWN'), signal(3, 'FLT'), signal(4, 'GAP'), signal(5, 'LUMI.TA'), signal(6, 'BIG.TA'), signal(7, 'UPP', { id: 7, allowed: false })];
const run = async (store, o = {}) => paperStep({ store, market, now: NOW, signals: SIGNALS, start: '2026-11-02', ...o });

test('fills at the next session\'s open plus slippage, never at the logged close; stop and size from the risk engine', async () => {
  const store = openStore(':memory:'); await run(store);
  const f = Object.fromEntries(store.paperFills().map(x => [x.symbol, x]));
  assert.deepEqual(Object.keys(f).sort(), ['DWN', 'FLT', 'LUMI.TA', 'UPP'], 'the blocked signal #7 is not traded');
  const u = f.UPP, next = H.UPP[iSig + 1];
  assert.equal(u.fillDate, dateOf(next.t));
  assert.equal(u.fillTime, new Date(next.t).toISOString());
  assert.equal(u.rawPrice, next.o, 'the next session\'s open');
  assert.notEqual(u.rawPrice, u.signalPrice);
  assert.equal(u.fillPrice, +(next.o * (1 + PAPER.slippageBps.value / 1e4)).toFixed(4));
  assert.equal(u.signalTime, SIG + 'T22:00:00.000Z');
  assert.ok(Math.abs(u.stop - (u.fillPrice - 2 * u.atr)) < 1e-3 && Math.abs(u.target - (u.fillPrice + 4 * u.atr)) < 1e-3, 'stop 2 ATR, target 2R');
  assert.ok(u.riskAccount <= 5 + 1e-9 && u.riskAccount > 4.99, '0.5% of 1,000 USD, fractional shares');
  assert.ok(String(u.units).split('.')[1]?.length <= 4, 'four decimals at most');
  store.close();
});

test('Tel Aviv: whole units through the dated rate; a share whose single unit risks too much is skipped, with the reason', async () => {
  const store = openStore(':memory:'); await run(store);
  const l = store.paperFills().find(x => x.symbol === 'LUMI.TA');
  assert.ok(Number.isInteger(l.units) && l.units > 0);
  assert.deepEqual([l.currency, l.fx], ['ILS', 0.25]);
  assert.match(l.fxSource, /ILSUSD=X daily open/);
  assert.ok(Math.abs(l.riskAccount - l.units * 2 * l.atr * 0.25) < 0.01, 'the risk in dollars is units x stop distance in shekels x the rate');
  const s = Object.fromEntries(store.paperSkips().map(x => [x.symbol, x.reason]));
  assert.match(s['BIG.TA'], /One unit risks .* more than the 5 USD budget/);
  assert.match(s.GAP, /Gapped past the stop at the open/);
  store.close();
});

test('exits: the target, the stop, the time stop; P&L before and after costs; each trade traceable to its signal', async () => {
  const store = openStore(':memory:'); await run(store);
  const R = paperReport(store), by = Object.fromEntries(R.closed.map(t => [t.symbol, t]));
  assert.match(by.UPP.exit.reason, /^target/);
  assert.match(by.DWN.exit.reason, /^stop/);
  assert.equal(by.FLT.exit.reason, 'time stop (10 sessions)');
  assert.equal(by.FLT.exit.sessions, 10);
  for (const t of R.closed) {
    assert.ok(t.exit.pnlGross > t.exit.pnlNet, 'costs make every trade worse');
    assert.ok(SIGNALS.some(s => s.id === t.signalId), 'every trade has its signal id');
  }
  assert.ok(by.UPP.exit.pnlNet > 0 && by.DWN.exit.pnlNet < 0);
  assert.ok(by.DWN.exit.pnlNet >= -(5 + 2 * PAPER.commission.value + 1), 'a stop-out loses about 1R plus costs');
  assert.ok(by.UPP.exit.benchRet != null && by.UPP.exit.excess != null);
  store.close();
});

test('deposits: 1,000 at the start and 500 on the 1st; time-weighted return ignores them; equity adds up', async () => {
  const store = openStore(':memory:'); await run(store);
  assert.deepEqual(store.paperFlows().map(f => [f.date, f.kind, f.amount]), [['2026-11-02', 'initial', 1000], ['2026-12-01', 'monthly', 500], ['2027-01-01', 'monthly', 500]]);
  const R = paperReport(store), closedPnl = R.closed.reduce((t, x) => t + x.exit.pnlNet, 0);
  assert.equal(R.deposited, 2000);
  assert.ok(Math.abs(R.equity - (2000 + closedPnl)) < 0.01, 'equity = deposits + realized P&L (nothing open at the end)');
  assert.ok(Math.abs(R.returns.current) < 5, 'the deposits are not counted as a gain');
  assert.ok(R.returns.zeroCosts > R.returns.slippageOnly && R.returns.slippageOnly > R.returns.current, 'three ways: no costs, slippage only, the assumption');
  assert.ok(R.returns.spy > 0 && R.returns.ta35 > 0);
  assert.ok(R.curve.length > 40 && R.curve.every(c => c.date && c.equity > 0));
  // a deposit alone, with nothing traded, is a 0% return
  assert.equal(twr([{ equity: 1000, flowToday: 1000 }, { equity: 1500, flowToday: 500 }]), 0);
  store.close();
});

test('no duplicates; append-only; the signals are only read', async () => {
  const store = openStore(':memory:'), before = JSON.stringify(SIGNALS);
  await run(store);
  const counts = () => [store.paperFills().length, store.paperExits().length, store.paperSkips().length, store.paperSnapshots().length, store.paperFlows().length];
  const c1 = counts(); await run(store); await run(store, { now: NOW + DAY });
  assert.deepEqual(counts().slice(0, 3), c1.slice(0, 3), 'running again fills, exits or skips nothing twice');
  assert.equal(new Set(store.paperFills().map(f => f.signalId)).size, store.paperFills().length);
  for (const t of ['paper_fills', 'paper_exits', 'paper_skips', 'paper_snapshots', 'paper_cash_flows']) {
    assert.throws(() => store.tryRaw(`UPDATE ${t} SET created_at = 'x'`), /append-only/, t);
    assert.throws(() => store.tryRaw(`DELETE FROM ${t}`), /append-only/, t);
  }
  assert.equal(JSON.stringify(SIGNALS), before);
  store.close();
});

test('the daily and weekly summaries; the API; crypto is never traded', async () => {
  const store = openStore(':memory:'); await run(store, { signals: [...SIGNALS, { ...signal(8, 'UPP'), symbol: 'BTC', market: 'CRYPTO' }] });
  assert.ok(!store.paperFills().some(f => f.symbol === 'BTC'));
  const d = paperSummary(store, 'day'), w = paperSummary(store, 'week');
  assert.match(d.text, /equity \$[\d,]+\.\d{2}, cash/);
  assert.match(w.text, /^Week \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}/);
  const all = paperSummary(store, 'week').report;
  assert.ok(all.stats.trades === 4 && all.stats.skipped === 2);
  const srv = createApp({ store, market: demo, openRoom: true }).listen(0);
  await new Promise(r => srv.once('listening', r));
  try {
    const j = await (await fetch(`http://127.0.0.1:${srv.address().port}/api/paper`)).json();
    assert.equal(j.report.stats.trades, 4);
    assert.match((await (await fetch(`http://127.0.0.1:${srv.address().port}/api/paper/summary?period=week`)).json()).text, /^Week/);
    assert.equal((await fetch(`http://127.0.0.1:${srv.address().port}/api/paper/summary?period=year`)).status, 400);
  } finally { srv.close(); store.close(); }
});

test('costs three ways on every trade and on the whole account; the Tel Aviv broker fee once it is set', async () => {
  const store = openStore(':memory:'); await run(store);
  const R = paperReport(store), t = R.closed.find(x => x.symbol === 'UPP');
  assert.ok(t.pnl.zeroCosts > t.pnl.slippageOnly && t.pnl.slippageOnly > t.pnl.current);
  assert.ok(Math.abs(t.pnl.slippageOnly - t.pnl.current - (t.commission + t.exit.commission)) < 1e-6, 'the gap between two views is the commission');
  assert.ok(Math.abs(t.pnl.zeroCosts - t.pnl.slippageOnly - (t.slippageCost + t.exit.slippageCost)) < 1e-3, 'and the next gap is the slippage');
  const last = store.paperSnapshots().at(-1);
  assert.ok(Math.abs(VIEWS.zeroCosts(last) - last.equity - last.commissionCum - last.slippageCum) < 1e-9);
  assert.match(R.open.concat(R.closed).find(x => x.symbol === 'LUMI.TA').commissionBasis, /Tel Aviv broker fee is not set yet/);
  // the owner sets the Tel Aviv fee: 0.1% of the value, at least 5 shekels
  const C = costsFrom({ taseFeePct: 0.1, taseMinFeeIls: 5 }).costs;
  assert.deepEqual([feeFor(C, 'TASE', 1000, 0.25).usd, feeFor(C, 'TASE', 10000, 0.25).usd, feeFor(C, 'US', 1000, 1).usd], [1.25, 2.5, 1]);
  assert.match(costsFrom({ commission: 50 }).errors.join(), /commission must be between 0 and 20/);
  assert.equal(costsFrom({}).costs.taseMinFeeIls, null, 'empty until the owner fills it in');
  store.close();
});

test('the rules are frozen: a released version with changed content refuses to load; every snapshot carries the version and hash', async () => {
  assert.equal(PAPER_FROZEN[seriesOf(PAPER_RULES)], rulesHash(PAPER_RULES));
  assert.deepEqual([PAPER_RULES.riskPerTradePct, PAPER_RULES.stopAtr, PAPER_RULES.targetR, PAPER_RULES.timeStop, PAPER_RULES.sizing.usLot, PAPER_RULES.sizing.taseLot], [0.5, 2, 2, 10, 0.0001, 1]);
  assert.throws(() => loadPaperRules({ ...PAPER_RULES, stopAtr: 1.5 }), /changed after release.*new version/);
  assert.throws(() => loadPaperRules({ ...PAPER_RULES, limits: { ...PAPER_RULES.limits, riskPerTradePct: 1 } }), /changed after release/);
  assert.throws(() => loadPaperRules({ ...PAPER_RULES, version: 2 }), /not released/);
  const store = openStore(':memory:'); await run(store);
  const R = loadPaperRules();
  assert.ok(store.paperSnapshots().every(s => s.rulesVersion === R.series && s.rulesHash === R.hash));
  store.close();
});

test('a new rules version is a new, separate series; the old one is never recomputed', async () => {
  const store = openStore(':memory:'); await run(store);
  const old = JSON.stringify([store.paperSnapshots(), store.paperFills(), store.paperExits()]), oldReport = paperReport(store, 'paper-rules@1');
  // version 2 (a different stop), released for this test only
  const v2 = { ...PAPER_RULES, version: 2, stopAtr: 3 }, frozen = { ...PAPER_FROZEN, 'paper-rules@2': rulesHash(v2) };
  await paperStep({ store, market, now: NOW + 3 * DAY, signals: SIGNALS, rules: { rules: v2, frozen } });
  const reg = store.setting('paper.series');
  assert.deepEqual(reg.map(x => [x.series, !!x.ended]), [['paper-rules@1', true], ['paper-rules@2', false]], 'the old series ends, the new one starts');
  assert.equal(JSON.stringify([store.paperSnapshots('paper-rules@1'), store.paperFills('paper-rules@1'), store.paperExits('paper-rules@1')]), old, 'not one old row changed');
  assert.deepEqual(paperReport(store, 'paper-rules@1').returns, oldReport.returns, 'the old results stand as they were');
  assert.equal(paperReport(store).series, 'paper-rules@2', 'the report shows the series in force');
  assert.equal(store.paperFills('paper-rules@2').length, 0, 'old signals are not re-traded under the new rules');
  assert.ok(store.paperSnapshots('paper-rules@2').every(s => s.rulesHash === rulesHash(v2)));
  store.close();
});

test('a database from before the rules were versioned is migrated with every row kept, as its own series', async () => {
  const { DatabaseSync } = await import('node:sqlite'), { mkdtempSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
  const file = join(mkdtempSync(join(tmpdir(), 'paper-')), 'old.db'), db = new DatabaseSync(file);
  db.exec(`CREATE TABLE paper_cash_flows (id INTEGER PRIMARY KEY AUTOINCREMENT, flow_date TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, amount REAL NOT NULL, currency TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE paper_snapshots (snap_date TEXT PRIMARY KEY, cash REAL NOT NULL, positions TEXT NOT NULL, equity REAL NOT NULL, equity_gross REAL NOT NULL, deposits REAL NOT NULL, flow_today REAL NOT NULL, spy REAL, ta35 REAL, created_at TEXT NOT NULL);
    INSERT INTO paper_cash_flows (flow_date, kind, amount, currency, created_at) VALUES ('2026-12-02', 'initial', 1000, 'USD', 'x');
    INSERT INTO paper_snapshots VALUES ('2026-12-02', 1000, '[]', 1000, 1000, 1000, 1000, 738.86, 4056.13, 'x');`);
  db.close();
  const store = openStore(file);
  assert.deepEqual(store.paperFlows().map(f => [f.series, f.date, f.amount]), [['paper-unversioned', '2026-12-02', 1000]]);
  assert.deepEqual(store.paperSnapshots().map(s => [s.series, s.date, s.equity, s.spy, s.rulesVersion]), [['paper-unversioned', '2026-12-02', 1000, 738.86, 'unversioned']]);
  assert.throws(() => store.tryRaw("DELETE FROM paper_snapshots"), /append-only/, 'the guards are back after the rebuild');
  store.close();
});
