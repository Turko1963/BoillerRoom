// The paper account: trades the signal log on paper, with the risk engine's rules. Paper only: no broker, no orders, no money.
//
// Each trading day, in order: the month's deposit (on the 1st), fills at the open, exits during the day, a snapshot at the
// close. A signal (logged after a session closed) fills at the first tradable price of the next session, its open, plus
// slippage; never at the logged close (while that open is unknown, it waits). Every fill, skip, exit, cash flow and snapshot
// is written once and never changed (tables paper_*, append-only); a position is a fill without an exit. Signals are only read.
//
// The rules are frozen (server/engine/paper-rules.js): each version is its own series, with its own account; every snapshot
// carries the version and its hash. Costs are settings, recorded on every fill, and results are shown three ways: with no
// costs, with slippage only, and with the current assumption. Returns are time-weighted: deposits are not gains.
import { atr } from './indicators.js';
import { assessIdeas } from './risk.js';
import { loadPaperRules } from './paper-rules.js';

// the costs: settings (not rules), each with its bounds and reason; the Tel Aviv broker fee is empty until the owner sets it
export const PAPER = {
  commission: { value: 1, min: 0, max: 20, why: 'An assumed fixed fee per order, each side, in USD. Real fees vary by broker.' },
  slippageBps: { value: 5, min: 0, max: 100, why: 'An assumed 0.05% worse than the open or the stop on every fill: liquid names, small orders.' },
  taseFeePct: { value: null, min: 0, max: 2, why: 'The Tel Aviv broker fee as a % of the order value. Not set: Tel Aviv orders use the general commission.' },
  taseMinFeeIls: { value: null, min: 0, max: 200, why: 'The Tel Aviv broker minimum per order, in shekels. Not set: Tel Aviv orders use the general commission.' }
};
const CCY = 'USD', BENCH = { US: 'SPY', TASE: 'TA35.TA' }, FX = { ILS: ['ILSUSD=X', 'USDILS=X'] }, DAY = 864e5;
const dateOf = t => new Date(t).toISOString().slice(0, 10), r4 = v => (v == null || !Number.isFinite(v) ? null : +v.toFixed(4)), r2 = v => (v == null || !Number.isFinite(v) ? null : +v.toFixed(2));

/** The cost settings, validated: { ok, costs, errors }. null clears the Tel Aviv fee fields. */
export function costsFrom(body = {}, current = {}) {
  const errors = [], c = {};
  for (const [k, d] of Object.entries(PAPER)) {
    const v = k in body ? body[k] : current[k] ?? d.value;
    if (v === null || v === '' || v === 'null') { if (d.value === null) { c[k] = null; continue; } errors.push(`${k} is required`); continue; }
    if (!(Number(v) >= d.min && Number(v) <= d.max)) errors.push(`${k} must be between ${d.min} and ${d.max}`); else c[k] = Number(v);
  }
  return errors.length ? { ok: false, errors } : { ok: true, costs: { ...c, setAt: new Date().toISOString() } };
}
const costsOf = store => store.setting('paper.costs') || costsFrom({}).costs;

/** The commission for one order, in USD, and the basis it came from. */
export function feeFor(C, market, notionalNative, fxRate) {
  if (market === 'TASE' && (C.taseFeePct != null || C.taseMinFeeIls != null)) {
    const ils = Math.max((C.taseFeePct || 0) / 100 * notionalNative, C.taseMinFeeIls || 0);
    return { usd: ils * fxRate, basis: `Tel Aviv broker fee: ${C.taseFeePct ?? 0}% of the value, at least ₪${C.taseMinFeeIls ?? 0}` };
  }
  return { usd: C.commission, basis: market === 'TASE' ? `assumed $${C.commission} an order (the Tel Aviv broker fee is not set yet)` : `assumed $${C.commission} an order` };
}

const on = (c, d) => c?.find(k => dateOf(k.t) === d) || null;
const lastBy = (c, d) => { let x = null; for (const k of c || []) { if (dateOf(k.t) <= d) x = k; else break; } return x; };

/** Time-weighted return of a snapshot series (value(s) gives the equity to use): deposits are added at the start of their day. */
export function twr(snaps, value = s => s.equity) {
  let g = 1, prev = null;
  for (const s of snaps) { const base = (prev ? value(prev) : 0) + s.flowToday; if (base > 0) g *= value(s) / base; prev = s; }
  return snaps.length ? (g - 1) * 100 : null;
}
// the three cost views of one snapshot's equity
export const VIEWS = { zeroCosts: s => s.equity + s.commissionCum + s.slippageCum, slippageOnly: s => s.equity + s.commissionCum, current: s => s.equity };

/** The series in force (and the registry of all of them): a new rules version ends the old series and starts its own. */
function seriesFor(store, rules, today, start) {
  const reg = store.setting('paper.series') || [], cur = reg.find(x => x.series === rules.series);
  if (cur) return { reg, cur };
  const next = reg.map(x => (x.ended ? x : { ...x, ended: today, endedBy: rules.series })).concat({ series: rules.series, hash: rules.hash, start: start || today, ended: null });
  store.setSetting('paper.series', next);
  return { reg: next, cur: next.at(-1) };
}

/**
 * Run the paper account forward through every completed session not yet processed, under the rules in force.
 * market: { history(symbol, 'stock'), scanSources?: { summary(symbol), prices(symbol) } }.
 * signals: the signal rows to trade (default: the store's allowed signals). forceAllowed: replay blocked signals too (a test).
 */
export async function paperStep({ store, market, now = Date.now(), signals: given = null, forceAllowed = false, start = null, rules: R0 = null }) {
  const rules = loadPaperRules(...(R0 ? [R0.rules, R0.frozen] : [])), today = dateOf(now), { cur } = seriesFor(store, rules, today, start), series = rules.series;
  const acct = { start: cur.start, currency: CCY, initial: rules.deposits.initialUsd, monthly: rules.deposits.monthlyUsd };
  store.paperFlow({ series, date: acct.start, kind: 'initial', amount: acct.initial, currency: CCY });
  const C = costsOf(store), L = rules.limits;
  const cache = new Map(), load = k => { if (!cache.has(k)) cache.set(k, Promise.resolve(market.history ? market.history(k, 'stock') : null).catch(() => null)); return cache.get(k); };
  const sums = new Map(), summary = k => { if (!sums.has(k)) sums.set(k, market.scanSources?.summary ? Promise.resolve(market.scanSources.summary(k)).catch(() => null) : Promise.resolve(null)); return sums.get(k); };
  const [spy, ta, ilsUsd, usdIls] = await Promise.all([load(BENCH.US), load(BENCH.TASE), load(FX.ILS[0]), load(FX.ILS[1])]);
  // the last completed session: today once the US session is over (the later of the two markets), else yesterday
  const spySession = await Promise.resolve(market.scanSources?.prices?.(BENCH.US)).then(p => p?.session, () => null).catch(() => null);
  const through = now >= (spySession?.end && dateOf(spySession.end) === today ? spySession.end : Date.parse(today + 'T22:00:00Z')) ? today : dateOf(now - DAY);
  const last = store.setting(`paper.lastDate.${series}`);
  const dates = [...new Set([...(spy || []), ...(ta || [])].map(k => dateOf(k.t)))].filter(d => d >= acct.start && (!last || d > last) && d <= through).sort();
  const sig = (given || store.signalRows()).filter(s => (forceAllowed || s.allowed) && rules.markets.includes(s.market) && s.candleDate >= acct.start);
  const hist = new Map(await Promise.all([...new Set(sig.map(s => s.symbol))].map(async k => [k, await load(k)])));
  const run = { series, dates: dates.length, fills: [], skips: [], exits: [] };
  for (const d of dates) await day(d);
  if (dates.length) store.setSetting(`paper.lastDate.${series}`, dates.at(-1));
  return run;

  async function day(d) {
    // 1. the month's deposit, dated the 1st, recorded on the first session on or after it
    const first = d.slice(0, 8) + '01';
    if (first > acct.start && first <= d) store.paperFlow({ series, date: first, kind: 'monthly', amount: acct.monthly, currency: CCY });
    const flows = store.paperFlows(series), fills = store.paperFills(series), exits = store.paperExits(series), snaps = store.paperSnapshots(series);
    const done = new Set([...store.paperFills().map(f => f.signalId), ...store.paperSkips().map(s => s.signalId)]), exited = new Set(exits.map(e => e.fillId));
    let cash = flows.filter(f => f.date <= d).reduce((t, f) => t + f.amount, 0) + fills.reduce((t, f) => t + f.cashDelta, 0) + exits.reduce((t, e) => t + e.cashDelta, 0);
    const prev = snaps.at(-1), equityPrev = prev ? prev.equity + flows.filter(f => f.date > prev.date && f.date <= d).reduce((t, f) => t + f.amount, 0) : acct.initial;
    const fxOn = (cur, dd, field = 'o') => { if (cur === CCY) return { rate: 1 }; const ka = on(ilsUsd, dd) || lastBy(ilsUsd, dd), kb = on(usdIls, dd) || lastBy(usdIls, dd);
      return cur === 'ILS' && ka ? { rate: ka[field] ?? ka.c, inverse: kb ? kb[field] ?? kb.c : null, asOf: ka.t, source: `Yahoo Finance ${FX.ILS[0]} daily ${field === 'o' ? 'open' : 'close'} of ${dateOf(ka.t)}` } : null; };
    // the pause: the last session lost the daily limit, or this week the weekly one
    const ret = (a, b) => b.equity / (a.equity + b.flowToday) - 1; // a session's return, the day's deposit added at its start
    const yLoss = snaps.length >= 2 ? ret(snaps.at(-2), snaps.at(-1)) * 100 : 0, monday = dateOf(Date.parse(d) - ((new Date(d).getUTCDay() + 6) % 7) * DAY);
    const wk = snaps.filter(s => s.date >= monday), base = snaps.filter(s => s.date < monday).at(-1), wLoss = base && wk.length ? (wk.reduce((g, s, i) => g * (1 + ret(i ? wk[i - 1] : base, s)), 1) - 1) * 100 : 0;
    const paused = yLoss <= -L.dailyLossStopPct ? `Paused: the last session lost ${(-yLoss).toFixed(2)}%, at or past the ${L.dailyLossStopPct}% daily stop.` : wLoss <= -L.weeklyLossStopPct ? `Paused: this week lost ${(-wLoss).toFixed(2)}%, at or past the ${L.weeklyLossStopPct}% weekly stop.` : null;
    const openNow = () => store.paperFills(series).filter(f => !exited.has(f.id) && !run.exits.some(e => e.fillId === f.id));
    const book = async () => Promise.all(openNow().map(async f => { const c = (await load(f.symbol)) || [], k = lastBy(c, d), px = k ? k.c : f.fillPrice, fx = fxOn(f.currency, d, 'c')?.rate || f.fx;
      const upto = c.filter(x => dateOf(x.t) <= f.fillDate).slice(-61); return { symbol: f.symbol, sector: f.sector, riskAccount: Math.abs(f.units) * Math.abs(px - f.stop) * fx, notionalAccount: Math.abs(f.units) * px * fx, _rets: upto.map((x, i) => (i ? Math.log(x.c / upto[i - 1].c) : null)).slice(1), closedAt: null }; }));

    // 2. fills: each pending signal at the open of the first session after its own
    for (const s of sig.filter(x => !done.has(x.id))) {
      const c = hist.get(s.symbol) || [], next = c.find(k => dateOf(k.t) > s.candleDate);
      if (!next || dateOf(next.t) !== d) continue;
      if (next.live && next.openKnown === false) continue; // the session's open is not known yet: wait, never fill on the last close
      const skip = reason => { if (store.paperSkip({ series, signalId: s.id, symbol: s.symbol, date: d, reason })) run.skips.push({ signalId: s.id, symbol: s.symbol, date: d, reason }); };
      const upto = c.filter(k => dateOf(k.t) <= s.candleDate);
      if (upto.length < 60) { skip('Not enough price history before the signal to set a stop (60 sessions needed).'); continue; }
      if (paused) { skip(paused); continue; }
      const dir = s.side === 'short' ? -1 : 1, a14 = atr(upto, 14), open = next.o, slip = C.slippageBps / 1e4;
      if ((dir > 0 && open <= s.price - rules.stopAtr * a14) || (dir < 0 && open >= s.price + rules.stopAtr * a14)) { skip(`Gapped past the stop at the open (${r4(open)} against a stop of ${r4(s.price - dir * rules.stopAtr * a14)} from the signal's close).`); continue; }
      const fillPrice = open * (1 + dir * slip), fx = fxOn(s.currency, d, 'o');
      if (!fx) { skip(`No ${s.currency}${CCY} rate for ${d}: no size in ${CCY}.`); continue; }
      const sm = await summary(s.symbol), rets = upto.slice(-61).map((k, i, x) => (i ? Math.log(k.c / x[i - 1].c) : null)).slice(1);
      const lot = s.market === 'TASE' ? rules.sizing.taseLot : rules.sizing.usLot;
      const k = { symbol: s.symbol, kind: 'stock', price: fillPrice, currency: s.currency, sector: sm?.sector || null, levels: { atr: a14 }, _rets: rets, lot,
        fx: s.currency === CCY ? null : fx, setups: [{ rule: s.rule, side: s.side, allowed: true }],
        data: { price: { sourceUnit: s.currency === 'ILS' ? 'ILA' : s.currency }, earnings: sm ? { date: sm.earningsDate ? new Date(sm.earningsDate).toISOString() : null } : { date: null, status: 'unavailable' } } };
      const r = await assessIdeas([k], { account: { equity: equityPrev, currency: CCY, limits: L }, book: await book(), now: next.t }), a = r.ideas[s.symbol];
      if (!a || a.status !== 'pass') { skip(a ? a.reasons.join(' ') : 'No plan for this signal.'); continue; }
      const u = dir * a.size.units, notional = Math.abs(u) * fillPrice * fx.rate, fee = feeFor(C, s.market, Math.abs(u) * fillPrice, fx.rate), cashDelta = -u * fillPrice * fx.rate - fee.usd;
      if (dir > 0 && cash + cashDelta < 0) { skip(`Not enough cash: ${r2(cash)} ${CCY}, the order needs ${r2(-cashDelta)}.`); continue; }
      const f = { series, signalId: s.id, symbol: s.symbol, market: s.market, rule: s.rule, side: s.side, signalTime: s.createdAt, signalPrice: s.price, fillDate: d, fillTime: new Date(next.openTime ?? next.t).toISOString(),
        rawPrice: open, fillPrice: r4(fillPrice), units: u, lot, currency: s.currency, fx: fx.rate, fxSource: fx.source || null, atr: r4(a14), stop: r4(a.plan.stop), target: r4(a.plan.target),
        horizon: rules.timeStop, riskAccount: r4(a.risk.account), notionalAccount: r4(notional), commission: r4(fee.usd), commissionBasis: fee.basis, slippageBps: C.slippageBps, slippageCost: r4(Math.abs(u) * open * slip * fx.rate),
        cashDelta: r4(cashDelta), sector: k.sector, benchmark: BENCH[s.market], benchOpen: on(s.market === 'TASE' ? ta : spy, d)?.o ?? null, checks: a.checks };
      if (store.paperFill(f)) { cash += cashDelta; run.fills.push(f); }
    }

    // 3. exits: the stop (first, when both are touched in one session), the target, or the time stop at the close
    for (const f of openNow().filter(x => x.fillDate <= d)) {
      const c = (await load(f.symbol)) || [], k = on(c, d);
      if (!k) continue;
      const dir = f.units < 0 ? -1 : 1, sessions = c.filter(x => dateOf(x.t) >= f.fillDate && dateOf(x.t) <= d).length, gapDay = d > f.fillDate;
      const hitStop = dir > 0 ? k.l <= f.stop : k.h >= f.stop, hitTgt = dir > 0 ? k.h >= f.target : k.l <= f.target;
      let raw = null, reason = null;
      if (gapDay && (dir > 0 ? k.o <= f.stop : k.o >= f.stop)) { raw = k.o; reason = 'stop (gapped past it at the open)'; }
      else if (gapDay && (dir > 0 ? k.o >= f.target : k.o <= f.target)) { raw = k.o; reason = 'target (opened past it)'; }
      else if (hitStop) { raw = f.stop; reason = hitTgt ? 'stop (stop and target in the same session: the stop is assumed first)' : 'stop'; }
      else if (hitTgt) { raw = f.target; reason = 'target'; }
      else if (sessions >= f.horizon) { raw = k.c; reason = `time stop (${f.horizon} sessions)`; }
      if (raw == null) continue;
      const slip = f.slippageBps / 1e4, exitPrice = raw * (1 - dir * slip), fx = fxOn(f.currency, d, 'c')?.rate ?? f.fx, fee = feeFor(C, f.market, Math.abs(f.units) * exitPrice, fx);
      const cashDelta = f.units * exitPrice * fx - fee.usd, pnlNet = f.cashDelta + cashDelta, pnlGross = f.units * (raw * fx - f.rawPrice * f.fx);
      const b = on(f.market === 'TASE' ? ta : spy, d), benchRet = f.benchOpen && b ? (b.c / f.benchOpen - 1) * 100 : null, retNet = pnlNet / f.notionalAccount * 100;
      const e = { series, fillId: f.id, signalId: f.signalId, symbol: f.symbol, exitDate: d, exitTime: new Date(k.t).toISOString(), reason, rawPrice: r4(raw), exitPrice: r4(exitPrice), fx, commission: r4(fee.usd), commissionBasis: fee.basis,
        slippageCost: r4(Math.abs(f.units) * raw * slip * fx), cashDelta: r4(cashDelta), pnlGross: r4(pnlGross), pnlNet: r4(pnlNet), retNetPct: r2(retNet), benchRet: r2(benchRet), excess: benchRet == null ? null : r2(retNet - benchRet), sessions };
      if (store.paperExit(e)) { cash += cashDelta; run.exits.push(e); }
    }

    // 4. the snapshot at the close, under the rules' version and hash: cash, open positions, equity, the costs so far
    const positions = await Promise.all(openNow().map(async f => { const c = (await load(f.symbol)) || [], k = lastBy(c, d), fx = fxOn(f.currency, d, 'c')?.rate ?? f.fx;
      return { fillId: f.id, signalId: f.signalId, symbol: f.symbol, units: f.units, close: k ? k.c : f.fillPrice, closeProvisional: !!k?.live, currency: f.currency, fx, value: r4(f.units * (k ? k.c : f.fillPrice) * fx) }; }));
    const F = store.paperFills(series), X = store.paperExits(series);
    const commissionCum = F.reduce((t, f) => t + f.commission, 0) + X.reduce((t, e) => t + e.commission, 0), slippageCum = F.reduce((t, f) => t + f.slippageCost, 0) + X.reduce((t, e) => t + e.slippageCost, 0);
    const equity = cash + positions.reduce((t, p) => t + p.value, 0), deposits = flows.filter(f => f.date <= d).reduce((t, f) => t + f.amount, 0);
    store.paperSnapshot({ series, date: d, rulesVersion: rules.series, rulesHash: rules.hash, cash: r4(cash), positions, equity: r4(equity), commissionCum: r4(commissionCum), slippageCum: r4(slippageCum), deposits,
      flowToday: flows.filter(f => f.date <= d && (!prev || f.date > prev.date)).reduce((t, f) => t + f.amount, 0), spy: lastBy(spy, d)?.c ?? null, ta35: lastBy(ta, d)?.c ?? null });
  }
}

/** One series now: equity curve, positions, trades, skips, returns three ways, against SPY and TA-35. Default: the series in force. */
export function paperReport(store, series = null) {
  const reg = store.setting('paper.series') || [], S = series || reg.find(x => !x.ended)?.series || reg.at(-1)?.series || null;
  const snaps = S ? store.paperSnapshots(S) : [], fills = S ? store.paperFills(S) : [], exits = S ? store.paperExits(S) : [], skips = S ? store.paperSkips(S) : [];
  const ex = new Map(exits.map(e => [e.fillId, e])), last = snaps.at(-1), first = snaps[0];
  const bench = k => (first?.[k] && last?.[k] ? r2((last[k] / first[k] - 1) * 100) : null);
  const views = (e, f) => ({ zeroCosts: r4(e.pnlGross), slippageOnly: r4(e.pnlNet + e.commission + f.commission), current: r4(e.pnlNet) });
  const trades = fills.map(f => { const e = ex.get(f.id) || null; return { ...f, exit: e, pnl: e ? views(e, f) : null, status: e ? 'closed' : 'open' }; });
  const closed = trades.filter(t => t.exit);
  const sum = k => r2(closed.reduce((t, x) => t + x.pnl[k], 0));
  return {
    series: S, rules: reg.find(x => x.series === S) || null, allSeries: reg, costs: costsOf(store), asOf: last?.date || null, equity: last?.equity ?? null, cash: last?.cash ?? null, deposited: last?.deposits ?? null,
    returns: { zeroCosts: r2(twr(snaps, VIEWS.zeroCosts)), slippageOnly: r2(twr(snaps, VIEWS.slippageOnly)), current: r2(twr(snaps, VIEWS.current)), spy: bench('spy'), ta35: bench('ta35'),
      commission: last ? r2(last.commissionCum) : 0, slippage: last ? r2(last.slippageCum) : 0, method: 'time-weighted: deposits are not gains' },
    curve: snaps.map(s => ({ date: s.date, equity: s.equity, zeroCosts: r4(VIEWS.zeroCosts(s)), slippageOnly: r4(VIEWS.slippageOnly(s)), deposits: s.deposits, cash: s.cash, open: s.positions.length, spy: s.spy, ta35: s.ta35, rules: s.rulesVersion, hash: s.rulesHash })),
    open: trades.filter(t => t.status === 'open'), closed, skips,
    stats: { trades: fills.length, closed: closed.length, won: closed.filter(t => t.pnl.current > 0).length, lost: closed.filter(t => t.pnl.current <= 0).length,
      pnl: { zeroCosts: sum('zeroCosts'), slippageOnly: sum('slippageOnly'), current: sum('current') }, skipped: skips.length },
    note: 'Paper only: no broker, no orders. Costs are settings (our assumption until a broker\'s terms are set), shown three ways.'
  };
}

const money = v => (v == null ? 'n/a' : `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`), pct = v => (v == null ? 'n/a' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`);

/** The short summary of the last session, or of the last week (Monday to the last snapshot), for the series in force. */
export function paperSummary(store, period = 'day', series = null) {
  const R = paperReport(store, series), snaps = R.series ? store.paperSnapshots(R.series) : [];
  if (!snaps.length) return { period, text: 'The paper account has no completed session yet.', report: R };
  const end = snaps.at(-1).date, from = period === 'week' ? dateOf(Date.parse(end) - ((new Date(end).getUTCDay() + 6) % 7) * DAY) : end;
  const inP = d => d >= from && d <= end, before = snaps.filter(s => s.date < from).at(-1), chain = before ? [before, ...snaps.filter(s => inP(s.date))] : snaps.filter(s => inP(s.date));
  const pr = k => (chain.length > 1 && chain[0][k] && chain.at(-1)[k] ? r2((chain.at(-1)[k] / chain[0][k] - 1) * 100) : null);
  const per = v => { let g = 1; for (let i = 1; i < chain.length; i++) g *= v(chain[i]) / (v(chain[i - 1]) + chain[i].flowToday); return chain.length > 1 ? r2((g - 1) * 100) : null; };
  const three = (z, s, c) => `${pct(c)} with costs, ${pct(s)} with slippage only, ${pct(z)} with no costs`;
  const opened = R.open.concat(R.closed).filter(t => inP(t.fillDate)), closed = R.closed.filter(t => inP(t.exit.exitDate)), skipped = R.skips.filter(s => inP(s.skipDate || ''));
  const lines = [
    `${period === 'week' ? `Week ${from} to ${end}` : end} (${R.series}): equity ${money(R.equity)}, cash ${money(R.cash)}, ${R.open.length} open, deposited ${money(R.deposited)} in all.`,
    `${period === 'week' ? 'This week' : 'This session'}: ${per(VIEWS.current) == null ? 'no change measured' : three(per(VIEWS.zeroCosts), per(VIEWS.slippageOnly), per(VIEWS.current))}; SPY ${pct(pr('spy'))}, TA-35 ${pct(pr('ta35'))}.`,
    `Since the start (${R.rules?.start}): ${three(R.returns.zeroCosts, R.returns.slippageOnly, R.returns.current)}; SPY ${pct(R.returns.spy)}, TA-35 ${pct(R.returns.ta35)}. Costs so far ${money(R.returns.commission)} commission, ${money(R.returns.slippage)} slippage.`,
    ...opened.map(t => `Opened ${t.symbol} (${t.rule}, signal #${t.signalId}): ${t.side} ${t.units} at ${t.fillPrice} ${t.currency} on ${t.fillDate}, stop ${t.stop}, target ${t.target}, risk ${money(t.riskAccount)}.`),
    ...closed.map(t => `Closed ${t.symbol} (signal #${t.signalId}) on ${t.exit.exitDate} by ${t.exit.reason}: ${money(t.pnl.current)} with costs, ${money(t.pnl.slippageOnly)} with slippage only, ${money(t.pnl.zeroCosts)} with none; ${pct(t.exit.retNetPct)} against ${t.benchmark} ${pct(t.exit.benchRet)}.`),
    ...skipped.map(s => `Skipped ${s.symbol} (signal #${s.signalId}): ${s.reason}`),
    ...(opened.length || closed.length || skipped.length ? [] : ['No trade, no skip.'])
  ];
  return { period, from, to: end, text: lines.join('\n'), report: R };
}
