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
