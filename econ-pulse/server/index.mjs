import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, extname, normalize, sep } from 'node:path';
import { FEEDS } from './feeds.mjs';
import { fetchFeed } from './rss.mjs';
import { writeFacts } from './facts.mjs';
import { createMarkets } from './markets.mjs';
import { createCalendar, sessions } from './calendar.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const HOUR = 3600e3, KEEP = 120, BATCH = 10, MIN_IMPORTANCE = 30, MAX_TRIES = 2;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

/**
 * createEconPulse() returns { handler, start, stop, snapshot }.
 * handler(req, res) answers /api/econ/feed, /api/econ/stream, /api/econ/health and the widget files.
 */
export function createEconPulse(options = {}) {
  const env = process.env;
  const gemini = !env.ANTHROPIC_API_KEY && !!env.GEMINI_API_KEY;
  const cfg = {
    provider: gemini ? 'gemini' : 'claude', apiKey: env.ANTHROPIC_API_KEY || env.GEMINI_API_KEY || '',
    model: gemini ? env.GEMINI_MODEL || 'gemini-3.5-flash-lite' : env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
    sheet: { key: env.GOOGLE_API_KEY, id: env.GOOGLE_SHEET_ID },
    pollSeconds: Math.max(60, Number(env.POLL_SECONDS) || 180),
    maxPerDay: Number(env.MAX_ITEMS_PER_DAY) || 600,
    origins: (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
    dataFile: join(ROOT, 'data', 'cache.json'), feeds: FEEDS, maxAgeHours: 36, ...options,
  };
  const feeds = cfg.feeds.filter(f => f.enabled !== false);
  const markets = cfg.markets ?? createMarkets({ sheet: cfg.sheet });
  const calendar = cfg.calendar ?? createCalendar();
  const raw = new Map(), tries = new Map(), health = new Map(), clients = new Set();
  let facts = new Map(), skipped = new Map(), spent = { day: '', n: 0 }, updatedAt = 0, timer, beat, last = '', lastError = '', running = false;

  const maxAge = s => (feeds.find(f => f.id === s.feed)?.maxAgeHours ?? cfg.maxAgeHours) * HOUR;
  const fresh = s => Date.now() - s.ts < maxAge(s);

  function snapshot() {
    let items;
    if (cfg.apiKey) {
      items = [...facts.values()].filter(fresh);
    } else { // no translator: original headlines, each in its own language
      const seen = new Set();
      items = [...raw.values()].filter(s => fresh(s) && !seen.has(s.title) && seen.add(s.title)).map(s => ({
        id: s.id, en: s.lang === 'en' ? s.title : '', he: s.lang === 'he' ? s.title : '', figure: '', direction: 'none',
        topic: /^(globes|themarker|ynet)/.test(s.feed) ? 'israel' : s.feed === 'coindesk' ? 'crypto' : 'economy', importance: 50, url: s.url, source: s.source, ts: s.ts, feed: s.feed, weight: s.weight }));
    }
    items.sort((a, b) => b.ts - a.ts);
    items = items.slice(0, KEEP);
    const score = i => i.importance * i.weight * Math.pow(0.5, (Date.now() - i.ts) / (14 * HOUR)) * (i.figure ? 1.1 : 1);
    const lead = [...items].sort((a, b) => score(b) - score(a)).slice(0, 7).map(i => i.id);
    return { updatedAt, translated: !!cfg.apiKey, lead, items: items.map(({ feed, weight, ...i }) => i), assets: markets.list(items), ...(markets.insights?.() ?? {}), events: calendar.upcoming(), exchanges: sessions() };
  }

  function broadcast() {
    const snap = snapshot(), key = JSON.stringify([snap.lead, snap.items.map(i => i.id), snap.items.map(i => i.also?.length), snap.assets.map(a => [a.price, a.related]), snap.weather?.value, snap.events[0]?.id]);
    const event = key === last ? `event: tick\ndata: ${updatedAt}\n\n` : `event: feed\ndata: ${JSON.stringify(snap)}\n\n`;
    last = key;
    for (const c of clients) c.write(event);
  }

  async function save() {
    await mkdir(dirname(cfg.dataFile), { recursive: true });
    await writeFile(cfg.dataFile + '.tmp', JSON.stringify({ facts: [...facts.values()], skipped: [...skipped], spent, updatedAt }));
    await rename(cfg.dataFile + '.tmp', cfg.dataFile);
  }

  async function translate() {
    const day = new Date().toISOString().slice(0, 10);
    if (spent.day !== day) spent = { day, n: 0 };
    const queue = [...raw.values()].filter(s => fresh(s) && !facts.has(s.id) && !skipped.has(s.id)).sort((a, b) => b.ts - a.ts);
    while (queue.length && spent.n < cfg.maxPerDay) {
      const batch = queue.splice(0, Math.min(BATCH, cfg.maxPerDay - spent.n));
      spent.n += batch.length;
      const recent = [...facts.values()].sort((a, b) => b.ts - a.ts).slice(0, 50);
      const result = await writeFacts(batch, recent, cfg);
      for (const s of batch) {
        const f = result.get(s.id);
        if (!f) { // failed the number check: try once more on the next round, then leave it out
          const n = (tries.get(s.id) ?? 0) + 1;
          tries.set(s.id, n);
          if (n >= MAX_TRIES) skipped.set(s.id, s.ts);
          continue;
        }
        const { duplicateOf, ...fact } = f;
        const dup = duplicateOf && duplicateOf !== s.id && (facts.has(duplicateOf) || result.get(duplicateOf));
        if (dup && facts.has(duplicateOf)) { // the same event from another source: count it as confirmation
          const o = facts.get(duplicateOf); if (o.source !== s.source && !o.also?.includes(s.source)) (o.also ??= []).push(s.source);
        }
        if (dup || fact.importance < MIN_IMPORTANCE) { skipped.set(s.id, s.ts); continue; }
        facts.set(s.id, { id: s.id, ...fact, url: s.url, source: s.source, ts: s.ts, feed: s.feed, weight: s.weight });
      }
      updatedAt = Date.now();
      broadcast();
    }
  }

  async function poll() {
    if (running) return;
    running = true;
    try {
      let ok = 0;
      const market = Promise.all([markets.refresh(), calendar.refresh()]);
      await Promise.all(feeds.map(async f => {
        try {
          const items = await fetchFeed(f);
          for (const i of items ?? []) if (!raw.has(i.id)) raw.set(i.id, i);
          health.set(f.id, { ok: true, at: Date.now() }); ok++;
        } catch (e) { health.set(f.id, { ok: false, at: Date.now(), error: e.message }); }
      }));
      for (const m of [raw, facts]) for (const [id, s] of m) if (!fresh(s)) m.delete(id);
      for (const [id, ts] of skipped) if (Date.now() - ts > 120 * HOUR) { skipped.delete(id); tries.delete(id); }
      await market;
      if (ok) updatedAt = Date.now();
      lastError = '';
      if (ok) broadcast(); // market data and known facts first, new facts as they are written
      if (cfg.apiKey) await translate();
      if (ok) broadcast();
      await save();
    } catch (e) { lastError = e.message; console.error('[econ-pulse]', e.message); }
    finally { running = false; }
  }

  async function start() {
    try {
      const c = JSON.parse(await readFile(cfg.dataFile, 'utf8'));
      facts = new Map(c.facts.map(f => [f.id, f])); skipped = new Map(c.skipped); spent = c.spent; updatedAt = c.updatedAt;
    } catch { /* first run */ }
    timer = setInterval(poll, cfg.pollSeconds * 1000);
    beat = setInterval(() => { for (const c of clients) c.write(': keep-alive\n\n'); }, 25000);
    await poll();
  }
  function stop() { clearInterval(timer); clearInterval(beat); for (const c of clients) c.end(); clients.clear(); }

  async function handler(req, res, next) {
    const path = decodePath(req.originalUrl ?? req.url);
    const origin = req.headers.origin;
    if (origin && cfg.origins.includes(origin)) { res.setHeader('access-control-allow-origin', origin); res.setHeader('vary', 'origin'); }
    const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' }); res.end(JSON.stringify(body)); };
    if (path === null) return json(400, { error: 'bad request' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return next ? next() : json(405, { error: 'method not allowed' });

    if (path === '/api/econ/feed') return json(200, snapshot());
    if (path === '/api/econ/health') return json(200, { updatedAt, lastError, model: cfg.apiKey ? cfg.model : null, today: spent, feeds: Object.fromEntries(health), markets: markets.health, calendar: calendar.health });
    if (path === '/api/econ/pulse') { // small summary for a button or badge in your app
      const s = snapshot();
      return json(200, { updatedAt, weather: s.weather && { value: s.weather.value, key: s.weather.key, word: s.weather.word }, next: s.events[0] ?? null,
        top: [...s.items.filter(i => i.importance >= 80).map(i => ({ id: i.id, ts: i.ts, en: i.en, he: i.he })), ...s.assets.filter(a => a.signals[0].severity >= 70).map(a => ({ id: `${a.id}-${a.signals[0].kind}-${a.asOf}`, ts: Date.parse(a.asOf), en: a.signals[0].en, he: a.signals[0].he }))].slice(0, 30) });
    }
    if (path === '/api/econ/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
      res.write(`event: feed\ndata: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    const file = normalize(join(PUBLIC, path === '/' && !next ? 'index.html' : path));
    if (file.startsWith(PUBLIC + sep) && TYPES[extname(file)]) {
      try {
        const body = await readFile(file);
        // Fonts and the script are safe to load from your app's domain.
        if (extname(file) !== '.html') res.setHeader('access-control-allow-origin', '*');
        res.writeHead(200, { 'content-type': TYPES[extname(file)], 'cache-control': extname(file) === '.woff2' ? 'public, max-age=31536000' : 'no-cache' });
        return res.end(body);
      } catch { /* not ours */ }
    }
    return next ? next() : json(404, { error: 'not found' });
  }
  return { handler, start, stop, snapshot };
}

function decodePath(url) { try { return decodeURIComponent(new URL(url, 'http://x').pathname); } catch { return null; } }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = createEconPulse(), port = Number(process.env.PORT) || 8787;
  createServer(app.handler).listen(port, () => {
    console.log(`Econ Pulse: http://localhost:${port}`);
    if (!process.env.ANTHROPIC_API_KEY && !process.env.GEMINI_API_KEY) console.log('No Claude or Gemini key: showing original headlines, without the two-language facts.');
  });
  app.start();
}
