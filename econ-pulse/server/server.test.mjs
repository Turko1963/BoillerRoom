import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { parseFeed } from './rss.mjs';
import { validate } from './facts.mjs';
import { createEconPulse } from './index.mjs';
import { zoned, sessions, createCalendar } from './calendar.mjs';
import { weather, curve, links, history } from './insights.mjs';
import { rsiSeries, analyze, sheetRows } from './markets.mjs';

const feed = { id: 't', name: 'T', lang: 'en', weight: 1, url: '' };
const now = new Date().toUTCString();
const rss = items => `<rss><channel>${items}</channel></rss>`;
const item = (t, link, d = '') => `<item><title>${t}</title><link>${link}</link><description>${d}</description><pubDate>${now}</pubDate></item>`;

test('parses CDATA, double-escaped entities and markup; drops unsafe links', () => {
  const r = parseFeed(rss(item('<![CDATA[A & B]]>', 'https://x.com/a?mod=rss', '&lt;p&gt;up 5% &amp;#8226; now&lt;/p&gt;') + item('bad', 'javascript:alert(1)')), feed);
  assert.equal(r.length, 1);
  assert.equal(r[0].title, 'A & B'); assert.equal(r[0].summary, 'up 5% • now'); assert.equal(r[0].url, 'https://x.com/a');
});

test('rejects a fact with a number the story does not have', () => {
  const story = { title: 'Claims rose to 188,000', summary: '' };
  const fact = { en: 'Claims rose to 188,000.', he: 'התביעות עלו ל-188,000.', figure: '188,000', direction: 'Up', topic: 'economy', importance: 70, duplicate_of: '' };
  assert.equal(validate(fact, story).direction, 'up');
  assert.equal(validate({ ...fact, he: 'התביעות עלו ל-198,000.' }, story), null);
  assert.equal(validate({ ...fact, he: 'no hebrew' }, story), null);
});

for (const provider of ['claude', 'gemini']) test(`full round with ${provider}: feed, duplicates, low importance, API`, async t => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, init);
    if (String(url) === 'https://feed.test/') return new Response(rss(item('Rate 5%', 'https://x.com/1') + item('Rate is 5%', 'https://x.com/2') + item('Ten tips', 'https://x.com/3') + item('Oil 9%', 'https://x.com/4')));
    const { stories } = JSON.parse(provider === 'claude' ? JSON.parse(init.body).messages[0].content : JSON.parse(init.body).contents[0].parts[0].text);
    const first = stories.find(s => s.title === 'Rate 5%').id;
    const items = stories.map(s => ({ id: s.id, en: s.title, he: 'עובדה', figure: '', direction: 'none', topic: 'rates', importance: s.title === 'Ten tips' ? 5 : 80, duplicate_of: s.title === 'Rate is 5%' ? first : '' }));
    items.find(i => i.en === 'Oil 9%').en = 'Oil 12%';
    const text = JSON.stringify({ items });
    return Response.json(provider === 'claude' ? { content: [{ type: 'text', text }] } : { candidates: [{ content: { parts: [{ text }] } }] });
  };
  const app = createEconPulse({ provider, apiKey: 'k', model: 'm', markets: { refresh: async () => {}, list: () => [], health: {} }, calendar: { refresh: async () => {}, upcoming: () => [], health: {} }, feeds: [{ ...feed, url: 'https://feed.test/' }], dataFile: `/tmp/econ-test-${process.pid}-${provider}.json` });
  await app.start(); t.after(app.stop);
  const srv = createServer(app.handler).listen(0, '127.0.0.1'); t.after(() => srv.close());
  await new Promise(r => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const snap = await (await fetch(base + '/api/econ/feed')).json();
  assert.deepEqual(snap.items.map(i => i.en), ['Rate 5%']);
  assert.equal((await (await fetch(base + '/api/econ/pulse')).json()).top.length, 1);
  assert.equal((await fetch(base + '/..%2fpackage.json')).status, 404);
  assert.equal((await fetch(base + '/%')).status, 400);
});

test('RSI matches the published 14-day worked example', () => {
  const c = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.00];
  const r = rsiSeries(c); assert.ok(Math.abs(r[0] - 70.5) < .2 && Math.abs(r[1] - 66.3) < .2, String(r));
});

test('finds extremes and stays quiet without them', () => {
  const now = Date.now(), pts = f => Array.from({ length: 800 }, (_, i) => [new Date(now - (799 - i) * 864e5).toISOString().slice(0, 10), f(i)]);
  const rise = analyze('SPX', pts(i => 1000 + 10 * Math.sin(i) + (i > 785 ? (i - 785) * 30 : 0)), now), kinds = rise.signals.map(s => s.kind);
  assert.ok(['overbought', 'high', 'streak'].every(k => kinds.includes(k)), kinds.join());
  assert.equal(rise.pos, 1); assert.equal(rise.spark.length, 128);
  assert.equal(analyze('SPX', pts(i => 1000 + 10 * Math.sin(i * .9)), now).signals[0].kind, 'calm');
  assert.equal(analyze('SPX', pts(i => 100 + i).slice(0, 780), now), null, 'old data is not shown');
});

test('Google sheet rows: range position, and broken cells are dropped', () => {
  const r = sheetRows([['NASDAQ:NVDA', 'Nvidia', 'אנבידיה', 199, 1.2, 200, 100], ['X:Y', 'Y', 'Y', '#N/A', 1, 2, 1]]);
  assert.equal(r.length, 1); assert.equal(r[0].signals[0].kind, 'high'); assert.equal(r[0].url, 'https://www.google.com/finance/quote/NVDA:NASDAQ');
});

test('time zones, including daylight saving', () => {
  assert.equal(new Date(zoned('2027-01-27', '14:00', 'America/New_York')).toISOString(), '2027-01-27T19:00:00.000Z');
  assert.equal(new Date(zoned('2027-07-28', '14:00', 'America/New_York')).toISOString(), '2027-07-28T18:00:00.000Z');
  assert.equal(new Date(zoned('2027-01-04', '16:00', 'Asia/Jerusalem')).toISOString(), '2027-01-04T14:00:00.000Z');
});

test('exchange sessions skip weekends and holidays, and close early when due', () => {
  const x = (id, iso) => sessions(Date.parse(iso)).find(e => e.id === id).sessions, on = (l, iso) => l.some(([a, b]) => a <= Date.parse(iso) && Date.parse(iso) < b);
  assert.ok(!on(x('NYSE', '2027-01-01T16:00Z'), '2027-01-01T16:00Z')); assert.ok(on(x('NYSE', '2027-01-04T16:00Z'), '2027-01-04T16:00Z'));
  assert.ok(on(x('TASE', '2027-01-01T09:00Z'), '2027-01-01T09:00Z')); assert.ok(!on(x('TASE', '2027-01-01T12:30Z'), '2027-01-01T12:30Z'));
  assert.ok(!on(x('NYSE', '2027-11-26T18:30Z'), '2027-11-26T18:30Z')); assert.ok(!on(x('TSE', '2027-01-04T03:00Z'), '2027-01-04T03:00Z'), 'lunch break');
});

test('calendar: next event and order', () => {
  const e = createCalendar({ sources: {} }).upcoming(Date.parse('2027-01-01T07:00Z'));
  assert.equal(e[0].id, 'boi-2027-01-04'); assert.ok(e.every((x, i) => !i || e[i - 1].ts <= x.ts));
});

test('insights: stress rises in a storm, curve spread, correlation, history', () => {
  const day = i => new Date(Date.UTC(2023, 0, 2) + i * 864e5).toISOString().slice(0, 10), N = 900, mk = f => Array.from({ length: N }, (_, i) => [day(i), f(i)]);
  const calm = { SPX: mk(i => 1000 + i + Math.sin(i)), VIX: mk(i => 12 + Math.sin(i)) }, storm = { SPX: mk(i => i < 860 ? 1000 + i + Math.sin(i) : 1860 - (i - 860) * 15 + (i % 2) * 90), VIX: mk(i => i < 860 ? 12 + Math.sin(i) : 50) };
  assert.ok(weather(storm).value > 85, String(weather(storm).value)); assert.ok(weather(storm).value > weather(calm).value);
  const c = curve([['2026-01-02', [4, 4, 4, 4, 4, 4, 4, 4, 4.5, 5, 5]], ['2027-01-02', [5, 5, 5, 5, 5, 5, 5, 5, 4.8, 5, 5]]]); assert.equal(c.spread, -20); assert.match(c.en, /inverted/);
  const A = { SPX: { code: 'A' }, VIX: { code: 'B' }, BTC: { code: 'C' }, ETH: { code: 'D' } }, w = i => 100 + 5 * Math.sin(i * 1.3) + 3 * Math.sin(i * .7);
  const l = links({ SPX: mk(w), VIX: mk(i => 10000 / w(i)), BTC: mk(i => w(i) * 2), ETH: mk(i => 100 + Math.cos(i * 2.1)) }, A), r = (a, b) => l.edges.find(e => e.a === a && e.b === b).r;
  assert.equal(r(0, 1), -1); assert.equal(r(0, 2), 1);
  const h = history({ SPX: mk(i => day(i) === '2024-01-02' ? 1100 : 1000) }, Date.UTC(2027, 0, 1)); assert.equal(h.figure, '10.0%');
});
