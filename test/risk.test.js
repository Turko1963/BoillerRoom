// The risk engine: hard limits within bounds, each idea's exact risk in the account's currency, and every rule that blocks.
// Synthetic data (the exchange rate below is SYNTHETIC: 1 USD = 4 ILS); no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountFrom, assessIdeas, ideaPlan, pausedBy, LIMITS, EXITS } from '../server/engine/risk.js';
import { createApp } from '../server/app.js';
import { openStore } from '../server/store/db.js';
import * as demo from '../server/market/demo.js';

const NOW = Date.parse('2026-12-02T22:00:00Z'), DAY = 864e5;
const acct = (o = {}) => accountFrom({ equity: 10000, currency: 'USD', ...o }).account;
// independent daily returns per name (a small linear congruential generator), so only the correlation test correlates
const rets = seed => { let x = Math.floor(seed * 1e4) % 2147483647 || 1; return Array.from({ length: 60 }, () => ((x = (x * 48271) % 2147483647) / 2147483647 - 0.5) / 50); };
const idea = (symbol, o = {}) => ({ symbol, kind: 'stock', price: o.price ?? 100, currency: o.currency || 'USD', sector: o.sector ?? 'Technology', levels: { atr: o.atr ?? 2.5 }, _rets: o.rets || rets([...symbol].reduce((t, ch, i) => t + ch.charCodeAt(0) * (i + 1) * 31, 7) / 7),
  setups: [{ rule: 'trend-breakout@1', side: o.side || 'long', allowed: o.allowed ?? true }], data: { price: { sourceUnit: o.currency || 'USD' }, earnings: o.earnings ? { date: new Date(NOW + o.earnings * DAY).toISOString() } : { date: null } } });

test('the account: a currency is required, limits default with their reasons, out-of-bounds values are refused (never clipped)', () => {
  const a = acct();
  assert.deepEqual([a.equity, a.currency, a.limits.riskPerTradePct, a.limits.maxLeverage], [10000, 'USD', 0.5, 1]);
  assert.ok(Object.values(LIMITS).every(l => l.why && l.min <= l.value && l.value <= l.max));
  assert.match(accountFrom({ equity: 10000 }).errors.join(), /never assumed/);
  assert.match(accountFrom({ equity: 10000, currency: 'USD', riskPerTradePct: 2 }).errors.join(), /riskPerTradePct must be between 0.1 and 1/);
  assert.match(accountFrom({ equity: 10000, currency: 'USD', maxLeverage: 5 }).errors.join(), /maxLeverage/);
  assert.equal(accountFrom({ equity: 10000, currency: 'USD', riskPerTradePct: 1 }).account.limits.riskPerTradePct, 1);
});

test('an idea\'s plan: stop 2 ATR away, target 2R, mirrored for a short; none without an allowed setup', () => {
  assert.deepEqual((({ side, entry, stop, target, R }) => ({ side, entry, stop, target, R }))(ideaPlan(idea('L'))), { side: 'buy', entry: 100, stop: 95, target: 110, R: 5 });
  assert.deepEqual([ideaPlan(idea('S', { side: 'short' })).stop, ideaPlan(idea('S', { side: 'short' })).target], [105, 90]);
  assert.equal(ideaPlan(idea('B', { allowed: false })), null);
  assert.equal(EXITS.version, 'exits@1');
});

test('each idea shows its exact risk in the account\'s currency: 0.5% of 10,000 USD over a 5 USD stop is 10 shares, 50 USD', async () => {
  const r = await assessIdeas([idea('AAA')], { account: acct(), now: NOW });
  const a = r.ideas.AAA;
  assert.equal(a.status, 'pass');
  assert.deepEqual([a.size.units, a.risk.account, a.risk.currency, a.risk.pctOfEquity], [10, 50, 'USD', 0.5]);
  assert.match(a.stopNote, /not a cap/);
  assert.match(r.macroEvents, /not checked/);
});

test('a shekel idea in a dollar account is sized through the dated rate; without a rate it is blocked, not guessed', async () => {
  const fx = async (n, a) => (n === 'ILS' && a === 'USD' ? { rate: 0.25, inverse: 4, asOf: NOW - 36e5, source: 'SYNTHETIC test rate' } : null);
  const ok = await assessIdeas([idea('LUMI.TA', { currency: 'ILS', price: 72.77, atr: 2.03 })], { account: acct(), fxFor: fx, now: NOW });
  // the stop is 4.06 ILS = 1.015 USD a share: 50 USD / 1.015 = 49.26 -> 49 shares, 49.735 USD at risk
  assert.deepEqual([ok.ideas['LUMI.TA'].size.units, ok.ideas['LUMI.TA'].risk.account, ok.ideas['LUMI.TA'].risk.native, ok.ideas['LUMI.TA'].risk.nativeCurrency], [49, 49.735, 198.94, 'ILS']);
  const none = await assessIdeas([idea('LUMI.TA', { currency: 'ILS', price: 72.77, atr: 2.03 })], { account: acct(), now: NOW });
  assert.equal(none.ideas['LUMI.TA'].status, 'blocked');
  assert.match(none.ideas['LUMI.TA'].reasons.join(), /No ILSUSD rate/);
});

test('every hard rule blocks with its limit and value: earnings, open risk, exposure, sector, correlation, a loss stop', async () => {
  const run = async (list, o = {}) => (await assessIdeas(list, { account: acct(o.limits || {}), book: o.book || [], now: NOW })).ideas;
  assert.match((await run([idea('ERN', { earnings: 5 })])).ERN.reasons[0], /No new risk: ERN reports on/);
  const unk = idea('UNK'); unk.data.earnings = { date: null, status: 'unavailable' };
  assert.match((await run([unk])).UNK.reasons[0], /could not be checked/, 'a rule that cannot be checked blocks');
  const six = await run(['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((s, i) => idea(s, { sector: 'S' + i })), { limits: { maxOpenRiskPct: 3, maxSectorPct: 100 } });
  assert.deepEqual(Object.values(six).map(x => x.status), ['pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'blocked'], '6 ideas at 0.5% fill the 3% open risk');
  assert.match(six.G.reasons.join(), /Open risk would be 3.50%/);
  const exp = await run([idea('X1', { atr: 0.5, sector: 'a' }), idea('X2', { atr: 0.5, sector: 'b' })], { limits: { maxSectorPct: 100 } });
  assert.equal(exp.X1.size.units, 50, '50 USD / 1 USD a share');
  const big = await run([idea('Y1', { atr: 0.1, sector: 'a' }), idea('Y2', { atr: 0.1, sector: 'b' })], { limits: { maxSectorPct: 100 } });
  assert.equal(big.Y1.size.basis, 'no leverage', 'the size itself never passes the account');
  assert.match(big.Y2.reasons.join(), /Exposure would be 200%/);
  // ATR 5: a 10 USD stop, 5 shares, 500 USD (5%) each: five fill the sector's 25%, the sixth would make 30%
  const sec = await run(['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map(s => idea(s, { atr: 5 })));
  assert.deepEqual(Object.values(sec).map(x => x.status), ['pass', 'pass', 'pass', 'pass', 'pass', 'blocked']);
  assert.equal(sec.T6.status, 'blocked');
  assert.match(sec.T6.reasons.join(), /The Technology sector would hold 30% of the account, over the 25% limit/);
  const same = rets(0.3), cor = await run([idea('C1', { rets: same, sector: 'a' }), idea('C2', { rets: same.map(v => v * 2), sector: 'b' })]);
  assert.match(cor.C2.reasons.join(), /Moves with C1 \(correlation 1.00/);
  const lost = [{ openedAt: new Date(NOW - 3600e3).toISOString(), closedAt: new Date(NOW - 1800e3).toISOString(), pnl: -250 }];
  assert.match((await run([idea('P')], { book: lost })).P.reasons[0], /Paused: today's paper loss is 2.50%/);
  assert.match(pausedBy([{ closedAt: new Date(NOW - 2 * DAY).toISOString(), pnl: -450 }], acct(), NOW)?.why || '', /this week's paper loss is 4.50%/);
});

test('API: the account is set within bounds and read back; a scan shows each allowed idea\'s risk; no internal series leaks', async () => {
  const cl = Array.from({ length: 261 }, (_, i) => 100 * 1.002 ** i); cl[260] = cl[259] * 1.04;
  const candles = cl.map((v, i) => ({ t: NOW - (260 - i) * DAY, o: i ? cl[i - 1] : v, h: v * 1.003, l: v * 0.997, c: v, v: i === 260 ? 3e6 : 1e6 }));
  const sources = { prices: async k => ({ kind: 'stock', name: k, price: candles.at(-1).c, candles, asOf: Date.now() - 60e3, type: 'EQUITY', currency: 'USD', session: null, source: 'Yahoo Finance' }) };
  const store = openStore(':memory:'), srv = createApp({ store, market: { ...demo, name: 'live', scanSources: sources }, openRoom: true }).listen(0);
  await new Promise(r => srv.once('listening', r));
  const call = (m, p, b) => fetch(`http://127.0.0.1:${srv.address().port}/api` + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    const before = await call('GET', '/scan?symbols=AAA');
    assert.equal(before.body.risk.account, null);
    assert.match(before.body.risk.why, /No paper account/);
    assert.equal((await call('PUT', '/engine/account', { equity: 10000 })).status, 400, 'no currency: refused');
    assert.equal((await call('PUT', '/engine/account', { equity: 10000, currency: 'USD', riskPerTradePct: 3 })).status, 400, 'out of bounds: refused');
    assert.equal((await call('PUT', '/engine/account', { equity: 10000, currency: 'USD' })).status, 200);
    assert.equal((await call('GET', '/engine/account')).body.account.limits.riskPerTradePct, 0.5);
    const s = (await call('GET', '/scan?symbols=BBB')).body;
    assert.deepEqual([s.risk.account.currency, s.risk.exits.version], ['USD', 'exits@1']);
    assert.ok(s.candidates.every(k => !('_rets' in k)), 'the returns used for correlation stay on the server');
    const k = s.candidates.find(x => x.risk);
    assert.ok(!k || (k.risk.risk.currency === 'USD' && k.risk.checks.length >= 5), 'an idea with an allowed setup carries its risk and every check');
  } finally { srv.close(); store.close(); }
});
