// HTTP layer: serves the frontend from public/ and the JSON API under /api.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { timingSafeEqual, createHash, randomBytes } from 'node:crypto';
import { execSync } from 'node:child_process';
import { simulateFills } from './engine/execute.js';
import { MODES } from './engine/team.js';
import { brains } from './engine/ai.js';
import { createAuth } from './auth.js';
import { withFeatures } from './features.js';
import { readFileSync } from 'node:fs';
import { evaluate, weightsFor, scoreboard, portfolio, history, deskMemory, calibration } from './engine/scoreboard.js';
import { performance } from './engine/performance.js';
import { crowdFor } from './engine/crowdview.js';
import { translateRound } from './engine/translate.js';
import { tradePlan } from './engine/plan.js';
import { entryFor, verifyChain } from './engine/predictions.js';
import { evaluate as evaluateExecution } from './execution/evaluate.js';
import { listProfiles, profileFor } from './execution/profiles.js';
import { positionSize } from './execution/sizing.js';
import { scan, symbolsOf, settingsOf, SYMBOL } from './engine/scanner.js';
import { logScan, ruleStats, demotedRules, verifySignals, SIGNAL } from './engine/signals.js';
import { assessIdeas, accountFrom, LIMITS as RISK_LIMITS, EXITS } from './engine/risk.js';
import { paperReport, paperSummary } from './engine/paper.js';
import { PAPER_RULES } from './engine/paper-rules.js';
import { universeFor, listUniverses, DEFAULT_UNIVERSE } from './universes/index.js';
import * as claudeAi from './ai/claude.js';
import { enrich, alertsFrom, accountArgs } from './engine/scanplus.js';
import { estimate as reviewEstimate, reviewScan, logReview, reviewStats, REVIEW, REVIEW_MODEL } from './engine/scanreview.js';
import * as geminiAi from './ai/gemini.js';
import { autoRun, autoStatus, trialReport, AUTO } from './engine/autotrade.js';
import { funnelStats } from './engine/funnel.js';
import { chiefReview } from './engine/chief.js';
import { brokerLots } from './broker/mt4.js';
import { lessonsFor, writeLessons, weeklyReview } from './engine/learn.js';
import { budget as aiBudget } from './engine/aibudget.js';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
// The room is served only behind a session, so it lives outside public/.
const ROOM = join(dirname(fileURLToPath(import.meta.url)), 'views', 'room.html');
const TICKER = /^[A-Z0-9^][A-Z0-9.\-]{0,9}$/;
// The economy screen at /economy: the Econ Pulse component as it ships, plus a way back to the room.
const ECONOMY = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>עדכוני כלכלה | Economic updates</title>
<style>html{background:#1d0b2b}body{margin:0}
.back{position:fixed;top:14px;inset-inline-start:14px;z-index:9;display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:8px 17px;border-radius:24px;border:1px solid #ffffff2b;background:#2a1140d9;color:#f6effa;font:600 15px/1.2 system-ui,-apple-system,sans-serif;text-decoration:none;-webkit-backdrop-filter:blur(7px);backdrop-filter:blur(7px)}
.back:hover{background:#3a1a55e6}.back:focus-visible{outline:3px solid #ffd27a;outline-offset:2px}</style>
<script type="module" src="/econ-pulse.js"></script>
</head>
<body><a class="back" href="/room">&#8594;&nbsp;חזרה לחדר</a><econ-pulse idle="180" lang-mode="both"></econ-pulse>
<script>
// Over the room it sits in a frame, which has its own close button, so the link back is dropped:
// leaving the room's page would end the session (a code opens the room for one page load only).
(function(){if(window.top!==window.self)document.querySelector('.back').remove()})();
</script></body>
</html>`;

/** What a round must hold before it is saved (the round contract). Returns the missing or wrong fields. */
export function roundGaps(c) {
  const g = [];
  if (!(c?.p > 0)) g.push('price');
  if (!['Buy', 'Short', 'Hold'].includes(c?.call)) g.push('call');
  if (!['Buy', 'Short', 'Sell', 'Watch', 'No action'].includes(c?.direction)) g.push('direction');
  if (!c?.vote || !Array.isArray(c.vote.rows) || c.vote.rows.length !== 7 || c.vote.call !== c.call) g.push('vote');
  if (!c?.R || Object.keys(c.R).length !== 7 || Object.values(c.R).some(r => !Array.isArray(r.findings) || r.findings.length !== 3)) g.push('desk reports');
  if ((c?.call === 'Hold') !== !c?.ticket) g.push('ticket');
  if (typeof c?.why !== 'string' || !c.why) g.push('memo');
  if (c?.tradePlan === undefined) g.push('trade plan');
  return g;
}

// async route handler: errors from data sources become JSON responses
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const MAX_BRIEF = 300;

// The running version: git commit and its date, shown in the page header.
const VERSION = (() => {
  try { const [h, d] = execSync('git log -1 --format=%h%n%cs', { cwd: join(PUBLIC, '..'), stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n'); return { commit: h, date: d }; }
  catch { return { commit: 'unknown', date: null }; }
})();

/**
 * Password protection for the whole site (page and API) when ACCESS_PASSWORD is set.
 * The browser shows its own login box; any user name works, the password must match.
 */
function passwordGate(password) {
  const expected = Buffer.from(password);
  return (req, res, next) => {
    const [scheme, token] = (req.headers.authorization || '').split(' ');
    const given = scheme === 'Basic' && token ? Buffer.from(Buffer.from(token, 'base64').toString().split(':').slice(1).join(':')) : Buffer.alloc(0);
    if (given.length === expected.length && timingSafeEqual(given, expected)) return next();
    res.set('WWW-Authenticate', 'Basic realm="Boiler Room", charset="UTF-8"').status(401).json({ error: 'Password required' });
  };
}

/**
 * code: the members' six digit code (ACCESS_CODE). openRoom: tests only, skips the session check.
 * password: optional HTTP Basic Auth in front of everything (ACCESS_PASSWORD), the older lock.
 */
export function createApp({ store, market, password = process.env.ACCESS_PASSWORD, code, openRoom = false, watch = null, crowdSources = null, broker = null, translator = undefined, mt4 = null, reviewAsk = null, econ = null }) {
  // Hebrew: the model that translates a round's text (Claude, else Gemini); tests pass a fake, null means none
  const tr = translator !== undefined ? translator : claudeAi.ready() ? claudeAi.ask : geminiAi.ready() ? geminiAi.ask : null;
  const toLang = (obj, lang) => (lang === 'he' ? translateRound(obj, { lang, ask: tr, cache: store.translations, log: m => console.warn(m) }) : obj);
  // the crowd panel's sources (real ones loaded on first use; tests pass fakes)
  let crowdP = crowdSources ? Promise.resolve(crowdSources) : null;
  const getCrowd = () => (crowdP ??= Promise.all(['./data/crowd.js', './data/yahoo.js', './data/news.js', './data/coingecko.js', './data/derivs.js'].map(f => import(f)))
    .then(([crowd, yahoo, news, coingecko, derivs]) => ({ crowd, yahoo, news, coingecko, derivs })));
  // the volatility watch on real sources, loaded on first use (tests pass a fake)
  let watchP = watch ? Promise.resolve(watch) : null;
  const getWatch = () => (watchP ??= Promise.all([import('./engine/volwatch.js'), import('./data/yahoo.js'), import('./data/derivs.js'), import('./data/cftc.js'), import('./data/news.js')])
    .then(([w, yahoo, derivs, cftc, news]) => w.createWatch({ yahoo, derivs, cftc, news })));
  const app = express();
  app.disable('x-powered-by');
  // Caddy runs on the same machine: trust its X-Forwarded-* headers so req.ip and req.secure are right
  app.set('trust proxy', 'loopback');
  app.use((req, res, next) => { if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000'); next(); });
  if (password) app.use(passwordGate(password));
  // the MT4 EA's report carries the specs of every mapped symbol (over a hundred Colmex shares): a larger limit for its routes only
  const smallJson = express.json({ limit: '16kb' }), eaJson = express.json({ limit: '2mb' });
  app.use((req, res, next) => (req.path.startsWith('/api/mt4/ea/') ? eaJson : smallJson)(req, res, next));

  const auth = createAuth({ store, ...(code !== undefined ? { code } : {}) });
  const api = express.Router();

  /* ---------- the members' gate: open to everyone ---------- */
  api.post('/unlock', auth.unlock);
  api.get('/session', (req, res) => { const s = auth.session(req); s ? res.json({ ok: true, member: s.member ? { name: s.member.name, role: s.member.role } : null, role: s.role }) : res.status(401).json({ error: 'No session' }); });
  api.post('/logout', auth.logout);
  /* ---------- everything below needs a session ---------- */
  /* ---------- volatility watch: the browser keeps a watch key, so alerts keep coming after logout ---------- */
  // the key only answers "is volatility expected for this symbol": no rounds, no portfolio, nothing else
  const watchHash = t => createHash('sha256').update(String(t)).digest('hex');
  const WATCH_KEY = /^[A-Za-z0-9_-]{32,64}$/;
  api.get('/watch/:token', wrap(async (req, res) => {
    if (!WATCH_KEY.test(req.params.token)) return res.status(400).json({ error: 'Bad watch key' });
    const w = store.getWatch(watchHash(req.params.token));
    if (!w) return res.status(404).json({ error: 'This watch was stopped' });
    res.set('Cache-Control', 'no-store').json(await (await getWatch()).check(w.symbol));
  }));
  api.delete('/watch/:token', (req, res) => {
    if (!WATCH_KEY.test(req.params.token)) return res.status(400).json({ error: 'Bad watch key' });
    res.json({ ok: store.dropWatch(watchHash(req.params.token)) });
  });

  // the MT4 Expert Advisor's endpoints (only when the bridge is on): its own token, not a session; nothing else is reachable with it
  if (mt4) {
    const ea = express.Router(), str = v => typeof v === 'string' && v.length > 0 && v.length <= 64 && /^[\w .:@#&\-]+$/.test(v);
    ea.use((req, res, next) => (mt4.auth(req.get('authorization')) ? next() : res.status(401).json({ error: 'unauthorized' })));
    ea.post('/hello', (req, res) => {
      const b = req.body || {};
      if (!str(String(b.login ?? '')) || !str(b.server) || !str(b.instance)) return res.status(400).json({ error: 'login, server and instance are required' });
      const specs = b.specs && typeof b.specs === 'object' && !Array.isArray(b.specs) ? b.specs : {};
      if (Object.keys(specs).length > 300 || Object.keys(specs).some(k => !str(k))) return res.status(400).json({ error: 'bad specs' });
      const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null), bool = v => v === true;
      const S = Object.fromEntries(Object.entries(specs).map(([k, v]) => [k, { digits: num(v.digits), point: num(v.point), tickSize: num(v.tickSize), tickValue: num(v.tickValue), contractSize: num(v.contractSize),
        minLot: num(v.minLot), maxLot: num(v.maxLot), lotStep: num(v.lotStep), stopLevel: num(v.stopLevel), freezeLevel: num(v.freezeLevel), bid: num(v.bid), ask: num(v.ask), quoteTime: num(v.quoteTime) != null ? num(v.quoteTime) * 1000 : null,
        tradeMode: ['full', 'longonly', 'shortonly', 'closeonly', 'disabled'].includes(v.tradeMode) ? v.tradeMode : null, execMode: ['request', 'instant', 'market', 'exchange'].includes(v.execMode) ? v.execMode : null,
        marginPerLot: num(v.marginPerLot), currencyProfit: str(v.currencyProfit) ? v.currencyProfit : null }]));
      const search = b.search && typeof b.search === 'object' ? Object.fromEntries(Object.entries(b.search).slice(0, 20).map(([k, v]) => [String(k).slice(0, 12), (Array.isArray(v) ? v : []).filter(str).slice(0, 20)])) : {};
      res.json(mt4.hello({ instance: b.instance, login: String(b.login), server: b.server, company: str(b.company) ? b.company : null, name: null, currency: str(b.currency) ? b.currency : null,
        equity: num(b.equity), balance: num(b.balance), freeMargin: num(b.freeMargin), leverage: num(b.leverage), tradeAllowed: bool(b.tradeAllowed), expertEnabled: bool(b.expertEnabled),
        terminalTradeAllowed: bool(b.terminalTradeAllowed), connected: bool(b.connected), liveInput: bool(b.liveInput), eaVersion: str(b.eaVersion) ? b.eaVersion : null, specs: brokerLots(S), search,
        // EA 1.05+: every open order in the account (ours or not), for the limit of 10 open at once
        openOrders: Number.isInteger(b.openOrders) && b.openOrders >= 0 ? b.openOrders : null,
        positions: (Array.isArray(b.positions) ? b.positions : []).slice(0, 50).filter(x => x && str(x.symbol)).map(x => ({ symbol: x.symbol, type: str(x.type) ? x.type : null, lots: num(x.lots), magic: num(x.magic),
          // EA 1.07+: what the position manager needs (ticket, entry, stop, target, the price now, the entry time in UTC seconds)
          ...(Number.isInteger(x.ticket) ? { ticket: x.ticket, comment: str(x.comment) ? x.comment.slice(0, 40) : null, openTime: num(x.openTime), openPrice: num(x.openPrice), sl: num(x.sl), tp: num(x.tp), price: num(x.price), profit: num(x.profit) } : {}) })),
        // EA 1.06+: closed trades of the last 100 days (BackStage's magic number), each kept once for the trial's results
        closed: (Array.isArray(b.closed) ? b.closed : []).slice(0, 200).filter(x => x && Number.isInteger(x.ticket) && x.ticket > 0 && str(x.symbol) && ['BUY', 'SELL'].includes(x.type))
          .map(x => ({ ticket: x.ticket, symbol: x.symbol, type: x.type, lots: num(x.lots), magic: num(x.magic), comment: str(x.comment) ? x.comment : null, openTime: num(x.openTime), openPrice: num(x.openPrice),
            closeTime: num(x.closeTime), closePrice: num(x.closePrice), sl: num(x.sl), tp: num(x.tp), profit: num(x.profit), swap: num(x.swap), commission: num(x.commission) })) }));
    });
    ea.post('/next', (req, res) => res.json(mt4.next({ instance: req.body?.instance, login: req.body?.login != null ? String(req.body.login) : null, server: req.body?.server })));
    // EA 1.07+: what it is about to send (symbol, side, lots, prices and the symbol's lot rules), kept for diagnosing a rejection
    ea.post('/submitting', (req, res) => { const g = req.body?.diag, n = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      const diag = g && typeof g === 'object' ? Object.fromEntries(Object.entries(g).slice(0, 20).map(([k, v]) => [String(k).slice(0, 20), typeof v === 'string' ? v.slice(0, 40) : typeof v === 'boolean' ? v : n(v)])) : null;
      const r = mt4.submitting({ ticketId: String(req.body?.ticketId || ''), instance: req.body?.instance, diag }); res.status(r.ok ? 200 : 409).json(r); });
    ea.post('/managed', (req, res) => { const b = req.body || {}, n = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      if (!str(b.id)) return res.status(400).json({ error: 'id is required' });
      const r = mt4.managed({ instance: str(b.instance) ? b.instance : null, id: b.id, ok: b.ok === true, error: n(b.error), message: typeof b.message === 'string' ? b.message.slice(0, 200) : null, newTicket: n(b.newTicket) });
      res.status(r.ok ? 200 : 409).json(r); });
    // EA 1.08: the broker's candles ([t, o, h, l, c, v], t in UTC seconds) and its symbol list ([name, description, currency, mode])
    ea.post('/bars', (req, res) => { const b = req.body || {}, n = v => typeof v === 'number' && Number.isFinite(v);
      if (!str(b.symbol) || ![1, 5, 15, 30, 60, 240, 1440, 10080].includes(b.tf) || !Array.isArray(b.bars) || b.bars.length > 1000) return res.status(400).json({ error: 'symbol, tf and at most 1000 bars are required' });
      const bars = b.bars.filter(x => Array.isArray(x) && x.length === 6 && x.every(n)).map(x => x.slice(0, 6));
      res.json(mt4.barsIn({ symbol: b.symbol, tf: b.tf, have: Number.isInteger(b.have) ? b.have : null, bars })); });
    ea.post('/catalog', (req, res) => { const b = req.body || {}, s = v => (typeof v === 'string' ? v.slice(0, 60) : '');
      if (!Array.isArray(b.symbols) || b.symbols.length > 6000) return res.status(400).json({ error: 'at most 6000 symbols' });
      res.json(mt4.catalogIn({ symbols: b.symbols.filter(x => Array.isArray(x) && str(x[0])).map(x => [x[0], s(x[1]), s(x[2]), s(x[3])]) })); });
    // EA 1.10: a page the EA read for BackStage (text, at most 300,000 characters)
    ea.post('/fetched', (req, res) => { const b = req.body || {};
      if (!str(b.id) || !Number.isInteger(b.status) || typeof b.body !== 'string') return res.status(400).json({ error: 'id, status and body are required' });
      const r = mt4.fetchIn({ id: b.id, status: b.status, body: b.body.slice(0, 300000) }); res.status(r.ok ? 200 : 409).json(r); });
    ea.post('/refused', (req, res) => { const r = mt4.refused({ ticketId: String(req.body?.ticketId || ''), instance: req.body?.instance, reason: req.body?.reason }); res.status(r.ok ? 200 : 409).json(r); });
    ea.post('/result', (req, res) => { const b = req.body || {}, n = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      const r = mt4.result({ ticketId: String(b.ticketId || ''), instance: b.instance, outcome: b.outcome, brokerTicket: n(b.brokerTicket), orderType: str(b.orderType) ? b.orderType : null, openPrice: n(b.openPrice), lots: n(b.lots),
        error: n(b.error), message: typeof b.message === 'string' ? b.message.slice(0, 200) : null,
        protection: ['with-order', 'attached', 'attached-stop-only', 'closed', 'unprotected'].includes(b.protection) ? b.protection : null }); res.status(r.ok ? 200 : 409).json(r); });
    ea.post('/reconcile', (req, res) => { const b = req.body || {}, n = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      const found = (Array.isArray(b.found) ? b.found : []).slice(0, 20).filter(f => str(f?.ticketId) && ['placed', 'filled', 'rejected', 'error'].includes(f.outcome))
        .map(f => ({ ticketId: f.ticketId, outcome: f.outcome, brokerTicket: n(f.brokerTicket), orderType: str(f.orderType) ? f.orderType : null, openPrice: n(f.openPrice), lots: n(f.lots) }));
      res.json(mt4.reconcile({ instance: b.instance, found, uncertain: (Array.isArray(b.uncertain) ? b.uncertain : []).filter(str).slice(0, 20) })); });
    api.use('/mt4/ea', ea);
  }
  if (!openRoom) api.use(auth.apiGuard);

  // members start a watch from the room: returns the key the browser keeps, and the first reading
  api.post('/watch', wrap(async (req, res) => {
    const symbol = String(req.body?.symbol ?? 'OIL').trim().toUpperCase() || 'OIL';
    if (!/^[A-Z0-9^=.-]{1,12}$/.test(symbol)) return res.status(400).json({ error: 'Symbol must be 1 to 12 letters, digits or ^=.-' });
    const token = randomBytes(24).toString('base64url');
    store.addWatch(watchHash(token), symbol, Date.now());
    res.status(201).json({ token, symbol, status: await (await getWatch()).check(symbol) });
  }));

  api.get('/health', (req, res) => res.json({ ok: true, version: VERSION, market: market.name, brains: market.name === 'demo' ? brains().slice(0, 1) : brains() }));

  /* ---------- market data ---------- */
  api.get('/market/movers', wrap(async (req, res) => res.json({ movers: await market.movers() })));

  api.get('/market/chart/:ticker', wrap(async (req, res) => {
    const k = req.params.ticker.toUpperCase();
    if (!TICKER.test(k)) return res.status(400).json({ error: 'Ticker must be 1 to 10 letters or digits' });
    res.json(await market.chart(k));
  }));

  // performance of one asset (today, week, month to date, year to date...) next to its benchmark
  api.get('/market/performance/:ticker', wrap(async (req, res) => {
    const k = req.params.ticker.toUpperCase(), cls = req.query.assetClass || 'stock';
    if (!TICKER.test(k)) return res.status(400).json({ error: 'Ticker must be 1 to 10 letters or digits' });
    if (!['stock', 'crypto'].includes(cls)) return res.status(400).json({ error: 'assetClass must be stock or crypto' });
    // Tel Aviv shares against the TA-35, US shares against the S&P 500, coins against Bitcoin
    const ta = /\.TA$/.test(k);
    let k1, bench = null, benchName = cls === 'crypto' ? 'Bitcoin' : ta ? 'TA-35' : 'S&P 500';
    if (market.history) {
      const bk = cls === 'crypto' ? (k === 'BTC' ? 'ETH' : 'BTC') : ta ? 'TA35.TA' : '^GSPC';
      if (k === 'BTC' && cls === 'crypto') benchName = 'Ethereum';
      const H = market.fullHistory || market.history; // all of it, for the 2, 3, 5 year and since-IPO rows
      [k1, bench] = await Promise.all([H(k, cls), H(bk, cls).catch(() => null)]);
    } else {
      // demo: the chart's daily candles, dated back from today
      const c = await market.chart(k), n = c.candles.length, now = Date.now();
      k1 = c.candles.map((x, i) => ({ ...x, t: now - (n - 1 - i) * 864e5 }));
    }
    const p = performance(k1, bench, Date.now(), { firstLabel: cls === 'crypto' ? 'Since its first day on Binance' : 'Since IPO' });
    if (!p) return res.status(404).json({ error: `No price history for ${k}` });
    // coins trade around the clock: the first row is the rolling 24 hours, not "since midnight UTC"
    if (cls === 'crypto' && market.change24h) {
      const [c, cb] = await Promise.all([market.change24h(k), market.change24h(k === 'BTC' ? 'ETH' : 'BTC')]);
      if (c != null) Object.assign(p.periods[0], { label: '24 hours', pct: c, bench: cb });
    }
    res.json({ ticker: k, assetClass: cls, currency: ta ? 'ILS' : 'USD', benchName: bench ? benchName : null, ...p });
  }));

  // what the crowd (Reddit buzz, options traders, coin voters, futures traders, news) thinks, next to the room's call
  api.get('/crowd/:ticker', wrap(async (req, res) => {
    const k = req.params.ticker.toUpperCase(), cls = req.query.assetClass || 'stock', call = req.query.call || null;
    if (!TICKER.test(k)) return res.status(400).json({ error: 'Ticker must be 1 to 10 letters or digits' });
    if (!['stock', 'crypto'].includes(cls)) return res.status(400).json({ error: 'assetClass must be stock or crypto' });
    if (call && !['Buy', 'Hold', 'Short', 'Sell'].includes(call)) return res.status(400).json({ error: 'call must be Buy, Hold, Short or Sell' });
    if (market.name === 'demo' && !crowdSources) return res.status(400).json({ error: 'The crowd needs live market data: demo companies are fictional' });
    const name = String(req.query.name || '').slice(0, 80);
    res.json(await crowdFor({ symbol: k, kind: cls, name, call: call === 'Sell' ? 'Short' : call }, await getCrowd()));
  }));

  /* ---------- rounds: brief the room, get the full decision ---------- */
  api.post('/rounds', wrap(async (req, res) => {
    const { brief, mode = 'trader', brain = 'rules', lang = 'en', idempotencyKey = null, origin = null } = req.body || {};
    if (idempotencyKey != null && (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(idempotencyKey))) return res.status(400).json({ error: 'idempotencyKey must be 8 to 64 letters, digits, _ or -' });
    // the same request again (a double click, a retry): the round already saved, not a second run
    if (idempotencyKey) { const id = store.roundForKey(idempotencyKey), r = id && store.getRound(id); if (r) return res.status(200).json({ id: r.id, createdAt: r.createdAt, lang: 'en', ...(await toLang(r, lang)), repeated: true }); }
    if (typeof brief !== 'string' || !brief.trim()) return res.status(400).json({ error: 'brief is required' });
    if (!['en', 'he'].includes(lang)) return res.status(400).json({ error: 'lang must be en or he' });
    if (brief.length > MAX_BRIEF) return res.status(400).json({ error: `brief must be at most ${MAX_BRIEF} characters` });
    if (!MODES[mode]) return res.status(400).json({ error: 'mode must be trader or investor' });
    const b = brains().find(x => x.id === brain);
    if (!b) return res.status(400).json({ error: 'brain must be rules, claude, gemini or both' });
    if (!b.ready) return res.status(400).json({ error: `${b.label} is not set up: add its API key to .env` });
    if (brain !== 'rules' && market.name === 'demo') return res.status(400).json({ error: 'AI brains need live market data (MARKET_PROVIDER=live)' });
    if (origin != null && origin !== 'scan') return res.status(400).json({ error: 'origin must be scan when given' });
    // a debate started from the scanner with an AI brain counts against the day's budget (Rules is free)
    if (origin === 'scan' && brain !== 'rules' && budget().left <= 0) return res.status(429).json({ error: `Today's budget of ${budget().aiPerDay} AI debates from the scanner is used up. Rules debates are still free.`, budget: budget() });
    // The brief is used as given (not trimmed): the frontend's "Run again"
    // appends a space to get a fresh, but still reproducible, round.
    let c; try { c = await runRound({ brief, mode, brain, origin, lang, member: req.who?.member?.name || null }); } catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); throw e; }
    if (idempotencyKey) store.keyRound(idempotencyKey, c.id);
    const { id, createdAt } = c;
    res.status(201).json({ id, createdAt, lang: 'en', ...(await toLang(c, lang)) });
  }));
  // one round, made and saved: the room's POST /rounds and the auto-trader (Rules brain) both go through here
  async function runRound({ brief, mode = 'trader', brain = 'rules', origin = null, lang = 'en', member = null }) {
    // desks with a good track record get a bigger vote (null until enough calls are graded)
    // tickets approved in the last 90 days, so the Risk desk can see what the book already holds
    const since = new Date(Date.now() - 90 * 864e5).toISOString();
    const book = market.name === 'demo' ? [] : store.listOrders(30).filter(o => o.createdAt >= since).map(o => ({ ticker: o.ticker, side: o.side, assetClass: store.getRound(o.roundId)?.assetClass }));
    // memory: each desk's graded record, given to the AI desks before they speak
    const memory = brain !== 'rules' && market.name !== 'demo' ? ticker => deskMemory(store, mode, ticker) : null;
    const c = await market.round(brief, mode, { brain, weights: market.name === 'demo' || member === 'auto' ? null : weightsFor(store, mode), book, memory });
    // saved in English (the scoreboard and the desks' memory read it); the room gets it in the language asked for
    c.tradePlan = tradePlan(c); // where to get in and out, and how to manage it (the Trade plan tab)
    // the conviction with its uncertainty, as known at decision time: its band's record in the calibration period
    if (c.vote) { const cb = calibration(store.listOutcomes()), band = cb.bands.find(b => { const [lo, hi] = b.band.replace('%', '').split('-').map(Number); return c.conv >= lo && c.conv <= hi; });
      c.vote.calibration = band ? { band: band.band, n: band.calibration.n, hitRate: band.calibration.hitRate, minPerBand: cb.minPerBand, testN: band.test.n, testHitRate: band.test.hitRate, interval: band.test.interval } : null; }
    // nothing half made is saved: every field the room, the log and the grading read must be there
    const gap = roundGaps(c);
    if (gap.length) { console.error('[rounds] not saved, incomplete:', gap.join(', ')); throw Object.assign(new Error(`The round came back incomplete (${gap.join(', ')}); nothing was saved`), { status: 500 }); }
    const { id, createdAt } = store.saveRound(c);
    if (origin === 'scan') store.logScanDebate(id, c.tk || null, brain);
    // the prediction log: this decision, its inputs and its outputs, once and for good (with the version that made it)
    store.logPrediction(id, entryFor(c, { brain, lang, version: VERSION.commit, member }));
    return Object.assign(c, { id, createdAt });
  }

  api.get('/rounds', (req, res) => {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    res.json({ rounds: store.listRounds(limit) });
  });

  // ?lang=he: the saved (English) round with its text in Hebrew, for the room when the language is switched
  api.get('/rounds/:id', wrap(async (req, res) => {
    const r = store.getRound(req.params.id), lang = req.query.lang || 'en';
    if (!r) return res.status(404).json({ error: 'Round not found' });
    if (!['en', 'he'].includes(lang)) return res.status(400).json({ error: 'lang must be en or he' });
    if (!r.tradePlan) r.tradePlan = tradePlan(r); // rounds saved before the Trade plan existed
    res.json({ lang: 'en', ...(await toLang(r, lang)), order: store.orderForRound(r.id) || null });
  }));

  /* ---------- approve the ticket: paper fill in slices ---------- */
  api.post('/rounds/:id/execute', wrap(async (req, res) => {
    const r = store.getRound(req.params.id);
    if (!r) return res.status(404).json({ error: 'Round not found' });
    if (!r.ticket) return res.status(409).json({ error: 'The room decided to hold. There is no ticket to execute' });
    const existing = store.orderForRound(r.id);
    if (existing) return res.status(409).json({ error: 'This ticket was already executed', order: existing });
    // fill around the current price, not the price when the room decided
    const price = await market.quote(r.tk || 'TGT', r.assetClass).catch(() => r.p);
    const { fills, avgPrice } = simulateFills({ ...r, p: price });
    const order = store.saveOrder({
      roundId: r.id, ticker: r.tk || 'TGT', side: r.call === 'Buy' ? 'buy' : r.callLabel.toLowerCase(),
      sizePct: r.size, leverage: r.lev, entry: r.p, stop: r.stop, target: r.tgt, avgPrice, fills
    });
    res.status(201).json(order);
  }));

  /* ---------- the scoreboard: graded calls, desk track records, paper portfolio ---------- */
  let lastEval = 0;
  const freshen = async () => { if (Date.now() - lastEval > 10 * 60e3) { lastEval = Date.now(); await evaluate({ store, market }).catch(e => console.warn('[scoreboard]', e.message)); } };
  api.get('/scoreboard', wrap(async (req, res) => { await freshen(); res.json(scoreboard(store)); }));
  api.get('/portfolio', wrap(async (req, res) => res.json(await portfolio({ store, market }))));
  // the History teacher: every brief, and what would have happened if we had followed each ticket
  api.get('/history', wrap(async (req, res) => {
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    res.json(await history({ store, market, limit }));
  }));

  // execution profiles (configuration only, nothing connected): the list, and one decision evaluated under one profile.
  // The evaluation is computed on demand and never written into the round or the prediction log.
  // roles: a trader or an admin can change things; openRoom (tests only) acts as an admin
  const trade = openRoom ? (req, res, next) => { req.who ??= { role: 'admin', member: { name: 'test' } }; next(); } : auth.requireRole('trader', 'admin');
  const admin = openRoom ? trade : auth.requireRole('admin');
  const who = req => req.who?.member?.name || req.who?.role || 'member';
  /* ---------- the scanner: a cheap stage with no AI; a debate only on the top N, by a person's click, within a budget ---------- */
  const scanCache = new Map(), lastScan = new Map(), today = () => new Date().toISOString().slice(0, 10);
  // dollars per shekel (Yahoo ILSUSD=X), kept 10 minutes: the scanner's liquidity and the Colmex fit of Tel Aviv shares
  let ilsCache = null;
  const ilsUsdNow = async () => { if (ilsCache && Date.now() - ilsCache.at < 6e5) return ilsCache.fx; if (typeof market.fx !== 'function') return null;
    const fx = await market.fx('ILS', 'USD').catch(() => null); if (fx?.rate > 0) ilsCache = { at: Date.now(), fx }; return fx; };
  // the account that would trade the idea: the Colmex MT4 terminal's equity and specs, the mapped symbols, the commission;
  // re-applied on every answer (the terminal and the clock move), plus the cost estimate of an AI review of this scan
  // the hourly watchdog's last report (scripts/watchdog.mjs writes data/watchdog.json): shown in the room, never trusted for orders
  const watchdogNow = () => { try { return JSON.parse(readFileSync(process.env.WATCHDOG_FILE || 'data/watchdog.json', 'utf8')); } catch { return null; } };
  const forAccount = (out, ilsUsd) => {
    const o = { ...out, candidates: out.candidates.map(k => ({ ...k })) };
    enrich(o, { ...accountArgs(store), ilsUsd });
    o.alerts = alertsFrom(o);
    o.review = { ...reviewEstimate(o), ready: !!(reviewAsk || claudeAi.ready()), perDay: REVIEW.perDay, left: Math.max(0, REVIEW.perDay - store.scanReviewsSince(today())),
      spentToday: +store.scanReviewSpendSince(today()).toFixed(4), capUsd: AUTO.aiUsdPerDay.value };
    if (mt4) o.auto = { ...autoStatus(store, mt4), watchdog: watchdogNow(), trial: trialReport(store, mt4) };
    return o;
  };
  const budget = () => { const s = settingsOf(), used = store.scanDebatesSince(today()); return { aiPerDay: s.aiPerDay, usedToday: used, left: Math.max(0, s.aiPerDay - used), topN: s.topN, note: 'An AI debate is a paid model call, so it runs only when you click, on the top names, up to this many a day. Rules debates are free and not counted.' }; };
  api.get('/scan', wrap(async (req, res) => {
    const sources = market.scanSources;
    if (!sources) return res.status(400).json({ error: 'The scanner needs live market data: demo companies are fictional' });
    const pid = String(req.query.profile || 'nobroker'), profile = profileFor(pid);
    if (!profile) return res.status(400).json({ error: 'Unknown execution profile' });
    // a universe file (?universe=core|us-large|ta35...), or a typed list (?symbols=); SCAN_UNIVERSE still sets a custom default
    const uid = req.query.universe != null ? String(req.query.universe) : null, universe = uid ? universeFor(uid) : process.env.SCAN_UNIVERSE ? null : universeFor(DEFAULT_UNIVERSE);
    if (uid && !universe) return res.status(400).json({ error: `Unknown universe: choose one of ${listUniverses().map(u => u.id).join(', ')}` });
    let symbols = universe ? universe.symbols : symbolsOf();
    if (req.query.symbols != null) {
      symbols = String(req.query.symbols).split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
      if (!symbols.length || symbols.length > settingsOf().maxSymbols || symbols.some(s => !SYMBOL.test(s))) return res.status(400).json({ error: `symbols must be 1 to ${settingsOf().maxSymbols} tickers, comma separated` });
    }
    const typed = req.query.symbols != null, watch = store.watchlist().map(w => w.symbol), key = [pid, typed ? 'typed' : universe?.id || 'custom', symbols.join(','), watch.join(',')].join('/'), hit = scanCache.get(key);
    const ilsUsd = (await ilsUsdNow())?.rate ?? null;
    if (hit && Date.now() - hit.at < 5 * 60e3) { lastScan.set(hit.out.universe?.id || 'custom', hit); return res.json({ ...forAccount(hit.out, ilsUsd), budget: budget(), cached: true }); }
    const out = await scan({ symbols, sources, profile, watch, settings: { ...settingsOf(), ilsUsd }, universe: typed ? null : universe, demoted: demotedRules(ruleStats(store.gradedSignals())) });
    // every scan feeds the signal log (completed sessions only, once per name, rule and session)
    out.log = logScan(store, out);
    // the risk engine: each allowed idea against the hard rules on the paper account, with its risk in the account's currency
    // the account the ideas are sized for: the paper account (its equity at the last close), else a set engine account
    // the account the ideas are sized for: the paper account of the rules in force (its equity at the last close, under its
    // frozen limits), else an engine account set by hand
    const PR = (store.setting('paper.series') || []).length ? paperReport(store) : null, ea = store.setting('engine.account');
    const acct = PR?.series ? { equity: PR.equity ?? PAPER_RULES.deposits.initialUsd, currency: 'USD', limits: PAPER_RULES.limits } : ea, pa = PR?.series;
    if (acct) {
      const r = await assessIdeas(out.candidates, { account: acct, book: [], fxFor: market.fx ? (n, a) => market.fx(n, a) : async () => null });
      for (const k of out.candidates) if (r.ideas[k.symbol]) k.risk = r.ideas[k.symbol];
      out.risk = { account: { equity: acct.equity, currency: acct.currency }, limits: acct.limits, paused: r.paused, macroEvents: r.macroEvents, book: r.book, exits: EXITS,
        pass: Object.values(r.ideas).filter(x => x.status === 'pass').length, blocked: Object.values(r.ideas).filter(x => x.status !== 'pass').length };
    } else out.risk = { account: null, why: 'No paper account is set on the server: ideas have no size or risk in currency. Set one with npm run engine -- account <equity> <currency>.' };
    for (const k of out.candidates) delete k._rets;
    if (pa) out.paper = { series: PR.series, equity: PR.equity, deposited: PR.deposited, returns: PR.returns, open: PR.open.length, asOf: PR.asOf, today: paperSummary(store, 'day').text, week: paperSummary(store, 'week').text };
    scanCache.set(key, { at: Date.now(), out }); lastScan.set(out.universe?.id || 'custom', { at: Date.now(), out });
    res.json({ ...forAccount(out, ilsUsd), budget: budget() });
  }));
  // the AI review of the last scan of a list: a paid call, only on a person's click, with the estimate shown first and a daily cap
  api.post('/scan/review', trade, wrap(async (req, res) => {
    // every refusal is logged (status and reason only, never a key), so a click that "did nothing" can be traced
    const no = (s, error) => { console.warn(`[scan review] ${s}: ${error}`); return res.status(s).json({ error }); };
    const uid = String(req.body?.universe || ''); if (!/^[a-z0-9-]{1,40}$/.test(uid)) return no(400, 'universe is required');
    const ask = reviewAsk || (claudeAi.ready() ? claudeAi.ask : null);
    if (!ask) return no(503, 'Claude is not set up on this server (ANTHROPIC_API_KEY): no AI review.');
    const last = lastScan.get(uid);
    if (!last || Date.now() - last.at > 15 * 60e3) return no(409, 'Scan the list again first: the review reads a scan at most 15 minutes old.');
    const left = REVIEW.perDay - store.scanReviewsSince(today());
    if (left <= 0) return no(429, `Today's ${REVIEW.perDay} AI reviews are used up.`);
    const out = forAccount(last.out, (await ilsUsdNow())?.rate ?? null), spent = store.scanReviewSpendSince(today());
    // the owner's cap on paid AI calls, shared with the auto-trader's reviews
    if (spent + out.review.usd > AUTO.aiUsdPerDay.value) return no(429, `Today's AI budget is $${AUTO.aiUsdPerDay.value}: $${spent.toFixed(2)} spent, and this review would cost about $${out.review.usd}.`);
    let review; try { review = await reviewScan(out, { ask, model: REVIEW_MODEL }); } catch (e) { return no(502, claudeAi.describe ? claudeAi.describe(e) : e.message); }
    console.warn(`[scan review] ok: ${uid}, ${review.picks?.length ?? 0} picks, $${review.usd ?? '?'}`);
    const id = logReview(store, review, out, { who: who(req) });
    res.json({ id, ...review, left: left - 1, record: reviewStats(store.scanReviewPicks()) });
  }));
  api.get('/scan/reviews', (req, res) => res.json({ record: reviewStats(store.scanReviewPicks()), model: REVIEW_MODEL, perDay: REVIEW.perDay, usedToday: store.scanReviewsSince(today()) }));
  // ideas worth a look now, from the scans the clock runs after each open (server/index.js): the room polls this
  api.get('/scan/alerts', (req, res) => { const since = Number(req.query.since) || 0, a = store.setting('scan.alerts') || { items: [] };
    res.json({ at: a.at || null, items: (a.items || []).filter(x => x.at > since) }); });
  // the engine's paper account: read by anyone in the room, set by a trader or an admin, within the hard bounds
  api.get('/engine/account', (req, res) => res.json({ account: store.setting('engine.account'), limits: RISK_LIMITS, exits: EXITS }));
  api.put('/engine/account', trade, (req, res) => {
    const a = accountFrom(req.body);
    if (!a.ok) return res.status(400).json({ error: a.errors.join('; ') });
    store.setSetting('engine.account', { ...a.account, setBy: who(req) });
    res.json({ account: store.setting('engine.account') });
  });
  // the paper account (read only here; the server's clock runs it): its state, and the daily or weekly summary
  api.get('/paper', (req, res) => res.json({ report: paperReport(store), today: paperSummary(store, 'day').text }));
  api.get('/paper/summary', (req, res) => {
    const p = String(req.query.period || 'day');
    if (!['day', 'week'].includes(p)) return res.status(400).json({ error: 'period must be day or week' });
    const s = paperSummary(store, p); res.json({ period: s.period, from: s.from || null, to: s.to || null, text: s.text });
  });
  // the MT4 bridge for the room: status, preview (never executable), approve one order (a trader or an admin, live on),
  // a ticket's state, and the kill switch (anyone in the room can stop new orders; only the server's terminal turns it off)
  api.get('/mt4/status', (req, res) => res.json(mt4 ? { enabled: true, ...mt4.settings(), terminal: (t => t && { login: t.login, server: t.server, company: t.company, currency: t.currency, equity: t.equity, seenAt: t.seenAt, connected: t.connected,
    tradeAllowed: t.tradeAllowed, expertEnabled: t.expertEnabled, terminalTradeAllowed: t.terminalTradeAllowed, liveInput: t.liveInput, eaVersion: t.eaVersion })(mt4.terminal()), canTrade: ['trader', 'admin'].includes(req.who?.role ?? (openRoom ? 'admin' : 'viewer')) } : { enabled: false }));
  const mt4On = (req, res, next) => (mt4 ? next() : res.status(503).json({ error: 'The MT4 bridge is not set up on this server' }));
  // the exchange rate for a share priced in another currency than the MT4 account (Tel Aviv in shekels): kept 10 minutes, so a
  // preview and its approval size the order on the same rate
  const fxCache = new Map();
  const mt4Fx = async r => {
    const acc = mt4.terminal()?.currency, ccy = r.currency || (/\.TA$/.test(r.tk || '') ? 'ILS' : null);
    if (!ccy || !acc || ccy === acc || typeof market.fx !== 'function') return null;
    const k = ccy + acc, c = fxCache.get(k); if (c && Date.now() - c.at < 6e5) return c.fx;
    const fx = await market.fx(ccy, acc).catch(() => null); if (fx?.rate > 0) fxCache.set(k, { at: Date.now(), fx }); return fx;
  };
  api.post('/mt4/preview', mt4On, async (req, res) => {
    const id = String(req.body?.roundId || ''); if (!ROUND_ID.test(id)) return res.status(400).json({ error: 'roundId is required' });
    const r = store.getRound(id); if (!r) return res.status(404).json({ error: 'Round not found' });
    if (!r.tradePlan) r.tradePlan = tradePlan(r);
    res.json(mt4.preview(r, { fx: await mt4Fx(r) }));
  });
  api.post('/mt4/approve', mt4On, trade, async (req, res) => {
    const b = req.body || {}, id = String(b.roundId || '');
    if (!ROUND_ID.test(id) || typeof b.previewId !== 'string' || !/^[0-9a-f]{16}$/.test(b.previewId) || typeof b.previewHash !== 'string' || !/^[0-9a-f]{64}$/.test(b.previewHash)) return res.status(400).json({ error: 'roundId, previewId and previewHash are required' });
    const r = store.getRound(id); if (!r) return res.status(404).json({ error: 'Round not found' });
    if (!r.tradePlan) r.tradePlan = tradePlan(r);
    const fx = await mt4Fx(r);
    try { res.status(201).json(mt4.approve(r, { previewId: b.previewId, previewHash: b.previewHash, who: who(req), fx })); } catch (e) { res.status(e.status || 500).json({ error: e.message, ...(e.preview ? { preview: e.preview } : {}) }); }
  });
  // the owner's one-off resend of a ticket (server/engine/owner-decisions.json, applied once at start-up by server/index.js):
  // the same round, previewed and approved again with every check, at the auto-trader's risk
  app.locals.resend = async (ticketId, who) => {
    const t = store.mt4Ticket(String(ticketId)); if (!t) throw new Error(`no ticket ${ticketId}`);
    const r = store.getRound(t.roundId); if (!r) throw new Error('round not found');
    if (!r.tradePlan) r.tradePlan = tradePlan(r);
    const fx = await mt4Fx(r), riskPct = AUTO.riskPct.value;
    // the first preview asks the EA for a fresh quote (it reports asked-for symbols within seconds): retry for up to a minute
    let p = mt4.preview(r, { fx, riskPct });
    for (let i = 0; i < 6 && !p.ok && (p.retry || (p.blocked || []).some(b => /quote .* old|no quote|not reported/i.test(b))); i++) { await new Promise(z => setTimeout(z, 10e3)); p = mt4.preview(r, { fx, riskPct }); }
    if (!p.ok) throw new Error(`blocked: ${(p.blocked || []).join(' ')}`);
    return mt4.approve(r, { previewId: p.id, previewHash: p.hash, who, fx, riskPct });
  };
  // the auto-trader (server/engine/autotrade.js): run by the clock after each open scan (server/index.js), never by the room
  const askNow = () => reviewAsk || (claudeAi.ready() ? claudeAi.ask : null);
  app.locals.autoRun = scanned => autoRun(scanned, { store, mt4, ask: askNow(), fxFor: r => mt4Fx(r),
    runRound: (brief, brain = 'rules') => runRound({ brief, mode: 'trader', brain, member: 'auto' }),
    // the AI desks for Tel Aviv: both models when both are set up, else the one that is; the chief needs Claude
    aiBrain: () => { if (market.name === 'demo') return null; const b = brains(); return ['both', 'claude', 'gemini'].find(id => b.find(x => x.id === id)?.ready) || null; },
    chief: askNow() && market.name !== 'demo' ? round => chiefReview(round, { ask: askNow(), lessons: lessonsFor(store), stats: funnelStats(store.funnelRows('0000')).filter(s => s.stage === 'chief' || s.stage === 'order') }) : null });
  api.get('/mt4/auto', mt4On, (req, res) => res.json({ ...autoStatus(store, mt4), watchdog: watchdogNow(), trial: trialReport(store, mt4) }));
  // the machine's notebook (learn.js): a lesson per closed BackStage trade, and once a week the whole record to the
  // strongest model. Both inside the AI budget; the weekly proposals are text for the owner, nothing is changed by them.
  const roundOfTrade = t => { const id = /BS:(\w+)/.exec(t.comment || '')?.[1] || (store.setting('mt4.manage.map') || {})[t.ticket], k = id && store.mt4Ticket(id); return k ? store.getRound(k.roundId) : null; };
  app.locals.learn = async ({ weekly = false, now = Date.now() } = {}) => {
    const ask = askNow(); if (!ask || !mt4 || !autoStatus(store, mt4, now).on) return { written: 0 };
    const out = await writeLessons({ store, ask, trades: store.mt4ClosedSince(0), roundFor: roundOfTrade, now });
    if (weekly) { const st = ruleStats(store.gradedSignals());
      out.weekly = await weeklyReview({ store, ask, now, record: { asOf: new Date(now).toISOString(), trial: trialReport(store, mt4, now), brake: autoStatus(store, mt4, now).brake, funnel: funnelStats(store.funnelRows('0000')),
        rules: st, demoted: Object.keys(demotedRules(st)), lessons: lessonsFor(store, 30), chief: store.aiNotes('chief', 30).map(n => ({ at: n.at, symbol: n.symbol, ...n.body })), aiSpend: aiBudget(store, now) } }); }
    return out;
  };
  api.get('/mt4/learn', mt4On, (req, res) => res.set('Cache-Control', 'no-store').json({ budget: aiBudget(store), spend: store.aiSpendRows(new Date().toISOString().slice(0, 7) + '-01').slice(-50).reverse(),
    lessons: store.aiNotes('lesson', 20), chief: store.aiNotes('chief', 20), weekly: store.aiNotes('weekly', 4) }));
  api.get('/mt4/trial', mt4On, (req, res) => res.json(trialReport(store, mt4)));
  // the auto-trader's funnel: per market and stage, the names passed and dropped and how each group did 10 sessions later
  api.get('/mt4/funnel', (req, res) => { const since = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.since || '')) ? String(req.query.since) : '0000';
    const rows = store.funnelRows(since); res.set('Cache-Control', 'no-store').json({ since, rows: rows.length, stats: funnelStats(rows), recent: rows.slice(-50).reverse() }); });
  // the switch from the room: on only by an admin (the owner, signed in with their own code) who types the account number;
  // off by any trader. The limits stay in code. The kill switch and live execution still apply.
  api.post('/mt4/auto', mt4On, trade, (req, res) => {
    const on = req.body?.on;
    if (typeof on !== 'boolean') return res.status(400).json({ error: 'on must be true or false' });
    if (on) {
      const role = req.who?.role ?? (openRoom ? 'admin' : null);
      if (role !== 'admin') return res.status(403).json({ error: 'Only the owner (admin) turns automatic trading on' });
      const acct = String(req.body?.account || ''), allow = mt4.settings().allowlist || [];
      if (!allow.some(a => String(a.login) === acct)) return res.status(400).json({ error: 'Type the MT4 account number to confirm' });
    }
    if (on && !store.setting('auto.trial')) store.setSetting('auto.trial', { start: new Date().toISOString(), equity: mt4.terminal()?.equity ?? null });
    store.setSetting('auto', { on, at: new Date().toISOString(), by: `${who(req)} (room)`, ...(on ? { decision: 'turned on in the room after typing the account number', account: String(req.body.account) } : {}) });
    console.warn(`[auto] turned ${on ? 'ON' : 'off'} in the room by ${who(req)}`);
    res.json({ ...autoStatus(store, mt4), watchdog: watchdogNow(), trial: trialReport(store, mt4) });
  });
  api.get('/mt4/tickets/:id', mt4On, (req, res) => { const s = /^[0-9a-f]{12}$/.test(req.params.id) ? mt4.status(req.params.id) : null; s ? res.json(s) : res.status(404).json({ error: 'No such ticket' }); });
  api.post('/mt4/kill', mt4On, (req, res) => {
    if (req.body?.on !== true) return res.status(400).json({ error: 'The kill switch is turned off in the server\'s terminal only (npm run mt4 -- kill off)' });
    store.setSetting('mt4.kill', { on: true, at: new Date().toISOString(), by: who(req) }); res.json({ kill: true });
  });
  // the signal log: latest entries, the per-rule record, and the chain check
  api.get('/signals', (req, res) => res.json({ signals: store.listSignals(Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100))), total: store.signalCount() }));
  api.get('/signals/stats', (req, res) => { const st = ruleStats(store.gradedSignals()); res.json({ rules: st, demoted: Object.keys(demotedRules(st)), horizon: SIGNAL.horizon, minSample: SIGNAL.minSample, total: store.signalCount(),
    note: 'Forward results only: each signal was logged before its outcome existed. Excess return against the benchmark after assumed costs (hypothetical, not a net result).' }); });
  api.get('/signals/verify', (req, res) => res.json(verifySignals(store.signalRows())));
  api.get('/scan/universes', (req, res) => res.json({ universes: listUniverses(), default: process.env.SCAN_UNIVERSE ? 'custom' : DEFAULT_UNIVERSE }));
  api.get('/watchlist', (req, res) => res.json({ watchlist: store.watchlist() }));
  api.post('/watchlist', (req, res) => {
    const symbol = String(req.body?.symbol || '').trim().toUpperCase(), note = req.body?.note;
    if (!SYMBOL.test(symbol)) return res.status(400).json({ error: 'symbol must be a ticker' });
    if (note != null && (typeof note !== 'string' || note.length > 200)) return res.status(400).json({ error: 'note must be text, at most 200 characters' });
    if (store.watchlist().length >= 20 && !store.watchlist().some(w => w.symbol === symbol)) return res.status(409).json({ error: 'The watch list holds at most 20 names' });
    store.watch(symbol, note || null);
    res.status(201).json({ watchlist: store.watchlist() });
  });
  api.delete('/watchlist/:symbol', (req, res) => (store.unwatch(String(req.params.symbol).toUpperCase()) ? res.json({ watchlist: store.watchlist() }) : res.status(404).json({ error: 'Not on the watch list' })));

  api.get('/execution/profiles', (req, res) => res.json({ profiles: listProfiles(), default: 'nobroker' }));
  // the position size for a person's account: the one calculation (server/execution/sizing.js); computed on demand, never
  // written into the round or the prediction log. The exchange rate is read live when the currencies differ.
  api.get('/rounds/:id/size', wrap(async (req, res) => {
    const q = req.query, equity = Number(q.equity), riskPct = q.risk == null ? 1 : Number(q.risk), currency = String(q.currency || '').toUpperCase() || null, pid = String(q.profile || 'nobroker');
    if (!(equity > 0) || equity > 1e12) return res.status(400).json({ error: 'equity must be a positive number' });
    if (!(riskPct > 0 && riskPct <= 10)) return res.status(400).json({ error: 'risk must be above 0 and at most 10 (%)' });
    if (currency && !/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ error: 'currency must be a 3 letter code' });
    const units = q.units == null ? null : Number(q.units);
    if (units != null && !(units >= 0)) return res.status(400).json({ error: 'units must be zero or more' });
    const profile = profileFor(pid);
    if (!profile) return res.status(400).json({ error: 'Unknown execution profile' });
    const r = store.getRound(req.params.id);
    if (!r) return res.status(404).json({ error: 'Round not found' });
    // rounds saved before these fields existed: the quote unit and the memo's ceiling come from the round itself
    const saved = r.tradePlan || tradePlan(r), plan = saved && { ...saved, sourceUnit: saved.sourceUnit ?? r.instrument?.sourceUnit ?? null, ceilingPct: saved.ceilingPct ?? (r.size != null ? +(r.size * (r.lev || 1)).toFixed(1) : null) }, native = plan?.currency;
    const fx = currency && native && currency !== native && market.fx ? await market.fx(native, currency).catch(() => null) : null;
    res.json(positionSize({ plan, account: { equity, currency }, riskPct, fx, profile, ceilingPct: plan?.ceilingPct ?? null, units }));
  }));
  api.get('/rounds/:id/execution', (req, res) => {
    const id = String(req.query.profile || 'nobroker');
    if (!profileFor(id)) return res.status(400).json({ error: 'Unknown execution profile' });
    const r = store.getRound(req.params.id);
    if (!r) return res.status(404).json({ error: 'Round not found' });
    if (!r.tradePlan) r.tradePlan = tradePlan(r);
    res.json(evaluateExecution({ ...r, id: r.id }, { profileId: id, predictionHash: store.predictionFor(r.id)?.hash || null }));
  });

  // the prediction log: the latest entries, and a check that no entry was changed after it was written
  api.get('/predictions', (req, res) => {
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 50));
    res.json({ predictions: store.listPredictions(limit) });
  });
  api.get('/predictions/verify', (req, res) => res.json(verifyChain(store.predictionRows())));
  api.get('/predictions/:roundId', (req, res) => {
    const p = store.predictionFor(req.params.roundId);
    p ? res.json(p) : res.status(404).json({ error: 'No prediction for this round' });
  });

  api.get('/orders', (req, res) => {
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    res.json({ orders: store.listOrders(limit) });
  });

  /* ---------- the broker (cTrader, demo): viewers see it, traders and admins send, admins connect ---------- */
  // tests pass a broker built on a fake client; without one the routes answer that the broker is not set up
  const brk = (req, res, next) => (broker ? next() : res.status(503).json({ error: 'The broker link is not set up on this server' }));
  const fail = (res, e) => (e.status ? res.status(e.status).json({ error: e.message, ...(e.blocked ? { blocked: e.blocked } : {}) }) : Promise.reject(e));
  const ROUND_ID = /^[0-9a-f-]{36}$/;
  api.get('/broker/status', brk, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json({ ...(await broker.status()), canTrade: ['trader', 'admin'].includes(req.who?.role ?? (openRoom ? 'admin' : 'viewer')), role: req.who?.role ?? (openRoom ? 'admin' : 'viewer') })));
  // opened in a new tab: cTrader asks the account owner, then comes back to /api/broker/callback
  api.get('/broker/connect', brk, admin, (req, res) => { try { res.redirect(302, broker.startConnect(who(req))); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } });
  api.get('/broker/callback', brk, admin, wrap(async (req, res) => {
    const code = String(req.query.code || ''), state = String(req.query.state || '');
    const page = (title, text) => res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:16px system-ui;background:#0b0f14;color:#e6edf3;display:grid;place-items:center;min-height:90vh;text-align:center"><div><h2>${title}</h2><p>${text}</p><p style="opacity:.6">You can close this tab and go back to the room.</p></div>`);
    if (req.query.error) return page('Not connected', 'cTrader did not give access.');
    if (!code || code.length > 2000 || !/^[\w-]{8,100}$/.test(state)) return res.status(400).json({ error: 'Missing code or state' });
    try { const r = await broker.finishConnect(code, state); page('Connected', `Demo account ${Number(r.login) || ''} is linked to the room.`); }
    catch (e) { if (!e.status) console.warn('[broker] connect failed:', e.message); page('Not connected', String(e.message).replace(/[<>&]/g, '')); }
  }));
  api.post('/broker/disconnect', brk, admin, (req, res) => { broker.disconnect(who(req)); res.json({ ok: true }); });
  api.post('/broker/method', brk, admin, (req, res) => {
    if (!['B', 'C'].includes(req.body?.method)) return res.status(400).json({ error: 'method must be B or C' });
    res.json({ method: broker.setMethod(req.body.method) });
  });
  const roundFor = (req, res) => {
    const id = String(req.body?.roundId || '');
    if (!ROUND_ID.test(id)) { res.status(400).json({ error: 'roundId is required' }); return null; }
    const r = store.getRound(id);
    if (!r) { res.status(404).json({ error: 'Round not found' }); return null; }
    return r;
  };
  api.post('/broker/preview', brk, wrap(async (req, res) => { const r = roundFor(req, res); if (r) await broker.preview(r).then(v => res.json(v), e => fail(res, e)); }));
  api.post('/broker/orders', brk, trade, wrap(async (req, res) => {
    const r = roundFor(req, res); if (!r) return;
    if (typeof req.body?.previewId !== 'string' || !ROUND_ID.test(req.body.previewId)) return res.status(400).json({ error: 'previewId is required' });
    await broker.send(r, req.body.previewId, who(req)).then(v => res.status(201).json(v), e => fail(res, e));
  }));
  api.get('/broker/positions', brk, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await broker.positions())));
  api.post('/broker/positions/:id/close', brk, trade, wrap(async (req, res) => {
    if (!ROUND_ID.test(req.params.id)) return res.status(400).json({ error: 'Bad position id' });
    if (!['half', 'all'].includes(req.body?.part ?? 'all')) return res.status(400).json({ error: 'part must be half or all' });
    await broker.close(req.params.id, req.body?.part ?? 'all', who(req)).then(() => res.json({ ok: true }), e => fail(res, e));
  }));
  api.post('/broker/positions/:id/add', brk, trade, wrap(async (req, res) => {
    if (!ROUND_ID.test(req.params.id)) return res.status(400).json({ error: 'Bad position id' });
    await broker.addHalf(req.params.id, who(req)).then(v => res.json(v), e => fail(res, e));
  }));
  api.post('/broker/close-all', brk, trade, wrap(async (req, res) => res.json(await broker.closeAll(who(req)))));
  // the demo against the benchmark, for the Scoreboard
  api.get('/broker/benchmark', brk, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await broker.benchmark())));
  api.get('/broker/log', brk, (req, res) => res.set('Cache-Control', 'no-store').json({ log: broker.log(Math.max(0, +req.query.since || 0)) }));

  api.use((req, res) => res.status(404).json({ error: 'Not found' }));

  /* ---------- Econ Pulse: the economy screen, its own small server mounted beside ours ----------
     Mounted before the /api router so /api/econ/* is not swallowed by it. Its data needs a session
     like the rest of the API, /economy and /focus.html like any page; the widget script and the
     fonts are plain static files, so the room and the button can load them. The screen itself is
     unchanged: /economy is our own wrapper around its component, with a way back to the room. */
  if (econ) {
    const econHandler = (req, res, next) => Promise.resolve(econ.handler(req, res, next)).catch(next);
    const open = (req, res, next) => next();
    // NOT pageGuard: a code opens the room for one page load, and pageGuard spends that one load.
    // These pages only need a live session, so they check it without spending or ending anything.
    const hasSession = (req, res, next) => (auth.session(req) ? next() : res.redirect(302, '/'));
    const econPage = openRoom ? open : hasSession;
    app.use('/api/econ', openRoom ? open : auth.apiGuard, econHandler);
    app.use(['/econ-pulse.js', '/button.js', '/fonts'], econHandler);
    app.get('/focus.html', econPage, econHandler);
    app.get(['/economy', '/economy/'], econPage, (req, res) => {
      res.set('Cache-Control', 'private, no-store').type('html').send(ECONOMY);
    });
  }

  app.use('/api', api);

  // the room itself, only with a session; never cached by the browser or a proxy
  app.get(['/room', '/room/'], openRoom ? (req, res, next) => next() : auth.pageGuard, (req, res) => {
    res.set('Cache-Control', 'private, no-store').type('html').send(withFeatures(readFileSync(ROOM, 'utf8'), 'room'));
  });

  // public: the BackStage Capital intro and the code screen (with the optional Bull vs Bear intro fight)
  app.get(['/', '/index.html'], (req, res) => {
    res.set('Cache-Control', 'no-cache').type('html').send(withFeatures(readFileSync(join(PUBLIC, 'index.html'), 'utf8'), 'gate'));
  });
  app.use(express.static(PUBLIC, { index: 'index.html', setHeaders: res => res.set('Cache-Control', 'no-cache') }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Body must be valid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Body too large' });
    // data source errors (Yahoo, Binance, SEC) and "no ticker found"
    if (err.source) {
      // 409: the name fits more than one company (the options come back so the person can pick)
      const status = err.status === 404 || err.status === 422 || err.status === 409 ? err.status : 502;
      return res.status(status).json({ error: err.message, ...(err.options ? { options: err.options } : {}) });
    }
    console.error(err);
    res.status(500).json({ error: 'Internal error' });
  });

  return app;
}
