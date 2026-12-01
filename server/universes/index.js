// Scan universes: one JSON file each in this folder, chosen with GET /api/scan?universe=<id>.
// A file says what it holds and how far to trust it: market, currency, benchmark, source, date, and status
// ('verified' or 'unverified'). An unverified list is used, and labelled, never presented as an official index.
// Refresh a list by hand: change its symbols, its asOf and its source together.
import { readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('./', import.meta.url);
const SYMBOL = /^[A-Z0-9]{1,6}([.-][A-Z]{1,3})?$/;
export const DEFAULT_UNIVERSE = 'core';

/** Throws on a malformed file: a universe is only used when every field it needs is there. */
export function check(u, file = '') {
  const bad = [];
  if (!/^[a-z0-9-]+$/.test(u?.id || '')) bad.push('id');
  if (!u?.name) bad.push('name');
  if (!['US', 'TASE', 'MIXED', 'CRYPTO', 'FX'].includes(u?.market)) bad.push('market');
  if (!['verified', 'unverified'].includes(u?.status)) bad.push('status');
  if (!u?.source) bad.push('source');
  if (u?.asOf != null && !/^\d{4}-\d{2}-\d{2}$/.test(u.asOf)) bad.push('asOf');
  if (!Array.isArray(u?.symbols) || !u.symbols.length || u.symbols.some(s => !SYMBOL.test(s)) || new Set(u.symbols).size !== u.symbols.length) bad.push('symbols');
  if (u?.market === 'TASE' && u.symbols?.some(s => !/\.TA$/.test(s))) bad.push('symbols (a Tel Aviv list holds .TA symbols only)');
  if (bad.length) throw new Error(`Universe ${file || u?.id}: bad ${bad.join(', ')}`);
  return u;
}

const ALL = Object.fromEntries(readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => { const u = check(JSON.parse(readFileSync(new URL(f, DIR), 'utf8')), f); return [u.id, Object.freeze(u)]; }));

export const universeFor = id => ALL[id] || null;
/** For the picker: what each list is, without the symbols. */
export const listUniverses = () => Object.values(ALL).map(({ symbols, ...u }) => ({ ...u, n: symbols.length }));
