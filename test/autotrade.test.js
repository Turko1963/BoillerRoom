// The auto-trader's limits and flow (fake bridge, fake model, fake debate), and the watchdog's verdict. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gate, notionalOf, pickNames, autoRun, autoStatus, trialReport, applyOwnerDecisions, AUTO } from '../server/engine/autotrade.js';
import { assess, prune } from '../server/engine/watchdog.js';

const NOW = Date.parse('2026-12-16T08:30:00Z');
const memStore = (init = {}) => { const S = { ...init }, reviews = [];
  return { S, reviews, setting: k => S[k] ?? null, setSetting: (k, v) => { S[k] = v; }, scanReviewSpendSince: () => reviews.reduce((t, r) => t + r.usd, 0),
    saveScanReview: (r, picks) => { reviews.push({ ...r, picks }); return reviews.length; } }; };
const term = (o = {}) => ({ equity: 1500, currency: 'USD', openOrders: 2, positions: [], seenAt: new Date(NOW).toISOString(), ...o });

test('gate: every limit blocks, and EA 1.04 (no open count) blocks', () => {
  const ok = gate({ auto: { on: true }, live: true, kill: false, terminal: term(), day: { equity: 1500, trades: [] } });
  assert.equal(ok.ok, true);
  assert.match(gate({ auto: { on: false }, live: true, terminal: term(), day: {} }).why.join(), /off/);
  assert.match(gate({ auto: { on: true }, live: true, terminal: term({ openOrders: undefined }), day: {} }).why.join(), /EA 1.05/);
  assert.match(gate({ auto: { on: true }, live: true, terminal: term({ openOrders: 9 }), day: {}, inflight: 1 }).why.join(), /limit is 10/);
  assert.equal(gate({ auto: { on: true }, live: true, terminal: term({ openOrders: 9 }), day: { equity: 1500 } }).ok, true);
  assert.match(gate({ auto: { on: true }, live: true, terminal: term(), day: { trades: [1, 2, 3] } }).why.join(), /limit is 3/);
  assert.match(gate({ auto: { on: true }, live: true, terminal: term({ equity: 1469 }), day: { equity: 1500, trades: [] } }).why.join(), /under today's first reading/);
  assert.match(gate({ auto: { on: true }, live: true, kill: true, terminal: term(), day: {} }).why.join(), /kill/);
  assert.match(gate({ auto: { on: true }, live: false, terminal: term(), day: {} }).why.join(), /Live/);
  // found by the review before the 3-month run: no reading for today, or a terminal that stopped reporting, is no basis for an order
  assert.match(gate({ auto: { on: true }, live: true, terminal: term(), day: { equity: null, trades: [] } }).why.join(), /cannot be measured/);
  assert.match(gate({ auto: { on: true }, live: true, terminal: term(), day: { equity: 1500, trades: [] }, now: NOW + 20 * 60e3 }).why.join(), /last reported 20 min ago/);
});

test('notional: risk over the stop distance; names need the AI review\'s "debate"', () => {
  assert.equal(notionalOf({ planLevels: { entry: 100, stop: 96 }, risk: { atStop: 7.5 } }), 187.5);
  assert.equal(notionalOf({ planLevels: { entry: 100, stop: 100 }, risk: { atStop: 1 } }), null);
  const alerts = [{ symbol: 'A' }, { symbol: 'B' }, { symbol: 'C' }];
  assert.deepEqual(pickNames(alerts, { picks: [{ symbol: 'B', verdict: 'debate' }, { symbol: 'A', verdict: 'skip' }] }).map(a => a.symbol), ['B']);
});

// a bridge that previews at the given risk and records approvals
const fakeBridge = (store, { term: t = term(), stopPct = 4, block = null, noMargin = false, margin = 20 } = {}) => { const approved = [];
  return { approved, settings: () => ({ live: true, kill: false }), terminal: () => t,
    preview: (round, { riskPct }) => block ? { ok: false, blocked: [block] } : { ok: true, id: 'p' + round.id, hash: 'h', account: { equity: t.equity, currency: 'USD' }, planLevels: { entry: 100, stop: 100 - stopPct }, risk: { atStop: +(t.equity * riskPct / 100).toFixed(2), currency: 'USD' }, riskPct, ...(noMargin ? {} : { margin }) },
    approve: (round, o) => { approved.push({ round: round.id, ...o }); return { ticketId: 't' + round.id, order: { side: 'BUY', lots: '2', symbol: round.tk + '#', sl: '96', tp: '108' } }; } }; };
const out = { candidates: [{ symbol: 'AAA.TA', price: 100, market: 'TASE' }, { symbol: 'BBB.TA', price: 50, market: 'TASE' }], universe: { id: 'colmex' } };
const alerts = [{ symbol: 'AAA.TA', colmex: 'AAA#', side: 'long' }, { symbol: 'BBB.TA', colmex: 'BBB#', side: 'long' }];
const ask = async () => ({ data: { summary: 's', picks: [{ symbol: 'AAA.TA', verdict: 'debate', why: 'w', trap: '' }, { symbol: 'BBB.TA', verdict: 'skip', why: 'w', trap: '' }] }, model: 'claude-sonnet-5-5', usage: { input: 3000, output: 800 } });
const runRound = async brief => { const tk = brief.split(' ')[1]; return { id: 'r' + tk, tk, tradePlan: { side: 'buy' } }; };

test('autoRun: off does nothing; on sends only the AI-picked name, at 0.5% risk, approved by auto', async () => {
  const off = memStore(), b0 = fakeBridge(off);
  await autoRun({ market: 'TASE', out, alerts }, { store: off, mt4: b0, ask, runRound, now: NOW, log: () => {} });
  assert.equal(b0.approved.length, 0);
  const st = memStore({ auto: { on: true } }), b = fakeBridge(st);
  const done = await autoRun({ market: 'TASE', out, alerts }, { store: st, mt4: b, ask, runRound, now: NOW, log: () => {} });
  assert.equal(b.approved.length, 1); assert.equal(b.approved[0].round, 'rAAA.TA'); assert.equal(b.approved[0].riskPct, AUTO.riskPct.value); assert.match(b.approved[0].who, /^auto/);
  assert.equal(st.S['auto.day'].trades.length, 1); assert.equal(st.reviews.length, 1); assert.equal(st.reviews[0].who, 'auto');
  assert.ok(done.some(e => /sent: BUY/.test(e.what)));
  // the same name again the same day: skipped
  const again = fakeBridge(st);
  await autoRun({ market: 'TASE', out, alerts }, { store: st, mt4: again, ask, runRound, now: NOW + 60e3, log: () => {} });
  assert.equal(again.approved.length, 0);
});

test('found before the 3-month run: no order into an earnings report, on Wall Street without a margin figure, or under the brake', async () => {
  const earn = async brief => { const tk = brief.split(' ')[1]; return { id: 'r' + tk, tk, tradePlan: { side: 'buy', warnings: [{ id: 'earnings', days: 1, text: 'x' }] } }; };
  const s1 = memStore({ auto: { on: true } }), b1 = fakeBridge(s1);
  const d1 = await autoRun({ market: 'TASE', out, alerts }, { store: s1, mt4: b1, ask, runRound: earn, now: NOW, log: () => {} });
  assert.equal(b1.approved.length, 0); assert.ok(d1.some(e => /earnings report in 1 day/.test(e.what)));
  // Wall Street: the fake bridge reports no margin at all
  const s2 = memStore({ auto: { on: true } }), b2 = fakeBridge(s2, { noMargin: true });
  const d2 = await autoRun({ market: 'US', out, alerts }, { store: s2, mt4: b2, ask, runRound, now: NOW, log: () => {} });
  assert.equal(b2.approved.length, 0); assert.ok(d2.some(e => /no margin/.test(e.what)));
  // the brake: equity 25% under its peak -> nothing, before any paid review
  const s3 = memStore({ auto: { on: true } }); s3.mt4EquitySince = () => [{ date: '2026-12-01', equity: 2000 }, { date: '2026-12-16', equity: 1500 }]; s3.mt4ClosedSince = () => [];
  const b3 = fakeBridge(s3), d3 = await autoRun({ market: 'TASE', out, alerts }, { store: s3, mt4: b3, ask, runRound, now: NOW, log: () => {} });
  assert.equal(b3.approved.length, 0); assert.equal(s3.reviews.length, 0); assert.ok(d3.some(e => /paused/.test(e.what)));
  // 12% under: half risk
  const s4 = memStore({ auto: { on: true } }); s4.mt4EquitySince = () => [{ date: '2026-12-01', equity: 1705 }, { date: '2026-12-16', equity: 1500 }]; s4.mt4ClosedSince = () => [];
  const b4 = fakeBridge(s4); await autoRun({ market: 'TASE', out, alerts }, { store: s4, mt4: b4, ask, runRound, now: NOW, log: () => {} });
  assert.equal(b4.approved[0].riskPct, AUTO.riskPct.value / 2);
});

test('autoRun: no order over the AI budget, without Claude, on a debate that disagrees, or on a big order', async () => {
  const rich = memStore({ auto: { on: true } }); rich.reviews.push({ usd: 0.999 });
  const b1 = fakeBridge(rich); await autoRun({ market: 'TASE', out, alerts }, { store: rich, mt4: b1, ask, runRound, now: NOW, log: () => {} });
  assert.equal(b1.approved.length, 0); assert.match(rich.S['auto.log'].at(-1).what, /AI review would cost/);
  const s2 = memStore({ auto: { on: true } }), b2 = fakeBridge(s2); await autoRun({ market: 'TASE', out, alerts }, { store: s2, mt4: b2, ask: null, runRound, now: NOW, log: () => {} });
  assert.equal(b2.approved.length, 0);
  const s3 = memStore({ auto: { on: true } }), b3 = fakeBridge(s3);
  await autoRun({ market: 'TASE', out, alerts }, { store: s3, mt4: b3, ask, runRound: async () => ({ id: 'x', tradePlan: { side: 'sell' }, direction: 'Short' }), now: NOW, log: () => {} });
  assert.equal(b3.approved.length, 0);
  // Tel Aviv is traded on margin like Wall Street: an order whose margin is over 10% of equity is skipped
  const s4 = memStore({ auto: { on: true } }), b4 = fakeBridge(s4, { margin: 200 });
  await autoRun({ market: 'TASE', out, alerts }, { store: s4, mt4: b4, ask, runRound, now: NOW, log: () => {} });
  assert.equal(b4.approved.length, 0); assert.match(s4.S['auto.log'].at(-1).what, /margin 200 is over 10% of equity/);
  // 10 open already: stops before the AI call
  const s5 = memStore({ auto: { on: true } }), b5 = fakeBridge(s5, { term: term({ openOrders: 10 }) });
  await autoRun({ market: 'TASE', out, alerts }, { store: s5, mt4: b5, ask, runRound, now: NOW, log: () => {} });
  assert.equal(b5.approved.length, 0); assert.equal(s5.reviews.length, 0);
  const st = autoStatus(s5, b5, NOW); assert.equal(st.on, true); assert.equal(st.limits.maxOpen, 10); assert.equal(st.gate.ok, false);
});

test('watchdog: restarts what is down (never a running tunnel), flags a silent EA, prunes backups', () => {
  const base = { now: NOW, pm2: [{ name: 'boiler-room', status: 'online' }, { name: 'tunnel', status: 'online' }], app: { status: 401 }, tunnel: { url: 'https://x.trycloudflare.com', status: 401 },
    terminal: { seenAt: new Date(NOW - 10e3).toISOString(), connected: true, terminalTradeAllowed: true, eaVersion: '1.05', openOrders: 1 }, mt4: { live: true }, auto: { on: true }, diskMb: 5000, backup: { file: 'f', mb: 1 } };
  const good = assess(base); assert.equal(good.ok, true); assert.deepEqual(good.actions, []);
  const bad = assess({ ...base, app: null, tunnel: { url: base.tunnel.url, status: null }, terminal: { ...base.terminal, seenAt: new Date(NOW - 900e3).toISOString() } });
  assert.equal(bad.ok, false); assert.deepEqual(bad.actions, [{ restart: 'boiler-room' }]); assert.ok(bad.problems.some(p => /EA reporting/.test(p)));
  assert.deepEqual(assess({ ...base, pm2: [{ name: 'boiler-room', status: 'online' }, { name: 'tunnel', status: 'stopped' }] }).actions, [{ restart: 'tunnel' }]);
  const names = Array.from({ length: 30 * 24 }, (_, i) => { const d = new Date(NOW - i * 3600e3); return `boilerroom-${d.toISOString().slice(0, 10)}-${String(d.getUTCHours()).padStart(2, '0')}.db`; });
  const gone = new Set(prune(names, NOW)), kept = names.filter(n => !gone.has(n));
  assert.ok(kept.length >= 24 && kept.length <= 24 + 15); assert.ok(kept.includes(names[0]));
});

test('trial: equity once a day, closed trades once each, only ours counted, a verdict only after 20', async () => {
  const { openStore } = await import('../server/store/db.js');
  const store = openStore(':memory:');
  try {
    assert.equal(trialReport(store, null).started, false);
    store.setSetting('auto.trial', { start: new Date(NOW).toISOString(), equity: 1500 });
    assert.equal(store.mt4Equity({ date: '2026-12-16', at: 'x', equity: 1500, balance: 1500 }), true);
    assert.equal(store.mt4Equity({ date: '2026-12-16', at: 'y', equity: 1490, balance: 1500 }), false, 'the day\'s first reading only');
    const t = Math.floor(NOW / 1000) + 3600, mk = (ticket, profit, magic = 20261212) => ({ ticket, seenAt: 'x', symbol: 'LEUMI#', type: 'BUY', lots: 10, magic, closeTime: t, profit, swap: 0, commission: -1 });
    store.mt4Closed(mk(1, 10)); store.mt4Closed(mk(1, 99)); store.mt4Closed(mk(2, -5)); store.mt4Closed(mk(3, 50, 7));
    const mt4 = { magic: 20261212, terminal: () => ({ equity: 1505, currency: 'USD', positions: [{ symbol: 'A#', magic: 20261212 }, { symbol: 'B#', magic: 1 }] }) };
    const r = trialReport(store, mt4, NOW + 2 * 864e5);
    assert.equal(r.day, 3); assert.equal(r.closed.n, 2); assert.equal(r.closed.wins, 1); assert.equal(r.closed.net, 3); assert.equal(r.open, 1);
    assert.equal(r.equity.changePct, 0.33); assert.match(r.verdict, /Too early/);
  } finally { store.close(); }
});

test('owner decision from the repository: applied once, so a later off sticks', async () => {
  const { openStore } = await import('../server/store/db.js');
  const store = openStore(':memory:');
  try {
    const D = [{ id: 'x1', on: true, by: 'Claude session', decision: 'run it' }];
    assert.deepEqual(applyOwnerDecisions(store, D, { equity: 1497 }), ['x1']);
    assert.equal(store.setting('auto').on, true); assert.equal(store.setting('auto.trial').equity, 1497);
    store.setSetting('auto', { on: false, by: 'room' });
    assert.deepEqual(applyOwnerDecisions(store, D), []); assert.equal(store.setting('auto').on, false);
  } finally { store.close(); }
});

test('the daily limit counts each market apart', () => {
  const base = { auto: { on: true }, live: true, kill: false, terminal: { openOrders: 0, equity: 1000 } };
  const day = { date: 'd', equity: 1000, trades: [1, 2, 3].map(i => ({ market: 'TASE', symbol: 'X' + i })) };
  assert.equal(gate({ ...base, day, market: 'TASE' }).ok, false);
  assert.equal(gate({ ...base, day, market: 'US' }).ok, true);
  assert.equal(gate({ ...base, day: { ...day, trades: [{ symbol: 'old' }, ...day.trades.slice(1)] }, market: 'US' }).ok, true);
});

test('the scan checks the fit at the auto-trader\'s risk when it is on', async () => {
  const { accountArgs, AUTO_RISK_PCT } = await import('../server/engine/scanplus.js');
  assert.equal(AUTO_RISK_PCT, AUTO.riskPct.value);
  const S = { 'mt4.riskPct': 1 }, store = { setting: k => S[k] };
  assert.equal(accountArgs(store).riskPct, 1);
  S.auto = { on: true }; assert.equal(accountArgs(store).riskPct, 0.5);
});

test('Wall Street: the scan fits 10 shares at 2% to a 1 ATR stop when auto is on', async () => {
  const { accountArgs, AUTO_US, fitOf } = await import('../server/engine/scanplus.js');
  assert.deepEqual(AUTO_US, { riskPct: AUTO.us.value.riskPct, stopAtr: AUTO.us.value.stopAtr });
  const S = { 'mt4.riskPct': 1, auto: { on: true } }; assert.deepEqual(accountArgs({ setting: k => S[k] }).us, AUTO_US);
  const k = { price: 76.4, currency: 'USD', levels: { atr: 1.74 } }, spec = { minLot: 10, contractSize: 1, lotStep: 10 };
  assert.equal(fitOf(k, { spec, budget: 7.49, riskPct: 0.5 }).status, 'too wide');
  assert.equal(fitOf(k, { spec, budget: 1497.72 * 0.02, riskPct: 2, stopAtr: 1 }).status, 'fits');
});
