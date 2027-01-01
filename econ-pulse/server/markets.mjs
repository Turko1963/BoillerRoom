import { weather, curve, links, history, TENORS } from './insights.mjs';
// Market data and technical extremes. All sources below are public and need no key.
const YEAR = 365 * 864e5;
const day = d => new Date(d).toISOString().slice(0, 10);
const since = years => day(Date.now() - years * YEAR);
async function get(url, type = 'text') {
  const r = await fetch(url, { headers: { 'user-agent': 'EconPulse/2.0' }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r[type]();
}

// Each loader returns { assetId: [[isoDate, close], ...] } oldest first.
const cboe = id => async () => {
  const rows = (await get(`https://cdn.cboe.com/api/global/us_indices/daily_prices/${id}_History.csv`)).trim().split(/\r?\n/).slice(1);
  return { [id]: rows.map(l => l.split(',')).map(c => [`${c[0].slice(6)}-${c[0].slice(0, 2)}-${c[0].slice(3, 5)}`, Number(c.at(-1))]) };
};
const kraken = (id, pair) => async () => {
  const j = await get(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1440`, 'json');
  if (j.error?.length) throw new Error(j.error.join());
  const rows = Object.entries(j.result).find(([k]) => k !== 'last')[1];
  return { [id]: rows.map(r => [day(r[0] * 1000), Number(r[4])]) };
};
async function ecbRates() {
  const j = await get(`https://api.frankfurter.dev/v1/${since(5)}..?base=USD&symbols=EUR,GBP,JPY,CHF,CNY`, 'json');
  const days = Object.entries(j.rates).sort(([a], [b]) => a < b ? -1 : 1), col = (s, inv) => days.filter(([, r]) => r[s]).map(([d, r]) => [d, inv ? 1 / r[s] : r[s]]);
  return { EURUSD: col('EUR', true), GBPUSD: col('GBP', true), USDJPY: col('JPY'), USDCHF: col('CHF'), USDCNY: col('CNY') };
}
async function bankOfIsrael() {
  const rows = (await get(`https://edge.boi.gov.il/FusionEdgeServer/sdmx/v2/data/dataflow/BOI.STATISTICS/EXR/1.0/RER_USD_ILS?startperiod=${since(5)}&format=csv`)).trim().split(/\r?\n/);
  const head = rows[0].split(','), t = head.indexOf('TIME_PERIOD'), v = head.indexOf('OBS_VALUE');
  return { USDILS: rows.slice(1).map(l => l.split(',')).map(c => [c[t], Number(c[v])]) };
}
async function treasury() {
  const y = new Date().getUTCFullYear(), out = { US10Y: [], US2Y: [], CURVE: [] };
  for (const year of [y - 2, y - 1, y]) {
    // In the first days of January the new year's page does not exist yet.
    const xml = await get(`https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=${year}`).catch(e => { if (year === y) return ''; throw e; });
    for (const [e] of xml.matchAll(/<entry>[\s\S]*?<\/entry>/g)) {
      const f = n => e.match(new RegExp(`<d:${n}[^>]*>([^<]+)<`))?.[1], d = f('NEW_DATE')?.slice(0, 10);
      const all = TENORS.map(([t]) => Number(f('BC_' + t))); if (d && all.every(v => v > 0)) out.CURVE.push([d, all]);
      if (d && f('BC_10YEAR')) out.US10Y.push([d, Number(f('BC_10YEAR'))]);
      if (d && f('BC_2YEAR')) out.US2Y.push([d, Number(f('BC_2YEAR'))]);
    }
  }
  return out;
}
export const LOADERS = [
  { id: 'cboe-spx', name: 'Cboe', minutes: 60, load: cboe('SPX') },
  { id: 'cboe-vix', name: 'Cboe', minutes: 60, load: cboe('VIX') },
  { id: 'kraken-btc', name: 'Kraken', minutes: 10, load: kraken('BTC', 'XBTUSD') },
  { id: 'kraken-eth', name: 'Kraken', minutes: 10, load: kraken('ETH', 'ETHUSD') },
  { id: 'kraken-sol', name: 'Kraken', minutes: 10, load: kraken('SOL', 'SOLUSD') },
  { id: 'ecb-fx', name: 'ECB', minutes: 120, load: ecbRates },
  { id: 'boi', name: 'Bank of Israel', minutes: 60, load: bankOfIsrael },
  { id: 'treasury', name: 'US Treasury', minutes: 120, load: treasury },
];

// kind: price | yield (moves in basis points). news: words that tie a story to the asset.
export const ASSETS = {
  SPX:    { en: 'S&P 500', he: 'S&P 500', code: 'S&P 500', dp: 0, source: 'Cboe', url: 'https://www.cboe.com/', news: /S&P 500|wall street|וול סטריט/i },
  VIX:    { en: 'The VIX fear gauge', he: 'מדד הפחד VIX', code: 'VIX', dp: 1, source: 'Cboe', url: 'https://www.cboe.com/tradable_products/vix/', news: /\bVIX\b|volatility|תנודתיות/i },
  US10Y:  { en: 'The 10-year US yield', he: 'תשואת אג"ח ארה"ב ל-10 שנים', code: 'US 10Y', dp: 2, kind: 'yield', source: 'US Treasury', url: 'https://home.treasury.gov/', news: /10-year|treasury yield|treasur(y|ies)\b.*yield|תשואת? אג"ח/i },
  US2Y:   { en: 'The 2-year US yield', he: 'תשואת אג"ח ארה"ב לשנתיים', code: 'US 2Y', dp: 2, kind: 'yield', source: 'US Treasury', url: 'https://home.treasury.gov/', news: /\bFed\b|federal reserve|הפד\b/i },
  USDILS: { en: 'The dollar against the shekel', he: 'שער הדולר מול השקל', code: 'USD/ILS', dp: 3, source: 'Bank of Israel', url: 'https://www.boi.org.il/', news: /shekel|שקל (?:נחלש|התחזק|מול)|השקל/i },
  // Added for BackStage: Tel Aviv's own index. Its loader is injected from server/index.js (Yahoo), not from LOADERS.
  TA35:   { en: 'The Tel Aviv 35 index', he: 'מדד ת"א 35', code: 'TA-35', dp: 0, source: 'Yahoo Finance', url: 'https://finance.yahoo.com/quote/TA35.TA/', news: /TA-?35|tel aviv (stock )?exchange|ת"א 35|תל אביב 35|הבורסה בתל אביב/i },
  EURUSD: { en: 'The euro against the dollar', he: 'שער האירו מול הדולר', code: 'EUR/USD', dp: 4, source: 'ECB', url: 'https://www.ecb.europa.eu/', news: /\beuro\b|האירו/i },
  GBPUSD: { en: 'The pound against the dollar', he: 'שער הליש"ט מול הדולר', code: 'GBP/USD', dp: 4, source: 'ECB', url: 'https://www.ecb.europa.eu/', news: /sterling|ליש"ט|bank of england/i },
  USDJPY: { en: 'The dollar against the yen', he: 'שער הדולר מול הין', code: 'USD/JPY', dp: 2, source: 'ECB', url: 'https://www.ecb.europa.eu/', news: /\byen\b|bank of japan|היפני/i },
  USDCHF: { en: 'The dollar against the Swiss franc', he: 'שער הדולר מול הפרנק השוויצרי', code: 'USD/CHF', dp: 4, source: 'ECB', url: 'https://www.ecb.europa.eu/', news: /swiss franc|הפרנק/i },
  USDCNY: { en: 'The dollar against the yuan', he: 'שער הדולר מול היואן', code: 'USD/CNY', dp: 3, source: 'ECB', url: 'https://www.ecb.europa.eu/', news: /\byuan\b|renminbi|היואן/i },
  BTC:    { en: 'Bitcoin', he: 'ביטקוין', code: 'BTC', dp: 0, always: true, source: 'Kraken', url: 'https://www.kraken.com/prices/bitcoin', news: /bitcoin|ביטקוין/i },
  ETH:    { en: 'Ether', he: 'אתריום', code: 'ETH', dp: 0, always: true, source: 'Kraken', url: 'https://www.kraken.com/prices/ethereum', news: /\bether(eum)?\b|אתריום/i },
  SOL:    { en: 'Solana', he: 'סולנה', code: 'SOL', dp: 2, always: true, source: 'Kraken', url: 'https://www.kraken.com/prices/solana', news: /solana|סולנה/i },
};

/** Wilder's RSI for every day from index n onwards. */
export function rsiSeries(c, n = 14) {
  const out = []; let up = 0, down = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], u = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= n) { up += u / n; down += l / n; if (i < n) continue; }
    else { up = (up * (n - 1) + u) / n; down = (down * (n - 1) + l) / n; }
    out.push(up + down === 0 ? 50 : 100 * up / (up + down));
  }
  return out;
}
// Share of days below v, kept to 1-99 so the screen never claims "100% of days".
const share = (arr, v) => Math.max(1, Math.min(99, Math.round(100 * arr.filter(x => x < v).length / arr.length)));
const fmt = (v, dp) => v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });

/** Everything the screen shows about one asset. Pure: same input, same output. */
export function analyze(id, points, now = Date.now()) {
  const a = ASSETS[id];
  points = points.filter(([d, v]) => d && Number.isFinite(v) && v > 0);
  if (points.length < 230) return null;
  const c = points.map(p => p[1]), last = c.at(-1), prev = c.at(-2), asOf = points.at(-1)[0];
  if (now - Date.parse(asOf) > 8 * 864e5) return null; // stale source
  const y = a.kind === 'yield', moves = c.slice(1).map((v, i) => y ? v - c[i] : Math.log(v / c[i]));
  const from = day(Date.parse(asOf) - YEAR), year = points.filter(p => p[0] >= from).map(p => p[1]);
  const before = year.slice(0, -1), hi = Math.max(...year), lo = Math.min(...year);
  const rs = rsiSeries(c), rsi = rs.at(-1), firstYear = points[0][0].slice(0, 4), deep = c.length > 700;
  const rank = share(rs, rsi);
  const gaps = []; let sum = 0;
  for (let i = 0; i < c.length; i++) { sum += c[i]; if (i >= 200) sum -= c[i - 200]; if (i >= 199) gaps.push(c[i] / (sum / 200) - 1); }
  const gap = gaps.at(-1), gapRank = share(gaps, gap);
  const recent = moves.slice(-61, -1), mean = recent.reduce((s, v) => s + v, 0) / recent.length;
  const sd = Math.sqrt(recent.reduce((s, v) => s + (v - mean) ** 2, 0) / (recent.length - 1)), z = sd ? moves.at(-1) / sd : 0;
  let streak = 0; const sign = Math.sign(moves.at(-1));
  if (sign) for (let i = moves.length - 1; i >= 0 && Math.sign(moves[i]) === sign; i--) streak++;
  const change = y ? (last - prev) * 100 : (last / prev - 1) * 100;
  const price = fmt(last, a.dp) + (y ? '%' : ''), changeText = (change > 0 ? '+' : change < 0 ? '−' : '') + (y ? `${Math.abs(change).toFixed(0)}bp` : `${Math.abs(change).toFixed(1)}%`);
  const abs = y ? `${Math.abs(change).toFixed(0)}` : `${Math.abs(change).toFixed(1)}%`, r = Math.round(rsi);

  // Every signal carries its own sentence, so nothing here is written by a model.
  const s = [], add = (kind, severity, direction, figure, cap, en, he) => s.push({ kind, severity: Math.round(Math.min(100, severity)), direction, figure, cap, en, he });
  const RSI = { en: '14-day RSI', he: 'RSI ל-14 ימים' };
  const top = rank >= 50, record = top ? rsi >= Math.max(...rs) : rsi <= Math.min(...rs), pct = top ? rank : 100 - rank;
  const rare = !deep || (rank > 10 && rank < 90) ? { en: '', he: '' }
    : record ? { en: ` The ${top ? 'highest' : 'lowest'} reading since ${firstYear}.`, he: ` הרמה ${top ? 'הגבוהה' : 'הנמוכה'} ביותר מאז ${firstYear}.` }
    : { en: ` ${top ? 'Higher' : 'Lower'} than on ${pct}% of days since ${firstYear}.`, he: ` ${top ? 'גבוה' : 'נמוך'} יותר מאשר ב-${pct}% מהימים מאז ${firstYear}.` };
  if (rsi >= 70) add('overbought', 60 + (rsi - 70) * 2, 'up', String(r), RSI, `${a.en}: overbought, with the RSI at ${r}.${rare.en}`, `${a.he}: קניית יתר, ה-RSI עומד על ${r}.${rare.he}`);
  if (rsi <= 30) add('oversold', 60 + (30 - rsi) * 2, 'down', String(r), RSI, `${a.en}: oversold, with the RSI at ${r}.${rare.en}`, `${a.he}: מכירת יתר, ה-RSI עומד על ${r}.${rare.he}`);
  if (last > Math.max(...before)) add('high', 72, 'up', price, { en: 'One-year high', he: 'שיא של שנה' }, `${a.en}: the highest level in a year, ${price}.`, `${a.he}: הרמה הגבוהה ביותר בשנה, ${price}.`);
  if (last < Math.min(...before)) add('low', 74, 'down', price, { en: 'One-year low', he: 'שפל של שנה' }, `${a.en}: the lowest level in a year, ${price}.`, `${a.he}: הרמה הנמוכה ביותר בשנה, ${price}.`);
  if (Math.abs(z) >= 2.5) { const x = Math.abs(z).toFixed(1); add('move', 55 + Math.abs(z) * 7, z > 0 ? 'up' : 'down', y ? changeText : abs, { en: 'Move in one day', he: 'מהלך של יום אחד' },
    `${a.en}: an unusual one-day ${z > 0 ? 'rise' : 'fall'} of ${y ? abs + ' basis points' : abs}, ${x} times the normal deviation.`, `${a.he}: ${z > 0 ? 'עלייה' : 'ירידה'} יומית חריגה של ${y ? abs + ' נקודות בסיס' : abs}, פי ${x} מסטיית התקן.`); }
  if (streak >= 6) add('streak', 45 + streak * 4, sign > 0 ? 'up' : 'down', String(streak), { en: sign > 0 ? 'Daily gains in a row' : 'Daily falls in a row', he: sign > 0 ? 'ימי עלייה ברצף' : 'ימי ירידה ברצף' }, `${a.en}: ${sign > 0 ? 'up' : 'down'} for ${streak} days in a row.`, `${a.he}: ${streak} ימים רצופים של ${sign > 0 ? 'עליות' : 'ירידות'}.`);
  if (deep && (gapRank >= 96 || gapRank <= 4)) { const g = `${Math.abs(gap * 100).toFixed(0)}%`, up = gap > 0, top = gapRank >= 50, p = top ? gapRank : 100 - gapRank;
    if (Math.abs(gap) >= .03 && up === top) add('stretch', 50 + (p - 90) * 3, up ? 'up' : 'down', g, { en: up ? 'Above the 200-day average' : 'Below the 200-day average', he: up ? 'מעל ממוצע 200 יום' : 'מתחת לממוצע 200 יום' }, `${a.en}: ${g} ${up ? 'above' : 'below'} its 200-day average, further than on ${p}% of days since ${firstYear}.`, `${a.he}: ${g} ${up ? 'מעל' : 'מתחת ל'}${up ? ' ' : ''}ממוצע 200 יום, יותר מאשר ב-${p}% מהימים מאז ${firstYear}.`); }
  s.sort((p, q) => q.severity - p.severity);
  const off = (1 - last / hi) * 100, calm = { kind: 'calm', severity: 0, direction: 'none', figure: String(r), cap: RSI,
    en: `${a.en}: ${price}, ${off < .05 ? 'at its one-year high' : `${off.toFixed(1)}% below its one-year high`}.`, he: `${a.he}: ${price}, ${off < .05 ? 'בשיא של שנה' : `${off.toFixed(1)}% מתחת לשיא של שנה`}.` };
  const spark = Array.from({ length: 128 }, (_, i) => { const x = i / 127 * (year.length - 1), j = Math.floor(x), f = x - j; return Number(((year[j] * (1 - f) + (year[j + 1] ?? year[j]) * f - lo) / (hi - lo || 1)).toFixed(3)); });
  return { id, code: a.code, name: { en: a.en, he: a.he }, source: a.source, url: a.url, asOf, price, change: Number(change.toFixed(2)), changeText, rsi: Number(rsi.toFixed(1)), pos: Number(((last - lo) / (hi - lo || 1)).toFixed(3)), spark, signals: s.length ? s : [calm] };
}

// Google Finance, through a Google Sheet of yours that uses the GOOGLEFINANCE function. See README.
export async function googleSheet({ key, id, range = 'A2:H200' }) {
  const u = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`;
  const r = await fetch(u, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Google Sheets ${r.status}`);
  return sheetRows((await r.json()).values ?? []);
}
export function sheetRows(rows) {
  return rows.flatMap(([ticker, en, he, price, pct, hi, lo, dp]) => {
    if (![price, pct, hi, lo].every(Number.isFinite) || hi <= lo || !ticker) return [];
    const pos = Math.max(0, Math.min(1, (price - lo) / (hi - lo))), p = fmt(price, Number.isFinite(dp) ? dp : 2), top = pos >= .97, low = pos <= .03, big = Math.abs(pct) >= 5;
    const ct = `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct).toFixed(1)}%`, q = Math.round(pos * 100);
    const cap = top ? { en: 'Near its one-year high', he: 'קרוב לשיא של שנה' } : low ? { en: 'Near its one-year low', he: 'קרוב לשפל של שנה' } : big ? { en: 'Move in one day', he: 'מהלך של יום אחד' } : { en: 'Of its one-year range', he: 'מהטווח השנתי' };
    return [{ id: 'G-' + ticker, code: String(ticker).split(':').pop(), name: { en: en || ticker, he: he || en || ticker }, source: 'Google Finance', url: `https://www.google.com/finance/quote/${String(ticker).split(':').reverse().join(':')}`,
      asOf: day(Date.now()), price: p, change: pct, changeText: ct, rsi: null, pos: Number(pos.toFixed(3)), spark: null,
      signals: [{ kind: top ? 'high' : low ? 'low' : big ? 'move' : 'calm', severity: top || low ? 62 : big ? 66 : 0, direction: top ? 'up' : low ? 'down' : big ? (pct > 0 ? 'up' : 'down') : 'none', figure: top || low ? p : big ? `${Math.abs(pct).toFixed(1)}%` : `${q}%`, cap,
        en: `${en || ticker}: ${p}, ${ct} on the day. One-year range ${fmt(lo, 0)} to ${fmt(hi, 0)}.`, he: `${he || en || ticker}: ${p}, שינוי יומי ${ct}. טווח שנתי ${fmt(lo, 0)} עד ${fmt(hi, 0)}.` }] }];
  });
}

export function createMarkets({ sheet, loaders = LOADERS } = {}) {
  const assets = new Map(), next = new Map(), health = {};
  let google = [], insights = {}; const raw = {};
  return {
    health,
    async refresh() {
      const due = loaders.filter(l => Date.now() >= (next.get(l.id) ?? 0));
      await Promise.all(due.map(async l => {
        try {
          for (const [id, pts] of Object.entries(await l.load())) { raw[id] = pts; if (id === 'CURVE') continue; const r = analyze(id, pts); if (r) assets.set(id, r); else assets.delete(id); }
          next.set(l.id, Date.now() + l.minutes * 6e4); health[l.id] = { ok: true, at: Date.now() };
        } catch (e) { health[l.id] = { ok: false, at: Date.now(), error: e.message }; }
      }));
      if (due.length) for (const [k, f] of Object.entries({ weather: () => weather(raw), curve: () => curve(raw.CURVE), links: () => links(raw, ASSETS), history: () => history(raw) }))
        try { insights[k] = f(); } catch (e) { insights[k] = null; health['insight-' + k] = { ok: false, error: e.message }; }
      if (sheet?.key && sheet?.id) try { google = await googleSheet(sheet); health['google-finance'] = { ok: true, at: Date.now(), rows: google.length }; }
      catch (e) { health['google-finance'] = { ok: false, at: Date.now(), error: e.message }; }
    },
    insights: () => insights,
    // news: facts already on screen, newest first
    list(news = []) {
      const order = Object.keys(ASSETS);
      return [...[...assets.values()].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)), ...google].map(a => {
        const words = ASSETS[a.id]?.news, rel = words && news.find(n => words.test(`${n.en} ${n.he}`));
        return rel ? { ...a, related: rel.id } : a;
      });
    },
  };
}
