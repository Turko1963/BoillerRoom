import test from 'node:test';
import assert from 'node:assert/strict';
import { throttle } from '../server/engine/throttle.js';

const rows = [{ date: '2026-12-01', equity: 1500 }, { date: '2026-12-10', equity: 1600 }];
const trades = (n, w, l) => Array.from({ length: n }, (_, i) => ({ profit: i % 2 ? w : -l, swap: 0, commission: -1 }));

test('the brake: half risk 10% under the peak, paused 15% under, and the peak can be counted from a reset date', () => {
  assert.equal(throttle({ equity: 1590, rows }).mult, 1);
  const h = throttle({ equity: 1430, rows }); assert.equal(h.mult, 0.5); assert.equal(h.riskPct, 0.25); assert.equal(h.pause, false);
  const p = throttle({ equity: 1350, rows }); assert.equal(p.pause, true); assert.equal(p.riskPct, 0); assert.match(p.why, /paused/);
  assert.equal(throttle({ equity: 1350, rows, since: '2026-12-20' }).pause, false, 'the owner reset the peak');
  assert.equal(throttle({ equity: null, rows }).mult, 1, 'no reading: the base, never more');
});

test('the ladder: off unless the owner decided; steps only on enough profitable trades; never above the owner\'s setting; gone under the brake', () => {
  const good = trades(60, 30, 10);
  assert.equal(throttle({ equity: 1600, rows, closed: good }).riskPct, 0.5, 'off by default');
  assert.equal(throttle({ equity: 1600, rows, closed: trades(30, 30, 10), ladderOn: true }).riskPct, 0.75);
  assert.equal(throttle({ equity: 1600, rows, closed: good, ladderOn: true }).riskPct, 1);
  assert.equal(throttle({ equity: 1600, rows, closed: good, ladderOn: true, ownerCap: 0.8 }).riskPct, 0.8);
  assert.equal(throttle({ equity: 1600, rows, closed: trades(60, 10, 10), ladderOn: true }).riskPct, 0.5, 'losing after costs: no step');
  assert.equal(throttle({ equity: 1600, rows, closed: trades(20, 30, 10), ladderOn: true }).riskPct, 0.5, 'too few');
  assert.equal(throttle({ equity: 1430, rows, closed: good, ladderOn: true }).riskPct, 0.25, 'the brake wins');
});
