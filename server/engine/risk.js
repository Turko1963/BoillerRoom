// The risk engine: hard rules on a paper account stored on the server. Nothing here places an order: an idea passes or is
// blocked, with the rule, its limit and the value, and every idea shows its exact risk in the account's currency (through
// positionSize(), the one sizing calculation). A rule that is exceeded blocks the idea; it never shrinks it silently.
//
// The account and its limits are set on the server (npm run engine -- account ...), within hard bounds that cannot be
// exceeded. The engine's own paper book (positions, daily and weekly loss stops) comes next; until then the book is empty.
import { positionSize } from '../execution/sizing.js';

// each limit: its default, the bounds it can be set within, and why it is there
export const LIMITS = {
  riskPerTradePct: { value: 0.5, min: 0.1, max: 1, why: 'At 0.5% a trade, ten losses in a row cost about 5% of the account.' },
  maxOpenRiskPct: { value: 3, min: 0.5, max: 10, why: 'All open ideas stopped out together lose at most 3% of the account.' },
  maxExposurePct: { value: 100, min: 10, max: 200, why: 'Notional of all ideas within the account: no leverage unless raised, and never above maxLeverage.' },
  maxLeverage: { value: 1, min: 1, max: 2, why: 'A hard cap on notional over equity. Margin is unknown without a broker, so 1x unless set.' },
  maxSectorPct: { value: 25, min: 5, max: 100, why: 'No more than a quarter of the account in one sector: one piece of sector news should not decide the month.' },
  maxCorrelation: { value: 0.8, min: 0.3, max: 0.95, why: 'Two ideas whose daily returns moved together this closely over 60 sessions are one bet, not two.' },
  dailyLossStopPct: { value: 2, min: 0.5, max: 5, why: 'A day that loses 2% of the account pauses new risk until the next day.' },
  weeklyLossStopPct: { value: 4, min: 1, max: 10, why: 'A week that loses 4% pauses new risk until the next week.' },
  eventDays: { value: 10, min: 0, max: 30, why: 'No new risk when the company reports within the horizon (10 sessions): an earnings gap can jump the stop.' }
};
// how an idea's exits are set until the funnel's memo replaces them; versioned like a rule
export const EXITS = { version: 'exits@1', stopAtr: 2, targetR: 2, timeStop: 10, why: 'A stop 2 ATR away (beyond the day-to-day noise) and a target at 2R; a time stop at the 10-session horizon.' };

/** Validate an account and its limits: { ok, account, errors }. Limits outside their bounds are refused, not clipped. */
export function accountFrom(body) {
  const errors = [], equity = Number(body?.equity), currency = String(body?.currency || '').toUpperCase();
  if (!(equity > 0 && equity < 1e12)) errors.push('equity must be a positive number');
  if (!/^[A-Z]{3}$/.test(currency)) errors.push('currency must be a 3 letter code (it is never assumed)');
  const limits = {};
  for (const [k, d] of Object.entries(LIMITS)) {
    const v = body?.limits?.[k] ?? body?.[k];
    if (v == null) { limits[k] = d.value; continue; }
    if (!(Number(v) >= d.min && Number(v) <= d.max)) errors.push(`${k} must be between ${d.min} and ${d.max}`);
    else limits[k] = Number(v);
  }
  return errors.length ? { ok: false, errors } : { ok: true, account: { equity, currency, limits, setAt: new Date().toISOString() } };
}

/** The engine is paused when the paper book lost the daily or weekly limit (book: closed and open P&L in account currency). */
export function pausedBy(book = [], account, now = Date.now()) {
  const L = account.limits, dayStart = new Date(new Date(now).toISOString().slice(0, 10)).getTime(), weekStart = dayStart - ((new Date(now).getUTCDay() + 6) % 7) * 864e5;
  const pnl = since => book.filter(p => Date.parse(p.pnlAt || p.closedAt || p.openedAt) >= since).reduce((t, p) => t + (p.pnl || 0), 0);
  const day = pnl(dayStart), week = pnl(weekStart), eq = account.equity;
  if (day <= -eq * L.dailyLossStopPct / 100) return { why: `Paused: today's paper loss is ${(-day / eq * 100).toFixed(2)}%, at or past the ${L.dailyLossStopPct}% daily stop.` };
  if (week <= -eq * L.weeklyLossStopPct / 100) return { why: `Paused: this week's paper loss is ${(-week / eq * 100).toFixed(2)}%, at or past the ${L.weeklyLossStopPct}% weekly stop.` };
  return null;
}

const corr = (a, b) => { const n = Math.min(a.length, b.length); if (n < 30) return null; const x = a.slice(-n), y = b.slice(-n), mx = x.reduce((t, v) => t + v, 0) / n, my = y.reduce((t, v) => t + v, 0) / n;
  let sxy = 0, sx = 0, sy = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sx += (x[i] - mx) ** 2; sy += (y[i] - my) ** 2; } return sx && sy ? sxy / Math.sqrt(sx * sy) : null; };

/** The plan of an idea from its first allowed setup: entry at the logged price, stop 2 ATR away, target 2R. */
export function ideaPlan(k) {
  const s = k.setups?.find(x => x.allowed), atr = k.levels?.atr;
  if (!s || !(atr > 0)) return null;
  const d = s.side === 'short' ? -1 : 1, R = EXITS.stopAtr * atr, entry = k.price;
  return { rule: s.rule, side: d > 0 ? 'buy' : 'sell', entry, stop: entry - d * R, target: entry + d * EXITS.targetR * R, R, sessionsHorizon: EXITS.timeStop, currency: k.currency, sourceUnit: k.data?.price?.sourceUnit || null, assetClass: k.kind === 'crypto' ? 'crypto' : 'stock', exits: EXITS.version };
}

/**
 * Check the ranked ideas in order against every rule; each one that passes counts against the limits of the next.
 * fxFor(native, account) returns a dated rate (see sizing.js). Returns { paused, ideas: { [symbol]: assessment } }.
 */
export async function assessIdeas(candidates, { account, book = [], fxFor = async () => null, now = Date.now() }) {
  const L = account.limits, eq = account.equity, paused = pausedBy(book, account, now), rates = new Map(), ideas = {};
  // positions already open count against every limit, and against correlation when their returns are known
  const open = book.filter(p => !p.closedAt), taken = open.filter(p => p._rets).map(p => ({ symbol: p.symbol, _rets: p._rets }));
  let openRisk = open.reduce((t, p) => t + (p.riskAccount || 0), 0), exposure = open.reduce((t, p) => t + (p.notionalAccount || 0), 0);
  const sector = new Map(); for (const p of open) sector.set(p.sector || 'unknown', (sector.get(p.sector || 'unknown') || 0) + (p.notionalAccount || 0));
  for (const k of candidates) {
    const plan = ideaPlan(k);
    if (!plan) continue;
    const checks = [], block = (rule, limit, value, why) => checks.push({ rule, limit, value, ok: false, why }), ok = (rule, limit, value) => checks.push({ rule, limit, value, ok: true });
    if (paused) block('loss stop', null, null, paused.why);
    const ed = k.data?.earnings?.date ? Date.parse(k.data.earnings.date) : null, days = ed != null ? (ed - now) / 864e5 : null;
    // a date that could not be checked is not "no report": a hard rule that cannot be checked blocks
    if (k.kind !== 'crypto' && k.data?.earnings?.status === 'unavailable') block('event', `no report within ${L.eventDays} sessions`, 'unknown', 'No new risk: the earnings date could not be checked (the company data did not load).');
    else if (days != null && days >= -1 && days <= L.eventDays * 7 / 5) block('event', `no report within ${L.eventDays} sessions`, `earnings ${k.data.earnings.date.slice(0, 10)}`, `No new risk: ${k.symbol} reports on ${k.data.earnings.date.slice(0, 10)}, inside the horizon.`);
    else ok('event', `no report within ${L.eventDays} sessions`, ed ? k.data.earnings.date.slice(0, 10) : 'none found');
    const key = `${plan.currency}>${account.currency}`;
    if (!rates.has(key)) rates.set(key, plan.currency === account.currency ? null : await Promise.resolve(fxFor(plan.currency, account.currency)).catch(() => null));
    const size = positionSize({ plan, account: { equity: eq, currency: account.currency }, riskPct: L.riskPerTradePct, fx: k.fx !== undefined ? k.fx : rates.get(key), lot: k.lot ?? null, now });
    if (size.status !== 'ok') { block('size', null, null, size.status === 'blocked' ? size.blockedBy.join(' ') : size.why); ideas[k.symbol] = { status: 'blocked', plan, size, checks, reasons: checks.filter(c => !c.ok).map(c => c.why) }; continue; }
    const risk = size.risk.account, notional = size.notional.account, sec = k.sector || 'unknown';
    (openRisk + risk <= eq * L.maxOpenRiskPct / 100 ? ok : (r, l, v) => block(r, l, v, `Open risk would be ${((openRisk + risk) / eq * 100).toFixed(2)}% of the account, over the ${L.maxOpenRiskPct}% limit.`))('open risk', `${L.maxOpenRiskPct}%`, `${((openRisk + risk) / eq * 100).toFixed(2)}%`);
    const capX = Math.min(L.maxExposurePct, L.maxLeverage * 100);
    (exposure + notional <= eq * capX / 100 ? ok : (r, l, v) => block(r, l, v, `Exposure would be ${((exposure + notional) / eq * 100).toFixed(0)}% of the account, over the ${capX}% limit.`))('exposure', `${capX}%`, `${((exposure + notional) / eq * 100).toFixed(0)}%`);
    const inSec = (sector.get(sec) || 0) + notional;
    (inSec <= eq * L.maxSectorPct / 100 ? ok : (r, l, v) => block(r, l, v, `${sec === 'unknown' ? 'Ideas with an unknown sector' : `The ${sec} sector`} would hold ${(inSec / eq * 100).toFixed(0)}% of the account, over the ${L.maxSectorPct}% limit.`))('sector', `${L.maxSectorPct}%`, `${sec}: ${(inSec / eq * 100).toFixed(0)}%`);
    const cs = taken.map(t => ({ t: t.symbol, c: k._rets && t._rets ? corr(k._rets, t._rets) : null })).filter(x => x.c != null), top = cs.sort((a, b) => Math.abs(b.c) - Math.abs(a.c))[0];
    (!top || Math.abs(top.c) <= L.maxCorrelation ? ok : (r, l, v) => block(r, l, v, `Moves with ${top.t} (correlation ${top.c.toFixed(2)} over 60 sessions): the same bet twice.`))('correlation', `${L.maxCorrelation}`, top ? `${top.c.toFixed(2)} with ${top.t}` : 'no idea taken before it');
    const pass = checks.every(c => c.ok);
    ideas[k.symbol] = { status: pass ? 'pass' : 'blocked', plan, size, checks, reasons: checks.filter(c => !c.ok).map(c => c.why),
      risk: { account: risk, currency: account.currency, pctOfEquity: size.risk.pctOfEquity, native: size.risk.native, nativeCurrency: plan.currency }, stopNote: size.stopNote };
    if (pass) { openRisk += risk; exposure += notional; sector.set(sec, inSec); taken.push(k); }
  }
  return { paused, ideas, macroEvents: 'not checked: no economic calendar is connected', book: { open: open.length, openRisk, exposure } };
}
