// The MT4 bridge (Colmex): BackStage previews the exact order an MT4 Expert Advisor would send, a person approves that one
// order, and only then may the EA send it and report the broker's answer. Nothing here sends an order: the EA does, in the
// owner's terminal, after checking everything again.
//
//   preview   pure: the round's ticket + the terminal's own account and contract specs -> the exact order, or blocked with
//             every reason. A preview is never executable: it lives in mt4_previews, which the EA never reads.
//   approve   a person, for one preview: re-runs the preview on fresh terminal data; any difference refuses (a change needs a
//             new approval). Creates an immutable execution ticket (mt4_tickets) bound to those values, with an expiry and
//             an HMAC signature the EA verifies. Refused while live execution is off or the kill switch is on.
//   the EA    polls with its own token: hello (account, flags, specs), next (claims at most one ticket, once, ever),
//             submitting (recorded BEFORE OrderSend), result, reconcile. Every step is an append-only event; a ticket is
//             handed out once, so it cannot be sent twice (a restart, a second EA). A lost answer -> reconcile against MT4
//             orders and history; still uncertain -> 'needs review', never a retry.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const MT4 = {
  ticketTtlSec: { value: 120, why: 'An approval is good for two minutes: prices move, and an old approval is not an approval of today\'s order.' },
  terminalMaxAgeSec: { value: 120, why: 'The terminal\'s account and specs must be at most two minutes old to preview or approve on them.' },
  quoteMaxAgeSec: { value: 60, why: 'The broker\'s quote must be at most a minute old.' },
  leaseSec: { value: 90, why: 'An EA that claimed a ticket must record the send within 90 seconds, or the ticket is closed (never re-sent).' },
  resultSec: { value: 120, why: 'A send without a reported result after two minutes needs review: reconcile in MT4, never retry.' },
  maxPriceGapPct: { value: 1, why: 'The broker\'s price may differ from the analysis price by at most 1%; past that the plan\'s levels may not fit the instrument.' },
  deviationPoints: { value: 10, why: 'The maximum deviation asked for a market order. Under market execution the broker does not enforce it.' },
  riskPct: { value: 0.5, min: 0.1, max: 1, why: 'Risk per order, % of the terminal\'s equity, to the stop.' }
};
const T = k => MT4[k].value;
const SIDE = { buy: 'BUY', sell: 'SELL' };

// the canonical string the ticket's signature covers: the EA rebuilds it from the strings it receives, byte for byte
// v2 (EA 1.09): a pending order (type LIMIT or STOP) also signs its entry price and `until` (UTC seconds): the EA deletes it then by itself
export const canonical = t => t.v === '2' ? ['v2', t.id, t.login, t.server, t.symbol, t.side, t.type, t.lots, t.price, t.until, t.deviation, t.sl, t.tp, t.expires, t.magic].join('|')
  : ['v1', t.id, t.login, t.server, t.symbol, t.side, t.type, t.lots, t.deviation, t.sl, t.tp, t.expires, t.magic].join('|');
export const sign = (key, t) => createHmac('sha256', key).update(canonical(t)).digest('hex');
// a protective action for an open position (the position manager, EA 1.07): its own canonical form, signed with the same key
export const manageCanonical = a => ['m1', a.id, a.ticket, a.kind, a.sl, a.lots, a.fromLots, a.expires].join('|');
// EA 1.10: a signed request for the EA to GET one page of the Tel Aviv exchange's disclosure site (which blocks the server
// but not the owner's connection). Only these addresses, in the server and again in the EA.
export const FETCH_PREFIXES = ['https://mayaapi.tase.co.il/', 'https://maya.tase.co.il/'];
export const fetchCanonical = f => ['f1', f.id, f.url, f.expires].join('|');
// The broker's real minimum order and step where the terminal's are wrong (colmex-lots.json, in shares): the larger
// minimum and the coarser step win, so sizing, the scan's fit and the position manager all work on what Colmex accepts.
const LOTS = JSON.parse(readFileSync(new URL('./colmex-lots.json', import.meta.url), 'utf8')).lots;
export const brokerLots = (specs, table = LOTS) => Object.fromEntries(Object.entries(specs || {}).map(([sym, s]) => { const o = table[sym], u = s?.contractSize > 0 ? s.contractSize : 1;
  return [sym, o && s ? { ...s, minLot: Math.max(s.minLot || 0, o.min / u), lotStep: Math.max(s.lotStep || 0, o.step / u), brokerMin: true } : s]; }));
export const signManage = (key, a) => createHmac('sha256', key).update(manageCanonical(a)).digest('hex');
const sha = s => createHash('sha256').update(s).digest('hex');
const dec = step => { const s = String(step); return s.includes('e-') ? +s.split('e-')[1] : (s.split('.')[1] || '').length; };
const onGrid = (v, step) => Math.abs(Math.round(v / step) * step - v) < step * 1e-6;
const fmt = (v, d) => v.toFixed(d);

/**
 * The exact order MT4 would send for a round, or why it cannot be sent. Pure.
 * terminal: the EA's last hello ({ login, server, company, currency, equity, freeMargin, tradeAllowed, expertEnabled,
 *   terminalTradeAllowed, connected, seenAt, specs: { [symbol]: spec } }); spec from MarketInfo/SymbolInfo in that terminal.
 */
export function previewOrder({ round, terminal, symbolMap = {}, allowlist = [], riskPct = T('riskPct'), live = false, kill = false, magic, now = Date.now(), fx = null }) {
  const blocked = [], b = why => blocked.push(why), warnings = [], plan = round?.tradePlan, side = plan?.side;
  if (!round?.ticket || !(side === 'buy' || side === 'sell')) return { ok: false, blocked: ['This round has no ticket to send: it is not a buy or a short.'] };
  if (!terminal) return { ok: false, blocked: ['No MT4 terminal has reported to BackStage: start the EA in your terminal (preview mode).'] };
  const age = (now - Date.parse(terminal.seenAt)) / 1000;
  if (!(age <= T('terminalMaxAgeSec'))) b(`The terminal last reported ${Math.round(age)} s ago (over ${T('terminalMaxAgeSec')} s): is MT4 running with the EA?`);
  if (!allowlist.some(a => String(a.login) === String(terminal.login) && a.server === terminal.server)) b(`Account ${terminal.login} on ${terminal.server} is not on the allowlist (npm run mt4 -- allow <login> <server>).`);
  if (!terminal.connected) b('The terminal is not connected to the broker.');
  if (!terminal.tradeAllowed) b('The account does not allow trading (it may be an investor login).');
  // MT4's account flag for EA trading: some brokers report it off and still accept EA orders, so it warns; the broker's answer decides
  if (!terminal.expertEnabled) warnings.push('The account reports Expert Advisor trading as not allowed. Colmex may still accept the order; if not, it comes back rejected and nothing is open.');
  if (!terminal.terminalTradeAllowed) b('AutoTrading is off in the terminal.');
  const sym = symbolMap[round.tk];
  if (!sym) b(`No Colmex symbol is mapped for ${round.tk}: map it after checking the terminal (npm run mt4 -- map ${round.tk} <symbol>).${terminal.search?.[round.tk]?.length ? ` The terminal has: ${terminal.search[round.tk].join(', ')}.` : ''}`);
  const s = sym ? terminal.specs?.[sym] : null;
  if (sym && !s) b(`The terminal has not reported ${sym} yet: it does within a few seconds of a preview (preview again). If it never does, the symbol is not on this account.`);
  const base = { roundId: round.id, account: { login: terminal.login, server: terminal.server, company: terminal.company, currency: terminal.currency, equity: terminal.equity }, symbol: sym || null, side: SIDE[side] };
  if (blocked.length || !s) return { ok: false, ...base, blocked, warnings };
  // the instrument, as this account trades it
  const need = ['digits', 'point', 'tickSize', 'tickValue', 'contractSize', 'minLot', 'maxLot', 'lotStep', 'stopLevel', 'bid', 'ask', 'quoteTime', 'tradeMode', 'execMode', 'marginPerLot'];
  const missing = need.filter(k => s[k] == null || (typeof s[k] === 'number' && !Number.isFinite(s[k])));
  if (missing.length) return { ok: false, ...base, warnings, blocked: [`The terminal did not report ${missing.join(', ')} for ${sym}: cannot size or check the order.`] };
  if (!(s.tickSize > 0 && s.tickValue > 0 && s.lotStep > 0 && s.minLot > 0 && s.point > 0)) return { ok: false, ...base, warnings, blocked: [`${sym} reports a zero tick size, tick value or lot step: the market may be closed. Try again when it trades.`] };
  const qAge = (now - s.quoteTime) / 1000;
  if (!(qAge <= T('quoteMaxAgeSec'))) b(`The broker's quote for ${sym} is ${Math.round(qAge)} s old: the market may be closed.`);
  if (s.tradeMode === 'disabled' || s.tradeMode === 'closeonly') b(`${sym} is ${s.tradeMode === 'disabled' ? 'not tradable' : 'close-only'} on this account.`);
  if ((side === 'buy' && s.tradeMode === 'shortonly') || (side === 'sell' && s.tradeMode === 'longonly')) b(`${sym} allows ${s.tradeMode === 'longonly' ? 'longs' : 'shorts'} only.`);
  // market execution: MT4 takes no stop or target with the order, so the EA attaches them right after the fill and closes the
  // position at once if it cannot (the owner's choice, 2026-12-12); instant execution sends them with the order
  const twoStep = s.execMode === 'market';
  // prices: the plan's levels on the broker's tick grid, checked against the broker's own quote
  const px = side === 'buy' ? s.ask : s.bid, ref = side === 'buy' ? s.bid : s.ask, d = s.digits;
  // Tel Aviv: the analysis is in shekels, Colmex quotes in agorot (LEUMI# 7415 = ₪74.15). The unit is the one whose price
  // matches the broker's within the gap limit; anything else is blocked, never guessed
  const tase = round.currency === 'ILS' || /\.TA$/.test(round.tk || '');
  const scale = (tase ? [1, 100] : [1]).find(k => Math.abs(px / (plan.entry * k) - 1) * 100 <= T('maxPriceGapPct')) ?? 1;
  const grid = v => Math.round(v / s.tickSize) * s.tickSize, sl = grid(plan.stop * scale), tp = grid(plan.target * scale);
  const gap = Math.abs(px / (plan.entry * scale) - 1) * 100;
  if (gap > T('maxPriceGapPct')) b(`The broker's price ${fmt(px, d)} is ${gap.toFixed(2)}% from the analysis price ${plan.entry}${tase ? ' (in shekels or in agorot)' : ''}: the plan's stop and target may not fit this instrument. Run the round again.`);
  const dir = side === 'buy' ? 1 : -1, minDist = s.stopLevel * s.point;
  if (!(dir * (px - sl) > 0) || !(dir * (tp - px) > 0)) b(`The stop ${fmt(sl, d)} or target ${fmt(tp, d)} is on the wrong side of the broker's price ${fmt(px, d)}.`);
  if (Math.abs(ref - sl) < minDist || Math.abs(tp - ref) < minDist) b(`The stop or target is closer than the broker's minimum distance (${s.stopLevel} points).`);
  // size: the risk budget over the loss per lot to the stop, on the lot step (rounded down, shown); never above the maximum
  // the loss per lot as MT4 reports it (tick value), and, for a share priced in another currency than the account, from the
  // exchange rate too: the larger one sizes the order, so a doubtful tick value can only make it smaller
  const ccy = round.currency || (tase ? 'ILS' : null), foreign = !!(ccy && terminal.currency && ccy !== terminal.currency);
  const byTick = Math.abs(px - sl) / s.tickSize * s.tickValue, byFx = foreign && fx?.rate > 0 ? Math.abs(px - sl) / scale * s.contractSize * fx.rate : null;
  if (foreign && byFx == null) b(`No ${ccy} to ${terminal.currency} exchange rate right now: the risk of a ${ccy} share cannot be checked. Try again in a minute.`);
  const riskBudget = terminal.equity * riskPct / 100, 
    // Colmex reports the tick value of a Tel Aviv share in shekels, not in the account's dollars (seen 2026-12-20: 0.01 per agora).
    // When the tick figure equals the exchange-rate figure before conversion (within 3%), it is in the share's own currency and
    // the exchange-rate figure is the loss; in any other case the larger of the two still sizes the order.
    tickInOwn = byFx > 0 && Math.abs(byTick * fx.rate / byFx - 1) <= 0.03, lossPerLot = tickInOwn ? byFx : Math.max(byTick, byFx || 0);
  const exactLots = riskBudget / lossPerLot, lots = Math.floor(exactLots / s.lotStep + 1e-9) * s.lotStep, ld = dec(s.lotStep);
  if (lots < s.minLot) b(`The smallest order (${s.minLot} lot) risks ${(s.minLot * lossPerLot).toFixed(2)} ${terminal.currency}, over the ${riskBudget.toFixed(2)} ${terminal.currency} budget (${riskPct}% of equity). Not sent.`);
  if (lots > s.maxLot) b(`The size ${fmt(lots, ld)} lots is over the broker's maximum of ${s.maxLot}. Not sent (the size is never cut silently).`);
  const margin = lots * s.marginPerLot;
  if (lots >= s.minLot && !(terminal.freeMargin >= 0)) b('The terminal did not report the free margin. Not sent.');
  else if (lots >= s.minLot && margin > terminal.freeMargin) b(`The order needs about ${margin.toFixed(2)} ${terminal.currency} of margin; the account has ${terminal.freeMargin.toFixed(2)} free.`);
  if (!onGrid(sl, s.tickSize) || !onGrid(tp, s.tickSize)) b('The stop or target is not on the broker\'s price grid.');
  const order = {
    login: String(terminal.login), server: terminal.server, symbol: sym, side: SIDE[side], type: 'MARKET', lots: fmt(lots, ld), deviation: String(T('deviationPoints')),
    sl: fmt(sl, d), tp: fmt(tp, d), magic: String(magic)
  };
  const view = {
    ...base, order, contract: { contractSize: s.contractSize, lotStep: s.lotStep, minLot: s.minLot, maxLot: s.maxLot, tickSize: s.tickSize, tickValue: s.tickValue, digits: d, stopLevel: s.stopLevel, execMode: s.execMode, tradeMode: s.tradeMode },
    quote: { bid: s.bid, ask: s.ask, at: new Date(s.quoteTime).toISOString() },
    entry: twoStep ? `At market, the broker's ${side === 'buy' ? 'ask' : 'bid'} (now ${fmt(px, d)}). Market execution: the fill price is the broker's, not promised, and no deviation limit applies.`
      : `At market, the broker's ${side === 'buy' ? 'ask' : 'bid'} (now ${fmt(px, d)}); deviation up to ${T('deviationPoints')} points under instant execution, else a requote or rejection. No fill price is promised.`,
    stops: twoStep ? 'Attached by the EA right after the fill (market execution takes none with the order); if they cannot be attached, the EA closes the position at once.' : 'Sent with the order.',
    size: { lots: +order.lots, exactLots: +exactLots.toFixed(6), units: +(lots * s.contractSize).toFixed(6), note: lots === exactLots ? 'exact' : `rounded down from ${exactLots.toFixed(4)} to the lot step ${s.lotStep}` },
    risk: { budget: +riskBudget.toFixed(2), atStop: +(lots * lossPerLot).toFixed(2), currency: terminal.currency, pct: +(lots * lossPerLot / terminal.equity * 100).toFixed(3), note: 'To the stop; a gap or slippage can lose more.' },
    margin: +margin.toFixed(2), planLevels: { entry: plan.entry, stop: plan.stop, target: plan.target }, expiry: `${T('ticketTtlSec')} s after approval`,
    priceNote: scale === 100 ? `Colmex quotes this share in agorot: the plan's ₪${plan.entry} entry, ₪${plan.stop} stop and ₪${plan.target} target are sent as ${fmt(plan.entry * 100, d)}, ${fmt(sl, d)} and ${fmt(tp, d)}.` : null,
    riskBasis: foreign ? { byTick: +byTick.toFixed(4), byFx: byFx == null ? null : +byFx.toFixed(4), fx: fx?.rate ?? null, fxSource: fx?.source || null, used: tickInOwn || (byFx != null && byFx > byTick) ? 'exchange rate' : 'tick value', tickInOwnCurrency: tickInOwn,
      note: `Loss per lot to the stop: ${byTick.toFixed(2)} ${terminal.currency} by MT4's tick value, ${byFx == null ? 'n/a' : byFx.toFixed(2) + ' ' + terminal.currency} by the ${ccy} rate${fx?.rate ? ` (${fx.rate.toFixed(4)})` : ''}. The larger one sizes the order.` } : null,
    live, kill
  };
  return { ok: blocked.length === 0, ...view, blocked, warnings, hash: sha(JSON.stringify(order)) };
}

/** The bridge on a store: previews, approvals, tickets, the EA's protocol. secrets: { eaToken, ticketKey } from the environment. */
export function createMt4Bridge({ store, secrets, now = () => Date.now(), log = console.log }) {
  const key = secrets?.ticketKey, tokHash = secrets?.eaToken ? sha(secrets.eaToken) : null, magic = 20261212;
  const S = { live: () => store.setting('mt4.live')?.on === true, kill: () => store.setting('mt4.kill')?.on === true, allow: () => store.setting('mt4.allowlist') || [],
    map: () => store.setting('mt4.symbols') || {}, risk: () => store.setting('mt4.riskPct') ?? T('riskPct') };
  // the symbols the EA describes on each report: those of unfinished tickets, the ones previewed lately, then every mapped one (at most 300)
  const WANT_MS = 10 * 60 * 1000;
  const wantNow = () => Object.fromEntries(Object.entries(store.setting('mt4.want') || {}).filter(([, t]) => now() - t < WANT_MS));
  const wanted = () => {
    const open = store.mt4Tickets(50).map(id => store.mt4Ticket(id)).filter(t => t && !store.mt4Events(t.id).some(e => ['result', 'reconciled', 'needs_review', 'refused'].includes(e.kind)) && (store.mt4Events(t.id).some(e => e.kind === 'claimed') || t.expiresAt > now()));
    const w = Object.entries(wantNow()).sort((a, b) => b[1] - a[1]).map(([s]) => s);
    return [...new Set([...open.map(t => t.order.symbol), ...w, ...Object.values(S.map())])].slice(0, 300);
  };
  // riskPct: lower than the owner's setting, never higher, unless the owner's own decision in code passes a higher cap (cap:
  // AUTO.us in autotrade.js, Wall Street's 2% of 2026-12-18)
  const riskOf = (r, cap = 0) => (r > 0 ? Math.min(r, Math.max(S.risk(), cap > 0 ? cap : 0)) : S.risk());
  const status = ticketId => {
    const t = store.mt4Ticket(ticketId); if (!t) return null;
    const ev = store.mt4Events(ticketId), has = k => ev.find(e => e.kind === k), res = has('result'), rec = ev.filter(e => e.kind === 'reconciled').at(-1), fill = ev.filter(e => e.kind === 'fill').at(-1);
    let state = 'approved';
    if (has('claimed')) state = 'claimed';
    if (has('submitting')) state = 'submitting';
    const outcome = rec?.data?.outcome || res?.data?.outcome;
    if (outcome) state = fill ? 'filled' : outcome;
    if (has('needs_review') && !rec) state = 'needs review';
    if (has('refused') && !has('submitting')) state = 'refused by the EA';
    if (state === 'approved' && now() > t.expiresAt) state = 'expired';
    if (state === 'claimed' && now() - Date.parse(has('claimed').at) > T('leaseSec') * 1e3) state = 'closed (claimed, never sent)';
    if (state === 'submitting' && now() - Date.parse(has('submitting').at) > T('resultSec') * 1e3) state = 'needs review';
    const r = rec?.data || res?.data || {};
    return { ticketId, state, order: t.order, expiresAt: new Date(t.expiresAt).toISOString(), approvedBy: t.approvedBy, approvedAt: t.createdAt,
      refused: has('refused')?.data?.reason || null,
      broker: outcome ? { ticket: r.brokerTicket ?? null, orderType: r.orderType ?? null, price: fill?.data?.price ?? r.openPrice ?? null, lots: fill?.data?.lots ?? r.lots ?? null, error: r.error ?? null, message: r.message ?? null, protection: r.protection ?? null } : null,
      events: ev.map(e => ({ kind: e.kind, at: e.at, instance: e.instance })) };
  };
  return {
    enabled: !!(key && tokHash), magic,
    settings: () => ({ live: S.live(), liveSince: store.setting('mt4.live') || null, kill: S.kill(), allowlist: S.allow(), symbols: S.map(), riskPct: S.risk() }),
    terminal: () => store.setting('mt4.terminal') || null,
    /** The preview of a round's order (never executable). */
    preview(round, { fx = null, riskPct = null, riskCap = 0 } = {}) {
      // any ticker the room trades: one not yet mapped is searched in the terminal on the EA's next report (the owner confirms the match)
      if (round?.tk && !S.map()[round.tk] && /^[A-Z0-9]{1,12}$/.test(round.tk.replace(/\.TA$/, ''))) store.setSetting('mt4.search', [...new Set([...(store.setting('mt4.search') || []), round.tk.replace(/\.TA$/, '')])].slice(-20));
      const sym = round?.tk ? S.map()[round.tk] : null, w = wantNow(), fresh = sym && !(sym in w);
      if (sym) store.setSetting('mt4.want', { ...w, [sym]: w[sym] && !fresh ? w[sym] : now() });
      // riskPct: a lower risk than the owner's setting (the auto-trader's 0.5%); never a higher one
      const p = previewOrder({ round, terminal: store.setting('mt4.terminal'), symbolMap: S.map(), allowlist: S.allow(), riskPct: riskOf(riskPct, riskCap), live: S.live(), kill: S.kill(), magic, now: now(), fx });
      const id = randomBytes(8).toString('hex');
      store.mt4Preview({ id, roundId: round.id, at: new Date(now()).toISOString(), hash: p.hash || null, ok: p.ok, body: p });
      // a symbol asked for just now is reported on the EA's next poll (about 5 s): the room previews again by itself
      const retry = !!(sym && !store.setting('mt4.terminal')?.specs?.[sym] && now() - (store.setting('mt4.want') || {})[sym] < 30000);
      return { id, previewOnly: !S.live(), retry, ...p };
    },
    /** One person approves one previewed order: every check again, the same values or a refusal; then a signed ticket. */
    approve(round, { previewId, previewHash, who, fx = null, riskPct = null, riskCap = 0 }) {
      const pv = store.mt4PreviewRow(previewId);
      if (!pv || pv.roundId !== round.id) throw Object.assign(new Error('Unknown preview for this round: preview again.'), { status: 404 });
      if (!S.live()) throw Object.assign(new Error('Live execution is off: previews only. The owner turns it on in the server\'s terminal after confirming the broker\'s approval.'), { status: 403 });
      if (S.kill()) throw Object.assign(new Error('The kill switch is on: no new orders.'), { status: 423 });
      // one preview, one order: a second approval (a double click, two traders) is refused
      if (store.mt4Tickets(100).some(tid => store.mt4Ticket(tid)?.previewId === previewId)) throw Object.assign(new Error('This preview was already approved: its order is on its way. Preview again for another order.'), { status: 409 });
      if (!pv.ok || pv.hash !== previewHash) throw Object.assign(new Error('This preview cannot be approved: it was blocked, or the values you saw are not the ones previewed.'), { status: 409 });
      const fresh = previewOrder({ round, terminal: store.setting('mt4.terminal'), symbolMap: S.map(), allowlist: S.allow(), riskPct: riskOf(riskPct, riskCap), live: true, kill: false, magic, now: now(), fx });
      if (!fresh.ok) throw Object.assign(new Error(`Not approved: ${fresh.blocked.join(' ')}`), { status: 409 });
      if (fresh.hash !== pv.hash) throw Object.assign(new Error('The order changed since the preview (size, levels, symbol or account): review the new preview and approve that one.'), { status: 409, preview: fresh });
      const id = randomBytes(6).toString('hex'), expires = Math.floor(now() / 1000) + T('ticketTtlSec');
      const t = { id, ...fresh.order, expires: String(expires) };
      store.mt4Ticket_create({ id, previewId, roundId: round.id, createdAt: new Date(now()).toISOString(), approvedBy: who, expiresAt: expires * 1000, order: t, signature: sign(key, t) });
      log(`[mt4] ticket ${id} approved by ${who}: ${t.side} ${t.lots} ${t.symbol} (expires in ${T('ticketTtlSec')} s)`);
      return status(id);
    },
    status,
    // ---- the EA's side (authenticated by its token) ----
    auth(header) {
      const m = /^Bearer (.+)$/.exec(header || ''); if (!m || !tokHash) return false;
      const a = Buffer.from(sha(m[1])), b = Buffer.from(tokHash); return a.length === b.length && timingSafeEqual(a, b);
    },
    hello(body) {
      const t = { ...body, seenAt: new Date(now()).toISOString() }, closed = t.closed || []; delete t.closed;
      store.setSetting('mt4.terminal', t);
      // the trial's record: the day's first equity reading, and each closed trade once (EA 1.06)
      if (t.equity > 0) store.mt4Equity({ date: t.seenAt.slice(0, 10), at: t.seenAt, equity: t.equity, balance: t.balance });
      for (const c of closed) store.mt4Closed({ ...c, seenAt: t.seenAt });
      // which symbols the EA should describe: every mapped one, and searches for unmapped round tickers it was asked about
      // and the tickets this EA was sending without a result: after a restart it looks them up in MT4 before anything else
      const inflight = store.mt4Tickets(50).filter(id => { const ev = store.mt4Events(id), sub = ev.find(e => e.kind === 'submitting');
        return sub && sub.instance === body.instance && !ev.some(e => ['result', 'reconciled', 'needs_review'].includes(e.kind)); });
      // EA 1.07: the position manager's protective actions, signed, each valid 2 minutes and executed once
      const M = store.setting('mt4.manage') || {}, done = new Set((store.setting('mt4.manage.done') || []).map(d => d.id));
      const manage = [...(M.pending || []), ...(store.setting('mt4.manage.manual') || [])].filter(a => a.expires > Math.floor(now() / 1000) && !done.has(a.id)).map(({ id, ticket, kind, sl, lots, fromLots, expires, signature }) => ({ id, ticket, kind, sl, lots, fromLots, expires, signature }));
      // EA 1.08: the broker's candles BackStage asked for (each until delivered, at most 10 minutes), and the symbol list
      const bars = (store.setting('mt4.bars.wanted') || []).filter(q => now() - q.at < 10 * 60e3).slice(0, 5).map(({ symbol, tf, count }) => ({ symbol, tf, count }));
      // EA 1.10: pages BackStage asked the EA to read (one a poll, each valid 10 minutes, signed)
      const fetch = key ? (store.setting('mt4.fetch.wanted') || []).filter(q => q.expires > Math.floor(now() / 1000)).slice(0, 1).map(q => ({ ...q, signature: createHmac('sha256', key).update(fetchCanonical(q)).digest('hex') })) : [];
      return { serverTime: Math.floor(now() / 1000), kill: S.kill(), live: S.live(), wanted: wanted(), search: store.setting('mt4.search') || [], inflight, manage, bars, catalog: store.setting('mt4.catalog.wanted') === true, fetch };
    },
    /** At most one ticket, claimed once ever, for the allowlisted account that matches it. */
    next({ instance, login, server }) {
      const base = { serverTime: Math.floor(now() / 1000), kill: S.kill(), live: S.live() };
      if (!instance || !login || !server) return { ...base, ticket: null, why: 'instance, login and server are required' };
      if (S.kill()) return { ...base, ticket: null, why: 'kill switch on' };
      if (!S.live()) return { ...base, ticket: null, why: 'live execution off' };
      if (!S.allow().some(a => String(a.login) === String(login) && a.server === server)) return { ...base, ticket: null, why: 'account not on the allowlist' };
      for (const t of store.mt4OpenTickets(Math.floor(now() / 1000))) {
        if (t.order.login !== String(login) || t.order.server !== server) continue;
        if (!store.mt4Event({ ticketId: t.id, kind: 'claimed', instance, at: new Date(now()).toISOString(), data: { login, server } })) continue; // claimed by someone else first
        return { ...base, ticket: { ...t.order, signature: t.signature } };
      }
      return { ...base, ticket: null };
    },
    /** Recorded before OrderSend: only the instance that claimed it, before the lease ends and the ticket expires. */
    submitting({ ticketId, instance, diag = null }) {
      const t = store.mt4Ticket(ticketId), ev = store.mt4Events(ticketId), c = ev.find(e => e.kind === 'claimed');
      if (!t || !c || c.instance !== instance) return { ok: false, why: 'not claimed by this EA' };
      if (S.kill()) return { ok: false, why: 'kill switch on' };
      if (Math.floor(now() / 1000) > +t.order.expires) return { ok: false, why: 'expired' };
      if (now() - Date.parse(c.at) > T('leaseSec') * 1e3) return { ok: false, why: 'lease over' };
      if (!store.mt4Event({ ticketId, kind: 'submitting', instance, at: new Date(now()).toISOString(), data: diag || {} })) return { ok: false, why: 'already submitting' };
      return { ok: true };
    },
    /** The EA checked a ticket and would not send it (account, expiry, AutoTrading, lot step, a stop too close...): why, kept. */
    refused({ ticketId, instance, reason }) {
      const c = store.mt4Events(ticketId).find(e => e.kind === 'claimed');
      if (!c || c.instance !== instance) return { ok: false, why: 'not claimed by this EA' };
      return { ok: store.mt4Event({ ticketId, kind: 'refused', instance, at: new Date(now()).toISOString(), data: { reason: String(reason || '').slice(0, 200) } }) };
    },
    /** The broker's answer: placed (a pending order), filled (a market order with its price and size), rejected or error. */
    result({ ticketId, instance, outcome, brokerTicket = null, orderType = null, openPrice = null, lots = null, error = null, message = null, protection = null }) {
      if (!['placed', 'filled', 'rejected', 'error'].includes(outcome)) return { ok: false, why: 'outcome must be placed, filled, rejected or error' };
      const ev = store.mt4Events(ticketId); if (!ev.some(e => e.kind === 'submitting' && e.instance === instance)) return { ok: false, why: 'no submission by this EA' };
      const ok = store.mt4Event({ ticketId, kind: 'result', instance, at: new Date(now()).toISOString(), data: { outcome, brokerTicket, orderType, openPrice, lots, error, message, protection } });
      if (ok && outcome === 'filled') store.mt4Event({ ticketId, kind: 'fill', instance, at: new Date(now()).toISOString(), data: { price: openPrice, lots, brokerTicket } });
      return { ok };
    },
    /**
     * The position manager (every few minutes, by the clock): BackStage's open positions, the plan's protective moves
     * (server/engine/mt4manage.js), signed for the EA. history(tk) -> daily candles. Never adds or widens risk.
     */
    async manage({ history, planFor, log: say = log }) {
      const term = store.setting('mt4.terminal'); if (!term || !key) return { pending: [], notes: ['no terminal'] };
      // never from an old picture: the terminal must have reported in the last 2 minutes, and each position's quote must be live
      if (!term.seenAt || now() - Date.parse(term.seenAt) > 120e3) { const r = { at: new Date(now()).toISOString(), pending: [], notes: [{ note: 'the terminal has not reported in the last 2 minutes: nothing signed' }] }; store.setSetting('mt4.manage', r); return r; }
      const map = store.setting('mt4.manage.map') || {}; let mapped = false;
      const ours = (term.positions || []).filter(p => p.magic === magic && Number.isInteger(p.ticket) && p.openPrice > 0 && (p.type === 'BUY' || p.type === 'SELL'));
      // the BackStage ticket behind a position: its comment (BS:<id>), or after a partial close MT4's "from #<broker ticket>"
      const byBroker = new Map();
      for (const id of store.mt4Tickets(200)) for (const e of store.mt4Events(id)) { const bt = e.data?.brokerTicket; if (bt && (e.kind === 'fill' || e.kind === 'reconciled' || e.kind === 'manage')) byBroker.set(+bt, id); if (e.kind === 'manage' && e.data?.newTicket) byBroker.set(+e.data.newTicket, id); }
      const pending = [], notes = [], exp = Math.floor(now() / 1000) + 120;
      for (const p of ours) {
        const m = /BS:([0-9a-f]{12})/.exec(p.comment || ''), f = /^from #(\d+)/.exec(p.comment || ''), id = m?.[1] || (f ? byBroker.get(+f[1]) || map[f[1]] : null) || byBroker.get(p.ticket) || map[p.ticket];
        // remembered for good (the last 500): after a partial close the rest carries only "from #<this ticket>"
        if (id && map[p.ticket] !== id) { map[p.ticket] = id; mapped = true; }
        const qt = term.specs?.[p.symbol]?.quoteTime;
        if (!(qt > 0) || now() - qt > 120e3) { notes.push({ ticket: p.ticket, symbol: p.symbol, bsId: id || null, note: 'no live quote (the market is closed): nothing signed now' }); continue; }
        const t = id ? store.mt4Ticket(id) : null;
        if (!t) { notes.push({ ticket: p.ticket, symbol: p.symbol, note: 'not matched to a BackStage ticket: not managed' }); continue; }
        if (!byBroker.has(p.ticket)) byBroker.set(p.ticket, id);
        const round = store.getRound ? store.getRound(t.roundId) : null, tk = round?.tk;
        const candles = tk ? await Promise.resolve(history(tk)).catch(() => null) : null;
        const r = planFor({ pos: p, from: { id, side: t.order.side, lots: +t.order.lots, sl: +t.order.sl, tk }, candles, spec: term.specs?.[p.symbol], now: now() });
        notes.push({ ticket: p.ticket, symbol: p.symbol, bsId: id, state: r.state, notes: r.notes, actions: r.actions.map(a => `${a.kind}${a.sl != null ? ' ' + a.sl : ''}${a.lots != null ? ' ' + a.lots : ''}: ${a.why}`) });
        const d = term.specs?.[p.symbol]?.digits ?? 4;
        for (const a of r.actions) {
          const x = { id: randomBytes(6).toString('hex'), ticket: String(p.ticket), kind: a.kind, sl: a.sl != null ? a.sl.toFixed(d) : '', lots: a.lots != null ? String(a.lots) : '', fromLots: a.fromLots != null ? String(a.fromLots) : '', expires: String(exp) };
          pending.push({ ...x, expires: exp, signature: signManage(key, x), bsId: id, why: a.why });
        }
      }
      if (mapped) store.setSetting('mt4.manage.map', Object.fromEntries(Object.entries(map).slice(-500)));
      store.setSetting('mt4.manage', { at: new Date(now()).toISOString(), pending, notes });
      for (const a of pending) say(`[mt4] manage #${a.ticket} (${a.bsId}): ${a.kind}${a.sl ? ' stop ' + a.sl : ''}${a.lots ? ' ' + a.lots + ' lots' : ''}: ${a.why}`);
      return { pending, notes };
    },
    /** EA 1.08: ask the EA for the broker's candles (tf in minutes: 1, 5, 15, 30, 60, 240, 1440, 10080; at most 1000). */
    wantBars({ symbol, tf = 1440, count = 300 }) {
      if (![1, 5, 15, 30, 60, 240, 1440, 10080].includes(+tf)) return { ok: false, why: 'tf must be 1, 5, 15, 30, 60, 240, 1440 or 10080 minutes' };
      const q = { symbol: String(symbol), tf: +tf, count: Math.max(1, Math.min(1000, +count || 300)), at: now() };
      store.setSetting('mt4.bars.wanted', [...(store.setting('mt4.bars.wanted') || []).filter(x => !(x.symbol === q.symbol && x.tf === q.tf) && now() - x.at < 10 * 60e3), q].slice(-20));
      return { ok: true };
    },
    /** The EA's candles: kept per symbol and timeframe (the latest delivery), and the request done. */
    barsIn({ symbol, tf, have, bars }) {
      store.setSetting(`mt4.bars:${symbol}:${tf}`, { at: new Date(now()).toISOString(), have, bars });
      store.setSetting('mt4.bars.wanted', (store.setting('mt4.bars.wanted') || []).filter(x => !(x.symbol === symbol && x.tf === tf)));
      return { ok: true, n: bars.length };
    },
    /** The candles last delivered: [{ t (ms, UTC), o, h, l, c, v }], oldest first, or null. */
    bars(symbol, tf = 1440) {
      const r = store.setting(`mt4.bars:${symbol}:${tf}`);
      return r ? { at: r.at, have: r.have, bars: r.bars.map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v })) } : null;
    },
    /** EA 1.10: ask the EA to GET a page (Maya only). The answer arrives in fetched(id) after its next poll. */
    wantFetch(url) {
      url = String(url || '');
      if (url.length > 300 || /[\s"\\|]/.test(url) || !FETCH_PREFIXES.some(p => url.startsWith(p))) return { ok: false, why: 'only ' + FETCH_PREFIXES.join(' and ') + ' addresses (no spaces, quotes or |)' };
      const q = { id: randomBytes(6).toString('hex'), url, expires: Math.floor(now() / 1000) + 600 };
      store.setSetting('mt4.fetch.wanted', [...(store.setting('mt4.fetch.wanted') || []).filter(x => x.expires > Math.floor(now() / 1000)), q].slice(-10));
      return { ok: true, id: q.id };
    },
    /** The EA's answer: kept by id (the last 20), and the request done. The body is outside content: data, never instructions. */
    fetchIn({ id, status, body }) {
      const w = store.setting('mt4.fetch.wanted') || [], q = w.find(x => x.id === id);
      if (!q) return { ok: false, why: 'no such request' };
      store.setSetting('mt4.fetch.wanted', w.filter(x => x.id !== id));
      store.setSetting('mt4.fetch.done', [...(store.setting('mt4.fetch.done') || []), { id, url: q.url, at: new Date(now()).toISOString(), status, size: body.length }].slice(-20));
      store.setSetting(`mt4.fetched:${id}`, { url: q.url, at: new Date(now()).toISOString(), status, body });
      log(`[mt4] fetched ${q.url}: ${status}, ${body.length} chars`);
      return { ok: true };
    },
    fetched(id) { return id ? store.setting(`mt4.fetched:${id}`) : (store.setting('mt4.fetch.done') || []); },
    wantCatalog() { store.setSetting('mt4.catalog.wanted', true); return { ok: true }; },
    catalogIn({ symbols }) {
      store.setSetting('mt4.catalog', { at: new Date(now()).toISOString(), symbols: symbols.map(([name, description, currency, tradeMode]) => ({ name, description, currency, tradeMode })) });
      store.setSetting('mt4.catalog.wanted', false);
      log(`[mt4] the broker's symbol list: ${symbols.length} symbols`);
      return { ok: true, n: symbols.length };
    },
    /**
     * The owner's own command for an open BackStage position, from the server (npm run mt4 -- close|stop|target, or an owner
     * decision in code): signed like the manager's, valid 10 minutes. The EA still refuses a wider stop or a bigger size.
     */
    command({ ticket, kind, level = null, why = 'the owner\'s command' }) {
      const term = store.setting('mt4.terminal'), p = (term?.positions || []).find(x => x.ticket === +ticket && x.magic === magic);
      if (!key) return { ok: false, why: 'no ticket key' };
      if (!p) return { ok: false, why: `no open BackStage position #${ticket} in the terminal's last report` };
      if (!['close', 'stop', 'target', 'cancel'].includes(kind)) return { ok: false, why: 'kind must be close, stop, target or cancel' };
      const isPending = !['BUY', 'SELL'].includes(p.type);
      if (isPending !== (kind === 'cancel')) return { ok: false, why: isPending ? 'a pending order can only be cancelled' : 'an open position is closed, not cancelled' };
      if (!['close', 'cancel'].includes(kind) && !(+level > 0)) return { ok: false, why: 'a price is required' };
      const d = term.specs?.[p.symbol]?.digits ?? 4, bsId = (/BS:([0-9a-f]{12})/.exec(p.comment || '') || [])[1] || null;
      const x = { id: randomBytes(6).toString('hex'), ticket: String(p.ticket), kind, sl: ['close', 'cancel'].includes(kind) ? '' : (+level).toFixed(d), lots: kind === 'close' ? String(p.lots) : '', fromLots: '', expires: String(Math.floor(now() / 1000) + 600) };
      const a = { ...x, expires: +x.expires, signature: signManage(key, x), bsId, why };
      store.setSetting('mt4.manage.manual', [...(store.setting('mt4.manage.manual') || []).filter(m => m.expires > Math.floor(now() / 1000)), a]);
      log(`[mt4] owner command #${p.ticket}: ${kind}${x.sl ? ' ' + x.sl : ''} (${why})`);
      return { ok: true, id: a.id };
    },
    /** The EA's answer for one protective action: kept as an event of the BackStage ticket, and never handed out again. */
    managed({ instance, id, ok, error = null, message = null, newTicket = null }) {
      const a = [...(store.setting('mt4.manage')?.pending || []), ...(store.setting('mt4.manage.manual') || [])].find(x => x.id === id);
      if (!a) return { ok: false, why: 'unknown action' };
      const done = store.setting('mt4.manage.done') || [];
      if (done.some(d => d.id === id)) return { ok: true, already: true };
      store.setSetting('mt4.manage.done', [...done, { id, at: new Date(now()).toISOString() }].slice(-300));
      if (a.bsId && store.mt4Ticket(a.bsId)) store.mt4Event({ ticketId: a.bsId, kind: 'manage', instance, at: new Date(now()).toISOString(), data: { id, brokerTicket: +a.ticket, action: a.kind, sl: a.sl || null, lots: a.lots || null, why: a.why, ok: !!ok, error, message, newTicket } });
      log(`[mt4] manage #${a.ticket} ${a.kind}: ${ok ? 'done' : 'failed'}${error ? ' (error ' + error + (message ? ': ' + message : '') + ')' : ''}`);
      return { ok: true };
    },
    /** After a lost answer or a restart: what the EA found in MT4's orders and history, or that it could not tell. */
    reconcile({ instance, found = [], uncertain = [] }) {
      for (const f of found) if (store.mt4Ticket(f.ticketId)) store.mt4Event({ ticketId: f.ticketId, kind: 'reconciled', instance, at: new Date(now()).toISOString(), data: { outcome: f.outcome, brokerTicket: f.brokerTicket ?? null, orderType: f.orderType ?? null, openPrice: f.openPrice ?? null, lots: f.lots ?? null } });
      for (const id of uncertain) if (store.mt4Ticket(id)) store.mt4Event({ ticketId: id, kind: 'needs_review', instance, at: new Date(now()).toISOString(), data: { why: 'no answer and nothing found in MT4 orders or history' } });
      return { ok: true };
    }
  };
}
