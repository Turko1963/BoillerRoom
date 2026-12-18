// The account's own brake and (only with the owner's decision) its accelerator. Pure.
// Brake (protective, always on): equity 10% under its peak -> every automatic order at half risk; 15% under -> no new
// automatic orders until the owner resets it (setting throttle.since: the date the peak is counted from).
// Ladder (adds risk, so only with the owner's decision `ladder`): the risk per order steps up after enough closed trades
// that made money after costs, never above the owner's own risk setting, and falls back to the base the moment the brake is on.
export const THROTTLE = {
  half: { value: 10, why: 'Equity 10% under its peak: automatic orders at half risk until it recovers.' },
  pause: { value: 15, why: 'Equity 15% under its peak: no new automatic orders until the owner looks and resets.' },
  ladder: { value: [{ trades: 30, profitFactor: 1.2, riskPct: 0.75 }, { trades: 60, profitFactor: 1.3, riskPct: 1 }], why: 'Risk steps up only on proof: 30 closed trades with profit factor 1.2 -> 0.75%; 60 with 1.3 -> 1%.' }
};
const V = k => THROTTLE[k].value;

/** rows: [{ date, equity }] (the day's first readings), equity: now, closed: BackStage's closed trades ({ profit, swap, commission }), since: 'YYYY-MM-DD' or null. */
export function throttle({ equity, rows = [], closed = [], since = null, ladderOn = false, base = 0.5, ownerCap = 1 }) {
  const eq = rows.filter(r => r.equity > 0 && (!since || r.date >= since)).map(r => r.equity);
  const peak = Math.max(equity > 0 ? equity : 0, ...eq);
  if (!(equity > 0) || !(peak > 0)) return { mult: 1, pause: false, riskPct: base, dd: null, peak: null, step: 0, why: 'no equity reading yet: the base risk' };
  const dd = +(100 * (1 - equity / peak)).toFixed(2);
  if (dd >= V('pause')) return { mult: 0, pause: true, riskPct: 0, dd, peak, step: 0, why: `equity is ${dd}% under its peak of ${peak.toFixed(2)}: automatic orders are paused until the owner resets (${V('pause')}% line)` };
  if (dd >= V('half')) return { mult: 0.5, pause: false, riskPct: +(base / 2).toFixed(3), dd, peak, step: 0, why: `equity is ${dd}% under its peak: half risk (${V('half')}% line)` };
  // the ladder: net results of closed trades, after swap and commission
  const net = closed.map(c => (c.profit || 0) + (c.swap || 0) + (c.commission || 0)), win = net.filter(x => x > 0).reduce((a, b) => a + b, 0), loss = -net.filter(x => x < 0).reduce((a, b) => a + b, 0);
  const pf = loss > 0 ? win / loss : (win > 0 ? Infinity : 0);
  let step = 0, riskPct = base;
  if (ladderOn) V('ladder').forEach((s, i) => { if (step === i && net.length >= s.trades && pf >= s.profitFactor) { step = i + 1; riskPct = Math.min(ownerCap, Math.max(base, s.riskPct)); } });
  return { mult: 1, pause: false, riskPct, dd, peak, step, trades: net.length, profitFactor: Number.isFinite(pf) ? +pf.toFixed(2) : null,
    why: step ? `step ${step}: ${net.length} closed trades, profit factor ${pf.toFixed(2)} -> ${riskPct}% risk` : `the base risk${ladderOn ? '' : ' (the ladder is off)'}` };
}
