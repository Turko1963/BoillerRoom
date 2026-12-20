// The AI budget, the chief and the notebook. Fake models only: tests never call a real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store/db.js';
import { budget, canSpend, charge, usdOf, roundUsd, AI_BUDGET } from '../server/engine/aibudget.js';
import { chiefReview, CHIEF } from '../server/engine/chief.js';
import { writeLessons, lessonsFor, weeklyReview, LEARN } from '../server/engine/learn.js';
import { autoRun } from '../server/engine/autotrade.js';

const NOW = Date.parse('2026-12-16T08:30:00Z');

test('budget: list prices, the day and month caps, append-only ledger', () => {
  const store = openStore(':memory:');
  assert.equal(usdOf({ input: 1e6, output: 1e6 }, 'claude-fable-5-2'), 48);
  assert.equal(usdOf({ input: 1e6, output: 0 }, 'gemini-3.8-flash'), 1);
  assert.equal(roundUsd({ id: 'rules' }), 0);
  assert.equal(roundUsd({ id: 'both', models: { claude: 'claude-opus-5-5', gemini: 'gemini-3.8-flash' }, usageBy: { claude: { input: 10000, output: 2000 }, gemini: { input: 10000, output: 2000 } } }), 0.1);
  assert.ok(canSpend(store, 0.5, NOW));
  charge(store, { purpose: 'chief', ref: 'r1', model: CHIEF.model, usage: { input: 1, output: 1 }, usd: 3.8, now: NOW });
  assert.equal(budget(store, NOW).day.spent, 3.8);
  assert.ok(!canSpend(store, 0.5, NOW), 'the day cap stops the next call');
  assert.ok(canSpend(store, 0.5, NOW + 864e5), 'a new day');
  for (let i = 1; i < 16; i++) charge(store, { purpose: 'x', usd: 3.8, now: NOW - i * 864e5 });
  assert.ok(budget(store, NOW).month.spent > AI_BUDGET.monthUsd.value - 4 && !canSpend(store, 0.5, NOW + 864e5), 'the month cap');
  store.close();
});

test('chief: clamps the answer and can only say go or pass', async () => {
  let seen;
  const ask = async o => { seen = o; return { data: { verdict: 'maybe', probability: 140, thesis: 't', missed: 'm', kill: ['a', 'b', 'c', 'd'], why: 'w' }, model: CHIEF.model, usage: { input: 9000, output: 900 } }; };
  const v = await chiefReview({ tk: 'AAA.TA', R: { macro: { stance: 'bull', conf: 60, headline: 'h', findings: [] } }, tradePlan: { side: 'buy' } }, { ask, lessons: [{ symbol: 'X', lesson: 'l' }] });
  assert.equal(v.verdict, 'pass'); assert.equal(v.probability, 100); assert.equal(v.kill.length, 3);
  assert.equal(seen.model, CHIEF.model); assert.match(seen.prompt, /"lessons":\[\{"symbol":"X"/);
});

const memStore = (init = {}) => { const S = { ...init }, reviews = [], spend = [], notes = [];
  return { S, reviews, spend, notes, setting: k => S[k] ?? null, setSetting: (k, v) => { S[k] = v; }, scanReviewSpendSince: () => reviews.reduce((t, r) => t + r.usd, 0),
    saveScanReview: (r, picks) => { reviews.push({ ...r, picks }); return reviews.length; },
    aiSpend: r => spend.push(r), aiSpendSince: s => spend.filter(r => r.at >= s).reduce((t, r) => t + r.usd, 0), aiNote: n => notes.push(n) }; };
const term = { equity: 1500, currency: 'USD', openOrders: 2, positions: [], seenAt: new Date(NOW).toISOString() };
const bridge = () => { const approved = [];
  return { approved, settings: () => ({ live: true, kill: false }), terminal: () => term,
    preview: (round, { riskPct }) => ({ ok: true, id: 'p' + round.id, hash: 'h', account: { equity: 1500, currency: 'USD' }, planLevels: { entry: 100, stop: 96 }, risk: { atStop: +(1500 * riskPct / 100).toFixed(2), currency: 'USD' }, riskPct, margin: 20 }),
    approve: (round, o) => { approved.push({ round: round.id, ...o }); return { ticketId: 't' + round.id, order: { side: 'BUY', lots: '2', symbol: round.tk + '#', sl: '96', tp: '108' } }; } }; };
const out = { candidates: [{ symbol: 'AAA.TA', price: 100, market: 'TASE' }], universe: { id: 'colmex' } };
const alerts = [{ symbol: 'AAA.TA', colmex: 'AAA#', side: 'long' }];
const review = async () => ({ data: { summary: 's', picks: [{ symbol: 'AAA.TA', verdict: 'debate', why: 'w', trap: '' }] }, model: 'claude-sonnet-5-5', usage: { input: 3000, output: 800 } });
const aiRound = brains => async (brief, brain) => { brains.push(brain); return { id: 'r1', tk: 'AAA.TA', tradePlan: { side: 'buy' },
  brain: brain === 'rules' ? { id: 'rules' } : { id: brain, model: 'claude-opus-5-5 + gemini-3.8-flash', models: { claude: 'claude-opus-5-5', gemini: 'gemini-3.8-flash' }, usage: { input: 26000, output: 4600 }, usageBy: { claude: { input: 13000, output: 2300 }, gemini: { input: 13000, output: 2300 } } } }; };
const chiefOf = verdict => async () => ({ verdict, probability: 58, thesis: 't', missed: 'm', kill: [], why: 'because', model: CHIEF.model, usage: { input: 9000, output: 900 } });

test('autoRun: Tel Aviv runs the AI desks and the chief inside the budget; a pass stops the order', async () => {
  const st = memStore({ auto: { on: true } }), b = bridge(st), brains = [];
  await autoRun({ market: 'TASE', out, alerts }, { store: st, mt4: b, ask: review, runRound: aiRound(brains), aiBrain: () => 'both', chief: chiefOf('go'), now: NOW, log: () => {} });
  assert.deepEqual(brains, ['both']); assert.equal(b.approved.length, 1);
  assert.deepEqual(st.spend.map(r => r.purpose), ['debate', 'chief']); assert.ok(st.spend[0].usd > 0 && st.spend[1].usd > 0);
  assert.equal(st.notes[0].kind, 'chief'); assert.equal(st.notes[0].body.verdict, 'go');

  const s2 = memStore({ auto: { on: true } }), b2 = bridge(s2);
  const log = await autoRun({ market: 'TASE', out, alerts }, { store: s2, mt4: b2, ask: review, runRound: aiRound([]), aiBrain: () => 'both', chief: chiefOf('pass'), now: NOW, log: () => {} });
  assert.equal(b2.approved.length, 0); assert.ok(log.some(e => /the chief passed/.test(e.what)));

  // the chief fails: the desks' vote stands
  const s3 = memStore({ auto: { on: true } }), b3 = bridge(s3);
  await autoRun({ market: 'TASE', out, alerts }, { store: s3, mt4: b3, ask: review, runRound: aiRound([]), aiBrain: () => 'both', chief: async () => { throw new Error('timeout'); }, now: NOW, log: () => {} });
  assert.equal(b3.approved.length, 1);
});

test('autoRun: no budget left means the Rules debate and no chief; Wall Street gets the AI desks and the chief too', async () => {
  const st = memStore({ auto: { on: true } }), b = bridge(st), brains = []; let called = 0;
  st.spend.push({ at: new Date(NOW).toISOString(), purpose: 'x', usd: AI_BUDGET.dayUsd.value });
  await autoRun({ market: 'TASE', out, alerts }, { store: st, mt4: b, ask: review, runRound: aiRound(brains), aiBrain: () => 'both', chief: async () => { called++; return chiefOf('pass')(); }, now: NOW, log: () => {} });
  assert.deepEqual(brains, ['rules']); assert.equal(called, 0); assert.equal(st.spend.length, 1);
  const s2 = memStore({ auto: { on: true } }), brains2 = [];
  await autoRun({ market: 'US', out: { candidates: [{ symbol: 'AAA', price: 100, market: 'US' }], universe: { id: 'colmex' } }, alerts: [{ symbol: 'AAA', colmex: 'AAA#', side: 'long' }] },
    { store: s2, mt4: bridge(s2), ask: async () => ({ data: { summary: 's', picks: [{ symbol: 'AAA', verdict: 'debate', why: 'w', trap: '' }] }, model: 'claude-sonnet-5-5', usage: { input: 1, output: 1 } }),
      runRound: aiRound(brains2), aiBrain: () => 'both', chief: async () => { called++; return chiefOf('go')(); }, now: NOW, log: () => {} });
  assert.deepEqual(brains2, ['both']); assert.equal(called, 1); assert.deepEqual(s2.spend.map(r => r.purpose), ['debate', 'chief']);
});

test('notebook: one lesson per closed BackStage trade, once; the weekly review once a week', async () => {
  const store = openStore(':memory:'); let calls = 0;
  const ask = async o => { calls++; return o.model === LEARN.weeklyModel
    ? { data: { summary: 's', working: [], notWorking: [], proposals: [{ change: 'c', evidence: 'e', addsRisk: false, test: 't' }] }, model: o.model, usage: { input: 20000, output: 2000 } }
    : { data: { lesson: 'Do not chase a gap.', tags: ['gap'], luck: 'unclear' }, model: o.model, usage: { input: 2000, output: 100 } }; };
  const trades = [{ ticket: 11, magic: 20261212, symbol: 'UPS#', type: 'BUY', lots: 10, openPrice: 110, closePrice: 108, sl: 108, tp: 121, profit: -20, swap: 0, commission: -1, openTime: 1, closeTime: 7201 },
    { ticket: 12, magic: 7, symbol: 'EURUSD', type: 'BUY', profit: 5 }];
  assert.equal((await writeLessons({ store, ask, trades, roundFor: () => null, now: NOW, log: () => {} })).written, 1);
  assert.equal((await writeLessons({ store, ask, trades, roundFor: () => null, now: NOW, log: () => {} })).written, 0);
  const L = lessonsFor(store); assert.equal(L.length, 1); assert.equal(L[0].net, -21); assert.equal(L[0].lesson, 'Do not chase a gap.');
  const w = await weeklyReview({ store, ask, record: { a: 1 }, now: NOW, log: () => {} });
  assert.ok(w.done); assert.equal((await weeklyReview({ store, ask, record: {}, now: NOW + 3600e3, log: () => {} })).done, false);
  assert.equal(calls, 2 + 0 + 0); assert.deepEqual(store.aiSpendRows('0000').map(r => r.purpose), ['lesson', 'weekly']);
  store.close();
});
