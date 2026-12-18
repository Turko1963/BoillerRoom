// The scanner's account layer (Colmex fit, costs, the open check, alerts, the after-open scan) and the AI review, with
// fake sources, a fake terminal and a fake model: no network, no terminal, no paid call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitOf, costsOf, openCheckOf, enrich, alertsFrom, openScan, sideOf } from '../server/engine/scanplus.js';
import { reviewPrompt, estimate, reviewScan, logReview, gradeReviews, reviewStats, REVIEW_SCHEMA } from '../server/engine/scanreview.js';
import { createApp } from '../server/app.js';
import { openStore } from '../server/store/db.js';
import * as demo from '../server/market/demo.js';

const NOW = Date.parse('2026-12-15T15:00:00Z'), DAY = 864e5;
const open = (mins = 30) => ({ state: 'open', start: new Date(NOW - mins * 60e3).toISOString(), end: new Date(NOW + 5 * 3600e3).toISOString() });
const cand = (o = {}) => ({ symbol: 'PFE', name: 'Pfizer', market: 'US', kind: 'stock', currency: 'USD', price: 28, rank: 1, asOf: new Date(NOW).toISOString(),
  levels: { atr: 0.5, atrPct: 1.8 }, measured: { dayPct: 0, moveVsUsual: 0 }, setups: [{ rule: 'pullback-uptrend@1', side: 'long', allowed: true, why: 'test' }],
  data: { session: open() }, catalysts: [], ...o });
const SPEC = { minLot: 10, lotStep: 1, contractSize: 1, bid: 27.95, ask: 28.05, quoteTime: NOW - 60e3 };

test('fit: the smallest Colmex order against the risk budget, with a 2 ATR stop', () => {
  const ok = fitOf(cand(), { spec: SPEC, budget: 15, riskPct: 1 });
  assert.equal(ok.status, 'fits');                 // 10 shares x $1.00 = $10 <= $15
  assert.equal(ok.minRiskUsd, 10);
  assert.equal(ok.units, 15);                      // $15 / $1.00 a share
  const wide = fitOf(cand({ levels: { atr: 2 } }), { spec: SPEC, budget: 15, riskPct: 1 });
  assert.equal(wide.status, 'too wide');           // 10 x $4 = $40 > $15
  assert.match(wide.why, /over the \$15 budget/);
  assert.equal(fitOf(cand(), { spec: null, budget: 15 }).status, 'unknown');
  assert.equal(fitOf(cand(), { spec: SPEC, budget: null }).status, 'unknown');
  // a Tel Aviv share: the stop in shekels, at the live rate; no rate = unknown, never a guess
  const ta = cand({ symbol: 'LUMI.TA', currency: 'ILS', price: 74, levels: { atr: 1 } });
  assert.equal(fitOf(ta, { spec: { minLot: 1, lotStep: 1, contractSize: 1 }, budget: 15, riskPct: 1 }).status, 'unknown');
  const f = fitOf(ta, { spec: { minLot: 1, lotStep: 1, contractSize: 1 }, budget: 15, riskPct: 1, ilsUsd: 0.27 });
  assert.equal(f.perUnitUsd, 0.54);
  assert.equal(f.units, 27);
});

test('costs: the spread Colmex quotes now, plus the commission only when the owner set one', () => {
  const a = costsOf({ spec: SPEC, commission: null, now: NOW });
  assert.equal(a.status, 'spread only');
  assert.equal(a.spreadPct, 0.36);
  assert.match(a.text, /Commission not set/);
  const b = costsOf({ spec: SPEC, commission: { pctPerSide: 0.1, source: 'test terms' }, now: NOW });
  assert.equal(b.roundTripPct, 0.56);
  assert.equal(costsOf({ spec: null, now: NOW }).status, 'unknown');
});

test('open check: valid near the last close, late after a run, invalidated through the stop, missed past the target', () => {
  const at = (dayPct, o = {}) => openCheckOf(cand({ price: 28 * (1 + dayPct / 100), measured: { dayPct }, ...o }), NOW).state;
  assert.equal(at(0), 'valid');
  assert.equal(at(2.5), 'late');                   // 0.7 / 0.5 = 1.4 ATR up
  assert.equal(at(-4), 'invalidated');             // 2.24 ATR down
  assert.equal(at(9), 'missed');                   // 5 ATR up, past 4.4
  assert.equal(at(-4, { setups: [{ rule: 'trend-breakdown@1', side: 'short', allowed: true }] }), 'late', 'a short mirrors it');
  assert.equal(at(0, { data: { session: { state: 'closed (session over)' } } }), 'before the open');
  assert.equal(at(0, { data: { session: open(3) } }), 'wait');
  assert.equal(at(0, { setups: [] }), 'no setup');
});

test('enrich and alerts: only tradable, fitting, still valid ideas with an allowed setup', () => {
  const out = { candidates: [cand(), cand({ symbol: 'XYZ' }), cand({ symbol: 'KO', levels: { atr: 3 } }), cand({ symbol: 'WFC', setups: [{ rule: 'r@1', side: 'long', allowed: false }] })] };
  enrich(out, { mapped: { PFE: 'PFE#', KO: 'Coca-Cola#', WFC: 'WFC#' }, terminal: { equity: 1500, currency: 'USD', specs: { 'PFE#': SPEC, 'Coca-Cola#': SPEC, 'WFC#': SPEC } }, riskPct: 1, now: NOW });
  assert.equal(out.account.budget, 15);
  assert.equal(out.account.tradable, 3);
  assert.deepEqual(out.candidates.map(k => k.broker.tradable), [true, false, true, true]);
  assert.deepEqual(alertsFrom(out).map(a => a.symbol), ['PFE']);
  assert.equal(alertsFrom(out)[0].colmex, 'PFE#');
  assert.equal(sideOf(out.candidates[0]), 'long');
});

test('the after-open scan runs once per market a day, from the exchange\'s own session, and keeps its alerts', async () => {
  const store = openStore(':memory:');
  store.setSetting('mt4.terminal', { equity: 1500, currency: 'USD', specs: { 'PFE#': SPEC } });
  const session = { start: NOW - 20 * 60e3, end: NOW + 5 * 3600e3 };
  const market = { scanSources: { prices: async k => (k === 'SPY' ? { session } : k === 'TA35.TA' ? { session: { start: NOW - 6 * 3600e3, end: NOW - 60e3 } } : null) } };
  let scanned = [];
  const scan = async ({ symbols }) => { scanned.push(symbols); return { candidates: [cand()] }; };
  const universe = { symbols: ['PFE', 'KO', 'LUMI.TA'] };
  const r = await openScan({ store, market, scan, universe, now: NOW });
  assert.deepEqual(r.map(({ market, names, alerts }) => ({ market, names, alerts })), [{ market: 'US', names: 2, alerts: 1 }]);
  assert.equal(r[0].found[0].symbol, 'PFE', 'the auto-trader gets the scan and its flagged names');
  assert.deepEqual(scanned, [['PFE', 'KO']], 'Tel Aviv was closed: only the US names');
  assert.equal(store.setting('scan.alerts').items[0].symbol, 'PFE');
  assert.deepEqual(await openScan({ store, market, scan, universe, now: NOW + 5 * 60e3 }), [], 'once a day');
  assert.ok((await openScan({ store, market, scan, universe, now: NOW + 5 * 60e3, force: ['US', 'TASE'] })).length > 0, 'the owner\'s re-scan runs again while the session is open');
  store.close();
});

// ---- the AI review ----
const fakeAsk = picks => async ({ schema, model, prompt }) => { assert.equal(schema, REVIEW_SCHEMA); assert.match(prompt, /PFE/);
  return { data: { summary: 'One name worth a look.', picks }, model, usage: { input: 4000, output: 600 } }; };

test('review: a prompt of numbers, an estimate before the call, unknown names dropped, the real cost after', async () => {
  const out = { asOf: new Date(NOW).toISOString(), universe: { id: 'colmex', name: 'Colmex' }, candidates: [cand(), cand({ symbol: 'KO', rank: 2, setups: [] })] };
  const p = reviewPrompt(out);
  assert.deepEqual(p.symbols, ['PFE', 'KO'], 'names with a setup first');
  const e = estimate(out);
  assert.equal(e.model, 'claude-sonnet-5-5');
  assert.ok(e.usd > 0 && e.usd < 0.2, `estimate ${e.usd}`);
  const r = await reviewScan(out, { ask: fakeAsk([{ symbol: 'pfe', verdict: 'debate', why: 'pullback', trap: 'none' }, { symbol: 'NOPE', verdict: 'debate', why: 'x', trap: 'none' }]) });
  assert.deepEqual(r.picks.map(x => x.symbol), ['PFE']);
  assert.equal(r.dropped, 1);
  assert.equal(r.usd, 0.014);                      // 4000 x $2 + 600 x $10 per million
});

test('review record: picks logged once, graded after 10 sessions against the benchmark', async () => {
  const store = openStore(':memory:'), out = { universe: { id: 'colmex' }, candidates: [cand(), cand({ symbol: 'KO' })] };
  const r = await reviewScan(out, { ask: fakeAsk([{ symbol: 'PFE', verdict: 'debate', why: 'a', trap: 'none' }, { symbol: 'KO', verdict: 'skip', why: 'b', trap: 'none' }]) });
  logReview(store, r, out, { now: NOW });
  assert.equal(store.scanReviewsSince('2026-12-15'), 1);
  const days = n => Array.from({ length: n }, (_, i) => ({ t: NOW + (i + 1) * DAY, c: 0 }));
  const hist = { PFE: days(12).map((k, i) => ({ ...k, c: 28 + (i + 1) * 0.2 })), KO: days(12).map(k => ({ ...k, c: 28 })), SPY: [{ t: NOW, c: 100 }, ...days(12).map(k => ({ ...k, c: 100 }))] };
  const market = { history: async k => hist[k] };
  assert.equal((await gradeReviews({ store, market, now: NOW + 5 * DAY })).graded, 0, 'not before 10 sessions');
  assert.equal((await gradeReviews({ store, market, now: NOW + 16 * DAY })).graded, 2);
  const rows = store.scanReviewPicks(), st = reviewStats(rows);
  assert.ok(rows.find(x => x.symbol === 'PFE').excess > 0);
  assert.equal(st.debate.graded, 1);
  assert.match(st.verdict, /Not enough graded picks/);
  store.close();
});

test('API: the scan carries the account and the review estimate; a review needs a fresh scan, runs on a click and is capped', async () => {
  const store = openStore(':memory:');
  // PFE only (the rest of the Colmex list has no data and is left out); a real-clock series, as the API checks freshness
  const T = Date.now(), cs = Array.from({ length: 120 }, (_, i) => { const x = 28 * (1 + 0.01 * Math.sin(i)); return { t: T - (119 - i) * DAY, o: x, h: x * 1.01, l: x * 0.99, c: x, v: 3e7 }; });
  const sources = { prices: async k => { if (k !== 'PFE') throw new Error('none'); return { kind: 'stock', name: 'Pfizer', price: cs.at(-1).c, candles: cs, asOf: cs.at(-1).t, type: 'EQUITY', exchange: 'NYSE', currency: 'USD' }; } };
  const market = { ...demo, name: 'live', scanSources: sources, fx: async () => ({ rate: 0.27 }) };
  let calls = 0;
  const reviewAsk = async a => { calls++; return fakeAsk([{ symbol: 'PFE', verdict: 'debate', why: 'x', trap: 'none' }])(a); };
  const srv = createApp({ store, market, openRoom: true, reviewAsk }).listen(0); await new Promise(r => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}/api`, call = (m, p, b) => fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    assert.equal((await call('POST', '/scan/review', {})).status, 400);
    assert.equal((await call('POST', '/scan/review', { universe: 'colmex' })).status, 409, 'no scan yet');
    const s = await call('GET', '/scan?universe=colmex');
    assert.equal(s.status, 200);
    assert.equal(s.body.universe.id, 'colmex');
    assert.ok(s.body.review && s.body.review.model === 'claude-sonnet-5-5' && s.body.review.ready);
    assert.equal(s.body.account.ilsUsd, 0.27);
    assert.equal(calls, 0, 'a scan never calls the model');
    const r = await call('POST', '/scan/review', { universe: 'colmex' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(calls, 1);
    assert.equal((await call('GET', '/scan/reviews')).body.usedToday, 1);
    assert.deepEqual((await call('GET', '/scan/alerts?since=0')).body.items, []);
    // the owner's $1 a day on paid AI calls, shared with the auto-trader
    store.saveScanReview({ at: new Date().toISOString(), universe: 'colmex', model: 'x', summary: '', names: 1, usage: null, usd: 0.999, who: 'auto' }, []);
    const capped = await call('POST', '/scan/review', { universe: 'colmex' });
    assert.equal(capped.status, 429); assert.match(capped.body.error, /AI budget is \$1/); assert.equal(calls, 1);
  } finally { srv.close(); store.close(); }
});
