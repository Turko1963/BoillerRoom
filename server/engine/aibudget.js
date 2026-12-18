// The AI budget (the owner's decision, 2026-12-19): $60 a month, kept apart from the trading account as research money,
// spent first where the measured edge is (Tel Aviv). Every paid call is priced at list prices and written to ai_spend
// (the scan reviews keep their own table and count here too). Nothing is called when the day's or the month's money is spent.
import { PRICE as CLAUDE } from './scanreview.js';

export const AI_BUDGET = {
  monthUsd: { value: 60, why: 'All paid AI in a calendar month (UTC): reviews, AI debates, the chief, lessons, the weekly review.' },
  dayUsd: { value: 4, why: 'No single day spends more than this, so one busy day cannot eat the month.' }
};
// dollars per million tokens. Claude: Anthropic's list (cached 2026-11-03). Gemini: an upper bound for the flash models the
// room picks (its real price is lower), so the ledger never understates.
export const PRICE = { ...CLAUDE, 'claude-fable-5-2': { input: 8, output: 40 }, gemini: { input: 1, output: 5 } };
const priceOf = model => PRICE[model] || (/^gemini/i.test(model || '') ? PRICE.gemini : /fable|mythos/.test(model || '') ? PRICE['claude-fable-5-2'] : /sonnet/.test(model || '') ? PRICE['claude-sonnet-5-5'] : /haiku/.test(model || '') ? PRICE['claude-haiku-5-5'] : PRICE['claude-opus-5-5']);
export const usdOf = (usage, model) => { const P = priceOf(model); return +((((usage?.input || 0) * P.input) + ((usage?.output || 0) * P.output)) / 1e6).toFixed(4); };

/** What a round's AI brain cost: each provider's tokens at its own model's price. meta = round.brain. */
export function roundUsd(meta) {
  if (!meta || meta.id === 'rules') return 0;
  const by = meta.usageBy && Object.keys(meta.usageBy).length ? meta.usageBy : { [meta.id]: meta.usage };
  return +Object.entries(by).reduce((t, [id, u]) => t + usdOf(u, id === 'gemini' ? (meta.models?.gemini || 'gemini') : (meta.models?.[id] || meta.models?.claude || 'claude-opus-5-5')), 0).toFixed(4);
}

/** Spent and left, today and this month (UTC). */
export function budget(store, now = Date.now()) {
  const iso = new Date(now).toISOString(), day = iso.slice(0, 10), month = iso.slice(0, 7) + '-01';
  const sum = since => (store.aiSpendSince?.(since) || 0) + (store.scanReviewSpendSince?.(since) || 0);
  const d = +sum(day).toFixed(4), m = +sum(month).toFixed(4), V = k => AI_BUDGET[k].value;
  return { day: { spent: d, cap: V('dayUsd') }, month: { spent: m, cap: V('monthUsd') }, left: +Math.max(0, Math.min(V('dayUsd') - d, V('monthUsd') - m)).toFixed(4) };
}
export const canSpend = (store, estUsd, now = Date.now()) => budget(store, now).left >= estUsd;
export function charge(store, { purpose, ref = null, model = null, usage = null, usd, now = Date.now() }) {
  if (!store.aiSpend) return false;
  return store.aiSpend({ at: new Date(now).toISOString(), purpose, ref, model, input: usage?.input ?? null, output: usage?.output ?? null, usd: +(+usd || 0).toFixed(4) });
}
