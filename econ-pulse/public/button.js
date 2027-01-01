/* <econ-pulse-button> : the way in from your app.
   Shows the market weather as a moving ring and counts major updates since the last visit.
   Attributes: href (the screen's address), src (API, default: this server), label, lang ("he" or "en").
   Style: --epb-bg, --epb-ink, --epb-hot. Event: "econ-enter" before leaving (cancelable, for apps with their own router). */
const BASE = (() => { try { return new URL('.', import.meta.url).href; } catch { return '/'; } })();
const KEY = 'econ-pulse-visited', read = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? null; } catch { return null; } }, write = v => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private mode */ } };
const CSS = `:host{display:inline-block}a{display:inline-flex;align-items:center;gap:11px;min-height:48px;padding:6px 18px 6px 9px;border-radius:26px;background:var(--epb-bg,#371a49);color:var(--epb-ink,#f6effa);font:600 16px/1.2 inherit;font-family:inherit;text-decoration:none;position:relative}
[dir=rtl]{padding:6px 9px 6px 18px}a:focus-visible{outline:3px solid var(--epb-hot,#ffd27a);outline-offset:2px}svg{width:36px;height:36px;flex:none}path{fill:none;stroke-width:1.1;stroke:var(--c);opacity:.75}g{transform-origin:center;animation:t 24s linear infinite}@keyframes t{to{transform:rotate(360deg)}}
small{display:block;font-weight:400;font-size:13px;opacity:.82}b{min-width:23px;height:23px;padding:0 6px;border-radius:12px;background:var(--epb-hot,#ffd27a);color:#2a0f3b;font-size:13.5px;line-height:23px;text-align:center}b:empty{display:none}@media(hover:hover){a:hover{filter:brightness(1.15)}}@media(prefers-reduced-motion:reduce){g{animation:none}}`;
const ring = k => Array.from({ length: 121 }, (_, i) => { const a = i / 120 * Math.PI * 2, r = 13 + 3.6 * Math.sin(a * 8 + k); return `${i ? 'L' : 'M'}${(20 + Math.cos(a) * r).toFixed(1)} ${(20 + Math.sin(a) * r).toFixed(1)}`; }).join('');
class EconPulseButton extends HTMLElement {
  #ids = []; #timer;
  connectedCallback() {
    const he = (this.getAttribute('lang') || document.documentElement.lang || 'he').startsWith('he'), root = this.shadowRoot ?? this.attachShadow({ mode: 'open' }), sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); root.adoptedStyleSheets = [sheet];
    root.innerHTML = `<a dir="${he ? 'rtl' : 'ltr'}"><svg viewBox="0 0 40 40" aria-hidden="true"><g>${[0, .7, 1.4, 2.1, 2.8].map(k => `<path d="${ring(k)}"/>`).join('')}</g></svg><span><span class="l"></span><small></small></span><b></b></a>`;
    const a = root.querySelector('a'), q = s => root.querySelector(s); a.href = this.getAttribute('href') || BASE; a.style.setProperty('--c', '#c79bff'); q('.l').textContent = this.getAttribute('label') || (he ? 'מסך הכלכלה' : 'Economy screen');
    a.addEventListener('click', e => { write(this.#ids); q('b').textContent = ''; if (!this.dispatchEvent(new CustomEvent('econ-enter', { bubbles: true, composed: true, cancelable: true }))) e.preventDefault(); });
    const src = (this.getAttribute('src') || BASE + 'api/econ').replace(/\/$/, ''), pull = async () => {
      if (document.hidden) return;
      try { const r = await fetch(src + '/pulse'); if (!r.ok) return; const d = await r.json(), seen = read(); this.#ids = d.top.map(x => x.id); if (!seen) write(this.#ids); const n = seen ? this.#ids.filter(i => !seen.includes(i)).length : 0;
        q('b').textContent = n ? (n > 9 ? '9+' : n) : ''; q('b').setAttribute('aria-label', he ? `${n} עדכונים חשובים חדשים` : `${n} new major updates`);
        if (d.weather) { q('small').textContent = d.weather.word[he ? 'he' : 'en']; a.style.setProperty('--c', d.weather.value >= 60 ? '#ff9486' : d.weather.value < 40 ? '#8ff0c8' : '#ffd27a'); } } catch { /* the button still works without live data */ }
    };
    pull(); this.#timer = setInterval(pull, 120000);
  }
  disconnectedCallback() { clearInterval(this.#timer); }
}
if (!customElements.get('econ-pulse-button')) customElements.define('econ-pulse-button', EconPulseButton);
