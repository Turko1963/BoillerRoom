// The opportunity engine's paper account, from the server's terminal (in the app folder):
//   npm run engine -- show
//   npm run engine -- account <equity> <currency> [riskPerTradePct=0.5] [maxOpenRiskPct=3] [maxSectorPct=25] ...
// Paper only: nothing here places an order. Every limit must sit within its hard bounds (server/engine/risk.js LIMITS).
import { openStore } from '../server/store/db.js';
import { accountFrom, LIMITS } from '../server/engine/risk.js';

const store = openStore(process.env.DB_PATH || 'data/boilerroom.db');
const [cmd, equity, currency, ...kv] = process.argv.slice(2);
try {
  if (cmd === 'account') {
    const limits = Object.fromEntries(kv.map(x => x.split('=')).filter(([k]) => k in LIMITS));
    const unknown = kv.map(x => x.split('=')[0]).filter(k => !(k in LIMITS));
    if (unknown.length) throw new Error(`unknown limit(s): ${unknown.join(', ')}. Limits: ${Object.keys(LIMITS).join(', ')}`);
    const a = accountFrom({ equity, currency, limits });
    if (!a.ok) throw new Error(a.errors.join('; '));
    store.setSetting('engine.account', { ...a.account, setBy: 'admin (terminal)' });
    console.log('Paper account set:', JSON.stringify(store.setting('engine.account'), null, 2));
  } else if (cmd === 'show') {
    console.log(JSON.stringify(store.setting('engine.account'), null, 2) || 'No paper account set.');
    for (const [k, d] of Object.entries(LIMITS)) console.log(`${k}: default ${d.value}, bounds ${d.min} to ${d.max}. ${d.why}`);
  } else console.log('usage: show | account <equity> <currency> [limit=value ...]');
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { store.close(); }
