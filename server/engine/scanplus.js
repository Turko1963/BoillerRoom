// The scanner's second look, for the account that would trade the idea (the Colmex MT4 account). Pure: everything it reads
// is passed in, so tests never touch the network or a terminal. It never changes the frozen rules, the ranking or the
// signal log: it adds, per candidate,
//   broker     the Colmex symbol, or null when the bridge cannot send this name
//   fit        does the smallest order Colmex takes fit the risk budget, with a stop of 2 ATR (the plan's volatility stop)
//   costs      the spread Colmex quotes now (the terminal's own bid and ask) and the commission, when the owner set one
//   openCheck  after the open: is the idea still where the signal found it, or did the price run past it
// and alertsFrom() picks the names worth a person's attention right now (every check above passes).
// A guess is never made silently: anything not known is "unknown", with why.

import { readFileSync } from 'node:fs';

// AUTO.riskPct in autotrade.js (not imported: autotrade -> scanreview -> scanplus); a test keeps them equal
export const AUTO_RISK_PCT = 0.5;
// Wall Street under automatic trading (AUTO.us in autotrade.js; the owner's decision, 2026-12-18): Colmex's smallest US order
// is 10 shares, so 2% risk to a 1 ATR stop
export const AUTO_US = { riskPct: 2, stopAtr: 1 };

export const STOP_ATR = 2;            // the plan's stop: 2 ATR from the entry (server/engine/plan.js: ATR is taken as R / 2)
export const TARGET_R = 2.2;          // the plan's target, in R (server/engine/manage.js RULES.target)
export const CHASE_ATR = 1;           // after the open, a move of more than 1 ATR in the idea's direction is a late entry
export const OPEN_WAIT_MIN = 10;      // the open check waits this long after the session starts (the first minutes are noise)
const r2 = v => +(+v).toFixed(2);

/** The side an idea would take: the first allowed setup's, else the first setup's, else none. */
export const sideOf = k => { const s = (k.setups || []).find(x => x.allowed) || (k.setups || [])[0]; return s ? (s.side === 'short' ? 'short' : 'long') : null; };

/**
 * Does the smallest Colmex order fit the risk budget? spec: the terminal's report for the Colmex symbol (minLot,
 * contractSize); budget in USD; ilsUsd: dollars per shekel for a Tel Aviv share.
 */
export function fitOf(k, { spec, budget, ilsUsd, riskPct, stopAtr = STOP_ATR }) {
  const atr = k.levels?.atr;
  if (!(atr > 0)) return { status: 'unknown', why: 'No volatility (ATR) for this name: the stop cannot be estimated.' };
  if (!(budget > 0)) return { status: 'unknown', why: 'No account equity yet: the MT4 terminal has not reported.' };
  const ils = k.currency === 'ILS';
  if (ils && !(ilsUsd > 0)) return { status: 'unknown', why: 'No shekel rate right now: the risk of a Tel Aviv share cannot be checked.' };
  if (!spec || !(spec.minLot > 0)) return { status: 'unknown', why: 'The terminal has not reported this symbol yet (it does on its next poll).' };
  const unit = (spec.contractSize > 0 ? spec.contractSize : 1), minUnits = spec.minLot * unit;
  const stopDist = stopAtr * atr, perUnit = stopDist * (ils ? ilsUsd : 1), minRisk = minUnits * perUnit;
  const maxUnits = Math.floor(budget / perUnit / unit / (spec.lotStep || spec.minLot)) * (spec.lotStep || spec.minLot) * unit;
  const ok = minRisk <= budget;
  return {
    status: ok ? 'fits' : 'too wide', budget: r2(budget), riskPct, stopDist: r2(stopDist), stopPct: r2(stopDist / k.price * 100), perUnitUsd: r2(perUnit),
    minUnits, minRiskUsd: r2(minRisk), units: ok ? maxUnits : 0,
    why: ok ? `A ${stopAtr} ATR stop (${r2(stopDist / k.price * 100)}%) risks $${r2(perUnit)} a share: up to ${maxUnits} shares within $${r2(budget)} (${riskPct}% of equity).`
      : `Colmex's smallest order (${minUnits} shares) with a ${stopAtr} ATR stop risks $${r2(minRisk)}, over the $${r2(budget)} budget (${riskPct}% of equity).`
  };
}

/** The spread Colmex quotes now, and the commission when set: a round trip in % of the position. */
export function costsOf({ spec, commission, now }) {
  const spread = spec && spec.bid > 0 && spec.ask >= spec.bid ? (spec.ask - spec.bid) / ((spec.ask + spec.bid) / 2) * 100 : null;
  const age = spec?.quoteTime ? Math.round((now - spec.quoteTime) / 60e3) : null;
  const c = commission?.pctPerSide;
  const parts = { spreadPct: spread == null ? null : r2(spread), spreadAsOf: spec?.quoteTime ? new Date(spec.quoteTime).toISOString() : null, spreadSource: 'the Colmex MT4 terminal\'s bid and ask',
    commissionPct: c ?? null, commissionSource: commission?.source || null };
  if (spread == null) return { status: 'unknown', ...parts, text: 'No Colmex quote for this symbol yet: costs unknown.' };
  const stale = age != null && age > 30 ? ` (quote ${age} min old: the market may be closed, when spreads are wider)` : '';
  if (c == null) return { status: 'spread only', ...parts, roundTripPct: r2(spread), text: `Spread at Colmex ${r2(spread)}%${stale}. Commission not set: npm run mt4 -- commission <% a side> "<source>".` };
  return { status: 'observed + configured', ...parts, roundTripPct: r2(spread + 2 * c), text: `Round trip about ${r2(spread + 2 * c)}%: spread ${r2(spread)}% at Colmex${stale} plus ${c}% commission each way (${commission.source}).` };
}

/**
 * After the open, is the idea still where the signal found it? The reference is the last completed close (the signal's
 * session): a long whose price ran more than 1 ATR up is late, one that fell through the 2 ATR stop is invalid, one past
 * the target is missed; a short mirrors it. Before the open, or with no side, there is nothing to check yet.
 */
export function openCheckOf(k, now) {
  const s = k.data?.session, side = sideOf(k), atr = k.levels?.atr;
  if (!side) return { state: 'no setup', why: 'No setup on this name: nothing to check.' };
  if (k.kind === 'crypto') return { state: 'n/a', why: 'Coins trade around the clock: no open to check.' };
  if (!s || s.state !== 'open') return { state: 'before the open', why: 'The market is not open: the check runs after the open.' };
  const since = s.start ? (now - Date.parse(s.start)) / 60e3 : null;
  if (since != null && since < OPEN_WAIT_MIN) return { state: 'wait', why: `The market opened ${Math.round(since)} min ago: the check runs ${OPEN_WAIT_MIN} min after the open.` };
  if (!(atr > 0) || k.measured?.dayPct == null) return { state: 'unknown', why: 'No volatility or no move today: cannot check.' };
  const ref = k.price / (1 + k.measured.dayPct / 100), d = side === 'long' ? 1 : -1, moved = d * (k.price - ref) / atr;
  const stop = ref - d * STOP_ATR * atr, target = ref + d * STOP_ATR * TARGET_R * atr, f = v => r2(v);
  const base = { ref: f(ref), price: k.price, movedAtr: f(moved), stop: f(stop), target: f(target), side };
  if (moved <= -STOP_ATR) return { ...base, state: 'invalidated', why: `Since the last close it moved ${f(Math.abs(moved))} ATR against the idea, through the ${STOP_ATR} ATR stop.` };
  if (moved >= STOP_ATR * TARGET_R) return { ...base, state: 'missed', why: `It already ran ${f(moved)} ATR, past the target: the move happened without us.` };
  if (moved > CHASE_ATR) return { ...base, state: 'late', why: `It ran ${f(moved)} ATR since the last close: an entry now has less room and a wider stop.` };
  return { ...base, state: 'valid', why: `Within ${CHASE_ATR} ATR of the last close (${f(moved)} ATR): the idea is still where the signal found it.` };
}

/**
 * Every candidate, with the broker symbol, the fit, the costs and the open check. mapped: room ticker -> Colmex symbol;
 * terminal: the EA's last report ({ equity, specs }); riskPct: the bridge's risk setting; ilsUsd: dollars per shekel.
 */
export function enrich(out, { mapped = {}, terminal = null, riskPct = 1, ilsUsd = null, commission = null, us = null, now = Date.now() } = {}) {
  const budget = terminal?.equity > 0 ? terminal.equity * riskPct / 100 : null;
  for (const k of out.candidates || []) {
    const sym = mapped[k.symbol] || null, spec = sym ? terminal?.specs?.[sym] || null : null;
    k.broker = { name: 'Colmex', symbol: sym, tradable: !!sym, why: sym ? `Colmex ${sym}` : 'Not on the Colmex account: the MT4 bridge cannot send it.' };
    // us: Wall Street's own risk and stop under automatic trading (AUTO_US)
    const u = us && k.currency !== 'ILS' && !/\.TA$/.test(k.symbol) ? us : null, rp = u ? u.riskPct : riskPct;
    k.fit = sym ? fitOf(k, { spec, budget: u && terminal?.equity > 0 ? terminal.equity * rp / 100 : budget, ilsUsd, riskPct: rp, ...(u ? { stopAtr: u.stopAtr } : {}) }) : { status: 'n/a', why: 'Not on the Colmex account.' };
    k.costs = sym ? costsOf({ spec, commission, now }) : null;
    k.openCheck = openCheckOf(k, now);
  }
  out.account = { broker: 'Colmex', equity: terminal?.equity ?? null, currency: terminal?.currency || null, riskPct, budget: budget == null ? null : r2(budget), ilsUsd,
    seenAt: terminal?.seenAt || null, tradable: (out.candidates || []).filter(k => k.broker?.tradable).length };
  return out;
}

/** Worth a person's look now: an allowed setup, tradable at Colmex, the smallest order fits, and still valid after the open. */
export const alertsFrom = out => (out.candidates || []).filter(k => (k.setups || []).some(s => s.allowed) && k.broker?.tradable && k.fit?.status === 'fits' && k.openCheck?.state === 'valid')
  .map(k => ({ symbol: k.symbol, name: k.name, colmex: k.broker.symbol, side: sideOf(k), rules: k.setups.filter(s => s.allowed).map(s => s.rule), price: k.price, currency: k.currency,
    units: k.fit.units, stopPct: k.fit.stopPct, why: k.openCheck.why }));

// the Colmex map shipped with the app (server/broker/colmex-symbols.json), under the owner's own mappings (mt4.symbols)
const SHIPPED = (() => { try { const m = JSON.parse(readFileSync(new URL('../broker/colmex-symbols.json', import.meta.url), 'utf8')); return { ...m.us, ...m.tase }; } catch { return {}; } })();
/** What enrich() needs from the store: the mapped symbols, the terminal's last report, the risk setting and the commission. */
export const accountArgs = store => ({ mapped: { ...SHIPPED, ...(store.setting('mt4.symbols') || {}) }, terminal: store.setting('mt4.terminal') || null,
  // with automatic trading on, the fit is checked at its lower risk (AUTO.riskPct), the one its orders are sized at
  riskPct: Math.min(store.setting('mt4.riskPct') ?? 1, store.setting('auto')?.on ? AUTO_RISK_PCT : Infinity), us: store.setting('auto')?.on ? AUTO_US : null, commission: store.setting('mt4.commission') || null });

const BENCH = { US: 'SPY', TASE: 'TA35.TA' }, OPEN_SCAN_UNTIL_MIN = 45, KEEP_MS = 24 * 3600e3;
const isTase = s => /\.TA$/.test(s);
/**
 * The scan after each open (run by the clock every few minutes): for each market whose session opened 10 to 45 minutes ago
 * (the exchange's own session, read from its benchmark) and not yet scanned today, scan that market's names on the list,
 * apply the account, and keep the ideas worth a look (alertsFrom) for a day in the setting scan.alerts, which the room polls.
 * No AI and no paid source.
 */
export async function openScan({ store, market, scan, universe, settings, ilsUsd = null, demoted = {}, now = Date.now(), force = [] }) {
  const sources = market.scanSources, done = store.setting('scan.openDone') || {}, ran = [];
  for (const m of ['US', 'TASE']) {
    const px = await Promise.resolve(sources.prices(BENCH[m])).catch(() => null), s = px?.session;
    if (!s?.start || !(now >= s.start && now < s.end)) continue;
    const since = (now - s.start) / 60e3, day = new Date(s.start).toISOString().slice(0, 10);
    // force: the owner's one-off re-scan of a market while its session is open (owner-decisions.json, "rescan")
    if (!force.includes(m) && (since < OPEN_WAIT_MIN || since > OPEN_SCAN_UNTIL_MIN || done[m] === day)) continue;
    const symbols = universe.symbols.filter(k => (m === 'TASE') === isTase(k));
    const out = await scan({ symbols, sources, universe, settings: settings ? { ...settings, ilsUsd } : undefined, demoted, now });
    enrich(out, { ...accountArgs(store), ilsUsd, now });
    const found = alertsFrom(out).map(a => ({ ...a, market: m, at: now }));
    const prev = (store.setting('scan.alerts')?.items || []).filter(x => now - x.at < KEEP_MS);
    store.setSetting('scan.alerts', { at: now, items: [...prev, ...found] });
    store.setSetting('scan.openDone', { ...(store.setting('scan.openDone') || {}), [m]: day });
    ran.push({ market: m, names: symbols.length, alerts: found.length, out, found });
  }
  return ran;
}
