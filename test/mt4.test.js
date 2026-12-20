// The MT4 bridge, with a mock terminal and a mock EA that follows the .mq4's steps. Nothing here talks to a broker.
// Synthetic account and contract specs (not Colmex's: those come from the owner's terminal).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createMt4Bridge, previewOrder, canonical, sign, MT4 } from '../server/broker/mt4.js';
import { createApp } from '../server/app.js';
import { openStore } from '../server/store/db.js';
import * as demo from '../server/market/demo.js';

const TOKEN = 'test-ea-token-not-a-secret', KEY = 'test-ticket-key-not-a-secret', LOGIN = '7012345', SERVER = 'Colmex-Test';
const spec = (o = {}) => ({ digits: 2, point: 0.01, tickSize: 0.01, tickValue: 0.01, contractSize: 1, minLot: 1, maxLot: 1000, lotStep: 1, stopLevel: 10, freezeLevel: 0,
  bid: 99.96, ask: 100.00, quoteTime: null, tradeMode: 'full', execMode: 'instant', marginPerLot: 20, currencyProfit: 'USD', ...o });
const XOM = { tk: 'XOM', call: 'Buy', conv: 70, p: 100, ticket: { Entry: '$100.00' }, tradePlan: { side: 'buy', entry: 100, stop: 95, target: 110, R: 5 } };

async function setup({ live = false, allow = true, map = true } = {}) {
  let clock = Date.parse('2026-12-14T15:00:00Z');
  const store = openStore(':memory:'), logs = [];
  const mt4 = createMt4Bridge({ store, secrets: { eaToken: TOKEN, ticketKey: KEY }, now: () => clock, log: m => logs.push(m) });
  if (live) store.setSetting('mt4.live', { on: true, by: 'test' });
  if (allow) store.setSetting('mt4.allowlist', [{ login: LOGIN, server: SERVER }]);
  if (map) store.setSetting('mt4.symbols', { XOM: 'XOM.US' });
  const { id } = store.saveRound({ ...XOM, brief: 'Should we buy XOM?', mode: 'trader', R: {}, debate: [] });
  const srv = createApp({ store, market: demo, openRoom: true, mt4 }).listen(0);
  await new Promise(r => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}/api`;
  const call = (m, p, b, tok) => fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: b && JSON.stringify(b) }).then(async r => ({ status: r.status, body: await r.json() }));
  const hello = (o = {}, s = {}) => call('POST', '/mt4/ea/hello', { instance: 'ea-1', login: LOGIN, server: SERVER, company: 'Colmex', currency: 'USD', equity: 10000, balance: 10000, freeMargin: 9000, leverage: 5,
    tradeAllowed: true, expertEnabled: true, terminalTradeAllowed: true, connected: true, liveInput: false, eaVersion: 'test', specs: { 'XOM.US': { ...spec(s), quoteTime: clock / 1000 } }, ...o }, TOKEN);
  return { store, mt4, call, hello, roundId: id, logs, tick: ms => { clock += ms; }, now: () => clock, close: () => { srv.close(); store.close(); } };
}

// the mock EA: the .mq4's checks, in the same order, with a journal (its files) and MT4's order list
function mockEa(env, { instance = 'ea-1', login = LOGIN, server = SERVER, liveInput = true, broker = () => ({ ok: true, ticket: 555, price: 100.03, lots: null }) } = {}) {
  const journal = new Map(), orders = [];
  const verify = t => createHmac('sha256', KEY).update(canonical(t)).digest('hex') === t.signature;
  return {
    journal, orders,
    async poll({ crashAfterSubmitting = false } = {}) {
      const n = (await env.call('POST', '/mt4/ea/next', { instance, login, server }, TOKEN)).body, t = n.ticket;
      if (!t) return { sent: false, why: n.why || 'nothing' };
      if (!verify(t)) return { sent: false, why: 'bad signature' };
      if (t.login !== login || t.server !== server) return { sent: false, why: 'account mismatch' };
      if (+t.expires < Math.floor(env.now() / 1000)) return { sent: false, why: 'expired' };
      if (!liveInput || n.kill || !n.live) return { sent: false, why: 'live off or kill' };
      if (journal.has(t.id) || orders.some(o => o.comment === 'BS:' + t.id)) return { sent: false, why: 'already sent' };
      const s = (await env.call('POST', '/mt4/ea/submitting', { ticketId: t.id, instance }, TOKEN));
      if (s.status !== 200) return { sent: false, why: s.body.why };
      journal.set(t.id, 'submitting');
      const r = broker(t);
      if (r.ok) orders.push({ ticket: r.ticket, comment: 'BS:' + t.id, price: r.price, lots: +t.lots });
      if (crashAfterSubmitting) return { sent: true, crashed: true };
      journal.set(t.id, 'done');
      await env.call('POST', '/mt4/ea/result', r.ok ? { ticketId: t.id, instance, outcome: r.price != null ? 'filled' : 'placed', brokerTicket: r.ticket, orderType: t.side, openPrice: r.price, lots: +t.lots }
        : { ticketId: t.id, instance, outcome: 'rejected', error: r.error, message: r.message }, TOKEN);
      return { sent: true, ticketId: t.id };
    },
    // after a restart: every journal entry without a result is looked up in MT4's orders and history
    async recover() {
      const found = [], uncertain = [];
      for (const [id, st] of journal) if (st === 'submitting') { const o = orders.find(x => x.comment === 'BS:' + id); o ? found.push({ ticketId: id, outcome: 'filled', brokerTicket: o.ticket, openPrice: o.price, lots: o.lots }) : uncertain.push(id); journal.set(id, 'recovered'); }
      await env.call('POST', '/mt4/ea/reconcile', { instance, found, uncertain }, TOKEN);
      return { found, uncertain };
    }
  };
}
const approve = async (env, o = {}) => { await env.hello(); const p = (await env.call('POST', '/mt4/preview', { roundId: env.roundId })).body; return { p, a: await env.call('POST', '/mt4/approve', { roundId: env.roundId, previewId: p.id, previewHash: o.hash || p.hash }) }; };

test('first acceptance (mock terminal): an XOM preview shows the exact order, and nothing is sent', async () => {
  const env = await setup();
  await env.hello();
  const p = (await env.call('POST', '/mt4/preview', { roundId: env.roundId })).body;
  assert.equal(p.ok, true, p.blocked?.join(' '));
  assert.equal(p.previewOnly, true);
  assert.deepEqual(p.order, { login: LOGIN, server: SERVER, symbol: 'XOM.US', side: 'BUY', type: 'MARKET', lots: '10', deviation: String(MT4.deviationPoints.value), sl: '95.00', tp: '110.00', magic: String(env.mt4.magic) });
  assert.deepEqual([p.risk.atStop, p.risk.currency, p.size.note, p.margin], [50, 'USD', 'exact', 200], '0.5% of 10,000 USD over a 5 USD stop with 1-share lots');
  assert.match(p.entry, /No fill price is promised/);
  assert.equal(p.expiry, `${MT4.ticketTtlSec.value} s after approval`);
  assert.deepEqual([env.store.mt4Tickets().length, (await mockEa(env).poll()).sent], [0, false], 'no ticket, nothing sent');
  env.close();
});

test('the approval gate: a ticket or a preview is never executable; approval needs live on, a trader, and the very values previewed', async () => {
  const env = await setup();
  const { a } = await approve(env);
  assert.equal(a.status, 403, 'live execution off: previews only');
  assert.match(a.body.error, /Live execution is off/);
  assert.equal((await mockEa(env).poll()).sent, false);
  env.store.setSetting('mt4.live', { on: true });
  const bad = await approve(env, { hash: 'f'.repeat(64) });
  assert.equal(bad.a.status, 409, 'the values seen must be the values previewed');
  const ok = await approve(env);
  assert.equal(ok.a.status, 201);
  assert.equal(ok.a.body.state, 'approved');
  const ea = mockEa(env), r = await ea.poll();
  assert.equal(r.sent, true);
  assert.equal(env.mt4.status(r.ticketId).state, 'filled');
  assert.deepEqual(env.mt4.status(r.ticketId).broker, { ticket: 555, orderType: 'BUY', price: 100.03, lots: 10, error: null, message: null, protection: null });
  env.close();
});

test('a changed ticket needs a new approval: new account data, or a field altered in transit (the signature fails)', async () => {
  const env = await setup({ live: true });
  await env.hello();
  const p = (await env.call('POST', '/mt4/preview', { roundId: env.roundId })).body;
  await env.hello({ equity: 20000 }); // the account grew: the size would change
  const a = await env.call('POST', '/mt4/approve', { roundId: env.roundId, previewId: p.id, previewHash: p.hash });
  assert.equal(a.status, 409);
  assert.match(a.body.error, /changed since the preview/);
  assert.equal(a.body.preview.order.lots, '20', 'the new preview, to review and approve again');
  const t = { id: 'abc123abc123', login: LOGIN, server: SERVER, symbol: 'XOM.US', side: 'BUY', type: 'MARKET', lots: '10', deviation: '10', sl: '95.00', tp: '110.00', expires: '1', magic: '1' };
  const sig = sign(KEY, t);
  assert.notEqual(sign(KEY, { ...t, lots: '100' }), sig, 'any field changed breaks the signature');
  assert.notEqual(sign('another key', t), sig);
  env.close();
});

test('an expired ticket is never handed out, and the EA refuses one it holds too late', async () => {
  const env = await setup({ live: true });
  const { a } = await approve(env);
  env.tick((MT4.ticketTtlSec.value + 1) * 1000);
  assert.equal((await mockEa(env).poll()).sent, false);
  assert.equal(env.mt4.status(a.body.ticketId).state, 'expired');
  env.close();
});

test('account mismatch: not on the allowlist, no preview; a ticket for one account never goes to another', async () => {
  const env = await setup({ live: true, allow: false });
  await env.hello();
  const p = (await env.call('POST', '/mt4/preview', { roundId: env.roundId })).body;
  assert.equal(p.ok, false);
  assert.match(p.blocked.join(), /not on the allowlist/);
  env.store.setSetting('mt4.allowlist', [{ login: LOGIN, server: SERVER }, { login: '999', server: SERVER }]);
  const { a } = await approve(env);
  assert.equal(a.status, 201);
  assert.deepEqual(await mockEa(env, { login: '999', instance: 'other' }).poll(), { sent: false, why: 'nothing' }, 'the other account gets nothing');
  assert.equal((await mockEa(env, { server: 'Colmex-Demo', instance: 'x' }).poll()).why, 'account not on the allowlist');
  assert.equal((await mockEa(env).poll()).sent, true, 'the right account gets it');
  env.close();
});

test('duplicate delivery: two EAs at once, a restart, a repeated poll: the ticket is sent once', async () => {
  const env = await setup({ live: true });
  await approve(env);
  const [x, y] = await Promise.all([mockEa(env, { instance: 'ea-1' }).poll(), mockEa(env, { instance: 'ea-2' }).poll()]);
  assert.deepEqual([x.sent, y.sent].sort(), [false, true], 'one claims it, the other gets nothing');
  assert.equal((await mockEa(env).poll()).sent, false, 'never handed out again');
  const tid = env.store.mt4Tickets()[0];
  assert.equal((await env.call('POST', '/mt4/ea/submitting', { ticketId: tid, instance: 'ea-2' }, TOKEN)).status, 409, 'only the claimant may submit');
  assert.equal(env.store.mt4Events(tid).filter(e => e.kind === 'submitting').length, 1);
  env.close();
});

test('a rejection is reported with its error, and never retried', async () => {
  const env = await setup({ live: true });
  await approve(env);
  const r = await mockEa(env, { broker: () => ({ ok: false, error: 134, message: 'not enough money' }) }).poll();
  const s = env.mt4.status(r.ticketId);
  assert.deepEqual([s.state, s.broker.error, s.broker.message], ['rejected', 134, 'not enough money']);
  assert.equal((await mockEa(env).poll()).sent, false);
  env.close();
});

test('crash recovery: sent but the answer lost -> reconciled from MT4 orders; nothing found -> needs review, never a retry', async () => {
  const env = await setup({ live: true });
  await approve(env);
  const ea = mockEa(env), r = await ea.poll({ crashAfterSubmitting: true });
  const tid = env.store.mt4Tickets()[0];
  assert.equal(env.mt4.status(tid).state, 'submitting');
  env.tick((MT4.resultSec.value + 1) * 1000);
  assert.equal(env.mt4.status(tid).state, 'needs review', 'no answer in time: review, not retry');
  const rec = await ea.recover();
  assert.equal(rec.found.length, 1);
  const s = env.mt4.status(tid);
  assert.deepEqual([s.state, s.broker.ticket, s.broker.price], ['filled', 555, 100.03], 'found in MT4: the broker ticket and the fill');
  assert.equal(r.crashed, true);
  // a second ticket whose order never reached MT4: uncertain stays 'needs review'
  await approve(env);
  const ea2 = mockEa(env, { broker: () => ({ ok: false, lost: true }) });
  await ea2.poll({ crashAfterSubmitting: true });
  const t2 = env.store.mt4Tickets()[0];
  await ea2.recover();
  assert.equal(env.mt4.status(t2).state, 'needs review');
  assert.equal((await mockEa(env).poll()).sent, false, 'and it is never handed out again');
  env.close();
});

test('placed is not filled: an order accepted without its fill details stays "placed" until MT4 shows the fill', async () => {
  const env = await setup({ live: true });
  await approve(env);
  const ea = mockEa(env, { broker: () => ({ ok: true, ticket: 777, price: null }) }), r = await ea.poll();
  assert.equal(env.mt4.status(r.ticketId).state, 'placed');
  await env.call('POST', '/mt4/ea/reconcile', { instance: 'ea-1', found: [{ ticketId: r.ticketId, outcome: 'filled', brokerTicket: 777, openPrice: 100.05, lots: 10 }] }, TOKEN);
  assert.deepEqual([env.mt4.status(r.ticketId).state, env.mt4.status(r.ticketId).broker.price], ['filled', 100.05]);
  env.close();
});

test('the kill switch stops new submissions without touching existing orders; only the server terminal turns it off', async () => {
  const env = await setup({ live: true });
  await approve(env);
  const done = await mockEa(env).poll();
  await approve(env);
  assert.equal((await env.call('POST', '/mt4/kill', { on: true })).status, 200);
  assert.equal((await mockEa(env).poll()).sent, false);
  assert.equal(env.mt4.status(done.ticketId).state, 'filled', 'the existing order is untouched');
  assert.equal((await approve(env)).a.status, 423, 'no new approvals either');
  assert.equal((await env.call('POST', '/mt4/kill', { on: false })).status, 400);
  env.close();
});

test('the EA endpoints need the EA token; the room endpoints never see it; tokens and signatures are not logged', async () => {
  const env = await setup({ live: true });
  assert.equal((await env.call('POST', '/mt4/ea/next', { instance: 'x', login: LOGIN, server: SERVER })).status, 401);
  assert.equal((await env.call('POST', '/mt4/ea/next', { instance: 'x', login: LOGIN, server: SERVER }, 'wrong')).status, 401);
  await approve(env); await mockEa(env).poll();
  const st = (await env.call('GET', '/mt4/status')).body;
  assert.ok(!JSON.stringify(st).includes(TOKEN) && !JSON.stringify(st).includes(KEY));
  assert.ok(env.logs.every(l => !l.includes(TOKEN) && !l.includes(KEY) && !/[0-9a-f]{64}/.test(l)));
  env.close();
});

test('blocked, never bent: a minimum lot over the budget, a maximum, a stale quote, no mapping', () => {
  const terminal = { login: LOGIN, server: SERVER, currency: 'USD', equity: 10000, freeMargin: 9000, tradeAllowed: true, expertEnabled: true, terminalTradeAllowed: true, connected: true, seenAt: new Date(0).toISOString() };
  const go = (s, o = {}) => previewOrder({ round: XOM, terminal: { ...terminal, seenAt: new Date(1e6).toISOString(), specs: { 'XOM.US': { ...spec(s), quoteTime: 1e6 } } }, symbolMap: { XOM: 'XOM.US' }, allowlist: [{ login: LOGIN, server: SERVER }], magic: 1, now: 1e6, ...o });
  // market execution (Colmex): sent without stops, which the EA attaches right after the fill or closes the position
  const mk = go({ execMode: 'market' });
  assert.equal(mk.ok, true, mk.blocked.join()); assert.match(mk.stops, /right after the fill .* closes the position at once/); assert.equal(mk.order.sl, '95.00');
  assert.match(go({}).stops, /Sent with the order/);
  // the account's EA flag warns, it does not block: the broker's answer decides
  const ne = go({}, { terminal: { ...terminal, expertEnabled: false, seenAt: new Date(1e6).toISOString(), specs: { 'XOM.US': { ...spec(), quoteTime: 1e6 } } } });
  assert.equal(ne.ok, true); assert.match(ne.warnings.join(), /Expert Advisor trading as not allowed/);
  assert.match(go({ minLot: 20 }).blocked.join(), /smallest order .* over the 50.00 USD budget/);
  assert.match(go({ maxLot: 5 }).blocked.join(), /over the broker's maximum .* never cut silently/);
  assert.equal(go({ lotStep: 3 }).order.lots, '9', 'rounded down to the lot step at preview, and said so');
  assert.match(go({ lotStep: 3 }).size.note, /rounded down from 10.0000 to the lot step 3/);
  assert.match(go({}, { now: 1e6 + 300e3 }).blocked.join(), /terminal last reported/);
  assert.match(go({}, { symbolMap: {} }).blocked.join(), /No Colmex symbol is mapped for XOM/);
  assert.match(go({ tickValue: null }).blocked.join(), /did not report tickValue/);
  assert.match(go({ bid: 120, ask: 120.04 }).blocked.join(), /from the analysis price/);
});

test('HMAC-SHA256 matches RFC 4231 (the EA checks the same vector at start)', () => {
  assert.equal(createHmac('sha256', 'Jefe').update('what do ya want for nothing?').digest('hex'), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
});

test('a ticket the EA will not send is reported with its reason; after a restart the EA is told what it was sending', async () => {
  const env = await setup({ live: true });
  await approve(env);
  const n = (await env.call('POST', '/mt4/ea/next', { instance: 'ea-1', login: LOGIN, server: SERVER }, TOKEN)).body;
  assert.equal((await env.call('POST', '/mt4/ea/refused', { ticketId: n.ticket.id, instance: 'ea-2', reason: 'x' }, TOKEN)).status, 409, 'only the claimant');
  await env.call('POST', '/mt4/ea/refused', { ticketId: n.ticket.id, instance: 'ea-1', reason: 'AutoTrading is off in the terminal' }, TOKEN);
  assert.deepEqual([env.mt4.status(n.ticket.id).state, env.mt4.status(n.ticket.id).refused], ['refused by the EA', 'AutoTrading is off in the terminal']);
  await approve(env);
  const t2 = (await env.call('POST', '/mt4/ea/next', { instance: 'ea-1', login: LOGIN, server: SERVER }, TOKEN)).body.ticket;
  await env.call('POST', '/mt4/ea/submitting', { ticketId: t2.id, instance: 'ea-1' }, TOKEN);
  assert.deepEqual((await env.hello()).body.inflight, [t2.id], 'the restarted EA reconciles it first');
  env.close();
});

test('your XOM example (round b03eea80: Buy, entry 152.54, stop 146.83, target 188.50) previewed on a MOCK terminal: exact order shown, nothing sent', async () => {
  const env = await setup();
  const round = { tk: 'XOM', call: 'Buy', conv: 70, p: 152.54, ticket: { Entry: '$152.54', Stop: '$146.83', Target: '$188.50' }, tradePlan: { side: 'buy', entry: 152.54, stop: 146.83, target: 188.5, R: 5.71 }, brief: 'Is XOM a trade right now?', mode: 'trader', R: {}, debate: [] };
  const { id } = env.store.saveRound(round);
  await env.hello({}, { bid: 152.50, ask: 152.54 });
  const p = (await env.call('POST', '/mt4/preview', { roundId: id })).body;
  assert.equal(p.ok, true, p.blocked?.join(' '));
  assert.deepEqual([p.order.side, p.order.type, p.order.sl, p.order.tp, p.order.lots], ['BUY', 'MARKET', '146.83', '188.50', '8'], '50 USD / 5.71 USD a 1-share lot = 8.76 -> 8 lots on a step of 1 (mock specs)');
  assert.match(p.size.note, /rounded down from 8\.7566 to the lot step 1/);
  assert.equal(p.previewOnly, true);
  assert.equal((await env.call('POST', '/mt4/approve', { roundId: id, previewId: p.id, previewHash: p.hash })).status, 403, 'live is off: it cannot be approved');
  assert.deepEqual([env.store.mt4Tickets().length, (await mockEa(env).poll()).sent], [0, false], 'no ticket exists and no order was sent');
  env.close();
});

test('any ticker, not only XOM: an unmapped one is searched in the terminal automatically, and its candidates are shown until the owner maps it', async () => {
  const env = await setup({ map: false });
  const { id } = env.store.saveRound({ ...XOM, tk: 'NVDA', brief: 'Buy NVDA?', mode: 'trader', R: {}, debate: [] });
  await env.hello();
  const p1 = (await env.call('POST', '/mt4/preview', { roundId: id })).body;
  assert.match(p1.blocked.join(), /No Colmex symbol is mapped for NVDA/);
  const h = (await env.hello({ search: { NVDA: ['NVDA.US', 'NVDA_CFD'] } })).body;
  assert.ok(h.search.includes('NVDA'), 'the EA is asked to search for it');
  const p2 = (await env.call('POST', '/mt4/preview', { roundId: id })).body;
  assert.match(p2.blocked.join(), /The terminal has: NVDA\.US, NVDA_CFD/);
  env.store.setSetting('mt4.symbols', { NVDA: 'NVDA.US' });
  await env.hello({}, {});
  const s = env.store.setting('mt4.terminal'); s.specs = { 'NVDA.US': s.specs['XOM.US'] }; env.store.setSetting('mt4.terminal', s);
  assert.equal((await env.call('POST', '/mt4/preview', { roundId: id })).body.order.symbol, 'NVDA.US');
  env.close();
});

test('Colmex names: the owner-read list maps room tickers to valid MT4 symbols, and a name with & reports in', async () => {
  const { readFileSync } = await import('node:fs');
  const c = JSON.parse(readFileSync(new URL('../server/broker/colmex-symbols.json', import.meta.url), 'utf8'));
  const all = { ...c.us, ...c.tase };
  for (const [k, v] of Object.entries(all)) {
    assert.match(k, /^[A-Z0-9.\-]{1,12}$/, k); assert.match(v, /^[\w.#&\-]{1,30}$/, v);
    assert.equal(/\.TA$/.test(k), k in c.tase, `${k} is in the right market`);
  }
  assert.equal(all.GOOG, 'Google#'); assert.equal(all.XOM, 'Exxon#'); assert.equal(all['LUMI.TA'], 'LEUMI#');
  const env = await setup({ map: false });
  try {
    env.store.setSetting('mt4.symbols', { JNJ: 'Johnson&J#' });
    const h = await env.hello({ specs: { 'Johnson&J#': { ...spec(), quoteTime: env.now() / 1000 } } });
    assert.equal(h.status, 200);
    assert.ok(env.mt4.terminal().specs['Johnson&J#']);
  } finally { env.close(); }
});

test('all 108 Colmex symbols: the EA is asked for every one, its full report fits, and previews work at once', async () => {
  const { readFileSync } = await import('node:fs');
  const c = JSON.parse(readFileSync(new URL('../server/broker/colmex-symbols.json', import.meta.url), 'utf8')), map = { ...c.us, ...c.tase };
  const env = await setup({ map: false });
  try {
    env.store.setSetting('mt4.symbols', map);
    let h = await env.hello({ specs: {} });
    assert.equal(h.status, 200);
    const all = [...new Set(Object.values(map))];
    assert.equal(h.body.wanted.length, all.length); assert.ok(all.length >= 100);
    const specs = Object.fromEntries(all.map(s => [s, { ...spec(), quoteTime: env.now() / 1000 }]));
    h = await env.hello({ specs });
    assert.equal(h.status, 200, JSON.stringify(h.body)); assert.equal(Object.keys(env.mt4.terminal().specs).length, all.length);
    const p = (await env.call('POST', '/mt4/preview', { roundId: env.roundId })).body;
    assert.equal(p.ok, true, p.blocked.join(' ')); assert.equal(p.retry, false); assert.equal(p.order.symbol, 'Exxon#');
  } finally { env.close(); }
});

test('market execution: the EA reports how the stop went on, and the room sees it', async () => {
  const env = await setup({ live: true });
  try {
    await env.hello({}, { execMode: 'market' });
    const pv = (await env.call('POST', '/mt4/preview', { roundId: env.roundId })).body;
    assert.equal(pv.ok, true, pv.blocked.join());
    const ap = (await env.call('POST', '/mt4/approve', { roundId: env.roundId, previewId: pv.id, previewHash: pv.hash })).body;
    const t = (await env.call('POST', '/mt4/ea/next', { instance: 'ea-1', login: LOGIN, server: SERVER }, TOKEN)).body.ticket;
    assert.equal(t.id, ap.ticketId);
    await env.call('POST', '/mt4/ea/submitting', { ticketId: t.id, instance: 'ea-1' }, TOKEN);
    const r = await env.call('POST', '/mt4/ea/result', { ticketId: t.id, instance: 'ea-1', outcome: 'filled', brokerTicket: 9, orderType: 'BUY', openPrice: 100.05, lots: 10, protection: 'closed', message: 'filled, then closed: the stop could not be attached' }, TOKEN);
    assert.equal(r.status, 200);
    const st = (await env.call('GET', `/mt4/tickets/${t.id}`)).body;
    assert.equal(st.state, 'filled'); assert.equal(st.broker.protection, 'closed'); assert.match(st.broker.message, /closed/);
  } finally { env.close(); }
});

// Tel Aviv on Colmex: the analysis in shekels, the broker in agorot; the risk sized by the larger of MT4's tick value and the rate
test('Tel Aviv: shekel levels sent in agorot, risk by the larger of tick value and exchange rate', () => {
  const LEUMI = { tk: 'LUMI.TA', currency: 'ILS', call: 'Buy', conv: 70, p: 74, ticket: { Entry: '₪74.00' }, tradePlan: { side: 'buy', entry: 74, stop: 72, target: 78, R: 2 } };
  const term = { login: LOGIN, server: SERVER, company: 'Colmex', currency: 'USD', equity: 1500, freeMargin: 1400, tradeAllowed: true, expertEnabled: true, terminalTradeAllowed: true, connected: true,
    seenAt: new Date(1e6).toISOString(), specs: { 'LEUMI#': spec({ digits: 0, point: 1, tickSize: 1, tickValue: 0.01, bid: 7398, ask: 7400, stopLevel: 0, execMode: 'market', marginPerLot: 20, quoteTime: 1e6 }) } };
  const go = o => previewOrder({ round: LEUMI, terminal: term, symbolMap: { 'LUMI.TA': 'LEUMI#' }, allowlist: [{ login: LOGIN, server: SERVER }], riskPct: 1, magic: 1, now: 1e6, ...o });
  // no rate: blocked, never guessed
  const none = go({});
  assert.equal(none.ok, false);
  assert.match(none.blocked.join(' '), /exchange rate/);
  // rate 0.27 $ per ₪: 2 shekels to the stop = $0.54 a share by the rate. Colmex's tick value (0.01 per agora) gives 2.00, which is
  // the same loss in shekels (2.00 x 0.27 = 0.54): the tick value is in the share's own currency, so the rate figure sizes it
  const p = go({ fx: { rate: 0.27, source: 'test' } });
  assert.equal(p.ok, true, p.blocked.join(' '));
  assert.equal(p.order.sl, '7200');
  assert.equal(p.order.tp, '7800');
  assert.equal(p.riskBasis.used, 'exchange rate'); assert.equal(p.riskBasis.tickInOwnCurrency, true);
  assert.equal(p.order.lots, '27'); // $15 / $0.54
  // a tick value that is neither the dollar loss nor the shekel loss, and larger: it sizes the order (the cautious one)
  const odd = go({ fx: { rate: 0.27 }, terminal: { ...term, specs: { 'LEUMI#': { ...term.specs['LEUMI#'], tickValue: 0.005 } } } });
  assert.equal(odd.riskBasis.used, 'tick value'); assert.equal(odd.order.lots, '15'); // $15 / $1.00
  assert.match(p.priceNote, /agorot/);
  // a tick value that understates the loss: the rate sizes it
  const q = go({ fx: { rate: 0.27 }, terminal: { ...term, specs: { 'LEUMI#': { ...term.specs['LEUMI#'], tickValue: 0.0001 } } } });
  assert.equal(q.riskBasis.used, 'exchange rate');
  assert.equal(q.order.lots, '27'); // $15 / $0.54
  // a broker price in shekels works too; a price that fits neither unit is blocked
  const sh = go({ fx: { rate: 0.27 }, terminal: { ...term, specs: { 'LEUMI#': { ...term.specs['LEUMI#'], digits: 2, point: 0.01, tickSize: 0.01, tickValue: 0.0027, bid: 73.98, ask: 74.0 } } } });
  assert.equal(sh.ok, true, sh.blocked.join(' '));
  assert.equal(sh.order.sl, '72.00');
  assert.equal(sh.priceNote, null);
  const off = go({ fx: { rate: 0.27 }, terminal: { ...term, specs: { 'LEUMI#': { ...term.specs['LEUMI#'], bid: 1000, ask: 1002 } } } });
  assert.equal(off.ok, false);
  assert.match(off.blocked.join(' '), /shekels or in agorot/);
});

test('a US share in a US dollar account needs no rate', () => {
  const p = previewOrder({ round: XOM, terminal: { login: LOGIN, server: SERVER, currency: 'USD', equity: 10000, freeMargin: 9000, tradeAllowed: true, expertEnabled: true, terminalTradeAllowed: true, connected: true,
    seenAt: new Date(1e6).toISOString(), specs: { 'XOM.US': { ...spec(), quoteTime: 1e6 } } }, symbolMap: { XOM: 'XOM.US' }, allowlist: [{ login: LOGIN, server: SERVER }], magic: 1, now: 1e6 });
  assert.equal(p.ok, true, p.blocked.join(' '));
  assert.equal(p.riskBasis, null);
});

test('auto: a lower risk sizes smaller, never a higher one; EA 1.05 open orders and GET /mt4/auto', async () => {
  const env = await setup({ live: true });
  try {
    store1: {
      await env.hello({ openOrders: 3, positions: [{ symbol: 'XOM.US', type: 'BUY', lots: 5, magic: 1 }, { symbol: 7 }] });
      const t = env.mt4.terminal(); assert.equal(t.openOrders, 3); assert.deepEqual(t.positions.map(p => p.symbol), ['XOM.US']);
      const r = env.store.getRound(env.roundId);
      const full = env.mt4.preview(r), half = env.mt4.preview(r, { riskPct: 0.25 }), more = env.mt4.preview(r, { riskPct: 5 });
      assert.ok(half.size.lots < full.size.lots); assert.equal(more.size.lots, full.size.lots);
      const a = env.mt4.approve(r, { previewId: half.id, previewHash: half.hash, who: 'auto', riskPct: 0.25 }); assert.equal(a.order.lots, half.order.lots);
      await env.hello({ openOrders: 3, positions: [], closed: [{ ticket: 77, symbol: 'XOM.US', type: 'BUY', lots: 5, magic: 20261212, openTime: 1, openPrice: 100, closeTime: 2, closePrice: 104, profit: 20, swap: 0, commission: -1 }, { ticket: 'bad', symbol: 'X', type: 'BUY' }] });
      assert.equal(env.store.mt4ClosedSince(0).length, 1, 'closed trades kept once, bad rows dropped');
      assert.equal((await env.call('GET', '/mt4/trial')).body.started, false);
      const L = (await env.call('GET', '/mt4/learn')).body; assert.equal(L.budget.month.cap, 60); assert.deepEqual(L.lessons, []);
      const s = await env.call('GET', '/mt4/auto'); assert.equal(s.status, 200); assert.equal(s.body.on, false); assert.equal(s.body.open, 3); assert.equal(s.body.limits.maxOpen, 10); assert.equal(s.body.ai.budget.day.cap, 4);
    }
  } finally { env.close(); }
});

test('auto switch from the room: on needs the account number, off needs nothing, bad bodies refused', async () => {
  const env = await setup({ live: true });
  try {
    assert.equal((await env.call('POST', '/mt4/auto', { on: 'yes' })).status, 400);
    assert.equal((await env.call('POST', '/mt4/auto', { on: true })).status, 400, 'no account number');
    assert.equal((await env.call('POST', '/mt4/auto', { on: true, account: '999' })).status, 400, 'wrong account number');
    const on = await env.call('POST', '/mt4/auto', { on: true, account: LOGIN });
    assert.equal(on.status, 200); assert.equal(on.body.on, true); assert.match(env.store.setting('auto').by, /room/);
    const off = await env.call('POST', '/mt4/auto', { on: false });
    assert.equal(off.status, 200); assert.equal(off.body.on, false);
  } finally { env.close(); }
});

test('found before the 3-month run: one preview is one order (a double click on Approve is refused)', async () => {
  const env = await setup({ live: true });
  try {
    await env.hello();
    const p = (await env.call('POST', '/mt4/preview', { roundId: env.roundId })).body, body = { roundId: env.roundId, previewId: p.id, previewHash: p.hash };
    assert.equal((await env.call('POST', '/mt4/approve', body)).status, 201);
    const twice = await env.call('POST', '/mt4/approve', body);
    assert.equal(twice.status, 409); assert.match(twice.body.error, /already approved/);
  } finally { env.close(); }
});

test('EA 1.10 fetch: only Maya addresses, signed in hello, the answer kept once', async () => {
  const env = await setup();
  try {
    const { createHmac } = await import('node:crypto'), { fetchCanonical } = await import('../server/broker/mt4.js');
    assert.equal(env.mt4.wantFetch('https://evil.example/x').ok, false);
    assert.equal(env.mt4.wantFetch('https://maya.tase.co.il/a b').ok, false);
    const w = env.mt4.wantFetch('https://mayaapi.tase.co.il/api/report/filter?companyId=604'); assert.ok(w.ok);
    const h = (await env.hello()).body; assert.equal(h.fetch.length, 1);
    const f = h.fetch[0]; assert.equal(f.id, w.id); assert.equal(f.signature, createHmac('sha256', KEY).update(fetchCanonical(f)).digest('hex'));
    assert.equal((await env.call('POST', '/mt4/ea/fetched', { id: 'nope', status: 200, body: 'x' }, TOKEN)).status, 409);
    assert.equal((await env.call('POST', '/mt4/ea/fetched', { id: f.id, status: 200 }, TOKEN)).status, 400);
    assert.equal((await env.call('POST', '/mt4/ea/fetched', { id: f.id, status: 200, body: '{"a":1}' }, TOKEN)).status, 200);
    assert.equal(env.mt4.fetched(f.id).body, '{"a":1}'); assert.equal((await env.hello()).body.fetch.length, 0);
    assert.equal((await env.call('POST', '/mt4/ea/fetched', { id: f.id, status: 200, body: 'again' }, TOKEN)).status, 409);
  } finally { await env.close(); }
});

test('brokerLots: Colmex\'s real minimum and step replace the terminal\'s for Tel Aviv shares; sizing follows', async () => {
  const { brokerLots } = await import('../server/broker/mt4.js');
  const S = brokerLots({ 'LEUMI#': spec({ minLot: 1, lotStep: 1 }), 'UPS#': spec({ minLot: 10, lotStep: 1 }), 'X#': null });
  assert.equal(S['LEUMI#'].minLot, 48); assert.equal(S['LEUMI#'].lotStep, 2); assert.equal(S['UPS#'].minLot, 10); assert.equal(S['X#'], null);
  assert.equal(brokerLots({ 'A#': spec({ minLot: 1, lotStep: 1, contractSize: 2 }) }, { 'A#': { min: 48, step: 2 } })['A#'].minLot, 24);
  const env = await setup();
  try { await env.hello({ specs: { 'XOM.US': spec({ minLot: 1, lotStep: 1 }), 'LEUMI#': spec({ minLot: 1, lotStep: 1 }) } });
    assert.equal(env.mt4.terminal().specs['LEUMI#'].minLot, 48); assert.equal(env.mt4.terminal().specs['XOM.US'].minLot, 1);
  } finally { env.close(); }
});
