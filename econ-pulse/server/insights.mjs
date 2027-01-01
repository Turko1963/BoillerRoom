// Pictures of the whole market, each computed from the same public price history.
const days = (iso, n) => new Date(Date.parse(iso) - n * 864e5).toISOString().slice(0, 10);
const below = (sorted, v) => { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; } return 100 * lo / sorted.length; };
const rolling = (moves, n) => moves.map((_, i) => { if (i < n - 1) return null; const w = moves.slice(i - n + 1, i + 1), m = w.reduce((a, b) => a + b, 0) / n; return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)); });
const logs = c => c.slice(1).map((v, i) => Math.log(v / c[i])), diffs = c => c.slice(1).map((v, i) => v - c[i]);

const SKY = [[20, 'calm', 'Calm', 'רגוע'], [40, 'fair', 'Mostly calm', 'רגוע ברובו'], [60, 'mixed', 'Changeable', 'הפכפך'], [80, 'storm', 'Stormy', 'סוער'], [101, 'severe', 'Severe storm', 'סערה חזקה']];
/** Market weather: how unusual fear, falls and swings are now, 0 (calm) to 100 (extreme), against each one's own history. */
export function weather(s) {
  if (!s.SPX || !s.VIX) return null;
  const parts = [], add = (en, he, dates, vals) => { const p = dates.map((d, i) => [d, vals[i]]).filter(x => x[1] != null), sorted = p.map(x => x[1]).sort((a, b) => a - b); if (p.length > 200) parts.push({ en, he, at: new Map(p.map(([d, v]) => [d, below(sorted, v)])), list: p.map(x => x[0]) }); };
  const c = k => s[k].map(x => x[1]), dt = k => s[k].map(x => x[0]);
  add('Fear (VIX)', 'פחד (VIX)', dt('VIX'), c('VIX'));
  const spx = c('SPX'); let q = []; // distance from the one-year high
  add('Fall from the high', 'ירידה מהשיא', dt('SPX'), spx.map((v, i) => { while (q.length && q[0] <= i - 252) q.shift(); while (q.length && spx[q.at(-1)] <= v) q.pop(); q.push(i); return i < 252 ? null : 1 - v / spx[q[0]]; }));
  add('Share price swings', 'תנודות במניות', dt('SPX').slice(1), rolling(logs(spx), 20));
  if (s.US10Y) add('Bond yield swings', 'תנודות באג"ח', dt('US10Y').slice(1), rolling(diffs(c('US10Y')), 20));
  if (s.BTC) add('Crypto swings', 'תנודות בקריפטו', dt('BTC').slice(1), rolling(logs(c('BTC')), 20));
  const year = dt('SPX').slice(-252), latest = (p, d) => { for (let i = p.list.length - 1; i >= 0; i--) if (p.list[i] <= d) return p.at.get(p.list[i]); return null; };
  const line = year.map(d => { const v = parts.map(p => latest(p, d)).filter(x => x != null); return v.reduce((a, b) => a + b, 0) / v.length; });
  const now = Math.round(line.at(-1)), month = Math.round(line.at(-22)), sky = SKY.find(x => now < x[0]);
  const top = parts.map(p => ({ en: p.en, he: p.he, v: Math.round(latest(p, year.at(-1))) })).sort((a, b) => b.v - a.v);
  const ch = now - month;
  return { value: now, key: sky[1], word: { en: sky[2], he: sky[3] }, asOf: year.at(-1), parts: top, spark: Array.from({ length: 128 }, (_, i) => Number((line[Math.round(i / 127 * (line.length - 1))] / 100).toFixed(3))),
    en: `${sky[2]} in the markets: stress is at ${now} out of 100${Math.abs(ch) >= 5 ? `, ${ch > 0 ? 'up' : 'down'} from ${month} a month ago` : ', little changed in a month'}.`,
    he: `מזג האוויר בשווקים: ${sky[3]}. הלחץ עומד על ${now} מתוך 100${Math.abs(ch) >= 5 ? `, לעומת ${month} לפני חודש` : ', כמעט בלי שינוי בחודש'}.` };
}

export const TENORS = [['1MONTH', '1M'], ['3MONTH', '3M'], ['6MONTH', '6M'], ['1YEAR', '1Y'], ['2YEAR', '2Y'], ['3YEAR', '3Y'], ['5YEAR', '5Y'], ['7YEAR', '7Y'], ['10YEAR', '10Y'], ['20YEAR', '20Y'], ['30YEAR', '30Y']];
export function curve(rows) { // [[date, [yield per tenor]], ...]
  if (!rows?.length) return null;
  const [asOf, now] = rows.at(-1), target = days(asOf, 365), then = rows.findLast(r => r[0] <= target) ?? rows[0], i2 = 4, i10 = 8, sp = a => Math.round((a[i10] - a[i2]) * 100), a = sp(now), b = sp(then[1]);
  const say = { en: a < 0 ? `The US curve is inverted: 10-year yields are ${-a} basis points below 2-year yields.` : `10-year US yields are ${a} basis points above 2-year yields, against ${b} a year ago.`,
    he: a < 0 ? `עקום התשואות בארה"ב הפוך: התשואה ל-10 שנים נמוכה ב-${-a} נקודות בסיס מהתשואה לשנתיים.` : `התשואה ל-10 שנים בארה"ב גבוהה ב-${a} נקודות בסיס מהתשואה לשנתיים, לעומת ${b} לפני שנה.` };
  return { asOf, then: then[0], labels: TENORS.map(t => t[1]), now, year: then[1], spread: a, ...say };
}

const PAIRS = { SPX: 1, VIX: 1, US10Y: 1, BTC: 1, ETH: 1, USDILS: 1, EURUSD: 1, USDJPY: 1, GBPUSD: 1 };
/** Who moves with whom: correlation of daily moves over the last 60 shared days, against the year before. */
export function links(s, assets) {
  const ids = Object.keys(PAIRS).filter(k => s[k] && assets[k]); if (ids.length < 4) return null;
  const maps = ids.map(k => new Map(s[k].slice(-620))), shared = [...maps[0].keys()].filter(d => maps.every(m => m.has(d))).sort().slice(-312); if (shared.length < 200) return null;
  const moves = ids.map((k, i) => { const v = shared.map(d => maps[i].get(d)); return assets[k].kind === 'yield' ? diffs(v) : logs(v); });
  const corr = (x, y) => { const n = x.length, mx = x.reduce((a, b) => a + b) / n, my = y.reduce((a, b) => a + b) / n; let xy = 0, xx = 0, yy = 0; for (let i = 0; i < n; i++) { const a = x[i] - mx, b = y[i] - my; xy += a * b; xx += a * a; yy += b * b; } return xy / Math.sqrt(xx * yy || 1); };
  const edges = []; for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) edges.push({ a: i, b: j, r: corr(moves[i].slice(-60), moves[j].slice(-60)), was: corr(moves[i].slice(0, -60), moves[j].slice(0, -60)) });
  const shift = [...edges].filter(e => !(ids[e.a] === 'BTC' && ids[e.b] === 'ETH')).sort((x, y) => Math.abs(y.r - y.was) - Math.abs(x.r - x.was))[0], A = assets[ids[shift.a]], B = assets[ids[shift.b]], f = v => (v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
  return { asOf: shared.at(-1), nodes: ids.map(k => assets[k].code), edges: edges.map(e => ({ a: e.a, b: e.b, r: Number(e.r.toFixed(2)), was: Number(e.was.toFixed(2)) })), shift: { a: shift.a, b: shift.b },
    en: `The biggest change: ${A.code} and ${B.code}. Their correlation over 60 trading days is ${f(shift.r)}, against ${f(shift.was)} in the period before.`, he: `השינוי הגדול ביותר: ${A.code} ו-${B.code}. המתאם ביניהם ב-60 ימי מסחר הוא ${f(shift.r)}, לעומת ${f(shift.was)} בתקופה שלפני.` };
}

/** The S&P 500's biggest one-day move in this week of the year, since 1975. */
export function history(s, now = Date.now()) {
  if (!s.SPX) return null; const p = s.SPX, y = new Date(now).getUTCFullYear(); let best = null;
  for (let i = 1; i < p.length; i++) { const t = Date.parse(p[i][0]), yr = Number(p[i][0].slice(0, 4)), near = Math.min(...[yr - 1, yr, yr + 1].map(k => Math.abs(t - (Date.UTC(k, new Date(now).getUTCMonth(), new Date(now).getUTCDate()))))); if (near > 3 * 864e5 || now - t < 30 * 864e5) continue; const m = (p[i][1] / p[i - 1][1] - 1) * 100; if (!best || Math.abs(m) > Math.abs(best.m)) best = { m, d: p[i][0] }; }
  if (!best) return null; const up = best.m > 0, a = Math.abs(best.m).toFixed(1) + '%', D = l => new Date(best.d + 'T12:00Z').toLocaleDateString(l, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return { date: best.d, figure: a, direction: up ? 'up' : 'down', en: `On ${D('en-GB')} the S&P 500 ${up ? 'rose' : 'fell'} ${a}, its biggest move in this week of the year since ${p[0][0].slice(0, 4)}.`, he: `ב-${D('he-IL')} מדד S&P 500 ${up ? 'עלה' : 'ירד'} ${a}, המהלך הגדול ביותר בשבוע הזה של השנה מאז ${p[0][0].slice(0, 4)}.` };
}
