// The auto-trader's funnel: every name with an allowed setup, at each stage, passed or dropped, graded 10 sessions later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store/db.js';
import { logFunnel, gradeFunnel, funnelStats, FUNNEL } from '../server/engine/funnel.js';

const DAY = 864e5, NOW = Date.parse('2026-12-18T15:00:00Z');
const series = (from, step) => Array.from({ length: 16 }, (_, i) => ({ t: NOW + i * DAY, o: from, h: from, l: from, c: +(from * (1 + step * i)).toFixed(4) }));

test('logged once a stage a day, never changed; graded in the setup\'s direction against the benchmark', async () => {
  const store = openStore(':memory:');
  try {
    assert.equal(logFunnel(store, { market: 'US', symbol: 'UPS', side: 'long', stage: 'setup', passed: true, reason: 'flagged', price: 100, now: NOW }), true);
    assert.equal(logFunnel(store, { market: 'US', symbol: 'UPS', side: 'long', stage: 'setup', passed: false, price: 100, now: NOW }), false, 'once a day');
    logFunnel(store, { market: 'US', symbol: 'MO', side: 'long', stage: 'setup', passed: false, reason: 'fit: too wide', price: 100, now: NOW });
    const hist = { UPS: series(100, 0.01), MO: series(100, -0.01), SPY: series(500, 0) };
    const market = { history: async k => hist[k] };
    assert.equal((await gradeFunnel({ store, market, now: NOW + 5 * DAY })).graded, 0, 'not before 10 sessions');
    assert.equal((await gradeFunnel({ store, market, now: NOW + 20 * DAY })).graded, 2);
    const s = funnelStats(store.funnelRows()).find(x => x.market === 'US' && x.stage === 'setup');
    assert.equal(s.passed.graded, 1); assert.ok(s.passed.avgExcess > 0); assert.ok(s.dropped.avgExcess < 0);
    assert.match(s.verdict, new RegExp(`${FUNNEL.minSample} each`));
  } finally { store.close(); }
});
