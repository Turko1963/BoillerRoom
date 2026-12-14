// The scanner: which names on a fixed list deserve a debate today. Two stages, and only the first runs on its own:
//   1. cheap, no AI: the same data checks as a round (tradable, fresh, enough history, liquid), a catalyst with its source
//      and time (an earnings date, a recent headline), the move against the name's own volatility, and the cost under the
//      selected execution profile (or "unknown")
//   2. an AI debate, only on the top N, only when a person clicks, within a daily budget shown on the page
// The ranking is attention (how unusual, with what evidence), never an expected value, and never a recommendation.
// External text (headlines) is data: headlines that give orders are dropped and listed.
import { preflight, cleanExternal, freshnessOf, LIMITS } from './checks.js';
import { counterpart, NAMES as TASE_NAMES } from '../data/tase.js';
import { universeFor, DEFAULT_UNIVERSE } from '../universes/index.js';
import { features, setupsFor, regimeOf, RULES } from './setups.js';

// The universe: an explicit list, changed here or with SCAN_UNIVERSE (comma separated), plus the person's watch list.
// Liquid US shares and funds, the larger Tel Aviv shares, and the two largest coins.
// The lists themselves are files in server/universes/ (each with its source, date and status); this is the default one.
const CORE = universeFor(DEFAULT_UNIVERSE);
export const UNIVERSE = { list: CORE.symbols, why: CORE.why };
export const SCAN = {
  maxSymbols: 120,     // per scan, to stay within the free sources' rate limits (a universe file can hold more; the rest are listed as left out)
  delayedMin: 20,      // an open market's price older than this is flagged as delayed beyond the usual 15 to 20 minutes
  topN: 3,             // how many of the ranked names may go to an AI debate
  aiPerDay: 3,         // AI debates started from the scanner per day (each is a paid model call); Rules debates are free
  catalystDays: 14,    // an earnings date this many days ahead counts as a catalyst
  newsHours: 48        // a headline this recent counts as a catalyst
};
export const symbolsOf = (env = process.env) => (env.SCAN_UNIVERSE ? env.SCAN_UNIVERSE.split(',').map(s => s.trim().toUpperCase()).filter(Boolean) : UNIVERSE.list);
export const settingsOf = (env = process.env) => ({ ...SCAN, topN: +env.SCAN_TOP_N || SCAN.topN, aiPerDay: env.SCAN_AI_BUDGET != null && env.SCAN_AI_BUDGET !== '' ? Math.max(0, +env.SCAN_AI_BUDGET || 0) : SCAN.aiPerDay });
export const SYMBOL = /^[A-Z0-9]{1,6}([.-][A-Z]{1,3})?$/;

const FX_ILS = 3.5, r2 = v => +v.toFixed(2), iso = t => (t ? new Date(t).toISOString() : null);

/**
 * The market's state for this name, from the session the exchange itself reports through the data source (holidays, half
 * days and the Tel Aviv week included): no weekday or hour rules here. Coins trade around the clock.
 */
export function sessionState(session, crypto, now = Date.now()) {
  if (crypto) return { state: 'always open', start: null, end: null, tz: 'UTC', source: 'coins trade around the clock' };
  if (!session?.start || !session?.end) return { state: 'unknown', start: null, end: null, tz: null, source: 'no session reported' };
  const state = now < session.start ? 'closed (not yet open)' : now >= session.end ? 'closed (session over)' : 'open';
  return { state, start: iso(session.start), end: iso(session.end), tz: session.tz || null, source: 'the exchange session as Yahoo Finance reports it' };
}
const mean = a => a.reduce((t, v) => t + v, 0) / (a.length || 1);

// the same rule as the live provider: a two or three letter suffix is an exchange (BMW.DE); one letter is a US class share (BRK.B)
const BENCH = { US: 'SPY', TASE: 'TA35.TA', CRYPTO: 'BTC' }, CRYPTO = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE', 'ADA']);
const marketOf = k => (k.kind === 'crypto' ? 'CRYPTO' : /\.TA$/.test(k.symbol) ? 'TASE' : /\.[A-Z]{2,3}$/.test(k.symbol) ? 'OTHER' : 'US');

/** Cost of a round trip under a profile, before any position exists (commission both ways plus the spread), or unknown. */
export function scanCost(profile) {
  if (!profile || profile.id === 'nobroker') return { status: 'n/a', text: 'No broker selected: no cost applied, nothing here is net.' };
  const F = profile.fields, need = ['commission', 'spread'], missing = need.filter(k => !F[k] || F[k].status === 'unknown');
  if (missing.length) return { status: 'unknown', missing, text: `Not verified for ${profile.name}: ${missing.join(', ')}.` };
  const status = need.map(k => F[k].status).includes('assumed') ? 'assumed' : need.map(k => F[k].status).includes('configured') ? 'configured' : 'observed';
  return { status, pct: r2(2 * F.commission.value + F.spread.value), text: `Commission both ways plus the spread under ${profile.name} (${status}).` };
}

/** One name through the cheap stage: { candidate } or { excluded: { symbol, why } }. */
export async function screen(symbol, sources, { profile = null, now = Date.now(), settings = SCAN, watched = false, bench = null, regime = null, demoted = {} } = {}) {
  const px = await Promise.resolve(sources.prices(symbol)).catch(e => ({ error: e.message }));
  if (!px || px.error || !px.candles?.length) return { excluded: { symbol, why: `No price data (${px?.error || 'no candles'}).` } };
  const crypto = px.kind === 'crypto', c = px.candles;
  const x = { kind: px.kind, p: px.price, prevClose: c.at(-2)?.c, candles: c, currency: px.currency, instrument: { type: px.type || (crypto ? 'CRYPTO' : null), exchange: px.exchange, asOf: px.asOf } };
  const { vetoes } = preflight(x, now);
  if (vetoes.length) return { excluded: { symbol, why: vetoes.map(v => v.why).join(' ') } };
  // what the price did, against the name's own volatility (measured)
  const rets = c.slice(-21).map((k, i, a) => (i ? k.c / a[i - 1].c - 1 : null)).slice(1), vol = Math.sqrt(mean(rets.map(v => v * v))) * 100;
  const day = (px.price / c.at(-2).c - 1) * 100, week = c.length > 5 ? (px.price / c.at(-6).c - 1) * 100 : null, z = vol > 0 ? day / vol : 0;
  // shekels to dollars at the live rate when the caller passes one (settings.ilsUsd, dollars per shekel), else a fixed 3.5
  const ilsUsd = settings.ilsUsd > 0 ? settings.ilsUsd : 1 / FX_ILS;
  const last = c.slice(-20), traded = crypto ? mean(last.map(k => k.qv || k.v * k.c)) : mean(last.map(k => (k.v || 0) * k.c)) * (px.currency === 'ILS' ? ilsUsd : 1);
  // catalysts, each with its source and time
  const [sum, heads] = await Promise.all([crypto || !sources.summary ? null : Promise.resolve(sources.summary(symbol)).catch(() => null), sources.news ? Promise.resolve(sources.news(symbol)).catch(() => []) : []]);
  const clean = cleanExternal(heads || [], 'news'), catalysts = [];
  const ed = sum?.earningsDate, days = ed ? (ed - now) / 864e5 : null;
  if (days != null && days >= -1 && days <= settings.catalystDays) catalysts.push({ kind: 'earnings', what: `Earnings report ${days < 0.5 ? 'today or just out' : `in ${Math.round(days)} days`}`, when: new Date(ed).toISOString().slice(0, 10), source: 'Yahoo Finance calendar', readAt: new Date(now).toISOString() });
  // a headline counts only when it names the company or its ticker (a list of "stocks to buy" that mentions it does not)
  const base = symbol.replace(/[.-].*$/, ''), word = String(px.name || '').split(/[\s,.]+/).find(w => w.length > 2 && !/^(the|inc|corp|ltd)$/i.test(w)) || base;
  const names = new RegExp(`\\b(${[base, word].map(w => w.replace(/[^A-Za-z0-9]/g, '')).filter(Boolean).join('|')})\\b`, 'i');
  const fresh = clean.items.filter(h => h.time && now - h.time <= settings.newsHours * 36e5 && names.test(h.title || '')).sort((a, b) => b.time - a.time);
  for (const h of fresh.slice(0, 2)) catalysts.push({ kind: 'news', what: String(h.title).slice(0, 160), when: new Date(h.time).toISOString(), source: h.publisher || 'news', link: h.link || null });
  // a hypothesis is "measured" when it rests on a dated event from a named source; a move with no known cause is "unverified"
  const unusual = Math.abs(z) >= 2;
  const basis = catalysts.length ? 'measured' : 'unverified';
  const hypothesis = catalysts.length ? `${catalysts[0].kind === 'earnings' ? catalysts[0].what : `A headline from the last ${settings.newsHours} hours names it`}: the room can test whether it moves ${symbol}.`
    : unusual ? `An unusual move (${r2(day)}% today, ${r2(Math.abs(z))}× its usual day) with no dated catalyst found: cause unknown.` : 'Nothing unusual found today.';
  const attention = r2(Math.min(3, Math.abs(z)) + (catalysts.some(k => k.kind === 'earnings') ? 1 : 0) + Math.min(1, fresh.length * 0.25) + (watched ? 0.5 : 0));
  const src = px.source || (crypto ? 'Binance' : 'Yahoo Finance'), session = sessionState(px.session, crypto, now), ageMin = px.asOf ? Math.max(0, Math.round((now - px.asOf) / 60e3)) : null;
  const flags = [...(!crypto && !sum && sources.summary ? ['earnings date unavailable'] : []), ...(session.state === 'unknown' ? ['session hours unknown'] : []), ...(session.state.startsWith('closed') ? ['market closed: the price is the last close'] : []),
    ...(session.state === 'open' && ageMin != null && ageMin > settings.delayedMin ? [`price ${ageMin} min old while the market is open`] : []), ...(px.asOf ? [] : ['time of the price unknown'])];
  const data = {
    price: { value: px.price, unit: px.currency || null, sourceUnit: px.sourceUnit || px.currency || null, asOf: iso(px.asOf), ageMinutes: ageMin, source: src, freshness: freshnessOf(px.asOf, px.session, crypto, now) },
    candles: { n: c.length, first: iso(c[0]?.t), last: iso(c.at(-1)?.t), source: src, what: 'daily candles: the measured figures are computed from them' },
    session, flags,
    earnings: crypto ? null : sum ? { date: ed ? iso(ed) : null, source: 'Yahoo Finance calendar', readAt: iso(now) } : { date: null, source: 'Yahoo Finance calendar', status: 'unavailable', why: 'the source did not answer: an earnings date may be missing from this scan' },
    news: { n: fresh.length, source: 'Yahoo Finance news', readAt: iso(now) }
  };
  // stage 1 setups: frozen rules on the candles, each allowed or blocked by the market's regime
  const F = features(c, bench), setups = setupsFor(F, regime, RULES, demoted);
  // for the risk engine: the volatility unit, the sector, and 60 daily returns for correlation (_rets is dropped before output)
  const _rets = c.slice(-61).map((k, i, a) => (i ? Math.log(k.c / a[i - 1].c) : null)).slice(1);
  return { candidate: {
    setups, market: marketOf({ kind: px.kind, symbol }), levels: F ? { atr: r2(F.atr), atrPct: r2(F.atrPct) } : null, sector: sum?.sector || null, _rets,
    symbol, name: px.name || symbol, nameHe: TASE_NAMES[symbol]?.he || null, kind: px.kind, currency: px.currency || 'USD', price: px.price, asOf: iso(px.asOf), watched, data,
    measured: { dayPct: r2(day), weekPct: week == null ? null : r2(week), dailyVolPct: r2(vol), moveVsUsual: r2(z), tradedPerDay: Math.round(traded), tradedUnit: crypto ? 'USDT' : px.currency === 'ILS' ? `USD (shekels converted at ${r2(1 / ilsUsd)}${settings.ilsUsd > 0 ? ', live rate' : ', fixed rate'})` : 'USD' },
    catalysts, basis, hypothesis, attention, cost: scanCost(profile),
    unverified: ['direction: not decided until a debate', ...(profile && profile.id !== 'nobroker' && scanCost(profile).status === 'unknown' ? ['costs under the selected broker'] : []), ...(catalysts.length ? [] : ['the cause of the move'])],
    dropped: clean.alerts
  } };
}

/**
 * The whole cheap stage over a list. sources: { prices(sym), summary(sym)?, news(sym)? } (injected, so tests never touch the
 * network). The same company listed twice (a Tel Aviv share and its New York twin) is kept once, the more traded listing.
 */
export async function scan({ symbols, sources, profile = null, now = Date.now(), settings = SCAN, watch = [], concurrency = 6, universe = null, demoted = {} }) {
  const all = [...new Set([...symbols, ...watch].map(s => String(s).toUpperCase()))].filter(s => SYMBOL.test(s)), list = all.slice(0, settings.maxSymbols);
  // the regime of each market in the list, from its benchmark (the universe's own for its market)
  const mk = s => marketOf({ kind: CRYPTO.has(s) ? 'crypto' : 'stock', symbol: s }), markets = [...new Set(list.map(mk))];
  const benchFor = m => (universe?.benchmark && universe.market === m ? universe.benchmark : BENCH[m] || null);
  const vix = markets.includes('US') && sources.vix ? await Promise.resolve(sources.vix()).catch(() => null) : null;
  const regimes = Object.fromEntries(await Promise.all(markets.map(async m => {
    const b = benchFor(m), px = b ? await Promise.resolve(sources.prices(b)).catch(() => null) : null;
    const g = px?.candles?.length ? regimeOf(px.candles, { vix: m === 'US' ? vix : null }) : { label: 'unknown', why: b ? `No data for the benchmark ${b}.` : 'No benchmark for this market.', allowed: [] };
    return [m, { ...g, benchmark: b, candles: px?.candles || null, source: px ? `${px.source || 'Yahoo Finance'} daily candles of ${b}, last ${iso(px.candles?.at(-1)?.t)}` : null }];
  })));
  const results = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, async () => { while (next < list.length) { const i = next++, R = regimes[mk(list[i])];
    results[i] = await screen(list[i], sources, { profile, now, settings, watched: watch.includes(list[i]), bench: R?.candles || null, regime: R, demoted }); } }));
  const excluded = results.filter(r => r.excluded).map(r => r.excluded).concat(all.slice(settings.maxSymbols).map(symbol => ({ symbol, why: `Over the ${settings.maxSymbols} names a scan reads.` })));
  // dedupe dual listings: one entry per company
  const byKey = new Map();
  for (const { candidate: k } of results.filter(r => r.candidate)) {
    const cp = counterpart(k.symbol), key = cp ? [k.symbol, cp.symbol].sort().join('|') : k.symbol, prev = byKey.get(key);
    if (!prev) byKey.set(key, k);
    else { const [keep, drop] = prev.measured.tradedPerDay >= k.measured.tradedPerDay ? [prev, k] : [k, prev]; keep.alsoListed = drop.symbol; byKey.set(key, keep); excluded.push({ symbol: drop.symbol, why: `The same company as ${keep.symbol}, which trades more.` }); }
  }
  // measured hypotheses first, then by attention; the top N are the only ones offered for an AI debate
  const allowedN = k => k.setups.filter(s => s.allowed).length;
  const ranked = [...byKey.values()].sort((a, b) => (allowedN(b) - allowedN(a)) || (a.basis === b.basis ? b.attention - a.attention : a.basis === 'measured' ? -1 : 1)).map((k, i) => ({ ...k, rank: i + 1, debate: i < settings.topN }));
  // never force an idea: with no allowed setup anywhere, the answer is no opportunity, and why
  const withSetup = ranked.filter(k => allowedN(k) > 0), blocked = ranked.filter(k => !allowedN(k) && k.setups.length);
  const verdict = withSetup.length ? { status: 'setups', n: withSetup.length, text: `${withSetup.length} name${withSetup.length === 1 ? '' : 's'} with a setup the market allows. Edge not yet measured: a setup is a reason to look, not a forecast.` }
    : { status: 'none', text: `No opportunity today: ${blocked.length ? `${blocked.reduce((t, k) => t + k.setups.length, 0)} setup${blocked.reduce((t, k) => t + k.setups.length, 0) === 1 ? '' : 's'} on ${blocked.length} name${blocked.length === 1 ? '' : 's'}, none allowed in ${Object.entries(regimes).map(([m, g]) => `a ${g.label} ${m} market`).join(' and ')}` : 'no name shows a setup'}.` };
  return {
    asOf: new Date(now).toISOString(),
    universe: universe ? { id: universe.id, name: universe.name, market: universe.market, currency: universe.currency, benchmark: universe.benchmark, status: universe.status, asOf: universe.asOf, source: universe.source, why: universe.why, n: all.length }
      : { id: 'custom', name: 'Custom list', status: 'unverified', n: all.length, why: UNIVERSE.why },
    // each market in the scan, by its state now (from the first name's session, as the exchange reports it)
    markets: Object.fromEntries([...byKey.values()].reduce((m, k) => (m.has(marketOf(k)) ? m : m.set(marketOf(k), k.data.session)), new Map())),
    profile: profile ? { id: profile.id, name: profile.name } : null,
    regimes: Object.fromEntries(Object.entries(regimes).map(([m, { candles, ...g }]) => [m, g])),
    rules: RULES.map(r => ({ rule: r.key, hash: r.hash, side: r.side, what: r.what })), verdict,
    candidates: ranked, excluded, topN: settings.topN,
    limits: { minDollarVolume: LIMITS.minDollarVolume, catalystDays: settings.catalystDays, newsHours: settings.newsHours },
    note: 'Ranked by attention (how unusual, and whether a dated catalyst from a named source explains it), not by expected return. Not a recommendation; nothing here is traded.'
  };
}
