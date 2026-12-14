// Scan universes and the time and source of every data point (step 1 of the opportunity engine). Fake sources, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { universeFor, listUniverses, check, DEFAULT_UNIVERSE } from '../server/universes/index.js';
import { scan, sessionState, UNIVERSE } from '../server/engine/scanner.js';
import { createApp } from '../server/app.js';
import { openStore } from '../server/store/db.js';
import * as demo from '../server/market/demo.js';

const NOW = Date.parse('2026-12-01T10:00:00Z'), DAY = 864e5, H = 36e5;
// a Tel Aviv session 07:00-14:25 UTC today (as the exchange would report it), and a US one 14:30-21:00 UTC
const TASE_OPEN = { start: Date.parse('2026-12-01T07:00:00Z'), end: Date.parse('2026-12-01T14:25:00Z'), tz: 'Asia/Jerusalem' };
const US_LATER = { start: Date.parse('2026-12-01T14:30:00Z'), end: Date.parse('2026-12-01T21:00:00Z'), tz: 'America/New_York' };
const candles = (n = 120, ageMs = 0) => Array.from({ length: n }, (_, i) => { const x = 50 * (1 + 0.01 * Math.sin(i)); return { t: NOW - ageMs - (n - 1 - i) * DAY, o: x, h: x * 1.01, l: x * 0.99, c: x, v: 2e6 }; });
const sources = (over = {}) => ({
  prices: async k => { const o = over[k] || {}, c = candles(120, o.ageMs || 0), ta = /\.TA$/.test(k);
    return { kind: o.kind || 'stock', name: k + ' Ltd', price: c.at(-1).c, candles: c, asOf: o.asOf ?? NOW - (o.priceAge ?? 5 * 60e3), type: 'EQUITY', exchange: ta ? 'Tel Aviv' : 'NasdaqGS',
      currency: ta ? 'ILS' : 'USD', sourceUnit: ta ? 'ILA' : 'USD', session: 'session' in o ? o.session : ta ? TASE_OPEN : US_LATER, source: 'Yahoo Finance' }; },
  summary: async () => ({ earningsDate: NOW + 5 * DAY }),
  news: async () => []
});

test('universe files: each says what it holds, where it came from and whether it is verified', () => {
  const ids = listUniverses().map(u => u.id).sort();
  assert.deepEqual(ids, ['colmex', 'core', 'ta-large', 'ta35', 'us-large']);
  // the Colmex list: exactly the shares mapped to Colmex symbols, so every idea from it can become an MT4 order
  const cx = universeFor('colmex'), cm = JSON.parse(readFileSync(new URL('../server/broker/colmex-symbols.json', import.meta.url), 'utf8'));
  assert.deepEqual([...cx.symbols].sort(), [...Object.keys(cm.us), ...Object.keys(cm.tase)].sort());
  assert.equal(cx.market, 'MIXED');
  assert.ok(listUniverses().every(u => u.source && u.status && u.n > 0 && !('symbols' in u)), 'the picker gets no symbol lists');
  const ta = universeFor('ta35');
  // verified against TASE's TA-35 composition of 2026-12-01 (supplied by the owner): 35 names, each with its security number
  assert.deepEqual([ta.status, ta.market, ta.currency, ta.benchmark, ta.asOf, ta.symbols.length], ['verified', 'TASE', 'ILS', 'TA35.TA', '2026-12-01', 35]);
  assert.ok(ta.symbols.every(s => s.endsWith('.TA') && /^\d+$/.test(ta.securityNumbers[s])));
  assert.match(ta.source, /TASE official site/);
  assert.equal(universeFor('ta-large').status, 'unverified', 'the wider list stays labelled unverified');
  const us = universeFor('us-large');
  assert.deepEqual([us.status, us.market, us.currency], ['unverified', 'US', 'USD']);
  assert.match(us.asOf, /^\d{4}-\d{2}-\d{2}$/, 'a static list carries its date');
  assert.deepEqual(universeFor(DEFAULT_UNIVERSE).symbols, UNIVERSE.list, 'the default list is the scanner\'s original one, unchanged');
  assert.throws(() => check({ id: 'x', name: 'X', market: 'TASE', status: 'verified', source: 's', symbols: ['AAPL'] }), /\.TA symbols only/);
  assert.throws(() => check({ id: 'x', name: 'X', market: 'US', status: 'official', source: 's', symbols: ['AAPL'] }), /status/);
  assert.throws(() => check({ id: 'x', name: 'X', market: 'US', status: 'verified', symbols: ['AAPL'] }), /source/);
  assert.throws(() => check({ id: 'x', name: 'X', market: 'US', status: 'verified', source: 's', symbols: ['AAPL', 'AAPL'] }), /symbols/);
});

test('the market state comes from the session the exchange reports: open, not yet open, over, unknown; coins always open', () => {
  assert.equal(sessionState(TASE_OPEN, false, NOW).state, 'open');
  assert.equal(sessionState(US_LATER, false, NOW).state, 'closed (not yet open)');
  assert.equal(sessionState(TASE_OPEN, false, NOW + 6 * H).state, 'closed (session over)');
  assert.equal(sessionState(null, false, NOW).state, 'unknown');
  assert.equal(sessionState(null, true, NOW).state, 'always open');
  assert.match(sessionState(TASE_OPEN, false, NOW).source, /as Yahoo Finance reports it/);
});

test('a Tel Aviv scan: every data point with its time and source, shekels from agorot, Hebrew names, market state, flags', async () => {
  const u = universeFor('ta35'), syms = u.symbols.slice(0, 3);
  const out = await scan({ symbols: syms, sources: sources({ [syms[1]]: { priceAge: 45 * 60e3 }, [syms[2]]: { session: null } }), universe: u, now: NOW });
  assert.deepEqual([out.universe.id, out.universe.status, out.universe.currency, out.universe.benchmark], ['ta35', 'verified', 'ILS', 'TA35.TA']);
  assert.equal(out.markets.TASE.state, 'open');
  const [a, b, c] = syms.map(s => out.candidates.find(k => k.symbol === s));
  assert.equal(a.nameHe, 'אלביט', 'the Hebrew name from the Tel Aviv table');
  assert.deepEqual([a.data.price.source, a.data.price.unit, a.data.price.sourceUnit, a.data.price.ageMinutes], ['Yahoo Finance', 'ILS', 'ILA', 5]);
  assert.equal(a.data.price.asOf, new Date(NOW - 5 * 60e3).toISOString());
  assert.ok(a.data.candles.last && a.data.candles.source && a.data.candles.n === 120);
  assert.deepEqual([a.data.earnings.source, a.data.news.source], ['Yahoo Finance calendar', 'Yahoo Finance news']);
  assert.deepEqual(a.data.flags, []);
  assert.ok(b.data.flags.includes('price 45 min old while the market is open'), 'delayed beyond the usual');
  assert.ok(c.data.flags.includes('session hours unknown'));
});

test('stale prices are left out with the reason; a closed market is flagged, not hidden', async () => {
  const out = await scan({ symbols: ['AAA', 'OLD'], sources: sources({ OLD: { ageMs: 30 * DAY, asOf: NOW - 30 * DAY } }), universe: universeFor('us-large'), now: NOW });
  assert.match(out.excluded.find(e => e.symbol === 'OLD').why, /stale/);
  const a = out.candidates.find(k => k.symbol === 'AAA');
  assert.equal(a.data.session.state, 'closed (not yet open)');
  assert.ok(a.data.flags.includes('market closed: the price is the last close'));
  assert.equal(out.markets.US.state, 'closed (not yet open)');
});

test('API: the scan takes a universe; an unknown one is refused; the picker lists them', async () => {
  const store = openStore(':memory:'), market = { ...demo, name: 'live', scanSources: sources() }, srv = createApp({ store, market, openRoom: true }).listen(0);
  await new Promise(r => srv.once('listening', r));
  const get = p => fetch(`http://127.0.0.1:${srv.address().port}/api` + p).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    const ta = await get('/scan?universe=ta35');
    assert.equal(ta.status, 200);
    assert.deepEqual([ta.body.universe.id, ta.body.universe.status], ['ta35', 'verified']);
    assert.ok(ta.body.candidates.every(k => k.symbol.endsWith('.TA') && k.data.price.source));
    assert.equal((await get('/scan')).body.universe.id, 'core', 'the default is the original list');
    assert.equal((await get('/scan?universe=sp9000')).status, 400);
    assert.equal((await get('/scan?symbols=AAA,BBB')).body.universe.id, 'custom', 'a typed list is labelled as such');
    const l = await get('/scan/universes');
    assert.deepEqual([l.body.default, l.body.universes.length], ['core', 5]);
  } finally { srv.close(); store.close(); }
});

test('the verified TA-35 list matches the TASE extract kept next to it, row for row', async () => {
  const { readFileSync } = await import('node:fs'), u = universeFor('ta35');
  const src = readFileSync(new URL('../server/universes/' + u.sourceFile, import.meta.url), 'utf8'), rows = [...src.matchAll(/ticker: (\S+) \| security no: (\d+)/g)];
  assert.match(src, /TA-35 Index constituents \(35 companies\)/);
  assert.match(src, /data as of 01\/12\/2026/);
  assert.deepEqual(rows.map(r => r[1] + '.TA'), u.symbols);
  assert.ok(rows.every(r => u.securityNumbers[r[1] + '.TA'] === r[2]));
});
