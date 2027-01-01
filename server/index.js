// Entry point: reads config from the environment and starts the server.
import { createApp } from './app.js';
import { openStore } from './store/db.js';
import * as demoMarket from './market/demo.js';
import * as liveMarket from './market/live.js';
import { evaluate } from './engine/scoreboard.js';
import { gradeSignals, clockScan, ruleStats, demotedRules } from './engine/signals.js';
import { paperStep, paperSummary } from './engine/paper.js';
import { scan, settingsOf } from './engine/scanner.js';
import { openScan } from './engine/scanplus.js';
import { gradeReviews } from './engine/scanreview.js';
import { listUniverses, universeFor } from './universes/index.js';
import { feature } from './features.js';
import { existsSync } from 'node:fs';

// Optional .env file (see .env.example). Real environment variables win.
if (existsSync('.env')) process.loadEnvFile('.env');

const MARKETS = { live: liveMarket, demo: demoMarket };

const PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH || 'data/boilerroom.db';
const MARKET = process.env.MARKET_PROVIDER || 'live';

const market = MARKETS[MARKET];
if (!market) {
  console.error(`Unknown MARKET_PROVIDER "${MARKET}". Available: ${Object.keys(MARKETS).join(', ')}`);
  process.exit(1);
}

const store = openStore(DB_PATH);
// the broker link (cTrader demo) when its keys are in .env; the position manager checks open trades every 5 minutes
// BROKER=paper: the same rules filled on real prices, in its own database (data/paper.db), so the demo weeks
// can start before cTrader approves the app. BROKER=ctrader: the cTrader account (needs the CTRADER_* keys).
let broker = null;
// the broker link is on hold (the Trade plan tab replaces it): off unless BROKER=paper or BROKER=ctrader
const BROKER = process.env.BROKER || 'off';
if (MARKET === 'live' && (BROKER === 'paper' || (BROKER === 'ctrader' && process.env.CTRADER_CLIENT_ID))) {
  const [{ createBroker, marketOpen }, yahoo] = await Promise.all([import('./broker/service.js'), import('./data/yahoo.js')]);
  const opts = { earningsFor: async t => (await yahoo.summary(t))?.earningsDate ?? null, benchHistory: () => market.history('^GSPC', 'stock') };
  if (BROKER === 'paper') {
    const { createPaperClient } = await import('./broker/paper.js');
    const paperStore = openStore(process.env.PAPER_DB_PATH || DB_PATH.replace(/[^/]+$/, 'paper.db'));
    broker = createBroker({ store: paperStore, client: createPaperClient({ store: paperStore, quote: k => market.quote(k, 'stock'), isOpen: marketOpen }), ...opts });
  } else broker = createBroker({ store, ...opts });
  console.log(`[broker] ${BROKER === 'paper' ? 'paper broker (real prices, no orders leave the server)' : 'cTrader ' + (process.env.CTRADER_ENV || 'demo')}`);
  setInterval(() => broker.tick().catch(e => console.warn('[broker]', e.message)), 5 * 60e3).unref();
}
// the MT4 bridge (Colmex): only with MT4_BRIDGE=on and both keys in .env (MT4_EA_TOKEN, MT4_TICKET_KEY). It sends nothing
// itself; the EA in the owner's terminal does, after approval, with live execution turned on by the owner (npm run mt4).
let mt4 = null;
if (process.env.MT4_BRIDGE === 'on') {
  if (!process.env.MT4_EA_TOKEN || !process.env.MT4_TICKET_KEY) console.warn('[mt4] MT4_BRIDGE=on but MT4_EA_TOKEN or MT4_TICKET_KEY is missing: the bridge stays off (npm run mt4 -- keys)');
  else { const { createMt4Bridge } = await import('./broker/mt4.js'); mt4 = createMt4Bridge({ store, secrets: { eaToken: process.env.MT4_EA_TOKEN, ticketKey: process.env.MT4_TICKET_KEY } });
    { const { applyOwnerDecisions } = await import('./engine/autotrade.js'), { readFileSync } = await import('node:fs');
      const ids = applyOwnerDecisions(store, JSON.parse(readFileSync(new URL('./engine/owner-decisions.json', import.meta.url), 'utf8')), { equity: store.setting('mt4.terminal')?.equity ?? null });
      if (ids.length) console.log(`[auto] owner decision applied: ${ids.join(', ')}; automatic trading ${store.setting('auto')?.on ? 'ON' : 'off'}`); }
    console.log(`[mt4] bridge on; live execution ${store.setting('mt4.live')?.on ? 'ON' : 'off'}; kill switch ${store.setting('mt4.kill')?.on ? 'ON' : 'off'}`); }
}
// The economy screen (Econ Pulse): its own dependency-free server, mounted inside ours. On unless ECON=off.
// It polls the news feeds and market sources every few minutes and, with ANTHROPIC_API_KEY set, writes each
// story as a short fact in Hebrew and English with the cheapest model. MAX_ITEMS_PER_DAY caps what that costs.
let econ = null;
if (feature('econ')) {
  const { createEconPulse } = await import('../econ-pulse/server/index.mjs');
  const { createMarkets, LOADERS } = await import('../econ-pulse/server/markets.mjs');
  // Tel Aviv's own index, from the Yahoo client this repo already keeps in working order. The screen's
  // other prices come from the primary source for each (Cboe, the Treasury, the ECB, Bank of Israel).
  const ta35 = { id: 'yahoo-ta35', name: 'Yahoo Finance', minutes: 30, load: async () => {
    const { chart } = await import('./data/yahoo.js');
    const { candles } = await chart('TA35.TA', '2y');
    return { TA35: candles.filter(k => k.c > 0).map(k => [new Date(k.t).toISOString().slice(0, 10), k.c]) };
  } };
  econ = createEconPulse({ markets: createMarkets({ sheet: { key: process.env.GOOGLE_API_KEY, id: process.env.GOOGLE_SHEET_ID }, loaders: [...LOADERS, ta35] }) });
  econ.start().catch(e => console.warn('[econ-pulse]', e.message));
  console.log(`[econ-pulse] economy screen on at /economy (${process.env.ANTHROPIC_API_KEY ? 'Claude' : process.env.GEMINI_API_KEY ? 'Gemini' : 'no key: source headlines only'})`);
}
const app = createApp({ store, market, broker, mt4, econ });
// the MT4 position manager (EA 1.07): every 5 minutes, the plan's protective moves for BackStage's open positions
if (mt4 && market.history) {
  const { planFor } = await import('./engine/mt4manage.js');
  setInterval(() => mt4.manage({ history: tk => market.history(tk, 'stock'), planFor }).catch(e => console.warn('[mt4] manage:', e.message)), 5 * 60e3).unref();
}
// an owner's one-off resend (server/engine/owner-decisions.json, "resend": ticket id): once, 40 s after start (the EA reports first)
if (mt4) setTimeout(async () => {
  const { readFileSync } = await import('node:fs'), done = store.setting('auto.decisions') || [];
  for (const d of JSON.parse(readFileSync(new URL('./engine/owner-decisions.json', import.meta.url), 'utf8'))) {
    if (!d?.id || !d.resend || done.includes(d.id)) continue;
    store.setSetting('auto.decisions', [...(store.setting('auto.decisions') || []), d.id]);
    try { const t = await app.locals.resend(d.resend, `owner (${d.by || 'decision'})`); console.log(`[mt4] owner resend ${d.id}: ticket ${t.id || t.ticketId || '?'} approved`); }
    catch (e) { console.warn(`[mt4] owner resend ${d.id} not sent: ${e.message}`); }
  }
}, 40e3).unref();
const server = app.listen(PORT, HOST, () => {
  console.log(`Boiler Room listening on http://${HOST}:${PORT} (market: ${market.name}, db: ${DB_PATH})`);
});

// grade calls whose holding period has passed: a minute after start, then every 30 minutes
const grade = () => evaluate({ store, market }).then(r => r.graded && console.log(`[scoreboard] graded ${r.graded} call(s)`)).catch(e => console.warn('[scoreboard]', e.message));
setTimeout(grade, 60e3).unref();
setInterval(grade, 30 * 60e3).unref();

// the signal log's clock (live market only; SIGNAL_SCANS=off stops it): grade due signals every 30 minutes, and scan every
// universe every 4 hours. No AI and no paid source: Yahoo's free daily data. Only completed sessions are logged.
if (market.name === 'live' && market.scanSources && process.env.SIGNAL_SCANS !== 'off') {
  const gradeS = () => gradeSignals({ store, market }).then(r => (r.graded || r.noData) && console.log(`[signals] graded ${r.graded}, no data ${r.noData}`)).catch(e => console.warn('[signals]', e.message));
  const tick = () => clockScan({ store, market, scan, universes: listUniverses().map(u => universeFor(u.id)), demotedFrom: () => demotedRules(ruleStats(store.gradedSignals())) })
    .then(r => console.log('[signals]', r.map(x => x.error ? `${x.universe}: ${x.error}` : `${x.universe}: +${x.logged}`).join(', '))).catch(e => console.warn('[signals]', e.message))
    // then the paper account: fills, exits and snapshots for every completed session not yet processed (paper only)
    .then(() => paperStep({ store, market })).then(r => { if (r?.dates) console.log(`[paper] ${r.dates} session(s): ${r.fills.length} fill(s), ${r.exits.length} exit(s), ${r.skips.length} skip(s)\n${paperSummary(store, 'day').text}`); })
    .catch(e => console.warn('[paper]', e.message));
  // the scan after each open (US and Tel Aviv, from each exchange's own session): the Colmex list, with the account applied;
  // the ideas worth a look go to the room's alerts. Every 5 minutes; it runs once a market a day. SCAN_ALERTS=off stops it.
  if (process.env.SCAN_ALERTS !== 'off') {
    const cx = universeFor('colmex');
    const opens = () => market.fx('ILS', 'USD').catch(() => null).then(fx => openScan({ store, market, scan, universe: cx, settings: settingsOf(), ilsUsd: fx?.rate ?? null, demoted: demotedRules(ruleStats(store.gradedSignals())) }))
      .then(async r => { if (!r.length) return; console.log('[open scan]', r.map(x => `${x.market}: ${x.names} names, ${x.alerts} alert(s)`).join(', '));
        // then the auto-trader (off unless npm run mt4 -- auto on): AI review within $1 a day, Rules debate, the bridge's limits
        if (mt4) for (const x of r) await app.locals.autoRun({ market: x.market, out: x.out, alerts: x.found }).catch(e => console.warn('[auto]', e.message)); })
      .catch(e => console.warn('[open scan]', e.message));
    let scanning = false; // a slow scan (the data source timing out) must not start a second one beside it
    if (cx) setInterval(() => { if (scanning) return; scanning = true; opens().finally(() => { scanning = false; }); }, 5 * 60e3).unref();
    // an owner's one-off re-scan of a market now (owner-decisions.json, "rescan": "US" or "TASE"), once, a minute after start
    if (cx && mt4) setTimeout(async () => {
      const { readFileSync } = await import('node:fs');
      for (const d of JSON.parse(readFileSync(new URL('./engine/owner-decisions.json', import.meta.url), 'utf8'))) {
        if (!d?.id || !['US', 'TASE'].includes(d.rescan) || (store.setting('auto.decisions') || []).includes(d.id)) continue;
        store.setSetting('auto.decisions', [...(store.setting('auto.decisions') || []), d.id]);
        try { const fx = await market.fx('ILS', 'USD').catch(() => null);
          const r = await openScan({ store, market, scan, universe: cx, settings: settingsOf(), ilsUsd: fx?.rate ?? null, demoted: demotedRules(ruleStats(store.gradedSignals())), force: [d.rescan] });
          const x = r.find(y => y.market === d.rescan);
          if (!x) { console.warn(`[open scan] owner re-scan ${d.id}: the ${d.rescan} session is not open`); continue; }
          console.log(`[open scan] owner re-scan ${d.id}: ${x.market}: ${x.names} names, ${x.alerts} alert(s)`);
          await app.locals.autoRun({ market: x.market, out: x.out, alerts: x.found });
        } catch (e) { console.warn(`[open scan] owner re-scan ${d.id}:`, e.message); }
      }
    }, 60e3).unref();
  }
  // the AI reviews' picks, graded like the signals
  { const { gradeFunnel } = await import('./engine/funnel.js');
    setInterval(() => gradeFunnel({ store, market }).then(r => r.graded && console.log(`[funnel] graded ${r.graded} row(s)`)).catch(e => console.warn('[funnel]', e.message)), 30 * 60e3).unref(); }
  // the notebook: lessons for newly closed trades every hour; the weekly review on Saturdays (both markets closed)
  if (mt4) setInterval(() => app.locals.learn({ weekly: new Date().getUTCDay() === 6 }).then(r => (r.written || r.weekly?.done) && console.log(`[learn] ${r.written} lesson(s)${r.weekly?.done ? ', weekly review ' + r.weekly.week : ''}`)).catch(e => console.warn('[learn]', e.message)), 3600e3).unref();
  setInterval(() => gradeReviews({ store, market }).then(r => r.graded && console.log(`[reviews] graded ${r.graded} pick(s)`)).catch(e => console.warn('[reviews]', e.message)), 30 * 60e3).unref();
  setTimeout(() => { gradeS(); tick(); }, 2 * 60e3).unref();
  setInterval(gradeS, 30 * 60e3).unref();
  setInterval(tick, 4 * 3600e3).unref();
}

const shutdown = () => server.close(() => { store.close(); process.exit(0); });
// a stray rejection (a route or a timer that threw) is logged, not fatal: the process must stay up to manage open positions
process.on('unhandledRejection', e => console.error('[unhandled]', e?.stack || e));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
