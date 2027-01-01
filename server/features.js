// Feature flags that can be switched without a deploy.
//
// Default comes from the environment (BULLBEAR=on|off, default on). An optional file
// data/features.json, for example {"bullbear": false}, overrides it and is re-read every
// few seconds, so a flag can be turned off by editing that file: no deploy, no restart.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const FILE = () => join(process.env.FEATURES_DIR || 'data', 'features.json');
const onOff = v => (v == null ? null : !/^(0|off|false|no)$/i.test(String(v).trim()));
let cache = { at: 0, mtime: 0, data: {} };

function fileFlags() {
  if (Date.now() - cache.at < 3000) return cache.data;
  cache.at = Date.now();
  try {
    const m = statSync(FILE()).mtimeMs;
    if (m !== cache.mtime) cache = { at: cache.at, mtime: m, data: JSON.parse(readFileSync(FILE(), 'utf8')) || {} };
  } catch { cache = { at: cache.at, mtime: 0, data: {} }; }
  return cache.data;
}

/** Is a feature on? File first, then environment, then the default. */
export function feature(name, def = true) {
  const f = fileFlags()[name];
  if (typeof f === 'boolean') return f;
  return onOff(process.env[name.toUpperCase()]) ?? def;
}

/* ---------- Bull vs Bear: what gets added to each page when the flag is on ---------- */
const V = '4'; // bump to bust browser caches when the component files change
const BB_HEAD_ROOM = `<link rel="stylesheet" href="/bullbear/bullbear.css?v=${V}"><link rel="stylesheet" href="/bullbear/bullbear-boilerroom.css?v=${V}">`;
const BB_BODY_ROOM = `<div id="bb-dock" class="bb-dock" aria-label="Bull vs Bear"></div>
<script src="/bullbear/bullbear.js?v=${V}"></script><script src="/bullbear/bullbear-adapter.js?v=${V}"></script>
<script>addEventListener('load',function(){if(!window.BB_ADAPTER_OK){var d=document.getElementById('bb-dock');if(d)d.remove()}})</script>`;
const BB_HEAD_GATE = `<link rel="stylesheet" href="/bullbear/bullbear.css?v=${V}"><script src="/bullbear/bullbear.js?v=${V}"></script><script src="/bullbear/bullbear-intro.js?v=${V}"></script>`;

/* ---------- Econ Pulse: the economy screen's button, in the room's header ----------
   The button element is already in room.html, hidden; this adds its script and shows it. */
const EP_V = '1';
const EP_BODY_ROOM = `<script type="module" src="/button.js?v=${EP_V}"></script>
<script>(function(){var b=document.getElementById('econbtn');if(!b)return;b.hidden=false;
b.style.setProperty('--epb-bg','#1b2a3f');b.style.setProperty('--epb-ink','#e8f0fb');b.style.setProperty('--epb-hot','#ffd27a');
b.addEventListener('econ-enter',function(){try{localStorage.setItem('bsc_from_room','1')}catch(e){}})})()</script>`;

/** The page as served: each feature adds its own files when its flag is on. */
export function withFeatures(html, page) {
  if (feature('bullbear')) {
    if (page === 'room') html = html.replace('</head>', BB_HEAD_ROOM + '\n</head>').replace(/<\/body>(?![\s\S]*<\/body>)/, BB_BODY_ROOM + '\n</body>');
    else if (page === 'gate') html = html.replace('</head>', BB_HEAD_GATE + '\n</head>');
  }
  // the economy screen's button: the room only, never the public gate
  if (page === 'room' && feature('econ')) html = html.replace(/<\/body>(?![\s\S]*<\/body>)/, EP_BODY_ROOM + '\n</body>');
  return html;
}
