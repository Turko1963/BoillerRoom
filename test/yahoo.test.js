// The Yahoo session: one start at a time, a pause after a refusal, and daily prices that need no session at all.
// A fake fetch: no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const chartJson = sym => ({ chart: { result: [{ meta: { symbol: sym, currency: 'USD', regularMarketPrice: 10, regularMarketTime: 1764600000, instrumentType: 'EQUITY' },
  timestamp: [1764500000, 1764586400], indicators: { quote: [{ open: [9, 10], high: [10, 11], low: [8, 9], close: [9.5, 10], volume: [1e6, 1e6] }] } }] } });

test('a refused session (429) does not stop daily prices, and is asked for once, not once per call', async () => {
  const real = globalThis.fetch, calls = { crumb: 0, chart: 0 };
  globalThis.fetch = async url => {
    url = String(url);
    if (url.includes('fc.yahoo.com')) return new Response('', { status: 404 });
    if (url.includes('getcrumb')) { calls.crumb++; return new Response('Too Many Requests', { status: 429 }); }
    if (url.includes('/v8/finance/chart/')) { calls.chart++; return new Response(JSON.stringify(chartJson(decodeURIComponent(url.split('/chart/')[1].split('?')[0]))), { status: 200, headers: { 'content-type': 'application/json' } }); }
    return new Response('{}', { status: 404 });
  };
  try {
    const y = await import('../server/data/yahoo.js?session-test');
    const out = await Promise.all(['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF'].map(s => y.chart(s, '1y')));
    assert.deepEqual(out.map(c => c.price), [10, 10, 10, 10, 10, 10], 'prices arrive without a session');
    assert.ok(calls.crumb <= 2, `one session request for six parallel calls (and at most one retry), not ${calls.crumb}`);
    await assert.rejects(y.summary('AAA'), /could not start a session \(HTTP 429\)/, 'company figures need the session: they fail, and say why');
    assert.ok(calls.crumb <= 2, 'within a minute of a refusal, no new session request');
  } finally { globalThis.fetch = real; }
});

test('Tel Aviv while its close is missing: the session\'s own open (never the last close), or "open unknown"', async () => {
  const real = globalThis.fetch, day = Date.parse('2026-12-02T07:50:00Z') / 1000, prev = day - 86400;
  const body = open => ({ chart: { result: [{ meta: { symbol: 'LUMI.TA', currency: 'ILA', regularMarketPrice: 7210, regularMarketTime: day + 27558, regularMarketDayHigh: 7440, regularMarketDayLow: 7190, instrumentType: 'EQUITY' },
    timestamp: [prev - 86400, prev, day], indicators: { quote: [{ open: [7400, 7420, open], high: [7450, 7460, 7440], low: [7380, 7400, 7190], close: [7420, 7436, null], volume: [1e6, 1e6, null] }] } }] } });
  let open = 7325;
  globalThis.fetch = async url => (String(url).includes('/v8/finance/chart/') ? new Response(JSON.stringify(body(open)), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('x', { status: 429 }));
  try {
    const y = await import('../server/data/yahoo.js?partial-candle');
    const k = (await y.chart('LUMI.TA', '1y')).candles.at(-1);
    assert.deepEqual([k.live, k.openKnown, k.o, +k.c.toFixed(2), new Date(k.openTime).toISOString()], [true, true, 73.25, 72.1, '2026-12-02T07:50:00.000Z'], 'the open 73.25 in shekels, not the last close 74.36');
    open = null;
    const y2 = await import('../server/data/yahoo.js?partial-candle-no-open');
    const k2 = (await y2.chart('POLI.TA', '1y')).candles.at(-1); // another symbol: the 60 s response cache is shared
    assert.equal(k2.openKnown, false, 'no open from the source: said so');
  } finally { globalThis.fetch = real; }
});
