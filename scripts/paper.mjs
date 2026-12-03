// The paper account, from the server's terminal (in the app folder). Paper only: no broker, no orders, no money.
//   npm run paper -- status | daily | weekly
//   npm run paper -- costs commission=1 slippageBps=5     the assumed costs (they apply to fills from now on)
//   npm run paper -- replay [n=5]                         replay the first n logged signals through a FRESH paper account
//                                                        in memory (nothing is written to the database), as if allowed
import { openStore } from '../server/store/db.js';
import { paperStep, paperReport, paperSummary, costsFrom, PAPER } from '../server/engine/paper.js';

const [cmd, ...args] = process.argv.slice(2), db = openStore(process.env.DB_PATH || 'data/boilerroom.db');
try {
  if (cmd === 'status') console.log(JSON.stringify((({ curve, ...r }) => ({ ...r, curve: curve.slice(-10) }))(paperReport(db)), null, 2));
  else if (cmd === 'daily' || cmd === 'weekly') console.log(paperSummary(db, cmd === 'daily' ? 'day' : 'week').text);
  else if (cmd === 'costs') {
    // costs are settings, not rules: they apply to orders from now on, and each fill records the costs it used
    const kv = Object.fromEntries(args.map(x => x.split('='))), bad = Object.keys(kv).filter(k => !(k in PAPER));
    if (bad.length) throw new Error(`unknown cost(s): ${bad.join(', ')}. Costs: ${Object.keys(PAPER).join(', ')} (taseFeePct=null clears it)`);
    const v = costsFrom(kv, db.setting('paper.costs') || {});
    if (!v.ok) throw new Error(v.errors.join('; '));
    db.setSetting('paper.costs', v.costs);
    console.log('Costs set:', JSON.stringify(v.costs));
  } else if (cmd === 'replay') {
    // the oldest logged signals, half Tel Aviv and half US when both exist (whole units and the rate, and fractional shares)
    const n = Math.max(1, Math.min(50, +args[0] || 5)), rows = db.signalRows(), ta = rows.filter(s => s.market === 'TASE'), us = rows.filter(s => s.market === 'US');
    const signals = [...ta.slice(0, Math.min(ta.length, Math.ceil(n / 2))), ...us].slice(0, n).concat(ta.slice(Math.ceil(n / 2))).slice(0, n).sort((a, b) => a.id - b.id);
    if (!signals.length) throw new Error('No logged signal to replay.');
    const { live } = await import('../server/market/live.js'), mem = openStore(':memory:');
    const start = signals.map(s => s.candleDate).sort()[0];
    console.log(`REPLAY (a test, in memory: nothing is written): ${signals.length} signal(s) from ${start}, traded as if allowed (they may have been blocked by the regime).`);
    for (const s of signals) console.log(`  signal #${s.id} ${s.symbol} ${s.rule} ${s.side} logged ${s.createdAt} at ${s.price} ${s.currency} (session ${s.candleDate}, ${s.allowed ? 'allowed' : 'BLOCKED: ' + s.regime})`);
    await paperStep({ store: mem, market: live, signals, forceAllowed: true, start });
    // the raw rows, one per signal: no summary
    const F = new Map(mem.paperFills().map(f => [f.signalId, f])), X = new Map(mem.paperExits().map(e => [e.signalId ?? mem.paperFills().find(f => f.id === e.fillId)?.signalId, e])), K = new Map(mem.paperSkips().map(x => [x.signalId, x]));
    const last = mem.paperSnapshots().at(-1);
    for (const s of signals) {
      const f = F.get(s.id), e = f && mem.paperExits().find(x => x.fillId === f.id), k = K.get(s.id), p = f && last?.positions.find(x => x.fillId === f.id);
      console.log(JSON.stringify({ signalId: s.id, symbol: s.symbol, rule: s.rule, side: s.side, signalTime: s.createdAt, signalPrice: s.price, currency: s.currency, signalSession: s.candleDate,
        fill: f ? { date: f.fillDate, time: f.fillTime, open: f.rawPrice, slippageBps: f.slippageBps, fillPrice: f.fillPrice, slippageCostUsd: f.slippageCost, units: f.units, lot: f.lot, fx: f.fx, fxSource: f.fxSource,
          atr14: f.atr, stop: f.stop, target: f.target, riskUsd: f.riskAccount, notionalUsd: f.notionalAccount, commissionUsd: f.commission, commissionBasis: f.commissionBasis, cashDelta: f.cashDelta, rules: f.series } : null,
        exit: e ? { date: e.exitDate, reason: e.reason, raw: e.rawPrice, price: e.exitPrice, fx: e.fx, pnlNoCosts: e.pnlGross, pnlWithCosts: e.pnlNet } : null,
        open: p ? { lastClose: p.close, provisional: p.closeProvisional, fx: p.fx, valueUsd: p.value } : null, skip: k ? { date: k.skipDate, reason: k.reason } : null }));
    }
    console.log('SNAPSHOT', JSON.stringify(last));
    console.log(paperSummary(mem, 'day').text);
    mem.close();
  } else console.log('usage: status | daily | weekly | costs commission=<usd> slippageBps=<bps> taseFeePct=<%> taseMinFeeIls=<ils> | replay [n]');
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { db.close(); }
