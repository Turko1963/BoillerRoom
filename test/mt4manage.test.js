// The MT4 position manager: the plan's protective moves for BackStage's open positions (pure), and the bridge that signs
// them for the EA and records its answers. Synthetic positions and candles; nothing talks to a broker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFor } from '../server/engine/mt4manage.js';
import { createMt4Bridge, manageCanonical, signManage } from '../server/broker/mt4.js';
import { createApp } from '../server/app.js';
import { openStore } from '../server/store/db.js';
import * as demo from '../server/market/demo.js';

const DAY = 864e5, T0 = Date.parse('2026-12-01T15:00:00Z');
// 30 flat sessions before the entry (ATR about 2), then the given closes after it
const candles = after => [...Array.from({ length: 30 }, (_, i) => ({ t: T0 - (30 - i) * DAY, o: 100, h: 101, l: 99, c: 100 })),
  ...after.map((c, i) => ({ t: T0 + (i + 1) * DAY, o: c, h: c + 1, l: c - 1, c }))];
const pos = o => ({ ticket: 9, symbol: 'X#', type: 'BUY', lots: 10, magic: 20261212, comment: 'BS:aaaaaaaaaaaa', openTime: T0 / 1000, openPrice: 100, sl: 95, tp: 111, price: 100, ...o });
const from = { id: 'aaaaaaaaaaaa', side: 'BUY', lots: 10, sl: 95, tk: 'X' };
const spec = { lotStep: 1, minLot: 1, digits: 2, tickSize: 0.01 };
const at = n => T0 + (n + 1.5) * DAY; // during the session after n completed ones

test('the stop goes to break-even after +1R on a close, and never back', () => {
  const r = planFor({ pos: pos({ price: 106 }), from, candles: candles([103, 106]), spec, now: at(2) });
  const st = r.actions.find(a => a.kind === 'stop');
  assert.ok(st && st.sl >= 99.5 && st.sl <= 100, 'stop to break-even');
  const again = planFor({ pos: pos({ price: 106, sl: 103 }), from, candles: candles([103, 106]), spec, now: at(2) });
  assert.equal(again.actions.find(a => a.kind === 'stop'), undefined, 'a stop already tighter is never moved back');
});

test('half off at +1.5R, once; with a 10-share minimum the whole position trails instead', () => {
  const r = planFor({ pos: pos({ price: 108 }), from, candles: candles([103]), spec, now: at(1) });
  assert.deepEqual(r.actions.find(a => a.kind === 'partial'), { kind: 'partial', lots: 5, fromLots: 10, why: '+1.5R reached: take half' });
  assert.equal(planFor({ pos: pos({ price: 108, lots: 5, comment: 'from #9' }), from, candles: candles([103]), spec, now: at(1) }).actions.find(a => a.kind === 'partial'), undefined, 'not twice');
  const us = planFor({ pos: pos({ price: 108 }), from, candles: candles([108.5]), spec: { ...spec, minLot: 10, lotStep: 10 }, now: at(1) });
  assert.equal(us.actions.find(a => a.kind === 'partial'), undefined);
  assert.match(us.notes.join(' '), /under the broker's minimum/);
  assert.ok(us.actions.find(a => a.kind === 'stop')?.sl > 100, 'it trails above the entry');
});

test('time stop after 10 sessions under +0.5R; a short is the mirror image', () => {
  const r = planFor({ pos: pos({ price: 101 }), from, candles: candles(Array(10).fill(101)), spec, now: at(10) });
  assert.equal(r.actions[0].kind, 'close'); assert.match(r.actions[0].why, /time stop/);
  const s = planFor({ pos: pos({ type: 'SELL', openPrice: 100, sl: 105, price: 94 }), from: { ...from, sl: 105 }, candles: candles([97, 94]), spec, now: at(2) });
  const st = s.actions.find(a => a.kind === 'stop'); assert.ok(st && st.sl <= 100.5 && st.sl >= 100, 'a short\'s stop comes down to break-even');
});

test('Tel Aviv: candles in shekels, the terminal in agorot', () => {
  const r = planFor({ pos: pos({ openPrice: 10000, sl: 9500, price: 10600 }), from: { ...from, sl: 9500 }, candles: candles([103, 106]), spec: { ...spec, digits: 0, tickSize: 1 }, now: at(2) });
  assert.equal(r.state.scale, 100); assert.ok(r.actions.find(a => a.kind === 'stop')?.sl >= 9950);
});

test('the bridge signs the actions for the EA, hands each out until answered, and records the answer', async () => {
  let clock = at(2); const store = openStore(':memory:'), logs = [];
  const mt4 = createMt4Bridge({ store, secrets: { eaToken: 'tok-not-a-secret-123', ticketKey: 'key-not-a-secret-123' }, now: () => clock, log: m => logs.push(m) });
  const { id: roundId } = store.saveRound({ tk: 'X', call: 'Buy', conv: 70, p: 100, ticket: { Entry: '$100' }, brief: 'X?', mode: 'trader', R: {}, debate: [] });
  store.mt4Ticket_create({ id: 'aaaaaaaaaaaa', previewId: 'p', roundId, createdAt: new Date(T0).toISOString(), approvedBy: 'auto', expiresAt: T0 + 120e3, order: { symbol: 'X#', side: 'BUY', lots: '10', sl: '95.00', tp: '111.00' }, signature: 'x' });
  store.setSetting('mt4.terminal', { seenAt: new Date(clock).toISOString(), positions: [pos({ price: 106 })], specs: { 'X#': { ...spec, quoteTime: clock } } });
  const r = await mt4.manage({ history: async () => candles([103, 106]), planFor });
  assert.equal(r.pending.length, 1); const a = r.pending[0];
  assert.equal(a.signature, signManage('key-not-a-secret-123', { ...a, expires: String(a.expires) }));
  assert.match(manageCanonical({ ...a, expires: String(a.expires) }), /^m1\|[0-9a-f]{12}\|9\|stop\|/);
  const srv = createApp({ store, market: demo, openRoom: true, mt4 }).listen(0); await new Promise(z => srv.once('listening', z));
  const call = (p, b) => fetch(`http://127.0.0.1:${srv.address().port}/api/mt4/ea${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-not-a-secret-123' }, body: JSON.stringify(b) }).then(x => x.json());
  try {
    const h = { instance: 'ea-1', login: '1', server: 'S', equity: 1000, positions: [{ ...pos({ price: 106 }), openTime: T0 / 1000 }] };
    assert.equal((await call('/hello', h)).manage.length, 1);
    assert.equal((await call('/managed', { instance: 'ea-1', id: a.id, ok: true, message: 'stop moved' })).ok, true);
    assert.equal((await call('/hello', h)).manage.length, 0, 'answered: not handed out again');
    assert.equal(store.mt4Events('aaaaaaaaaaaa').find(e => e.kind === 'manage').data.action, 'stop');
    clock += 3 * 60e3; assert.equal(mt4.managed({ id: 'nope' }).ok, false);
  } finally { srv.close(); store.close(); }
});

test('the owner\'s own command (close, stop, target) is signed by the server and handed to the EA: no new EA needed', () => {
  const store = openStore(':memory:'), mt4 = createMt4Bridge({ store, secrets: { eaToken: 'tok-not-a-secret-123', ticketKey: 'key-not-a-secret-123' }, now: () => at(2), log: () => {} });
  try {
    store.setSetting('mt4.terminal', { positions: [pos({ price: 106 })], specs: { 'X#': spec } });
    assert.equal(mt4.command({ ticket: 77, kind: 'close' }).ok, false, 'only an open BackStage position');
    assert.equal(mt4.command({ ticket: 9, kind: 'target' }).ok, false, 'a target needs a price');
    assert.equal(mt4.command({ ticket: 9, kind: 'buy' }).ok, false);
    const t = mt4.command({ ticket: 9, kind: 'target', level: 115 }); assert.equal(t.ok, true);
    const a = store.setting('mt4.manage.manual').find(x => x.id === t.id);
    assert.equal(a.sl, '115.00'); assert.equal(a.signature, signManage('key-not-a-secret-123', { ...a, expires: String(a.expires) }));
    assert.equal(mt4.managed({ instance: 'ea-1', id: t.id, ok: true, message: 'target moved' }).ok, true);
    assert.equal(store.mt4Events('aaaaaaaaaaaa').length, 0, 'no such BackStage ticket stored: nothing to attach');
  } finally { store.close(); }
});

test('EA 1.08: a pending order signs its price (v2), the broker\'s candles and symbol list come in on request, a pending order is only cancelled', async () => {
  const { canonical } = await import('../server/broker/mt4.js');
  const o = { id: 'i', login: '1', server: 'S', symbol: 'X#', side: 'BUY', type: 'MARKET', lots: '10', deviation: '20', sl: '95.00', tp: '111.00', expires: '9', magic: '20261212' };
  assert.equal(canonical(o), 'v1|i|1|S|X#|BUY|MARKET|10|20|95.00|111.00|9|20261212', 'market orders unchanged');
  assert.equal(canonical({ ...o, v: '2', type: 'LIMIT', price: '99.50', until: '1800000000' }), 'v2|i|1|S|X#|BUY|LIMIT|10|99.50|1800000000|20|95.00|111.00|9|20261212');
  let clock = at(2); const store = openStore(':memory:');
  const mt4 = createMt4Bridge({ store, secrets: { eaToken: 'tok-not-a-secret-123', ticketKey: 'key-not-a-secret-123' }, now: () => clock, log: () => {} });
  const srv = createApp({ store, market: demo, openRoom: true, mt4 }).listen(0); await new Promise(z => srv.once('listening', z));
  const call = (p, b) => fetch(`http://127.0.0.1:${srv.address().port}/api/mt4/ea${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-not-a-secret-123' }, body: JSON.stringify(b) }).then(x => x.json());
  try {
    assert.equal(mt4.wantBars({ symbol: 'X#', tf: 7 }).ok, false);
    mt4.wantBars({ symbol: 'X#', tf: 60, count: 2 }); mt4.wantCatalog();
    const h = { instance: 'ea-1', login: '1', server: 'S', equity: 1000, positions: [pos({}), pos({ ticket: 10, type: 'BUYLIMIT', comment: '' })] };
    const r = await call('/hello', h);
    assert.deepEqual(r.bars, [{ symbol: 'X#', tf: 60, count: 2 }]); assert.equal(r.catalog, true);
    assert.equal((await call('/bars', { instance: 'ea-1', symbol: 'X#', tf: 60, have: 2, bars: [[1, 1, 2, 0.5, 1.5, 10], [3600, 1.5, 2, 1, 1.8, 12]] })).n, 2);
    assert.deepEqual(mt4.bars('X#', 60).bars[1], { t: 3600e3, o: 1.5, h: 2, l: 1, c: 1.8, v: 12 });
    assert.equal((await call('/catalog', { instance: 'ea-1', symbols: [['Google#', 'Alphabet', 'USD', 'full'], ['LEUMI#', 'Bank Leumi', 'ILS', 'full']] })).n, 2);
    const r2 = await call('/hello', h); assert.deepEqual(r2.bars, []); assert.equal(r2.catalog, false, 'each delivered once');
    assert.equal(mt4.command({ ticket: 10, kind: 'close' }).ok, false, 'a pending order is not closed');
    assert.equal(mt4.command({ ticket: 9, kind: 'cancel' }).ok, false, 'an open position is not cancelled');
    const c = mt4.command({ ticket: 10, kind: 'cancel' }); assert.equal(c.ok, true);
    assert.equal(store.setting('mt4.manage.manual').find(x => x.id === c.id).sl, '');
  } finally { srv.close(); store.close(); }
});

test('found before the 3-month run: a gap through the new stop is a close, and nothing is signed from an old picture', async () => {
  // yesterday's close moved the stop to about break-even; today the price opened under it
  const r = planFor({ pos: pos({ price: 98 }), from, candles: candles([103, 106]), spec, now: at(2) });
  assert.equal(r.actions.length, 1); assert.equal(r.actions[0].kind, 'close'); assert.match(r.actions[0].why, /through the trailing stop/);
  let clock = at(2); const store = openStore(':memory:');
  const mt4 = createMt4Bridge({ store, secrets: { eaToken: 'tok-not-a-secret-123', ticketKey: 'key-not-a-secret-123' }, now: () => clock, log: () => {} });
  try {
    const { id: roundId } = store.saveRound({ tk: 'X', call: 'Buy', conv: 70, p: 100, ticket: { Entry: '$100' }, brief: 'X?', mode: 'trader', R: {}, debate: [] });
    store.mt4Ticket_create({ id: 'aaaaaaaaaaaa', previewId: 'p', roundId, createdAt: new Date(T0).toISOString(), approvedBy: 'auto', expiresAt: T0 + 120e3, order: { symbol: 'X#', side: 'BUY', lots: '10', sl: '95.00', tp: '111.00' }, signature: 'x' });
    const T = (seen, quote) => store.setSetting('mt4.terminal', { seenAt: new Date(seen).toISOString(), positions: [pos({ price: 106 })], specs: { 'X#': { ...spec, quoteTime: quote } } });
    T(clock - 20 * 3600e3, clock - 20 * 3600e3);
    assert.equal((await mt4.manage({ history: async () => candles([103, 106]), planFor })).pending.length, 0, 'the EA has been away for 20 hours');
    T(clock, clock - 3 * 3600e3);
    const closed = await mt4.manage({ history: async () => candles([103, 106]), planFor });
    assert.equal(closed.pending.length, 0); assert.match(closed.notes[0].note, /market is closed/);
    T(clock, clock);
    assert.equal((await mt4.manage({ history: async () => candles([103, 106]), planFor })).pending.length, 1);
    assert.equal(store.setting('mt4.manage.map')['9'], 'aaaaaaaaaaaa', 'the broker ticket is remembered for the rest after a partial close');
    // the rest of a partial close, with no event to find it by: matched through the remembered ticket
    store.setSetting('mt4.terminal', { seenAt: new Date(clock).toISOString(), positions: [pos({ ticket: 12, lots: 5, comment: 'from #9', price: 106 })], specs: { 'X#': { ...spec, quoteTime: clock } } });
    const rest = await mt4.manage({ history: async () => candles([103, 106]), planFor });
    assert.equal(rest.notes[0].bsId, 'aaaaaaaaaaaa');
  } finally { store.close(); }
});
