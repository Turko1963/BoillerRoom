// Stage 1 of the opportunity engine: deterministic setups, no AI, no cost. Pure: candles in, setups out.
//
// Each rule is frozen: id@version, its parameters and its code are hashed, and server/engine/rules-frozen.json records the
// hash of every released version. Changing a released rule without a new version fails at load (and in the tests), so a
// rule's forward record can never be rewritten after the fact. A change is a new version, graded from zero.
//
// A setup says what the price is doing, with the numbers behind it. It is not a forecast: whether a rule has an edge is
// measured forward, per version, against the benchmark (later steps). Until then every setup is "edge not yet measured".
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sma, rsi, atr, mean } from './indicators.js';

const r2 = v => (v == null || !Number.isFinite(v) ? null : +v.toFixed(2));
const pct = (a, b) => (a / b - 1) * 100;

/** What every rule reads, from daily candles (and the benchmark's, for relative strength). Null where history is short. */
export function features(c, bench = null) {
  const n = c.length, cl = c.map(k => k.c), last = c.at(-1), prev = c.at(-2);
  if (n < 60 || !prev) return null;
  const s50 = sma(cl, 50), s200 = n >= 200 ? sma(cl, 200) : null, a = atr(c, 14), vols = c.slice(-21, -1).map(k => k.v || 0);
  const hi = k => Math.max(...c.slice(-1 - k, -1).map(x => x.h)), lo = k => Math.min(...c.slice(-1 - k, -1).map(x => x.l));
  const rets = cl.slice(-21).map((v, i, x) => (i ? Math.log(v / x[i - 1]) : null)).slice(1), vol20 = Math.sqrt(mean(rets.map(v => v * v))) * Math.sqrt(252) * 100;
  const longR = cl.slice(-121).map((v, i, x) => (i ? Math.log(v / x[i - 1]) : null)).slice(1), vol120 = Math.sqrt(mean(longR.map(v => v * v))) * Math.sqrt(252) * 100;
  const bcl = bench?.map(k => k.c) || [], rs = k => (bcl.length > k && n > k ? pct(cl.at(-1), cl.at(-1 - k)) - pct(bcl.at(-1), bcl.at(-1 - k)) : null);
  return {
    price: last.c, prevClose: prev.c, open: last.o, sma50: s50, sma200: s200, atr: a, atrPct: a / last.c * 100, rsi14: rsi(cl, 14),
    high55: hi(55), low55: lo(55), high20: hi(20), low20: lo(20), lowLast3: Math.min(...c.slice(-3).map(k => k.l)),
    volRatio: mean(vols) > 0 ? (last.v || 0) / mean(vols) : null, vol20, vol120, volSpike: vol120 > 0 ? vol20 / vol120 : null,
    gapPct: pct(last.o, prev.c), dayPct: pct(last.c, prev.c), closeVsOpen: last.c - last.o,
    rs20: rs(20), rs60: rs(60), aboveSma50: last.c > s50, aboveSma200: s200 == null ? null : last.c > s200, n
  };
}

// The rules. evaluate(f) returns null (no setup) or { side, why, numbers }. Parameters are part of the frozen hash.
const DEFS = [
  { id: 'trend-breakout', version: 1, side: 'long', params: { lookback: 55, minVolRatio: 1.5 },
    what: 'A close above the highest high of the last 55 sessions, in an uptrend, on heavy volume.',
    evaluate: (f, p) => f.price > f.high55 && f.aboveSma50 && f.aboveSma200 !== false && f.volRatio >= p.minVolRatio
      ? { why: `Closed at ${r2(f.price)}, above the ${p.lookback}-session high of ${r2(f.high55)}, on ${r2(f.volRatio)}× the usual volume, above the 50-day average.`, numbers: { high55: r2(f.high55), volRatio: r2(f.volRatio) } } : null },
  { id: 'pullback-uptrend', version: 1, side: 'long', params: { atrBand: 1, rsiMin: 38, rsiMax: 55 },
    what: 'In an uptrend (50-day average above the 200-day), the price came back to the 50-day average and closed up.',
    evaluate: (f, p) => f.sma200 != null && f.sma50 > f.sma200 && f.price > f.sma200 && Math.abs(f.lowLast3 - f.sma50) <= p.atrBand * f.atr && f.dayPct > 0 && f.rsi14 >= p.rsiMin && f.rsi14 <= p.rsiMax
      ? { why: `Pulled back to the 50-day average (${r2(f.sma50)}) within ${p.atrBand} ATR in the last 3 sessions and closed up ${r2(f.dayPct)}%; RSI ${r2(f.rsi14)}.`, numbers: { sma50: r2(f.sma50), rsi14: r2(f.rsi14) } } : null },
  { id: 'relative-strength', version: 1, side: 'long', params: { minRs60: 10, minRs20: 0 },
    what: 'Beat its benchmark by 10 points or more over 60 sessions and is still ahead over 20, above its 50-day average.',
    evaluate: (f, p) => f.rs60 != null && f.rs60 >= p.minRs60 && f.rs20 >= p.minRs20 && f.aboveSma50
      ? { why: `${r2(f.rs60)} points ahead of the benchmark over 60 sessions, ${r2(f.rs20)} over 20, above the 50-day average.`, numbers: { rs60: r2(f.rs60), rs20: r2(f.rs20) } } : null },
  { id: 'gap-and-hold', version: 1, side: 'long', params: { minGap: 3, minVolRatio: 2 },
    what: 'Opened 3% or more above the last close and held it to the close, on twice the usual volume.',
    evaluate: (f, p) => f.gapPct >= p.minGap && f.closeVsOpen >= 0 && f.volRatio >= p.minVolRatio
      ? { why: `Gapped up ${r2(f.gapPct)}% and closed at or above the open, on ${r2(f.volRatio)}× the usual volume.`, numbers: { gapPct: r2(f.gapPct), volRatio: r2(f.volRatio) } } : null },
  { id: 'oversold-uptrend', version: 1, side: 'long', params: { maxRsi: 32 },
    what: 'Oversold (RSI under 32) while still above its 200-day average: a pullback inside a long uptrend.',
    evaluate: (f, p) => f.aboveSma200 === true && f.rsi14 < p.maxRsi
      ? { why: `RSI ${r2(f.rsi14)} while above the 200-day average (${r2(f.sma200)}).`, numbers: { rsi14: r2(f.rsi14), sma200: r2(f.sma200) } } : null },
  { id: 'trend-breakdown', version: 1, side: 'short', params: { lookback: 55, minVolRatio: 1.5 },
    what: 'A close below the lowest low of the last 55 sessions, in a downtrend, on heavy volume.',
    evaluate: (f, p) => f.price < f.low55 && !f.aboveSma50 && f.aboveSma200 === false && f.volRatio >= p.minVolRatio
      ? { why: `Closed at ${r2(f.price)}, below the ${p.lookback}-session low of ${r2(f.low55)}, on ${r2(f.volRatio)}× the usual volume, below both averages.`, numbers: { low55: r2(f.low55), volRatio: r2(f.volRatio) } } : null }
];

export const hashOf = d => createHash('sha256').update(JSON.stringify([d.id, d.version, d.side, d.params, d.evaluate.toString()])).digest('hex').slice(0, 16);
export const FROZEN = JSON.parse(readFileSync(new URL('./rules-frozen.json', import.meta.url), 'utf8'));

/** Every rule with its key (id@version) and hash; a released version whose code or parameters changed refuses to load. */
export function loadRules(defs = DEFS, frozen = FROZEN) {
  return defs.map(d => {
    const key = `${d.id}@${d.version}`, hash = hashOf(d);
    if (!frozen[key]) throw new Error(`Rule ${key} is not released: add its hash to rules-frozen.json (${hash})`);
    if (frozen[key] !== hash) throw new Error(`Rule ${key} changed after release (hash ${hash}, released ${frozen[key]}): give it a new version`);
    return Object.freeze({ ...d, key, hash });
  });
}
// the released set: loaded lazily so the release script can read the definitions before their hashes are recorded
export const DEFINITIONS = DEFS;
export const RULES = process.env.RULES_RELEASE === '1' ? [] : loadRules();

// Which setups each regime allows. In a bad regime the right output is less risk or none.
export const ALLOWED = {
  'trend-up': ['trend-breakout', 'pullback-uptrend', 'relative-strength', 'gap-and-hold', 'oversold-uptrend'],
  range: ['pullback-uptrend', 'oversold-uptrend', 'relative-strength'],
  'trend-down': ['trend-breakdown'],
  'risk-off': ['trend-breakdown'],
  'high-vol': [],
  // the benchmark's own volatility jumped but the VIX is calm (the owner's decision, 2026-12-18): the two setups that buy
  // strength or a pullback inside an uptrend, at the same fixed risk per trade
  choppy: ['relative-strength', 'pullback-uptrend'],
  unknown: []
};

/**
 * The regime of a market, from its benchmark's candles (and the VIX for the US when known):
 *   high-vol    the VIX is above 30, or the benchmark's 20-day volatility is 1.5x its 6-month level or more and the VIX
 *               (when known) is above 22
 *   choppy      that volatility jump with a calm VIX (22 or under): only the two conservative setups
 *   risk-off    below its 200-day average with the VIX above 20 (US), or below the 200-day and falling over 20 sessions
 *   trend-up    above its 50 and 200-day averages, with the 50 above the 200
 *   trend-down  below both averages, with the 50 below the 200
 *   range       anything else
 * Event weeks (central banks, inflation) need a calendar that is not connected: never detected, and said so.
 */
export function regimeOf(bench, { vix = null } = {}) {
  const f = bench && features(bench);
  if (!f || f.sma200 == null) return { label: 'unknown', why: 'Not enough benchmark history (200 sessions needed).', eventWeek: 'not detected: no economic calendar is connected' };
  const fell = f.price < bench.at(-21).c, num = { price: r2(f.price), sma50: r2(f.sma50), sma200: r2(f.sma200), vol20: r2(f.vol20), vol120: r2(f.vol120), vix };
  const label = (vix != null && vix > 30) || (f.volSpike >= 1.5 && (vix == null || vix > 22)) ? 'high-vol'
    : f.volSpike >= 1.5 ? 'choppy'
    : !f.aboveSma200 && ((vix != null && vix > 20) || fell) ? 'risk-off'
    : f.aboveSma50 && f.aboveSma200 && f.sma50 > f.sma200 ? 'trend-up'
    : !f.aboveSma50 && !f.aboveSma200 && f.sma50 < f.sma200 ? 'trend-down' : 'range';
  const why = { choppy: `Volatility ${r2(f.vol20)}% against ${r2(f.vol120)}% over 6 months, but the VIX is calm at ${vix}: only relative strength and pullbacks.`, 'high-vol': `Volatility ${r2(f.vol20)}% against ${r2(f.vol120)}% over 6 months${vix != null ? `, VIX ${vix}` : ''}.`,
    'risk-off': `Below its 200-day average (${r2(f.sma200)})${vix != null ? ` with the VIX at ${vix}` : ''}${fell ? ', and lower than 20 sessions ago' : ''}.`,
    'trend-up': `Above its 50-day (${r2(f.sma50)}) and 200-day (${r2(f.sma200)}) averages.`, 'trend-down': `Below its 50-day (${r2(f.sma50)}) and 200-day (${r2(f.sma200)}) averages.`,
    range: 'Between its averages: no clear trend.' }[label];
  return { label, why, numbers: num, allowed: ALLOWED[label], eventWeek: 'not detected: no economic calendar is connected' };
}

/** The setups a name shows, each marked allowed or not by the regime (a blocked setup is kept, with the reason). */
export function setupsFor(f, regime, rules = RULES, demoted = {}) {
  if (!f) return [];
  return rules.map(r => { const hit = r.evaluate(f, r.params); if (!hit) return null;
    const inRegime = (ALLOWED[regime?.label] || []).includes(r.id), d = demoted[r.key], allowed = inRegime && !d;
    const blockedBy = !inRegime ? `not allowed in a ${regime?.label || 'unknown'} market` : d ? `demoted: ${d.n} graded signals, ${d.expectancy}% a signal against the benchmark (95%: ${d.interval[0]} to ${d.interval[1]})` : null;
    return { rule: r.key, hash: r.hash, side: r.side, what: r.what, why: hit.why, numbers: hit.numbers, allowed, blockedBy, edge: d ? 'below the benchmark' : 'not yet measured' };
  }).filter(Boolean);
}
