// Stage 1 setups: frozen rules on candles, the regime per market, and "no opportunity" when nothing is allowed. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { features, setupsFor, regimeOf, loadRules, RULES, DEFINITIONS, FROZEN, hashOf, ALLOWED } from '../server/engine/setups.js';
import { scan } from '../server/engine/scanner.js';

const DAY = 864e5, NOW = Date.parse('2026-12-01T22:00:00Z');
// candles from closes: the open is the last close unless given; volume 1m unless given
const bars = (closes, { vol = () => 1e6, open = null } = {}) => closes.map((c, i) => { const o = open?.(i, closes) ?? (i ? closes[i - 1] : c);
  return { t: NOW - (closes.length - 1 - i) * DAY, o, h: Math.max(o, c) * 1.003, l: Math.min(o, c) * 0.997, c, v: vol(i, closes.length) }; });
const walk = (n, step, start = 100, wiggle = 0.004) => Array.from({ length: n }, (_, i) => start * (1 + step) ** i * (1 + wiggle * Math.sin(i * 1.7)));
const lastHeavy = k => (i, n) => (i === n - 1 ? k * 1e6 : 1e6);
const fired = (c, bench, label = 'trend-up') => setupsFor(features(c, bench), { label }).map(s => s.rule.split('@')[0]);

test('rules are frozen: every released version has its hash; a changed rule or an unreleased one refuses to load', () => {
  assert.deepEqual(RULES.map(r => r.key).sort(), Object.keys(FROZEN).sort());
  assert.ok(RULES.every(r => r.hash === FROZEN[r.key] && Object.isFrozen(r)));
  const d = DEFINITIONS[0];
  assert.throws(() => loadRules([{ ...d, params: { ...d.params, minVolRatio: 1.2 } }]), /changed after release.*new version/, 'a tuned parameter is a new version');
  assert.throws(() => loadRules([{ ...d, evaluate: () => ({ why: 'always' }) }]), /changed after release/, 'so is changed code');
  assert.throws(() => loadRules([{ ...d, version: 2 }]), /not released/);
  assert.notEqual(hashOf(d), hashOf({ ...d, version: 2 }));
});

test('short history gives no features and no setups', () => {
  assert.equal(features(bars(walk(40, 0.01))), null);
  assert.deepEqual(setupsFor(null, { label: 'trend-up' }), []);
});

test('each rule fires on the shape it describes, and none on a flat, quiet series', () => {
  const flat = bars(walk(260, 0, 100, 0.003));
  assert.deepEqual(fired(flat, flat), []);
  // a breakout: a steady climb, then a close above the 55-session high on 3x volume
  const up = walk(259, 0.002); up.push(up.at(-1) * 1.04);
  assert.ok(fired(bars(up, { vol: lastHeavy(3) })).includes('trend-breakout'));
  assert.ok(!fired(bars(up)).includes('trend-breakout'), 'not on ordinary volume');
  // a breakdown: a steady fall, then a close under the 55-session low on 3x volume
  const dn = walk(259, -0.002); dn.push(dn.at(-1) * 0.96);
  assert.ok(fired(bars(dn, { vol: lastHeavy(3) })).includes('trend-breakdown'));
  // relative strength: up about 20% over 60 sessions while the benchmark is flat
  const rs = walk(260, 0.0035, 100, 0.002);
  assert.ok(fired(bars(rs), flat).includes('relative-strength'));
  assert.ok(!fired(bars(rs), bars(rs)).includes('relative-strength'), 'not when the benchmark did the same');
  // a gap that holds: opens 4% up, closes above the open, on 3x volume
  const g = walk(260, 0.0005, 100, 0.002); g[259] = g[258] * 1.05;
  assert.ok(fired(bars(g, { vol: lastHeavy(3), open: (i, c) => (i === 259 ? c[258] * 1.04 : null) })).includes('gap-and-hold'));
  // oversold in an uptrend: a year up, then eight sharp down days, still above the 200-day average
  const os = walk(250, 0.003); for (let i = 0; i < 8; i++) os.push(os.at(-1) * 0.975);
  assert.ok(fired(bars(os)).includes('oversold-uptrend'));
  // a pullback to the 50-day average in an uptrend, then an up day
  const pb = walk(240, 0.003, 100, 0.001); const s50 = () => pb.slice(-50).reduce((t, v) => t + v, 0) / 50;
  while (pb.at(-1) > s50() * 1.003) pb.push(pb.at(-1) * 0.996);
  pb.push(pb.at(-1) * 1.006);
  assert.ok(fired(bars(pb)).includes('pullback-uptrend'), JSON.stringify(features(bars(pb))));
});

test('the regime of a market, from its benchmark; the VIX can make it high-vol or risk-off; short history is unknown', () => {
  assert.equal(regimeOf(bars(walk(260, 0.002))).label, 'trend-up');
  assert.equal(regimeOf(bars(walk(260, -0.002))).label, 'risk-off', 'below the 200-day and falling');
  assert.equal(regimeOf(bars(walk(260, 0.002)), { vix: 34 }).label, 'high-vol');
  const calm = walk(230, 0.001, 100, 0.002), wild = calm.concat(Array.from({ length: 30 }, (_, i) => calm.at(-1) * (1 + (i % 2 ? 0.05 : -0.05))));
  assert.equal(regimeOf(bars(wild)).label, 'high-vol');
  assert.equal(regimeOf(bars(wild), { vix: 25 }).label, 'high-vol');
  assert.equal(regimeOf(bars(wild), { vix: 18 }).label, 'choppy', 'a volatility jump with a calm VIX');
  assert.deepEqual(ALLOWED.choppy, ['relative-strength', 'pullback-uptrend']);
  const r = regimeOf(bars(walk(100, 0.002)));
  assert.equal(r.label, 'unknown');
  assert.match(regimeOf(bars(walk(260, 0.002))).eventWeek, /not detected/, 'no calendar: said, not guessed');
});

test('the regime allows or blocks each setup, and a blocked one says why', () => {
  const up = walk(259, 0.002); up.push(up.at(-1) * 1.04);
  const f = features(bars(up, { vol: lastHeavy(3) }));
  const inTrend = setupsFor(f, { label: 'trend-up' }).find(s => s.rule.startsWith('trend-breakout'));
  assert.deepEqual([inTrend.allowed, inTrend.blockedBy, inTrend.edge], [true, null, 'not yet measured']);
  const inHighVol = setupsFor(f, { label: 'high-vol' }).find(s => s.rule.startsWith('trend-breakout'));
  assert.deepEqual([inHighVol.allowed, inHighVol.blockedBy], [false, 'not allowed in a high-vol market']);
  assert.deepEqual(ALLOWED['high-vol'], [], 'in a high-volatility market, no new risk');
  assert.match(inTrend.why, /above the 55-session high/);
  assert.equal(inTrend.hash, FROZEN[inTrend.rule]);
});

test('a scan: the regime per market, setups ranked first, and "No opportunity today" when the regime allows nothing', async () => {
  const up = walk(259, 0.002); up.push(up.at(-1) * 1.04);
  const book = { BRK: bars(up, { vol: lastHeavy(3) }), QUIET: bars(walk(260, 0, 100, 0.003)) };
  const src = bench => ({ prices: async k => { const c = k === 'SPY' ? bench : book[k]; return { kind: 'stock', name: k, price: c.at(-1).c, candles: c, asOf: NOW - 60e3, type: 'EQUITY', currency: 'USD', session: null }; } });
  const good = await scan({ symbols: ['QUIET', 'BRK'], sources: src(bars(walk(260, 0.002))), now: NOW });
  assert.equal(good.regimes.US.label, 'trend-up');
  assert.equal(good.candidates[0].symbol, 'BRK', 'a name with an allowed setup ranks first');
  assert.equal(good.verdict.status, 'setups');
  assert.match(good.verdict.text, /Edge not yet measured/);
  assert.ok(good.rules.length === RULES.length && good.rules.every(r => r.hash));
  const wild = walk(230, 0.001, 100, 0.002).concat(Array.from({ length: 30 }, (_, i) => 100 * (1 + (i % 2 ? 0.05 : -0.05))));
  const bad = await scan({ symbols: ['QUIET', 'BRK'], sources: src(bars(wild)), now: NOW });
  assert.equal(bad.regimes.US.label, 'high-vol');
  assert.equal(bad.verdict.status, 'none');
  assert.match(bad.verdict.text, /^No opportunity today: \d+ setups? on \d+ names?, none allowed in a high-vol US market\.$/);
  assert.equal(bad.candidates.find(k => k.symbol === 'BRK').setups[0].allowed, false, 'the blocked setup is still shown, with its reason');
});
