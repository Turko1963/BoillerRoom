// npm run check: tests every source, including those switched off.
import { FEEDS } from './feeds.mjs';
import { fetchFeed } from './rss.mjs';
import { LOADERS, analyze, googleSheet } from './markets.mjs';
for (const f of FEEDS) {
  const off = f.enabled === false ? ' (off)' : '';
  try {
    const items = await fetchFeed(f);
    const newest = new Date(Math.max(...items.map(i => i.ts))).toISOString().slice(0, 16).replace('T', ' ');
    console.log(`OK    ${f.id.padEnd(10)} ${String(items.length).padStart(3)} stories, newest ${newest} UTC${off}`);
  } catch (e) { console.log(`FAIL  ${f.id.padEnd(10)} ${e.message}${off}`); }
}

console.log('\nMarket data');
for (const l of LOADERS) {
  try { for (const [id, pts] of Object.entries(await l.load())) { if (id === 'CURVE') continue; const a = analyze(id, pts); console.log(a ? `OK    ${id.padEnd(7)} ${String(pts.length).padStart(6)} days  ${a.price.padStart(9)} ${a.changeText.padStart(7)}  RSI ${a.rsi}  ${a.asOf}  ${a.signals.map(s => s.kind).join(', ')}` : `FAIL  ${id} too little or old data`); } }
  catch (e) { console.log(`FAIL  ${l.id} ${e.message}`); }
}
const key = process.env.GOOGLE_API_KEY, id = process.env.GOOGLE_SHEET_ID;
if (key && id) try { console.log(`OK    Google Finance sheet: ${(await googleSheet({ key, id })).length} rows`); } catch (e) { console.log(`FAIL  ${e.message}`); }
else console.log('--    Google Finance sheet: not set up');
