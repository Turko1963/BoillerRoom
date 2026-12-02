// The paper account, from the server's terminal (in the app folder). Paper only: no broker, no orders, no money.
//   npm run paper -- status | daily | weekly
//   npm run paper -- costs commission=1 slippageBps=5     the assumed costs (they apply to fills from now on)
//   npm run paper -- replay [n=5]                         replay the first n logged signals through a FRESH paper account
//                                                        in memory (nothing is written to the database), as if allowed
import { openStore } from '../server/store/db.js';
import { paperStep, paperReport, paperSummary, paperAccountFrom } from '../server/engine/paper.js';

const [cmd, ...args] = process.argv.slice(2), db = openStore(process.env.DB_PATH || 'data/boilerroom.db');
try {
  if (cmd === 'status') console.log(JSON.stringify((({ curve, ...r }) => ({ ...r, curve: curve.slice(-10) }))(paperReport(db)), null, 2));
  else if (cmd === 'daily' || cmd === 'weekly') console.log(paperSummary(db, cmd === 'daily' ? 'day' : 'week').text);
  else if (cmd === 'costs') {
    const a = db.setting('paper.account'); if (!a) throw new Error('No paper account yet: the server opens it on its first run.');
    const kv = Object.fromEntries(args.map(x => x.split('=')));
    const v = paperAccountFrom({ commission: kv.commission ?? a.commission, slippageBps: kv.slippageBps ?? a.slippageBps }, a.start);
    if (!v.ok) throw new Error(v.errors.join('; '));
    db.setSetting('paper.account', { ...a, commission: v.account.commission, slippageBps: v.account.slippageBps, costsChangedAt: new Date().toISOString() });
    console.log(`Costs set: ${v.account.commission} USD a side, ${v.account.slippageBps} bps (for fills from now on; each fill records the costs it used).`);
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
    const R = paperReport(mem);
    for (const f of mem.paperFills()) console.log(`FILL  #${f.signalId} ${f.symbol}: ${f.side} ${f.units} at ${f.fillPrice} (open ${f.rawPrice}) ${f.currency} on ${f.fillDate} ${f.fillTime}, fx ${f.fx}; stop ${f.stop}, target ${f.target}; risk $${f.riskAccount}, notional $${f.notionalAccount}, costs in $${(f.commission + f.slippageCost).toFixed(2)}`);
    for (const s of mem.paperSkips()) console.log(`SKIP  #${s.signalId} ${s.symbol} on ${s.skipDate}: ${s.reason}`);
    for (const t of R.closed) console.log(`EXIT  #${t.signalId} ${t.symbol} on ${t.exit.exitDate} by ${t.exit.reason}: $${t.exit.pnlNet} after costs ($${t.exit.pnlGross} before)`);
    for (const t of R.open) { const p = mem.paperSnapshots().at(-1)?.positions.find(x => x.fillId === t.id); console.log(`OPEN  #${t.signalId} ${t.symbol}: last close ${p?.close} ${t.currency}, value $${p?.value}`); }
    console.log(paperSummary(mem, 'day').text);
    mem.close();
  } else console.log('usage: status | daily | weekly | costs commission=<usd> slippageBps=<bps> | replay [n]');
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { db.close(); }
