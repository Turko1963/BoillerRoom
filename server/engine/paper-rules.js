// The paper account's rules, frozen: one versioned config with a hash. Each version is its own performance series, with
// its own account and history; results are never recomputed under other rules. Changing anything below without a new
// version refuses to load (the hash no longer matches server/engine/paper-rules-frozen.json); a new version is released with
// npm run rules:release and starts a new, separate series from the day it first runs, while the old series stops.
// Costs are not rules: they are settings, and every fill records the costs it used (results are shown three ways).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { LIMITS, EXITS } from './risk.js';

export const PAPER_RULES = Object.freeze({
  version: 1,
  riskPerTradePct: LIMITS.riskPerTradePct.value,
  stopAtr: EXITS.stopAtr, targetR: EXITS.targetR, timeStop: EXITS.timeStop, exits: EXITS.version,
  sizing: { usLot: 0.0001, taseLot: 1, roundDown: true, skipWhenOneUnitExceedsRisk: true },
  limits: Object.fromEntries(Object.entries(LIMITS).map(([k, d]) => [k, d.value])),
  fill: 'the open of the first session after the signal, plus slippage; waits while that open is unknown; skips a gap past the stop',
  exitOrder: 'stop before target when both fall in one session; a gap past either fills at the open; else the close of the 10th session',
  deposits: { initialUsd: 1000, monthlyUsd: 500, day: 1 },
  markets: ['US', 'TASE']
});

const stable = v => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v));
export const rulesHash = r => createHash('sha256').update(stable(r)).digest('hex').slice(0, 16);
export const seriesOf = r => `paper-rules@${r.version}`;
export const PAPER_FROZEN = JSON.parse(readFileSync(new URL('./paper-rules-frozen.json', import.meta.url), 'utf8'));

/** The rules in force: refuses to load a released version whose content changed, and an unreleased one. */
export function loadPaperRules(r = PAPER_RULES, frozen = PAPER_FROZEN) {
  const key = seriesOf(r), hash = rulesHash(r);
  if (!frozen[key]) throw new Error(`Paper rules ${key} are not released: add their hash to paper-rules-frozen.json (${hash})`);
  if (frozen[key] !== hash) throw new Error(`Paper rules ${key} changed after release (hash ${hash}, released ${frozen[key]}): give them a new version (a new, separate series)`);
  return { ...r, series: key, hash };
}
