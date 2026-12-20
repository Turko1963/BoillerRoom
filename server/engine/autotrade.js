// The auto-trader (Colmex MT4, the owner's decision of 2026-12-15): after each open, the names the open scan flagged
// ("Ready now"), kept only when the AI review (Sonnet, within the day's AI budget) puts them up for a debate, then a Rules
// debate, then the bridge's own preview and approval with "auto" as the approver. Nothing here talks to MT4: the EA still
// claims each signed ticket, checks it again and sends it; the kill switch and live switch still stop everything.
//
// The limits (AUTO) are hard: the owner changes them in code, not in the room. Off unless `npm run mt4 -- auto on`.
import { estimate, reviewScan, logReview } from './scanreview.js';
import { sideOf } from './scanplus.js';
import { logFunnel } from './funnel.js';
import { throttle } from './throttle.js';
import { canSpend, charge, roundUsd, usdOf, budget } from './aibudget.js';
import { CHIEF } from './chief.js';

export const AUTO = {
  riskPct: { value: 0.5, why: 'Risk per automatic order: 0.5% of equity to the stop (half of a hand-approved order).' },
  maxOpen: { value: 10, why: 'At most 10 orders and positions open in MT4 at once (every one in the account, ours or not).' },
  maxNewPerDay: { value: 3, why: 'At most 3 new automatic orders a day in each market (Tel Aviv and Wall Street apart).' },
  dayLossPct: { value: 2, why: 'No new order once equity is 2% under the day\'s first reading.' },
  maxNotionalPct: { value: 20, why: 'One order\'s value at most 20% of equity, in a market traded without margin.' },
  leveraged: { value: ['US', 'TASE'], why: 'Colmex gives about 1:20 on shares in both markets (the terminal reports 5% margin; confirmed by the broker, 2026-12-20), so the order\'s margin is what is capped (us.maxMarginPct of equity) and its value may reach us.maxNotionalPct. The risk to the stop is a separate limit and does not change.' },
  us: { value: { riskPct: 2, stopAtr: 1, maxMarginPct: 10, maxNotionalPct: 100 }, why: 'Wall Street (the owner\'s decision, 2026-12-18): Colmex\'s smallest US order is 10 shares, so 2% risk to a stop 1 ATR away, and the margin (not the value) at most 10% of equity.' },
  aiMarkets: { value: ['TASE', 'US'], why: 'Where the AI desks (Claude + Gemini) and the chief decide instead of the Rules debate. Both markets (the owner, 2026-12-19): Wall Street is where orders open and risk is highest, so the chief\'s veto matters most there. Inside the AI budget; rules when it is spent.' },
  aiRoundEstUsd: { value: 0.3, why: 'What one AI debate is assumed to cost before it runs (the real cost is written after): about 26,000 tokens in and 4,600 out on the saved rounds.' },
  aiUsdPerDay: { value: 1, why: 'Paid AI calls (the scan reviews) at most $1 a day, at list prices, automatic and by click together.' }
};
const V = k => AUTO[k].value;
const r2 = v => +(+v).toFixed(2);
export const dayOf = t => new Date(t).toISOString().slice(0, 10);

/**
 * May a new automatic order go now? Pure. terminal: the EA's last report (openOrders from EA 1.05); day: { date, equity,
 * trades }; inflight: approved tickets with no broker answer yet. Every reason it may not is listed.
 */
export function gate({ auto, live, kill, terminal, day, inflight = 0, market = null, now = null }) {
  const no = [];
  // a terminal that stopped reporting is not a basis for a new order (seenAt from the bridge; now from the caller)
  if (now != null && terminal?.seenAt && now - Date.parse(terminal.seenAt) > 120e3) no.push(`The MT4 terminal last reported ${Math.round((now - Date.parse(terminal.seenAt)) / 60e3)} min ago.`);
  if (!auto?.on) no.push('Automatic trading is off (npm run mt4 -- auto on).');
  if (!live) no.push('Live execution is off.');
  if (kill) no.push('The kill switch is on.');
  if (!terminal) no.push('No MT4 terminal has reported.');
  const open = terminal?.openOrders;
  if (terminal && !Number.isFinite(open)) no.push('The EA does not report its open orders yet: install EA 1.05 (it counts them, for the limit of 10).');
  const n = (Number.isFinite(open) ? open : 0) + inflight;
  if (Number.isFinite(open) && n >= V('maxOpen')) no.push(`${n} orders and positions open or on their way: the limit is ${V('maxOpen')}.`);
  // per market: an order counts for its own market (orders logged before markets were kept count for both)
  const per = m => (day?.trades || []).filter(t => !t.market || t.market === m).length;
  const made = market ? per(market) : Math.max(0, ...[...new Set((day?.trades || []).map(t => t.market).filter(Boolean)), null].map(m => m ? per(m) : (day?.trades || []).filter(t => !t.market).length));
  if (made >= V('maxNewPerDay')) no.push(`${made} automatic orders today${market ? ' in ' + market : ''}: the limit is ${V('maxNewPerDay')} a market.`);
  const eq = terminal?.equity, start = day?.equity;
  // without today's first reading the daily loss stop cannot be measured: no order rather than an unmeasured one
  if (terminal && day && !(start > 0)) no.push('No equity reading for today yet: the daily loss limit cannot be measured.');
  if (eq > 0 && start > 0 && (eq / start - 1) * 100 <= -V('dayLossPct')) no.push(`Equity ${r2(eq)} is ${r2((1 - eq / start) * 100)}% under today's first reading ${r2(start)}: no new order today (limit ${V('dayLossPct')}%).`);
  return { ok: no.length === 0, why: no, open: n };
}

/** The order's value in the account's currency, from the bridge's preview: the risk to the stop over the stop's distance. */
export function notionalOf(p) {
  const e = p?.planLevels?.entry, s = p?.planLevels?.stop, risk = p?.risk?.atStop;
  if (!(e > 0 && s > 0 && e !== s && risk >= 0)) return null;
  return r2(risk * e / Math.abs(e - s));
}

/** The names to try: flagged after the open and put up for a debate by the AI review, in the scan's order. */
export const pickNames = (alerts, review) => {
  const up = new Set((review?.picks || []).filter(p => p.verdict === 'debate').map(p => p.symbol));
  return (alerts || []).filter(a => up.has(a.symbol));
};

/**
 * One market's open: review (if the AI budget allows), then up to the limits, a Rules debate and an approval per name.
 * deps: { store, mt4, ask, runRound(brief) -> saved round, fxFor(round) -> fx, log, now }. Returns what it did, per name.
 */
export async function autoRun({ market, out, alerts }, { store, mt4, ask, runRound, aiBrain = () => null, chief = null, fxFor = async () => null, log = console.log, now = Date.now() }) {
  const t0 = Date.now(), done = [], note = (symbol, what, extra = {}) => { const e = { at: new Date(now).toISOString(), market, symbol, what, ...extra }; done.push(e); log(`[auto] ${market} ${symbol || '-'}: ${what}`); };
  const finish = () => { store.setSetting('auto.log', [...(store.setting('auto.log') || []), ...done].slice(-100)); return done; };
  const auto = store.setting('auto'), mt = mt4?.settings?.() || {};
  if (!mt4 || !auto?.on) { note(null, !mt4 ? 'no MT4 bridge' : 'automatic trading is off'); return finish(); }
  // the day's first equity reading: the daily loss limit is measured from it
  const term = mt4.terminal(), today = dayOf(now);
  let day = store.setting('auto.day');
  // the first reading the EA sent today (UTC), not the equity at the first scan: an overnight gap counts against the day
  const first = () => (store.mt4EquitySince ? store.mt4EquitySince(today).find(r => r.date === today)?.equity ?? null : term?.equity ?? null);
  if (day?.date !== today) { day = { date: today, equity: first(), trades: [] }; store.setSetting('auto.day', day); }
  else if (!(day.equity > 0) && first() > 0) { day = { ...day, equity: first() }; store.setSetting('auto.day', day); }
  // the account's brake (throttle.js): half risk 10% under the peak, no new orders 15% under; the ladder only by the owner's decision
  const th = throttle({ equity: term?.equity, rows: store.mt4EquitySince?.(dayOf(now - 365 * 864e5)) || [], closed: (store.mt4ClosedSince?.(0) || []), since: store.setting('throttle.since') || null,
    ladderOn: store.setting('throttle.ladder')?.on === true, base: V('riskPct'), ownerCap: mt.riskPct ?? 1 });
  store.setSetting('throttle.state', { at: new Date(now).toISOString(), ...th });
  if (th.pause) { note(null, 'no order: ' + th.why); return finish(); }
  // the funnel (server/engine/funnel.js): every name with an allowed setup, at each stage it reaches, graded 10 sessions later
  const K = new Map((out?.candidates || []).map(k => [k.symbol, k])), A = new Set((alerts || []).map(a => a.symbol));
  const F = (stage, symbol, passed, reason) => { const k = K.get(symbol), al = (alerts || []).find(a => a.symbol === symbol);
    try { logFunnel(store, { market, symbol, side: al?.side || (k && sideOf(k)) || 'long', stage, passed, reason, price: k?.price ?? al?.price, now }); } catch (e) { log(`[auto] funnel: ${e.message}`); } };
  for (const k of out?.candidates || []) if ((k.setups || []).some(x => x.allowed))
    F('setup', k.symbol, A.has(k.symbol), A.has(k.symbol) ? 'flagged after the open' : [k.broker?.tradable === false ? 'not on Colmex' : null, k.fit && k.fit.status !== 'fits' ? `fit: ${k.fit.why}` : null, k.openCheck && k.openCheck.state !== 'valid' ? `open check: ${k.openCheck.why}` : null].filter(Boolean).join(' ') || 'not flagged');
  if (!alerts?.length) { note(null, 'nothing flagged after the open'); return finish(); }
  const pre = gate({ auto, live: mt.live, kill: mt.kill, terminal: term, day, market, now });
  if (!pre.ok) { note(null, 'no order: ' + pre.why.join(' ')); return finish(); }
  // the AI review: within the day's budget, or no automatic order (the review is the second opinion the owner asked for)
  if (!ask) { note(null, 'no order: Claude is not set up on the server, so there is no AI review'); return finish(); }
  // the review sees only the names flagged after the open (the owner's decision, 2026-12-18): the others cannot become an order
  const flagged = new Set(alerts.map(a => a.symbol)), outA = { ...out, candidates: (out?.candidates || []).filter(k => flagged.has(k.symbol)) };
  const spent = store.scanReviewSpendSince(today), est = estimate(outA).usd;
  if (spent + est > V('aiUsdPerDay')) { note(null, `no order: the AI review would cost about $${est}, and $${r2(spent)} of today's $${V('aiUsdPerDay')} is spent`); return finish(); }
  let review;
  try { review = await reviewScan(outA, { ask }); logReview(store, review, outA, { who: 'auto', now }); }
  catch (e) { note(null, 'no order: the AI review failed (' + String(e.message).slice(0, 160) + ')'); return finish(); }
  note(null, `AI review: ${review.picks.filter(p => p.verdict === 'debate').length} of ${review.names} up for a debate, $${review.usd}`, { usd: review.usd });
  for (const a of alerts) { const pk = review.picks.find(x => x.symbol === a.symbol); F('review', a.symbol, pk?.verdict === 'debate', pk ? `${pk.verdict}: ${pk.why || ''}` : 'not in the review'); }
  const names = pickNames(alerts, review);
  if (!names.length) { note(null, 'no order: the AI review put none of the flagged names up for a debate'); return finish(); }
  const held = new Set((term?.positions || []).map(p => p.symbol));
  let inflight = 0;
  for (const a of names) {
    day = store.setting('auto.day');
    const g = gate({ auto: store.setting('auto'), live: mt4.settings().live, kill: mt4.settings().kill, terminal: mt4.terminal(), day, inflight, market, now: now + (Date.now() - t0) });
    if (!g.ok) { note(a.symbol, 'stopped: ' + g.why.join(' ')); break; }
    if (held.has(a.colmex) || day.trades.some(t => t.symbol === a.symbol)) { note(a.symbol, 'skipped: already held or traded today'); continue; }
    let round;
    // Tel Aviv: the AI desks (both models when both are set up) inside the AI budget; otherwise, and on Wall Street, the Rules debate
    const brain = V('aiMarkets').includes(market) && aiBrain() && canSpend(store, V('aiRoundEstUsd'), now) ? aiBrain() : 'rules';
    try { round = await runRound(`Is ${a.symbol} a trade right now?`, brain);
      if (brain !== 'rules' && round.brain && round.brain.id !== 'rules') { const usd = roundUsd(round.brain); charge(store, { purpose: 'debate', ref: round.id, model: round.brain.model, usage: round.brain.usage, usd, now });
        note(a.symbol, `AI debate (${round.brain.model}): $${usd}${round.brain.fallbacks?.length ? ', ' + round.brain.fallbacks.length + ' step(s) fell back to rules' : ''}`, { roundId: round.id, usd }); }
    } catch (e) { note(a.symbol, 'skipped: the debate failed (' + String(e.message).slice(0, 120) + ')'); continue; }
    const want = a.side === 'short' ? 'sell' : 'buy';
    F('debate', a.symbol, round.tradePlan?.side === want, `${round.direction || 'no trade'} at ${round.vote?.score ?? round.net ?? '?'}${round.vote?.overrides?.length ? ': ' + round.vote.overrides.map(o => o.why).join(' ') : ''}`);
    // the plan's own warning: no new trade this close to an earnings report (the tested rule; a gap ignores the stop)
    const earn = (round.tradePlan?.warnings || []).find(w => w.id === 'earnings');
    if (round.tradePlan?.side === want && earn) { F('order', a.symbol, false, 'earnings in ' + earn.days + ' days'); note(a.symbol, `skipped: an earnings report in ${earn.days} day(s): no new trade this close to it`, { roundId: round.id }); continue; }
    // paperSize: what conviction-based sizing would have done (on paper only: the real order keeps the fixed risk)
    // the chief (chief.js): the strongest model reads the whole case and may only say "pass"; graded as its own funnel stage
    if (round.tradePlan?.side === want && V('aiMarkets').includes(market) && chief && canSpend(store, CHIEF.estUsd, now)) {
      try { const v = await chief(round), usd = usdOf(v.usage, v.model);
        charge(store, { purpose: 'chief', ref: round.id, model: v.model, usage: v.usage, usd, now });
        store.aiNote?.({ at: new Date(now).toISOString(), kind: 'chief', ref: round.id, market, symbol: a.symbol, model: v.model, body: { verdict: v.verdict, probability: v.probability, paperSize: v.probability >= 65 ? 1.5 : v.probability >= 58 ? 1 : 0.5, thesis: v.thesis, missed: v.missed, kill: v.kill, why: v.why } });
        F('chief', a.symbol, v.verdict === 'go', `${v.verdict} at ${v.probability}%: ${v.why}`);
        note(a.symbol, `chief (${v.model}): ${v.verdict} at ${v.probability}%, $${usd}: ${v.why}`, { roundId: round.id, usd });
        if (v.verdict !== 'go') { note(a.symbol, 'skipped: the chief passed on it', { roundId: round.id }); continue; }
      } catch (e) { note(a.symbol, 'the chief did not answer (' + String(e.message).slice(0, 100) + '): the desks\' vote stands', { roundId: round.id }); }
    }
    if (round.tradePlan?.side !== want) { note(a.symbol, `skipped: the Rules debate said ${round.direction || round.ticket?.side || 'no trade'}, not ${a.side}`, { roundId: round.id }); continue; }
    // Wall Street: the tighter stop (AUTO.us.stopAtr, as the scan's fit measured it) and its own risk
    const us = market === 'US', U = V('us'), risk = us ? +(U.riskPct * th.mult).toFixed(3) : th.riskPct, cap = us ? risk : 0;
    if (us && round.tradePlan && a.stopPct > 0) { const e = round.tradePlan.entry, d = round.tradePlan.side === 'sell' ? -1 : 1, tight = +(e * (1 - d * a.stopPct / 100)).toFixed(4);
      if (d * (e - tight) < d * (e - round.tradePlan.stop)) round.tradePlan = { ...round.tradePlan, stop: tight, stopNote: `${U.stopAtr} ATR (Wall Street, automatic)` }; }
    const fx = await fxFor(round), p = mt4.preview(round, { fx, riskPct: risk, riskCap: cap });
    if (!p.ok) { F('order', a.symbol, false, 'preview: ' + (p.blocked || []).join(' ')); note(a.symbol, 'skipped: ' + (p.blocked || []).join(' '), { roundId: round.id }); continue; }
    const value = notionalOf(p), eq = p.account?.equity;
    // Wall Street: the margin must be known (a broker reporting 0 would let any size through) and the value capped too
    const lev = V('leveraged').includes(market);
    if (lev && (!(p.margin > 0) || !(value > 0 && eq > 0) || value / eq * 100 > U.maxNotionalPct)) {
      F('order', a.symbol, false, !(p.margin > 0) ? 'margin unknown' : `value ${value} over ${U.maxNotionalPct}%`);
      note(a.symbol, !(p.margin > 0) ? 'skipped: the broker reports no margin for this order, so its size cannot be checked' : `skipped: the order's value ${value} is over ${U.maxNotionalPct}% of equity`, { roundId: round.id }); continue; }
    if (lev ? !(eq > 0 && p.margin >= 0 && p.margin / eq * 100 <= U.maxMarginPct) : (!(value > 0 && eq > 0) || value / eq * 100 > V('maxNotionalPct'))) {
      F('order', a.symbol, false, lev ? `margin ${p.margin} over ${U.maxMarginPct}%` : `value ${value} over ${V('maxNotionalPct')}%`);
      note(a.symbol, lev ? `skipped: the order's margin ${p.margin ?? '?'} is over ${U.maxMarginPct}% of equity` : `skipped: the order's value ${value ?? '?'} ${p.account?.currency || ''} is over ${V('maxNotionalPct')}% of equity`, { roundId: round.id }); continue; }
    // the debate took time: the day's record again, right before the approval (another run may have traded meanwhile)
    day = store.setting('auto.day') || day;
    if (day.trades.some(t => t.symbol === a.symbol) || day.trades.filter(t => !t.market || t.market === market).length >= V('maxNewPerDay')) { note(a.symbol, 'skipped: traded meanwhile, or the day\'s limit was reached'); continue; }
    try {
      const t = mt4.approve(round, { previewId: p.id, previewHash: p.hash, who: 'auto (rules + Sonnet review)', fx, riskPct: risk, riskCap: cap });
      store.setSetting('auto.day', { ...day, trades: [...day.trades, { market, symbol: a.symbol, colmex: a.colmex, ticketId: t.ticketId, at: new Date(now).toISOString() }] });
      inflight++; held.add(a.colmex);
      F('order', a.symbol, true, `sent: ${t.order.side} ${t.order.lots} ${t.order.symbol}`);
      note(a.symbol, `sent: ${t.order.side} ${t.order.lots} ${t.order.symbol}, stop ${t.order.sl}, target ${t.order.tp}, risk ${p.risk.atStop} ${p.risk.currency}, value ${value}`, { roundId: round.id, ticketId: t.ticketId });
    } catch (e) { F('order', a.symbol, false, 'not approved: ' + String(e.message).slice(0, 150)); note(a.symbol, 'not approved: ' + String(e.message).slice(0, 200), { roundId: round.id }); }
  }
  return finish();
}

/** For the room: the switch, the limits, today's orders and AI spend, the open count and the latest decisions. */
export function autoStatus(store, mt4, now = Date.now()) {
  const term = mt4?.terminal?.() || null, day = store.setting('auto.day'), today = dayOf(now), mt = mt4?.settings?.() || {};
  const d = day?.date === today ? day : { date: today, equity: null, trades: [] };
  return { on: !!store.setting('auto')?.on, since: store.setting('auto') || null, brake: store.setting('throttle.state') || null, ladder: store.setting('throttle.ladder')?.on === true, limits: Object.fromEntries(Object.entries(AUTO).map(([k, v]) => [k, v.value])),
    today: { trades: d.trades, equityStart: d.equity }, open: Number.isFinite(term?.openOrders) ? term.openOrders : null,
    ai: { spent: r2(store.scanReviewSpendSince(today)), cap: V('aiUsdPerDay'), budget: budget(store, now) }, gate: gate({ auto: store.setting('auto'), live: mt.live, kill: mt.kill, terminal: term, day: d }),
    log: (store.setting('auto.log') || []).slice(-20) };
}

/**
 * The running record: from the day automatic trading was first turned on (setting auto.trial), with no end date (the owner
 * decides when to stop), the account's daily equity,
 * BackStage's closed trades (the EA's magic number, EA 1.06), its open positions, and the AI spend. A verdict only after
 * 20 closed trades: before that, any number is luck as much as skill.
 */
export function trialReport(store, mt4, now = Date.now()) {
  const tr = store.setting('auto.trial'), term = mt4?.terminal?.() || null, magic = mt4?.magic ?? 20261212;
  if (!tr) return { started: false, why: 'The record starts when automatic trading is first turned on.' };
  const start = Date.parse(tr.start), day = Math.floor((now - start) / 864e5) + 1;
  const closed = store.mt4ClosedSince(Math.floor(start / 1000)).filter(c => c.magic === magic), net = c => (c.profit || 0) + (c.swap || 0) + (c.commission || 0);
  const nets = closed.map(net), wins = nets.filter(v => v > 0).length, sum = nets.reduce((t, v) => t + v, 0);
  const eqStart = tr.equity ?? store.mt4EquitySince(tr.start.slice(0, 10))[0]?.equity ?? null, eqNow = term?.equity ?? null;
  return {
    started: true, start: tr.start, day,
    equity: { start: eqStart, now: eqNow, changePct: eqStart > 0 && eqNow > 0 ? r2((eqNow / eqStart - 1) * 100) : null, note: 'Equity includes any deposit or withdrawal; the closed trades below do not.' },
    closed: { n: closed.length, wins, winRate: closed.length ? r2(wins / closed.length * 100) : null, net: r2(sum), avg: closed.length ? r2(sum / closed.length) : null,
      best: closed.length ? r2(Math.max(...nets)) : null, worst: closed.length ? r2(Math.min(...nets)) : null, currency: term?.currency || 'USD' },
    open: (term?.positions || []).filter(p => p.magic === magic).length,
    ai: r2(store.scanReviewSpendSince(tr.start)),
    curve: store.mt4EquitySince(tr.start.slice(0, 10)).map(e => ({ date: e.date, equity: e.equity })),
    trades: closed.slice(-20).map(c => ({ symbol: c.symbol, type: c.type, lots: c.lots, open: c.openPrice, close: c.closePrice, closedAt: c.closeTime ? new Date(c.closeTime * 1000).toISOString() : null, net: r2(net(c)) })),
    verdict: closed.length < 20 ? `Too early to judge: ${closed.length} closed trade(s); a verdict needs at least 20.` : sum > 0 ? `Net positive after ${closed.length} trades (${r2(sum)}), costs included.` : `Net negative after ${closed.length} trades (${r2(sum)}), costs included.`
  };
}

/**
 * An owner's decision committed to the repository (server/engine/owner-decisions.json), applied once at start-up: each id
 * is recorded in the setting auto.decisions and never applied again, so turning auto off later (room, terminal) sticks.
 */
export function applyOwnerDecisions(store, decisions, { equity = null, now = new Date().toISOString() } = {}) {
  const done = store.setting('auto.decisions') || [], applied = [];
  for (const d of decisions || []) {
    if (!d?.id || done.includes(d.id)) continue;
    // the brake and the ladder (throttle.js): "ladder": true|false turns the risk ladder on or off; "brakeReset": "YYYY-MM-DD"
    // counts the equity peak from that date (after the owner looked at a 15% pause, or after a withdrawal)
    if (typeof d.ladder === 'boolean') { store.setSetting('throttle.ladder', { on: d.ladder, at: now, by: `owner (${d.by || 'decision'})`, decision: String(d.decision || '').slice(0, 300) }); done.push(d.id); applied.push(d.id); continue; }
    if (typeof d.brakeReset === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.brakeReset)) { store.setSetting('throttle.since', d.brakeReset); done.push(d.id); applied.push(d.id); continue; }
    if (typeof d.on !== 'boolean') continue;
    if (d.on && !store.setting('auto.trial')) store.setSetting('auto.trial', { start: now, equity });
    store.setSetting('auto', { on: d.on, at: now, by: `owner (${d.by || 'decision'})`, decision: String(d.decision || '').slice(0, 300) });
    done.push(d.id); applied.push(d.id);
  }
  if (applied.length) store.setSetting('auto.decisions', done);
  return applied;
}
