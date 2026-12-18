// The position manager for the MT4 bridge (the owner's decision, 2026-12-19): the tested plan's management, applied to
// BackStage's open positions in the Colmex terminal. Pure: positions (the EA's report), the tickets they came from and daily
// candles in; protective actions out. Only moves that reduce risk: a stop moved toward the price (break-even after +1R,
// the trail after half is taken), half taken at +1.5R, a close at the time stop (10 sessions under +0.5R) or after 30.
// It never adds, never widens a stop, never moves the target. Earnings: not connected here, so not used (said, not guessed).
import { manageStep } from '../broker/service.js';
import { RULES } from './manage.js';
import { atr } from './indicators.js';

const dayOf = t => new Date(t).toISOString().slice(0, 10);
const onStep = (v, step) => Math.floor(v / step + 1e-9) * step;

/**
 * pos: { ticket, symbol, type BUY|SELL, lots, magic, comment, openTime (UTC s), openPrice, sl, tp, price (now) }.
 * from: { id, side, lots (at the entry), sl (at the entry), tk } (the BackStage ticket behind it).
 * candles: daily { t, o, h, l, c } of the share (shekels for Tel Aviv: the terminal's agorot are matched by scale).
 * spec: { lotStep, minLot, digits, tickSize }. now: ms. Returns { actions: [...], state, notes: [...] }.
 */
export function planFor({ pos, from, candles, spec, now = Date.now(), rules = RULES }) {
  const notes = [], d = pos.type === 'SELL' ? -1 : 1, E = pos.openPrice, sl0 = +from.sl;
  if (!(E > 0 && sl0 > 0) || !(Math.abs(E - sl0) > 0)) return { actions: [], notes: ['no entry or first stop: not managed'] };
  const R = Math.abs(E - sl0), openDay = dayOf(pos.openTime * 1000), today = dayOf(now);
  const c0 = (candles || []).filter(k => k && k.c > 0);
  const last = c0.at(-1)?.c, scale = last && Math.abs(E / (last * 100) - 1) < Math.abs(E / last - 1) ? 100 : 1;
  const c = c0.map(k => ({ ...k, o: k.o * scale, h: k.h * scale, l: k.l * scale, c: k.c * scale }));
  // completed sessions after the entry's day (today's candle is not complete until the next day)
  const after = c.filter(k => dayOf(k.t) > openDay && dayOf(k.t) < today), sessions = after.length;
  const best = after.length ? (d > 0 ? Math.max(...after.map(k => k.c)) : Math.min(...after.map(k => k.c))) : E;
  const a = c.length > 15 ? atr(c) : null;
  const partial = pos.lots < +from.lots - 1e-9 || /^from #/.test(pos.comment || '');
  // half must leave both parts at the broker's minimum (Colmex US: 10 shares): if it cannot, the whole position trails
  const step = spec?.lotStep > 0 ? spec.lotStep : 1, min = spec?.minLot > 0 ? spec.minLot : step, half = onStep(pos.lots * rules.partialFrac, step);
  const canHalf = half >= min - 1e-9 && pos.lots - half >= min - 1e-9;
  const p = { side: d > 0 ? 'buy' : 'sell', E, R, stop: pos.sl > 0 ? pos.sl : sl0, partial: partial || (!canHalf && ((best - E) * d) / R >= rules.partialAt), high: best, method: 'C', atr: a };
  // intraday: half at +1.5R on the live price; on the last completed close: break-even, the trail and the time stops
  const live = pos.price > 0 ? manageStep(p, pos.price, { rules }) : [];
  const closeNow = after.at(-1)?.c;
  const daily = closeNow > 0 ? manageStep(p, closeNow, { daily: true, sessions, rules }) : [];
  const tick = spec?.tickSize > 0 ? spec.tickSize : 10 ** -(spec?.digits ?? 2), grid = v => +(Math.round(v / tick) * tick).toFixed(spec?.digits ?? 4);
  const actions = [];
  const close = daily.find(x => x.type === 'close');
  if (close) actions.push({ kind: 'close', lots: pos.lots, why: close.why });
  else {
    if (canHalf && !partial && [...live, ...daily].some(x => x.type === 'partial')) actions.push({ kind: 'partial', lots: +half.toFixed(4), fromLots: pos.lots, why: `+${rules.partialAt}R reached: take half` });
    if (!canHalf && !partial) notes.push(`half of ${pos.lots} would be under the broker's minimum of ${min}: no half at +${rules.partialAt}R, the whole position trails instead`);
    const st = daily.find(x => x.type === 'stop');
    if (st) { const sl = grid(st.stop), cur = pos.sl > 0 ? pos.sl : null;
      if (cur == null || d * (sl - cur) > tick / 2) {
        // the price is already at or through the new stop (a gap): the tested plan is out at the open, so close instead
        if (pos.price > 0 && d * (pos.price - sl) <= 0) actions.push({ kind: 'close', lots: pos.lots, why: `the price ${pos.price} is through the trailing stop ${sl}: out` });
        else actions.push({ kind: 'stop', sl, why: st.why }); } }
  }
  return { actions, notes, state: { R: +R.toFixed(6), gainR: pos.price > 0 ? +(((pos.price - E) * d) / R).toFixed(2) : null, sessions, best, atr: a, scale, partial } };
}
