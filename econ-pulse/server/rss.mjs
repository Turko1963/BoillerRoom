import { createHash } from 'node:crypto';

const NAMED = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ', bull:'•', ndash:'–', mdash:'—', rsquo:'’', lsquo:'‘', rdquo:'”', ldquo:'“', hellip:'…', pound:'£', euro:'€' };
const point = n => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '');
const decodeOnce = s => s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e) =>
  e[0] === '#' ? point(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : NAMED[e.toLowerCase()] ?? m);

// Feeds differ in how many times they escape text, so decode twice, then strip markup.
export const clean = s => decodeOnce(decodeOnce(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')))
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

const tag = (xml, name) => xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))?.[1] ?? '';

export function safeUrl(u) {
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; }
}
const canonical = u => { const x = new URL(u); if (/^(mod|utm_.*|cmp|ref|rss|at_.*)$/.test([...x.searchParams.keys()][0] ?? '')) x.search = ''; x.hash = ''; return x.href; };

export function parseFeed(xml, feed) {
  const out = [];
  for (const [block] of xml.matchAll(/<(?:item|entry)[\s>][\s\S]*?<\/(?:item|entry)>/gi)) {
    const title = clean(tag(block, 'title'));
    const href = clean(tag(block, 'link')) || block.match(/<link[^>]*href="([^"]+)"/i)?.[1] || '';
    const url = safeUrl(decodeOnce(href));
    const ts = Date.parse(clean(tag(block, 'pubDate') || tag(block, 'published') || tag(block, 'updated') || tag(block, 'dc:date')));
    if (!title || !url || !Number.isFinite(ts)) continue;
    const link = canonical(url);
    out.push({
      id: createHash('sha1').update(feed.sharedLinks ? `${link} ${title} ${ts}` : link).digest('hex').slice(0, 12),
      title, summary: clean(tag(block, 'description') || tag(block, 'summary')).slice(0, 600),
      url: link, ts: Math.min(ts, Date.now()), lang: feed.lang, source: feed.name, feed: feed.id, weight: feed.weight ?? 1,
    });
  }
  return out;
}

const cacheHeaders = new Map();
// Returns null when the feed has not changed since the last pull.
export async function fetchFeed(feed) {
  const h = { 'user-agent': 'EconPulse/1.0 (RSS reader)', accept: 'application/rss+xml, application/xml, text/xml' };
  const prev = cacheHeaders.get(feed.id);
  if (prev?.etag) h['if-none-match'] = prev.etag;
  if (prev?.modified) h['if-modified-since'] = prev.modified;
  const r = await fetch(feed.url, { headers: h, signal: AbortSignal.timeout(15000) });
  if (r.status === 304) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const items = parseFeed(await r.text(), feed);
  if (!items.length) throw new Error('no stories found in the feed');
  cacheHeaders.set(feed.id, { etag: r.headers.get('etag'), modified: r.headers.get('last-modified') });
  return items;
}
