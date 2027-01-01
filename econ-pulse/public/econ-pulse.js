/* <econ-pulse> : a living, bilingual economic screen with a full-screen focus mode.
   Load econ-pulse.js as a module script, then place <econ-pulse></econ-pulse> on the page.
   Attributes: src, lang-mode (both|he|en), theme (dark|light|auto), show (all|news|tech), seconds,
     idle (seconds without activity before focus mode opens by itself, like a screensaver), view ("focus" = focus mode only), fonts ("none")
   Methods: focusMode(true|false). Events: "econ-open" before a story opens (cancelable), "econ-focus" with detail true or false, "econ-alert" when something major happens. night="23-6" dims focus mode between those hours. */

const BASE = (() => { try { return new URL('.', import.meta.url).href; } catch { return ''; } })();
const T = {
  he: { both: 'עב + EN', he: 'עברית', en: 'English', langs: 'שפה', all: 'הכול', news: 'חדשות', tech: 'טכני', showing: 'מה להציג', topics: 'נושאים', pause: 'השהיה', play: 'הפעלה', prev: 'הקודם', next: 'הבא',
    focus: 'מצב פוקוס', exit: 'יציאה', lead: 'העדכונים המרכזיים', today: 'היום', yesterday: 'אתמול', read: s => `לידיעה ב-${s}`, data: (s, d) => `${s}, ${d}`, live: t => `עודכן ${t}`, off: t => `אין חיבור. מוצגים עדכונים מ-${t}`,
    loading: 'טוען עדכונים', empty: 'אין כרגע עדכונים בנושא הזה', failed: 'לא ניתן לטעון עדכונים. ננסה שוב בעוד דקה.', up: 'עלייה', down: 'ירידה', shot: t => `צילום מצב מ-${t}`,
    board: 'מד הלחץ', boardSub: 'איפה כל נכס נמצא לפי RSI ל-14 ימים', gboard: 'בין השפל לשיא של השנה', gsub: 'נתוני Google Finance, בעיכוב של עד 20 דקות', oversold: 'מכירת יתר', overbought: 'קניית יתר', ring: 'הטבעת היא מהלך המחיר בשנה האחרונה', related: 'ידיעה קשורה', feed: 'כל הידיעות', note: 'מידע בלבד, לא ייעוץ השקעות.',
    weather: 'מזג האוויר בשווקים', curve: 'עקום התשואות בארה"ב', links: 'מי זז עם מי', clock: 'שעון השווקים', history: 'השבוע לפני שנים', agenda: 'מה מחכה לנו', scenes: 'לראות עכשיו', now_: 'היום', yearAgo: 'לפני שנה', together: 'זזים יחד', apart: 'זזים הפוך', linksSub: 'מתאם בין מהלכים יומיים, 60 ימי מסחר', openNow: 'פתוחות עכשיו', closedAll: 'כל הבורסות סגורות', opens: (n, d) => `${n} נפתחת בעוד ${d}`, closes: (n, d) => `${n} נסגרת בעוד ${d}`, inT: d => `בעוד ${d}`, nowT: 'עכשיו', regular: 'שעות רגילות, בלי חגים', stress: 'מדד לחץ', fresh: 'חדש', soon: 'בקרוב', also: l => `דיווחו גם: ${l}`,
    missed: 'מה פספסת', missedSub: (t, n) => `${n} עדכונים חשובים מאז ${t}`, close: 'סגירה', sound: 'צליל', notify: 'התראות', on: 'פועל', off_: 'כבוי', blocked: 'ההתראות חסומות בדפדפן', u: { d: 'ימים', d1: 'יום', h: 'שעות', h1: 'שעה', m: 'דקות' },
    markets: 'שווקים', rates: 'ריבית', economy: 'מאקרו', trade: 'סחר', energy: 'אנרגיה וסחורות', companies: 'חברות', crypto: 'קריפטו', israel: 'ישראל' },
  en: { both: 'עב + EN', he: 'עברית', en: 'English', langs: 'Language', all: 'All', news: 'News', tech: 'Technical', showing: 'What to show', topics: 'Topics', pause: 'Pause', play: 'Play', prev: 'Previous', next: 'Next',
    focus: 'Focus mode', exit: 'Exit', lead: 'Top updates', today: 'Today', yesterday: 'Yesterday', read: s => `Read at ${s}`, data: (s, d) => `${s}, ${d}`, live: t => `Updated ${t}`, off: t => `Offline. Showing updates from ${t}`,
    loading: 'Loading updates', empty: 'No updates on this topic right now', failed: 'Updates could not be loaded. Trying again in a minute.', up: 'up', down: 'down', shot: t => `Snapshot from ${t}`,
    board: 'Pressure gauge', boardSub: 'Where each asset stands on the 14-day RSI', gboard: 'Between the year’s low and high', gsub: 'Google Finance data, delayed up to 20 minutes', oversold: 'Oversold', overbought: 'Overbought', ring: 'The ring is the past year’s price', related: 'Related story', feed: 'All stories', note: 'Information only, not investment advice.',
    weather: 'Market weather', curve: 'US yield curve', links: 'Who moves with whom', clock: 'Market clock', history: 'This week in history', agenda: 'Coming up', scenes: 'See now', now_: 'Today', yearAgo: 'A year ago', together: 'Move together', apart: 'Move opposite', linksSub: 'Correlation of daily moves, 60 trading days', openNow: 'Open now', closedAll: 'All exchanges are closed', opens: (n, d) => `${n} opens in ${d}`, closes: (n, d) => `${n} closes in ${d}`, inT: d => `in ${d}`, nowT: 'now', regular: 'regular hours, holidays not included', stress: 'Stress', fresh: 'New', soon: 'Coming up', also: l => `Also reported by ${l}`,
    missed: 'What you missed', missedSub: (t, n) => `${n} important updates since ${t}`, close: 'Close', sound: 'Sound', notify: 'Notifications', on: 'on', off_: 'off', blocked: 'Notifications are blocked in this browser', u: { d: 'days', d1: '1 day', h: 'hours', h1: '1 hour', m: 'min' },
    markets: 'Markets', rates: 'Rates', economy: 'Economy', trade: 'Trade', energy: 'Energy and metals', companies: 'Companies', crypto: 'Crypto', israel: 'Israel' },
};
const TOPICS = ['markets', 'rates', 'economy', 'trade', 'energy', 'companies', 'crypto', 'israel'];

/* ---------- The engraving: one continuous set of lines that turns from rosette to price ring to open field ---------- */
const QUALITY = [[1100, 84, 2], [680, 64, 2], [420, 46, 1]]; // steps, lines, most pixels per point
const VERT = `#version 300 es
precision highp float; precision highp sampler2D;
uniform vec4 nA,nB,pA,pB; uniform float mixv,time,reveal,bg,steps,lines,storm,bgt,shock; uniform vec2 scale,offset,tilt,half_; uniform sampler2D tex;
out float vA; out vec2 vH;
const float TAU=6.2831853;
float price(float t,int row){ float x=t*127.; int i=int(floor(x)); float a=texelFetch(tex,ivec2(min(i,127),row),0).r,b=texelFetch(tex,ivec2(min(i+1,127),row),0).r; return mix(a,b,fract(x)); }
// returns xyz and line strength. n: petals1, petals2, ripple, mode (0 rosette, 1 price ring, 2 field). p: depth, twist, seed, direction
vec4 shape(vec4 n,vec4 p,float t,float k,int row){
  if(n.w<.5){
    float th=t*TAU, ph=k*TAU;
    float env=.5+.5*cos(n.y*th+p.z+time*.05*p.w);
    float r=.80+(.06+p.x*env)*sin(n.x*th+ph*p.y+time*.16)+.035*sin(n.z*th-ph*2.+p.z-time*.22);
    float a=th+.10*sin(ph+time*.1)+time*.02*p.w;
    return vec4(sin(a)*r,cos(a)*r,.20*sin(n.y*th+ph+time*.24),.62+.38*sin(ph*3.+th*n.y));
  }
  if(n.w<1.5){
    float a=(.02+.96*t)*TAU, v=price(t,row);
    float top=.67+.32*v, r=mix(.60,top,pow(k,.8))+.0045*sin(a*36.+k*20.+time*.8)*(1.-k);
    float edge=smoothstep(0.,.012,t)*smoothstep(1.,.992,t);
    return vec4(sin(a)*r,cos(a)*r,(k-.4)*.26*v,edge*(k>.985?3.2:.34+.75*k*k));
  }
  float x=(t*2.-1.)*half_.x*1.05, y=(k-.5)*1.5;
  y+=.13*sin(x*2.1+k*5.+time*.3)+.07*sin(x*4.7-k*9.-time*.22);
  return vec4(x,y,.2*sin(x*1.6+k*6.+time*.35),.34+.2*sin(k*30.));
}
void main(){
  float t=float(gl_VertexID)/(steps-1.), k=float(gl_InstanceID)/(lines-1.);
  if(bg>.5){ // fine waves behind everything, like the tint under a banknote
    float x=(t*2.-1.)*half_.x*1.1,y=(k*2.-1.)*half_.y*1.15; y+=(.05+.24*storm)*sin(x*1.3+k*7.+bgt*.09)*cos(x*.5-bgt*.05)+(.02+.10*storm*storm)*sin(x*3.9-k*16.+bgt*.12)+.05*storm*storm*sin(x*9.+k*31.-bgt*.3);
    vA=.085+.05*storm; vH=vec2(x*.9,k*5.); gl_Position=vec4(vec2(x,y)*scale,0.,1.); return;
  }
  vec4 a=shape(nA,pA,t,k,0), b=shape(nB,pB,t,k,1);
  float m=smoothstep(0.,1.,clamp(mixv*1.5-.5*k,0.,1.)); vec4 q=mix(a,b,m);
  float flat_=mix(nA.w>.5?.45:1.,nB.w>.5?.45:1.,m); vec2 tl=tilt*flat_;
  vec3 v=q.xyz; v.yz=vec2(v.y*cos(tl.x)-v.z*sin(tl.x),v.y*sin(tl.x)+v.z*cos(tl.x)); v.xz=vec2(v.x*cos(tl.y)+v.z*sin(tl.y),-v.x*sin(tl.y)+v.z*cos(tl.y));
  v.xy/=1.-v.z*.3;
  float d=length(v.xy), wave=shock*exp(-pow((d-(1.-shock)*2.2)*5.,2.)); v.xy*=1.+wave*.22;
  vA=q.w*.46*(.55+.45*smoothstep(-.9,.7,v.z*2.))*smoothstep(0.,.08,reveal*1.1-t); vA*=1.+wave*3.+shock*.5; vH=vec2(t*TAU*2.+tl.y*5.,k*3.+v.z*3.);
  gl_Position=vec4(v.xy*scale+offset,0.,1.);
}`;
const FRAG = `#version 300 es
precision highp float; in float vA; in vec2 vH; uniform vec3 cA,cB; uniform float time,dim; out vec4 o;
void main(){ // colour-shifting ink
  float h=.5+.5*sin(vH.x+vH.y+time*.17); vec3 c=mix(cA,cB,h); c+=.35*pow(.5+.5*sin(vH.x*.5-vH.y+time*.11),12.);
  float a=vA*dim; o=vec4(c*a,a*.6);
}`;
const INK = { up: [[.36, .96, .74], [.98, .80, .36]], down: [[1, .42, .36], [.86, .30, .86]], none: [[.44, .70, 1], [.84, .56, 1]] };

class Engraving {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'low-power' });
    if (!gl) return;
    this.canvas = canvas; this.t = 40; this.mix = 1; this.reveal = 0; this.ptr = [0, 0]; this.eye = [0, 0];
    this.a = this.b = { n: [6, 5, 24, 0], p: [.1, 1, 0, 1], spark: null }; this.ink = this.from = this.to = INK.none; this.dim = this.dimTo = 1; this.storm = this.stormTo = .35; this.bgt = 40; this.shock = 0;
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.setup(); });
    this.setup();
  }
  setup() {
    const gl = this.gl, p = this.prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { if (!gl.isContextLost()) console.warn('[econ-pulse] drawing is off:', gl.getProgramInfoLog(p)); this.lost = true; return; }
    gl.useProgram(p); gl.bindVertexArray(gl.createVertexArray());
    this.u = new Proxy({}, { get: (c, k) => c[k] ??= gl.getUniformLocation(p, k) });
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); this.upload();
  }
  upload() {
    const d = new Float32Array(256); d.set(this.a.spark ?? [], 0); d.set(this.b.spark ?? [], 128);
    this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.R32F, 128, 2, 0, this.gl.RED, this.gl.FLOAT, d);
  }
  to_(shape, direction, still) {
    if (!this.gl || this.lost) return;
    this.a = this.mix > .5 ? this.b : this.a; this.b = shape; this.mix = still ? 1 : 0; this.from = this.ink; this.to = INK[direction] ?? INK.none; this.dimTo = shape.n[3] === 2 ? .5 : 1;
    if (still) { this.ink = this.to; this.reveal = 1; this.dim = this.dimTo; }
    this.upload();
  }
  size(w, h, r, cy) { this.q = Math.max(this.slow ?? 0, r < 260 ? 1 : 0); const d = Math.min(devicePixelRatio || 1, QUALITY[this.q][2]); this.w = w; this.h = h; this.r = r; this.cy = cy; this.canvas.width = Math.round(w * d); this.canvas.height = Math.round(h * d); this.gl?.viewport(0, 0, this.canvas.width, this.canvas.height); }
  // Drops detail on devices that cannot keep up, so the motion stays smooth.
  pace(dt) { this.sum = (this.sum ?? 0) + dt; if ((this.n = (this.n ?? 0) + 1) < 90) return; if (this.sum / 90 > .034 && (this.slow ?? 0) < 2) { this.slow = (this.q ?? 0) + 1; this.size(this.w, this.h, this.r, this.cy); } this.sum = this.n = 0; }
  draw(dt) {
    const { gl, u } = this; if (!gl || this.lost || !this.w) return;
    const [steps, lines] = QUALITY[Math.min(2, this.q)]; gl.uniform1f(u.steps, steps); gl.uniform1f(u.lines, lines);
    this.t += dt; this.storm += (this.stormTo - this.storm) * Math.min(1, dt * .4); this.bgt += dt * (.55 + this.storm * 2.2); this.shock = Math.max(0, this.shock - dt / 2.6); this.mix = Math.min(1, this.mix + dt / 2.1); this.reveal = Math.min(1, this.reveal + dt / 1.8); this.dim += (this.dimTo - this.dim) * Math.min(1, dt * 2);
    const e = this.mix; this.ink = this.to.map((c, i) => c.map((v, j) => this.from[i][j] + (v - this.from[i][j]) * e));
    this.eye = this.eye.map((v, i) => v + (this.ptr[i] - v) * Math.min(1, dt * 2.5));
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(u.scale, 2 * this.r / this.w, 2 * this.r / this.h); gl.uniform2f(u.offset, 0, 1 - 2 * this.cy / this.h); gl.uniform2f(u.half_, this.w / 2 / this.r, this.h / 2 / this.r);
    gl.uniform2f(u.tilt, .34 * Math.sin(this.t * .19) + this.eye[1] * .35, .38 * Math.sin(this.t * .14 + 1) + this.eye[0] * .4);
    gl.uniform4fv(u.nA, this.a.n); gl.uniform4fv(u.nB, this.b.n); gl.uniform4fv(u.pA, this.a.p); gl.uniform4fv(u.pB, this.b.p);
    gl.uniform1f(u.mixv, this.mix < .5 ? 2 * this.mix ** 2 : 1 - 2 * (1 - this.mix) ** 2); gl.uniform1f(u.time, this.t); gl.uniform1f(u.storm, this.storm); gl.uniform1f(u.bgt, this.bgt); gl.uniform1f(u.shock, this.shock); gl.uniform1f(u.reveal, this.reveal);
    gl.uniform3fv(u.cA, this.ink[0]); gl.uniform3fv(u.cB, this.ink[1]);
    gl.uniform1f(u.bg, 1); gl.uniform1f(u.dim, 1); gl.drawArraysInstanced(gl.LINE_STRIP, 0, steps, lines);
    gl.uniform1f(u.bg, 0); gl.uniform1f(u.dim, this.dim * Math.min(1, .55 + this.r / 700)); gl.drawArraysInstanced(gl.LINE_STRIP, 0, steps, lines);
  }
}
// Each story gets its own rosette, always the same one, the way each banknote has its own.
function rosette(id, direction) {
  let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const pick = (a, s) => a[(h >>> s) % a.length];
  return { n: [pick([6, 8, 9, 10, 12, 14, 16], 0), pick([3, 4, 5, 6, 7, 8], 5), pick([18, 24, 30, 36, 40], 9), 0], p: [pick([.08, .10, .12, .14], 13), pick([1, 1, 2, 3], 16), (h % 628) / 100, direction === 'down' ? -1 : 1], spark: null };
}

const CSS = `
:host{--ep-bg:#1d0b2b;--ep-ink:#f3eaf8;--ep-soft:#b7a2c4;--ep-line:#3d2650;--ep-up:#7be6bb;--ep-down:#ff9486;--ep-fresh:#341a49;--ep-stage:#4a1f63;--ep-stage-edge:#150620;
  --ep-text:'EP Text','IBM Plex Sans Hebrew',system-ui,sans-serif;--ep-num:'EP Figures','EP Text',Impact,sans-serif;
  display:block;background:var(--ep-bg);color:var(--ep-ink);font-family:var(--ep-text);font-size:16px;line-height:1.45;color-scheme:dark;-webkit-text-size-adjust:100%}
:host([data-light]){--ep-bg:#edf3f0;--ep-ink:#2a1535;--ep-soft:#6b5a75;--ep-line:#cfdbd5;--ep-up:#0a6e4d;--ep-down:#b3263f;--ep-fresh:#d9ece3;color-scheme:light}
:host([hidden]){display:none}
*{box-sizing:border-box;margin:0}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;min-height:44px;padding:0 12px}
:focus-visible{outline:3px solid var(--ep-up);outline-offset:2px;border-radius:4px}
.he{direction:rtl;text-align:right}.en{direction:ltr;text-align:left}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}

.stage{position:relative;overflow:hidden;width:100%;height:min(88svh,820px);min-height:560px;border:0;padding:0;margin:0;max-width:none;max-height:none;color:#f8f1fb;container:stage/size;touch-action:pan-y;
  background:radial-gradient(circle at 50% var(--cy,50%),var(--ep-stage) 0,color-mix(in oklab,var(--ep-stage),var(--ep-stage-edge) 62%) 42%,var(--ep-stage-edge) 100%)}
.stage.focus{position:fixed;inset:0;width:100vw;height:100dvh;min-height:0;z-index:2147483000}
.stage :focus-visible{outline-color:#fff}
canvas{position:absolute;inset:0;width:100%;height:100%}
.hush{position:absolute;left:50%;top:var(--cy);width:calc(var(--r)*1.34);height:calc(var(--r)*1.34);transform:translate(-50%,-50%);border-radius:50%;background:radial-gradient(closest-side,color-mix(in oklab,var(--ep-stage-edge),transparent 22%) 55%,transparent)}
.micro{position:absolute;left:50%;top:var(--cy);width:calc(var(--r)*2.4);height:calc(var(--r)*2.4);margin:calc(var(--r)*-1.2);overflow:visible;animation:turn 260s linear infinite;pointer-events:none}
.micro text{direction:ltr;font:600 13px var(--ep-text);fill:#ead9f4;fill-opacity:.72;letter-spacing:.03em}
@keyframes turn{to{transform:rotate(360deg)}}
.dial{position:absolute;left:50%;top:var(--cy);width:calc(var(--r)*1.1);height:calc(var(--r)*1.1);transform:translate(-50%,-50%) rotate(90deg);overflow:visible;pointer-events:none}
.dial circle{fill:none;stroke-width:1.1;stroke:rgb(255 255 255/.13)}
.dial .go{stroke:#fff;stroke-opacity:.8;stroke-dasharray:0 100;animation:dial var(--secs) linear forwards}
.dial .go+.go{transform:scaleY(-1)}
.paused .dial .go{animation-play-state:paused}
@keyframes dial{to{stroke-dasharray:50 100}}

.scene{position:absolute;inset:0;transition:opacity .7s;animation:come .9s .25s both}
.scene.out{opacity:0;transition-duration:.35s}
@keyframes come{from{opacity:0}}
.mid{position:absolute;left:50%;top:var(--cy);width:calc(var(--r)*1.04);transform:translate(-50%,-50%);display:grid;justify-items:center;text-align:center;gap:calc(var(--r)*.03)}
.big{font-family:var(--ep-num);font-weight:700;line-height:.84;direction:ltr;white-space:nowrap;font-size:min(calc(var(--r)*.62),calc(var(--r)*2.3/var(--len)));display:flex;align-items:center;gap:.08em}
.big.word{font-family:var(--ep-text);font-weight:600;font-size:calc(var(--r)*.17);line-height:1.1;white-space:normal;direction:inherit}
.up .arrow,.arrow.up{fill:#8ff0c8}.down .arrow,.arrow.down{fill:#ff9486}
.arrow{width:.26em;height:.26em;flex:none}.down .arrow{transform:rotate(180deg)}
.cap{font-size:max(13px,calc(var(--r)*.062));line-height:1.25;color:#e6d5f0}
.code{font-weight:600;font-size:max(15px,calc(var(--r)*.085));direction:ltr}
.say{position:absolute;text-wrap:pretty;font-weight:600;text-shadow:0 0 18px var(--ep-stage-edge),0 0 6px var(--ep-stage-edge)}
.say.he{right:0}.say.en{left:0}
.say small{display:block;font-size:.62em;font-weight:400;line-height:1.4;margin-top:.7em;color:#dcc8e8}
.tall .says{position:absolute;inset:calc(var(--cy) + var(--r)*1.17) 20px 92px;display:grid;align-content:start;gap:12px}
.tall .say{position:static;font-size:clamp(18px,min(5.5cqw,3.2cqh),34px);line-height:1.3}
.tall .say.second{font-weight:400;font-size:clamp(15.5px,min(4.5cqw,2.6cqh),27px);color:#e6d5f0}
.tall .say small{margin-top:5px;font-size:13.5px}.tall .second small{display:none}
.wide .say{top:var(--cy);transform:translateY(-50%);width:calc(50% - var(--r)*1.24 - 3.2cqw);margin:0 3.2cqw;font-size:clamp(19px,2.15cqw,50px);line-height:1.28}
.wide.solo .say{font-size:clamp(21px,2.5cqw,58px)}

.pressure{position:absolute;inset:0;padding:max(84px,11cqh) max(22px,5cqw) 110px;display:grid;grid-template-rows:auto 1fr auto;text-align:center}
.pressure h3{font-size:clamp(24px,4.6cqmin,56px);font-weight:600;line-height:1.1}
.pressure .sub{color:#dcc8e8;font-size:clamp(14px,2cqmin,24px);margin-top:6px}
.field{position:relative;direction:ltr;border-bottom:2px solid rgb(255 255 255/.55);margin-top:14px}
.field .zone{position:absolute;inset-block:0;width:30%;border:0 dashed rgb(255 255 255/.4)}
.zone.lo{left:0;border-right-width:1px;background:linear-gradient(90deg,rgb(255 120 105/.24),transparent)}.zone.hi{right:0;border-left-width:1px;background:linear-gradient(270deg,rgb(110 240 190/.24),transparent)}
.peg{position:absolute;bottom:0;width:0;border-left:1px solid rgb(255 255 255/.38)}
.peg b{position:absolute;top:0;left:0;transform:translate(-50%,-100%);white-space:nowrap;font-size:clamp(12.5px,2.1cqmin,25px);line-height:1.15;font-weight:600;text-shadow:0 0 8px var(--ep-stage-edge),0 0 3px var(--ep-stage-edge)}
.peg b span{font-family:var(--ep-num);font-size:1.3em;margin-left:.3em}
.peg.hi b{color:#8ff0c8}.peg.lo b{color:#ffa396}
.pair{display:inline-block}h3 .pair,.ttl .pair{margin:0 .25em}.ends .pair{display:block}.ends span:first-child .pair{text-align:left}.ends span:last-child .pair{text-align:right}
.n30,.n70{position:absolute;transform:translateX(-50%)}.n30{left:30%}.n70{left:70%}
.chart{position:relative;min-height:0;margin-top:14px}.chart svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.chart text{font:600 15px var(--ep-text);fill:#f8f1fb;text-anchor:middle;paint-order:stroke;stroke:var(--ep-stage-edge);stroke-width:5px;stroke-linejoin:round}
.chart .yr{fill:#d9b8ee;font-weight:400}.chart path{fill:none;vector-effect:non-scaling-stroke}
.legend{display:flex;justify-content:center;gap:4px 22px;flex-wrap:wrap;font-size:clamp(14px,1.9cqmin,22px);padding-top:12px}.legend i{display:inline-block;width:26px;border-top:3px solid #ffd27a;vertical-align:middle;margin-inline-end:8px}.legend i.b{border-color:#c48fe6;border-top-style:dashed}.legend i.t{border-color:#8ff0c8}.legend i.o{border-color:#ff9486}
.under{max-width:60em;margin:12px auto 0;display:grid;gap:4px;font-size:clamp(16px,2.5cqmin,30px);font-weight:600;line-height:1.35;text-wrap:balance}.under p{text-align:center}.under p+p{font-weight:400;color:#e6d5f0}
.round{position:absolute;left:50%;top:var(--cy);width:calc(var(--r)*2.5);height:calc(var(--r)*2.5);transform:translate(-50%,-50%);overflow:visible}
.round text{font-family:var(--ep-text);font-weight:600;fill:#f8f1fb;text-anchor:middle;dominant-baseline:central;direction:ltr;paint-order:stroke;stroke:var(--ep-stage-edge);stroke-width:1.5px}
.round .n{fill:#cdb5dc;font-weight:400}
.ttl{font-weight:600;font-size:clamp(17px,2.6cqmin,32px);text-align:center;position:absolute;inset-inline:20px;top:max(74px,8cqh)}
.wide .ttl{top:max(18px,3.4cqh);inset-inline:25%}
.agenda{display:grid;align-content:center;gap:0;width:min(100%,62em);margin:auto;text-align:start}
.agenda>div{display:grid;grid-template-columns:auto 1fr;grid-template-areas:"c w" "c d";gap:0 clamp(14px,3cqw,44px);align-items:center;padding:min(2.1cqh,20px) 0;border-top:1px solid rgb(255 255 255/.2)}
.agenda>div:first-child{border:0}.agenda b{grid-area:c;font-family:var(--ep-num);font-size:clamp(23px,5cqmin,64px);line-height:1;min-width:3.1em;direction:inherit;color:#ffd27a}
.agenda span{grid-area:w;font-weight:600;font-size:clamp(16px,2.7cqmin,34px);line-height:1.25}.agenda .alt{font-weight:400;color:#e6d5f0;margin:0 .8em}.agenda em{grid-area:d;font-style:normal;color:#dcc8e8;font-size:clamp(13.5px,1.9cqmin,22px)}
.watch{position:absolute;inset:auto max(18px,env(safe-area-inset-right)) max(16px,env(safe-area-inset-bottom)) max(18px,env(safe-area-inset-left));display:none;justify-content:space-between;align-items:center;gap:4px 26px;font-size:clamp(14px,1.9cqmin,24px);color:#e6d5f0;opacity:0;transition:opacity .6s,translate 20s linear;pointer-events:none}
.focus .watch{display:flex}.focus.still .watch{opacity:1;translate:var(--dx,0) var(--dy,0)}.watch b{color:#fff;font-weight:600}.watch .bar{display:inline-block;width:5.5em;height:6px;border-radius:3px;background:linear-gradient(90deg,#8ff0c8,#ffd27a 55%,#ff8a7a);margin-inline:10px;position:relative;vertical-align:middle;direction:ltr}.watch .bar i{position:absolute;top:-4px;width:3px;height:14px;background:#fff;border-radius:2px}
.tall .watch{flex-direction:column;align-items:flex-start}
.flag{position:absolute;z-index:2;left:50%;top:max(64px,7cqh);transform:translateX(-50%);background:#ffd27a;color:#2a0f3b;font-weight:600;border-radius:22px;padding:7px 18px;font-size:clamp(15px,2cqmin,22px);animation:flag .5s cubic-bezier(.2,1.4,.4,1)}@keyframes flag{from{transform:translateX(-50%) scale(.6);opacity:0}}
.night{position:absolute;inset:0;background:#000;opacity:0;transition:opacity 4s;pointer-events:none}.night.on{opacity:.55}
.missed{position:absolute;z-index:3;inset:0;background:color-mix(in oklab,var(--ep-stage-edge),transparent 8%);display:grid;grid-template-rows:auto 1fr auto;gap:10px;padding:max(26px,5cqh) max(20px,8cqw) 20px;overflow:auto}
.missed h3{font-size:clamp(26px,5cqmin,56px);line-height:1.1}.missed>div>p{color:#dcc8e8;margin-top:5px}.missed ol{list-style:none;padding:0;align-self:start}.missed li{border-color:rgb(255 255 255/.18)}.missed li a{font-size:clamp(16px,2.3cqmin,26px)}.missed .fbtn{justify-self:center;padding:0 26px}
.missed li a{display:block;padding:11px 0}.missed li p{font-size:inherit!important;font-weight:600;color:inherit!important}.missed li p+p{font-weight:400;font-size:.88em!important;color:#dcc8e8!important}
.chips{display:flex;flex-wrap:wrap;gap:6px;padding-top:22px;justify-content:center}@media(hover:hover){.chips button:hover{background:var(--ep-fresh)}}
.chips button{border:1px solid var(--ep-line);border-radius:22px;font-size:15px;padding:0 15px}
.week{margin-top:10px}.week div{display:grid;grid-template-columns:1fr auto;gap:0 14px;padding:11px 4px;border-top:1px solid var(--ep-line)}.week b{font-weight:600}.week span{color:var(--ep-soft);font-variant-numeric:tabular-nums}
.opts{display:flex;justify-content:center;gap:8px;flex-wrap:wrap;padding-top:14px}.opts button{color:var(--ep-soft);font-size:14.5px;text-decoration:underline;text-underline-offset:4px;text-decoration-thickness:1px}
.also{font-size:.58em;font-weight:400;color:#dcc8e8;display:block;margin-top:.7em}
.ends{position:relative;direction:ltr;display:flex;justify-content:space-between;font-size:clamp(14px,2cqmin,24px);padding-top:9px}

.top{position:absolute;inset:max(10px,env(safe-area-inset-top)) max(14px,env(safe-area-inset-right)) auto max(14px,env(safe-area-inset-left));display:flex;justify-content:space-between;align-items:center;gap:10px}
.clock{display:none;font-family:var(--ep-num);font-size:clamp(34px,6cqmin,76px);line-height:1;direction:ltr}
.date{display:none;font-size:clamp(13.5px,1.8cqmin,21px);color:#dcc8e8}
.focus .clock,.focus .date{display:block}.focus .status{display:none}.focus .status.off{display:block}
.when{display:flex;align-items:center;gap:12px;min-width:0}
.status{font-size:14px;color:#dcc8e8;font-variant-numeric:tabular-nums}.status.off{color:#ffa396}
.seg{display:flex;flex:none}
.seg button{font-size:14px;color:#dcc8e8;border-bottom:2px solid transparent;padding:0 9px}
.seg button[aria-pressed=true]{color:#fff;font-weight:600;border-color:#fff}
.ctrl{position:absolute;inset:auto max(10px,env(safe-area-inset-right)) max(8px,env(safe-area-inset-bottom)) max(10px,env(safe-area-inset-left));display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:0 8px}
.ctrl>*{min-width:0}.ctrl .end{display:flex;justify-content:flex-end;align-items:center}
.play-set{display:flex}.play-set button{width:46px;padding:0;display:grid;place-items:center}
svg.i{width:20px;height:20px;fill:currentColor;display:block}
.src a,.src span{display:inline-block;max-width:100%;color:#f8f1fb;font-size:14.5px;padding:11px 8px;text-underline-offset:4px;text-decoration-thickness:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle}
.fbtn{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:600;background:#f8f1fb;color:#2a0f3b;border-radius:24px;padding:0 16px;margin-inline-start:10px;white-space:nowrap}
.fbtn svg.i{width:16px;height:16px}
.top,.ctrl{transition:opacity .6s}
.focus.still{cursor:none}.focus.still .ctrl,.focus.still .top .seg{opacity:0}
.focus .scene,.focus .micro,.focus .hush,.focus .dial,.focus .top{translate:var(--dx,0) var(--dy,0);transition:translate 20s linear,opacity .6s}
.wait{position:absolute;inset:0;display:grid;place-items:center;padding:24px;text-align:center;font-size:18px}
@container stage (max-width:620px){.ctrl{grid-template-columns:1fr auto}.ctrl .src{grid-column:1/-1;text-align:center}.ctrl .end{grid-column:2;grid-row:2}.ctrl .play-set{grid-column:1;grid-row:2}.top{align-items:flex-start;flex-wrap:wrap}}
@container stage (max-width:620px){.pressure{padding:128px 16px 124px}}
@container stage (max-height:480px){.pressure{padding:14px 5cqw 58px}.pressure .sub{display:none}.pressure h3{font-size:20px;line-height:44px}.field{margin-top:0}.ends .pair{display:inline-block;margin-right:.5em}.ends{font-size:13px;padding-top:3px}.peg b{font-size:12px}}

.page{max-width:1320px;margin:auto;padding:0 max(16px,env(safe-area-inset-right)) 40px max(16px,env(safe-area-inset-left));container-type:inline-size}
h2{font-size:26px;font-weight:600;line-height:1.2;padding-top:34px}
.sub2{color:var(--ep-soft);font-size:15px;margin-top:3px}
.board{display:grid;gap:0 44px;margin-top:12px}
.row{display:grid;grid-template-columns:1fr auto;gap:3px 12px;align-items:baseline;text-align:start;width:100%;padding:12px 4px;border-top:1px solid var(--ep-line)}
.row .nm{font-weight:600}.row .pr{direction:ltr;font-variant-numeric:tabular-nums;white-space:nowrap}
.pr i{font-style:normal;margin-left:8px}.pos{color:var(--ep-up)}.neg{color:var(--ep-down)}
.track{grid-column:1/-1;direction:ltr;position:relative;height:30px;display:block}
.track::before{content:'';position:absolute;inset:14px 0 auto;height:3px;border-radius:2px;background:linear-gradient(90deg,var(--ep-down) 30%,var(--ep-line) 30% 70%,var(--ep-up) 70%)}
.track.range::before{background:linear-gradient(90deg,var(--ep-down),var(--ep-line) 25% 75%,var(--ep-up))}
.track b{position:absolute;top:0;transform:translateX(-50%);font-family:var(--ep-num);font-size:20px;line-height:31px;min-width:34px;text-align:center;background:var(--ep-bg);border-radius:16px}
.track .hot{background:var(--ep-ink);color:var(--ep-bg)}
.topics{display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;margin:12px -16px 2px;padding:0 12px}.topics::-webkit-scrollbar{display:none}
.topics button{flex:none;font-size:15px;color:var(--ep-soft);border-radius:22px}.topics button[aria-pressed=true]{background:var(--ep-ink);color:var(--ep-bg);font-weight:600}
h3.day{font-size:15px;font-weight:600;color:var(--ep-soft);padding:14px 0 6px}
ul{list-style:none;padding:0}li{border-top:1px solid var(--ep-line)}
li a{display:grid;grid-template-columns:auto 1fr;grid-template-areas:"fig meta" "he he" "en en";align-items:center;gap:4px 12px;padding:14px 4px;color:inherit;text-decoration:none}
li .he{grid-area:he;font-size:17px;font-weight:600}li .en{grid-area:en;font-size:15.5px}.both li .en{color:var(--ep-soft)}
.fig{grid-area:fig;font-family:var(--ep-num);font-weight:700;font-size:32px;line-height:1;direction:ltr;display:flex;align-items:center;gap:5px;white-space:nowrap}
.fig .arrow{fill:currentColor}.fig.up{color:var(--ep-up)}.fig.down{color:var(--ep-down)}
.fig.word{font-family:var(--ep-text);font-size:15px;font-weight:600;color:var(--ep-soft);min-height:32px;white-space:normal}
.meta{grid-area:meta;font-size:13.5px;color:var(--ep-soft);display:flex;gap:9px;justify-content:flex-end;font-variant-numeric:tabular-nums}
.fresh a{animation:fresh 6s ease-out}@keyframes fresh{0%,50%{background:var(--ep-fresh)}}
.note{padding:36px 12px;text-align:center;color:var(--ep-soft)}
@media(hover:hover){li a:hover,.row:hover{background:var(--ep-fresh)}.play-set button:hover{background:rgb(255 255 255/.14);border-radius:50%}}
@container (min-width:760px){
  h2,.sub2{text-align:center}.board{grid-template-columns:1fr 1fr}.topics{justify-content:center;margin-inline:0}
  .both h3.day{text-align:center}
  .both li a{grid-template-columns:1fr 176px 1fr;grid-template-areas:"he fig en" "he meta en";gap:3px 28px;padding:16px 12px}
  .both li .he,.both li .en{font-size:17px;font-weight:400;color:inherit}.both li .he{font-size:18px}
    .week{max-width:860px;margin-inline:auto}
  .both .fig,.both .meta{justify-content:center}.both .fig{align-self:end;text-align:center}.both .meta{align-self:start}
  .single li a{grid-template-columns:150px 1fr auto;padding:15px 12px}.single.l-he li a{grid-template-areas:"fig he meta"}.single.l-en li a{grid-template-areas:"fig en meta"}.single li p{font-size:18px;font-weight:400}
}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;

const NS = 'http://www.w3.org/2000/svg';
const s = (name, attrs = {}, ...kids) => { const e = document.createElementNS(NS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); e.append(...kids); return e; };
const icon = (d, cls = 'i') => s('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', class: cls }, s('path', { d }));
const ARROW = 'M10 2 19 18H1z', PLAY = 'M5 3v14l12-7z', PAUSE = 'M4 3h4v14H4zm8 0h4v14h-4z', LEFT = 'M13 3 6 10l7 7 1.5-1.5L9 10l5.500-5.500z', RIGHT = 'M7 3l7 7-7 7-1.500-1.500L11 10 5.500 4.500z',
  FULL = 'M2 2h6v2H4v4H2zm10 0h6v6h-2V4h-4zM2 12h2v4h4v2H2zm14 0h2v6h-6v-2h4z', CLOSE = 'M4 2.600 10 8.600l6-6L17.400 4l-6 6 6 6-1.400 1.400-6-6-6 6L2.600 16l6-6-6-6z';
const h = (name, props = {}, ...kids) => {
  const e = document.createElement(name);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v); }
  e.append(...kids.filter(k => k != null && k !== false)); return e;
};
const store = { get(k) { try { return localStorage.getItem('econ-pulse-' + k); } catch { return null; } }, set(k, v) { try { localStorage.setItem('econ-pulse-' + k, v); } catch { /* private mode */ } } };
const glue = t => t.replace(/([\u05d0-\u05ea])-(?=[\dA-Za-z$₪])/g, '$1-\u2060');
const safe = u => { try { return /^https?:$/.test(new URL(u).protocol) ? u : null; } catch { return null; } };
const oneOf = (v, list, d) => list.includes(v) ? v : d;
const EXTRAS = ['weather', 'agenda', 'links', 'curve', 'clock', 'history'], FLAT = ['board', 'curve', 'agenda', 'links', 'clock']; // scenes without the engraving in the middle
const HOT = 40; // from this severity a technical state counts as an extreme

let fontsLoaded = false;
function loadFonts() {
  if (fontsLoaded || !BASE || !('FontFace' in window)) return; fontsLoaded = true;
  const add = (family, file, weight, unicodeRange) => document.fonts.add(new FontFace(family, `url(${BASE}fonts/${file}-normal.woff2)`, { weight: String(weight), display: 'swap', ...(unicodeRange && { unicodeRange }) }));
  for (const w of [400, 600]) { add('EP Text', `ibm-plex-sans-hebrew-hebrew-${w}`, w, 'U+0590-05FF,U+20AA,U+FB1D-FB4F'); add('EP Text', `ibm-plex-sans-hebrew-latin-${w}`, w, 'U+0000-00FF,U+2000-206F,U+20AC,U+2122,U+2212'); }
  add('EP Figures', 'sofia-sans-extra-condensed-latin-700', 700);
}

class EconPulse extends HTMLElement {
  #root = this.attachShadow({ mode: 'open' }); #$ = {}; #off = [];
  #data = null; #lang = 'both'; #show = 'all'; #topic = 'all'; #scenes = []; #at = 0; #pinned = null;
  #paused = false; #held = false; #online = true; #failed = false; #known = null; #fresh = new Set();
  #focus = false; #auto = false; #lock = null; #still = 0; #active = Date.now(); #art = null; #visible = true; #theme = null;
  #alerts = []; #heat = null; #away = Date.now(); #queue = []; #flag = 0; #sound = store.get('sound') === '1'; #ctx = null; #told = new Set();
  #reduced = matchMedia('(prefers-reduced-motion: reduce)');

  connectedCallback() {
    if (this.getAttribute('fonts') !== 'none') loadFonts();
    const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); this.#root.adoptedStyleSheets = [sheet];
    this.#lang = oneOf(store.get('lang'), ['both', 'he', 'en'], oneOf(this.getAttribute('lang-mode'), ['both', 'he', 'en'], 'both'));
    this.#show = oneOf(store.get('show'), ['all', 'news', 'tech'], oneOf(this.getAttribute('show'), ['all', 'news', 'tech'], 'all'));
    const mq = matchMedia('(prefers-color-scheme: light)');
    this.#theme = () => { const t = this.getAttribute('theme'); this.toggleAttribute('data-light', t === 'light' || (t === 'auto' && mq.matches)); };
    this.#theme(); this.#on(mq, 'change', this.#theme);
    this.#build(); this.#all();
    this.#on(document, 'visibilitychange', () => { this.#sync(); if (!document.hidden && this.#focus) this.#wake(); });
    this.#on(document, 'fullscreenchange', () => { if (this.#focus && this.#native && !document.fullscreenElement) this.focusMode(false); });
    const act = e => this.#activity(e); for (const t of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) this.#on(window, t, act, { passive: true });
    this.#on(window, 'keydown', e => this.#key(e));
    const tick = setInterval(() => this.#second(), 1000); this.#off.push(() => clearInterval(tick));
    this.#loop();
    if (!this.hasAttribute('static')) this.#connect();
    if (this.getAttribute('view') === 'focus') this.focusMode(true, true);
  }
  disconnectedCallback() { if (this.#focus) this.focusMode(false); this.#off.splice(0).forEach(f => f()); this.#art?.gl?.getExtension('WEBGL_lose_context')?.loseContext(); }
  static observedAttributes = ['theme'];
  attributeChangedCallback() { this.#theme?.(); }
  #on(target, type, fn, o) { target.addEventListener(type, fn, o); this.#off.push(() => target.removeEventListener(type, fn, o)); }

  /** Set data directly instead of using the server. Same shape as /api/econ/feed. */
  set data(d) { this.#receive(d); }
  get data() { return this.#data; }

  /* ----- data ----- */
  #connect() {
    const src = (this.getAttribute('src') || BASE + 'api/econ').replace(/\/$/, ''); let es, poll;
    const down = () => { this.#online = false; if (!this.#data) { this.#failed = true; this.#all(); } this.#status(); };
    const pull = async () => { try { const r = await fetch(src + '/feed'); if (!r.ok) throw 0; this.#online = true; this.#receive(await r.json()); } catch { down(); } };
    const open = () => {
      es = new EventSource(src + '/stream');
      es.addEventListener('feed', e => { clearInterval(poll); poll = null; this.#online = true; this.#receive(JSON.parse(e.data)); });
      es.addEventListener('tick', e => { this.#online = true; if (this.#data) this.#data.updatedAt = Number(e.data); this.#status(); });
      // The browser reconnects by itself. If live updates are blocked on the way, pull once a minute.
      es.onerror = () => { down(); poll ??= setInterval(() => { if (es.readyState === 2) { es.close(); open(); } pull(); }, 60000); };
    };
    open(); this.#off.push(() => { es.close(); clearInterval(poll); });
  }
  #receive(d) {
    const ids = new Set(d.items.map(i => i.id)), first = !this.#data || !this.#scenes.length;
    this.#fresh = this.#known ? new Set([...ids].filter(i => !this.#known.has(i))) : new Set();
    this.#known = ids; this.#data = { assets: [], events: [], exchanges: [], ...d }; this.#failed = false;
    if (this.#art && d.weather) this.#art.stormTo = d.weather.value / 100;
    this.#detect();
    if (this.#topic !== 'all' && !d.items.some(i => i.topic === this.#topic)) this.#topic = 'all';
    if (first) { this.#all(); this.#recap(); return; }
    // Keep the scene on screen undisturbed; new material joins at the next change.
    const now = this.#scenes[this.#at]?.key; this.#plan(); this.#at = Math.max(0, this.#scenes.findIndex(x => x.key === now));
    this.#status(); this.#micro(); this.#page(); this.#watch(); this.#next();
  }

  // Something is worth interrupting for when a source reports a major story now, or an asset enters an extreme state.
  #detect() {
    const d = this.#data, state = new Map(d.assets.map(a => [a.id, a.signals[0].severity >= 70 ? a.signals[0].kind : ''])), stress = d.weather?.key, now = Date.now(), fresh = [];
    if (this.#heat) {
      for (const i of d.items) if (this.#fresh.has(i.id) && i.importance >= 80 && now - i.ts < 3 * 36e5) fresh.push({ key: i.id, item: i, text: i });
      for (const a of d.assets) if (state.get(a.id) && state.get(a.id) !== this.#heat.state.get(a.id)) fresh.push({ key: 'a-' + a.id, item: a, text: a.signals[0] });
      if (stress && this.#heat.stress && stress !== this.#heat.stress) fresh.push({ key: 'weather', item: d.weather, text: d.weather });
    }
    this.#heat = { state, stress }; for (const f of fresh) this.#alert(f);
  }
  #alert(a, label) {
    this.#alerts.push({ ...a, at: Date.now() }); this.#queue.push({ ...a, label }); if (this.#queue.length > 3) this.#queue.shift();
    this.dispatchEvent(new CustomEvent('econ-alert', { detail: { id: a.key, en: a.text.en, he: a.text.he, url: a.item?.url }, bubbles: true, composed: true }));
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted' && store.get('notify') === '1') try { const n = new Notification(this.#t[label ?? 'fresh'], { body: a.text[this.#ui] || a.text.en || a.text.he, tag: a.key }); n.onclick = () => { window.focus(); n.close(); }; } catch { /* some phones allow this only from a service worker */ }
    this.#chime();
  }
  #next() { // show a waiting alert now
    if (!this.#queue.length || Date.now() < this.#flag || !this.#scenes.length || this.#$.stage.querySelector('.missed')) return;
    const a = this.#queue.shift(), sc = a.key === 'agenda' ? this.#extra('agenda') : a.key === 'weather' ? this.#extra('weather') : a.key.startsWith('a-') ? this.#assetScene(a.item) : { key: a.key, type: 'news', item: a.item, shape: rosette(a.key, a.item.direction) };
    if (!sc) return; this.#pinned = sc; this.#scene(); this.#art.shock = 1; this.#flag = Date.now() + 9000;
    const f = h('div', { class: 'flag', role: 'alert' }, this.#t[a.label ?? 'fresh']); this.#$.stage.append(f); setTimeout(() => f.remove(), 8000);
  }
  #chime() {
    if (!this.#sound) return; try { const c = this.#ctx ??= new AudioContext(), t = c.currentTime; c.resume();
      [[659.3, 0], [987.8, .16]].forEach(([f, d]) => { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = f; g.gain.setValueAtTime(0, t + d); g.gain.linearRampToValueAtTime(.07, t + d + .02); g.gain.exponentialRampToValueAtTime(.0005, t + d + 1.1); o.connect(g).connect(c.destination); o.start(t + d); o.stop(t + d + 1.2); }); } catch { /* sound needs a first click on the page */ }
  }
  #recap(since = Number(store.get('seen'))) { // what happened while you were away
    store.set('seen', Date.now()); const d = this.#data, gap = Date.now() - since; if (!d || !since || gap < 30 * 6e4 || gap > 7 * 864e5 || this.hasAttribute('static')) return;
    const list = [...this.#alerts.filter(a => a.at > since && (a.key.startsWith('a-') || a.key === 'weather')).map(a => ({ ...a.text, url: a.item.url, importance: 85 })), ...d.items.filter(i => i.ts > since && i.importance >= 70 && this.#shown(i))].sort((a, b) => b.importance - a.importance);
    if (list.length) this.#missed(list, since);
  }
  #missed(list, since) {
    this.#$.stage.querySelector('.missed')?.remove(); const t = this.#t, done = () => { box.remove(); this.#held = false; this.#sync(); }, when = Date.now() - since > 864e5 ? `${this.#date(since)}, ${this.#clock(since)}` : this.#clock(since);
    const btn = h('button', { class: 'fbtn', onclick: done }, t.close), box = h('div', { class: 'missed', role: 'dialog', 'aria-label': t.missed, onkeydown: e => { if (e.key === 'Escape') { e.stopPropagation(); done(); } } }, h('div', {}, h('h3', {}, t.missed), h('p', {}, t.missedSub(when, list.length))),
      h('ol', {}, ...list.slice(0, 7).map(i => h('li', {}, this.#link(i, {}, this.#lang !== 'en' && i.he && h('p', { class: 'he', lang: 'he' }, glue(i.he)), this.#lang !== 'he' && i.en && h('p', { class: 'en', lang: 'en' }, i.en))))), btn);
    this.#$.stage.append(box); this.#held = true; this.#sync(); btn.focus({ preventScroll: true });
  }

  /* ----- helpers ----- */
  #span(ms, l = this.#ui) { const u = T[l].u, m = Math.max(1, Math.round(ms / 6e4)), hr = Math.floor(m / 60), d = Math.floor(hr / 24), mm = m % 60; return d > 1 ? `${d} ${u.d}` : d ? u.d1 : hr >= 10 || (hr > 1 && !mm) ? `${hr} ${u.h}` : hr === 1 && !mm ? u.h1 : hr ? `${hr}:${String(mm).padStart(2, '0')} ${u.h}` : `${m} ${u.m}`; }
  #markets(now = Date.now()) { // which exchanges are open, and what changes next
    const list = (this.#data?.exchanges ?? []).map(x => { const open = x.sessions.find(([a, b]) => a <= now && now < b); return { ...x, open, next: x.sessions.find(([a]) => a > now) }; }), open = list.filter(x => x.open);
    const soonest = [...list].filter(x => !x.open && x.next).sort((a, b) => a.next[0] - b.next[0])[0]; return { list, open, soonest };
  }
  get #ui() { return this.#lang === 'en' ? 'en' : 'he'; }
  get #t() { return T[this.#ui]; }
  #clock(ts) { return new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); }
  #date(ts, long) { return new Date(ts).toLocaleDateString(this.#ui === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'long', ...(long && { weekday: 'long' }) }); }
  #shown(i) { return this.#lang === 'both' ? i.en || i.he : i[this.#lang]; }
  #open = (e, item) => { if (!this.dispatchEvent(new CustomEvent('econ-open', { detail: item, bubbles: true, composed: true, cancelable: true }))) e.preventDefault(); };
  #link(item, props, ...kids) { return h('a', { href: safe(item.url), target: '_blank', rel: 'noopener noreferrer', onclick: e => this.#open(e, item), ...props }, ...kids); }
  #figure(i, cls) {
    if (!i.figure) return h('div', { class: cls + ' word', dir: this.#ui === 'he' ? 'rtl' : 'ltr' }, this.#t[i.topic] ?? '');
    const moved = i.direction === 'up' || i.direction === 'down', e = h('div', { class: `${cls} ${i.direction}` }, moved && icon(ARROW, 'arrow'), h('span', {}, i.figure), moved && h('span', { class: 'sr' }, this.#t[i.direction]));
    e.style.setProperty('--len', [...i.figure].reduce((n, c) => n + (/[.,:]/.test(c) ? .5 : c === '%' ? 1.6 : 1), 0) + (moved ? .9 : 0)); return e;
  }

  /* ----- the stage ----- */
  #build() {
    const $ = this.#$, btn = (k, label, d, fn) => $[k] = h('button', { onclick: fn }, icon(d));
    $.canvas = h('canvas', { 'aria-hidden': 'true' });
    $.hush = h('div', { class: 'hush' }); $.microBox = s('svg', { class: 'micro', 'aria-hidden': 'true' }); $.dialBox = h('div'); $.holder = h('div');
    $.status = h('div', { class: 'status', role: 'status' }); $.clock = h('div', { class: 'clock' }); $.date = h('div', { class: 'date' }); $.langs = h('div', { class: 'seg', role: 'group' }); $.shows = h('div', { class: 'seg', role: 'group' });
    $.src = h('div', { class: 'src' }); $.fbtn = h('button', { class: 'fbtn', onclick: () => this.focusMode(!this.#focus) });
    let x = null;
    $.stage = h('section', { class: 'stage wide', 'aria-roledescription': 'carousel',
      onfocusin: e => { if (e.target.matches(':focus-visible')) { this.#held = true; this.#sync(); } }, onfocusout: () => { this.#held = false; this.#sync(); },
      onpointermove: e => { const b = $.stage.getBoundingClientRect(); if (this.#art && e.pointerType === 'mouse') this.#art.ptr = [(e.clientX - b.left) / b.width * 2 - 1, (e.clientY - b.top) / b.height * 2 - 1]; },
      onpointerleave: () => { if (this.#art) this.#art.ptr = [0, 0]; },
      ontouchstart: e => { x = e.touches[0].clientX; }, ontouchend: e => { const d = e.changedTouches[0].clientX - x; if (Math.abs(d) > 45) this.#step((d < 0) === (this.#ui === 'he') ? -1 : 1); } },
      $.canvas, $.hush, $.microBox, $.dialBox, $.holder,
      h('div', { class: 'top' }, h('div', { class: 'when' }, $.clock, h('div', {}, $.date, $.status)), $.langs),
      h('div', { class: 'ctrl' }, $.src, h('div', { class: 'play-set' }, btn('prev', '', LEFT, () => this.#step(-1)), btn('play', '', PAUSE, () => { this.#paused = !this.#paused; this.#sync(); }), btn('next', '', RIGHT, () => this.#step(1))), h('div', { class: 'end' }, $.shows, $.fbtn)),
      $.watch = h('div', { class: 'watch' }), $.night = h('div', { class: 'night' }));
    $.page = h('div', { class: 'page' });
    this.#root.replaceChildren($.stage, $.page);
    this.#art = new Engraving($.canvas);
    const ro = new ResizeObserver(() => this.#measure()); ro.observe($.stage);
    const io = new IntersectionObserver(([e]) => { this.#visible = e.isIntersecting; this.#sync(); }); io.observe($.stage);
    this.#off.push(() => { ro.disconnect(); io.disconnect(); });
  }
  #measure() {
    const { stage } = this.#$, w = stage.clientWidth, ht = stage.clientHeight; if (!w || !ht) return;
    const wide = w / ht > 1.12 && w > 620, r = wide ? Math.min(ht * .395, w * .215) : Math.min(w * .43, ht * .235), cy = wide ? ht * .5 : Math.max(ht * .36, r * 1.1 + 66);
    stage.classList.toggle('wide', wide); stage.classList.toggle('tall', !wide);
    stage.style.setProperty('--r', r + 'px'); stage.style.setProperty('--cy', cy + 'px'); this.r = r;
    this.#art.size(w, ht, r, cy); this.#art.draw(0); this.#micro();
  }
  #plan() {
    const d = this.#data; if (!d) { this.#scenes = []; return; }
    const byId = new Map(d.items.map(i => [i.id, i])), lead = d.lead.map(i => byId.get(i)).filter(i => i && this.#shown(i));
    const news = (lead.length ? lead : d.items.filter(i => this.#shown(i)).slice(0, 7)).map(i => ({ key: i.id, type: 'news', item: i, shape: rosette(i.id, i.direction) }));
    const hot = d.assets.filter(a => a.signals[0].severity >= HOT).sort((a, b) => b.signals[0].severity - a.signals[0].severity), calm = d.assets.filter(a => a.signals[0].severity < HOT);
    const tech = (this.#show === 'tech' ? [...hot, ...calm] : hot.slice(0, 7)).map(a => this.#assetScene(a));
    if (d.assets.filter(a => a.rsi != null).length >= 4) tech.splice(1, 0, { key: 'board', type: 'board', item: { direction: 'none' }, shape: { n: [6, 5, 24, 2], p: [.1, 1, 0, 1], spark: null } });
    if (this.#show !== 'all') { const ex = (this.#show === 'news' ? ['agenda'] : ['weather', 'curve', 'links', 'history', 'clock']).map(k => this.#extra(k)).filter(Boolean), base = this.#show === 'news' ? news : tech; ex.forEach((x, i) => base.splice(Math.min(base.length, 2 + i * 3), 0, x)); this.#scenes = base; return; }
    const extras = EXTRAS.map(k => this.#extra(k)).filter(Boolean), out = [];
    while (news.length || tech.length || extras.length) out.push(...news.splice(0, 2), ...tech.splice(0, 1), ...extras.splice(0, 1));
    this.#scenes = out;
  }
  #extra(k) {
    const d = this.#data, field = { n: [6, 5, 24, 2], p: [.1, 1, 0, 1], spark: null }, make = (item, shape = field) => ({ key: k, type: k, item: { direction: 'none', ...item }, shape });
    if (k === 'weather') return d.weather && make({ en: d.weather.en, he: d.weather.he, figure: String(d.weather.value), cap: d.weather.word, ink: d.weather.value >= 60 ? 'down' : d.weather.value < 40 ? 'up' : 'none' }, { n: [6, 5, 24, 1], p: [.1, 1, 0, 1], spark: d.weather.spark });
    if (k === 'curve') return d.curve && make({}); if (k === 'links') return d.links && make({ en: d.links.en, he: d.links.he });
    if (k === 'history') return d.history && make({ ...d.history, cap: { he: T.he.history, en: T.en.history } }, rosette(d.history.date, d.history.direction));
    if (k === 'agenda') return d.events?.length && make({}); if (k === 'clock') return d.exchanges?.length && make({});
  }
  #assetScene(a) { return { key: 'a-' + a.id, type: 'asset', asset: a, item: a.signals[0], shape: a.spark ? { n: [6, 5, 24, 1], p: [.1, 1, 0, 1], spark: a.spark } : rosette(a.id, a.signals[0].direction) }; }

  #step(n) { this.#pinned = null; if (this.#scenes.length) { this.#at = (this.#at + n + this.#scenes.length) % this.#scenes.length; this.#scene(); } }
  #scene(still = false) {
    const $ = this.#$, sc = this.#pinned ?? this.#scenes[this.#at], t = this.#t; if (!sc) return;
    if (sc.type === 'clock') Object.assign(sc.item, this.#clockWords());
    const i = sc.item, texts = [], related = sc.asset?.related && this.#data.items.find(x => x.id === sc.asset.related);
    const more = l => sc.type === 'weather' ? this.#data.weather.parts.map(p => `${p[l]} ${p.v}`).join(', ') : sc.type === 'news' ? i.also?.length && T[l].also(i.also.join(', ')) : sc.type === 'asset' && (sc.asset.signals[1]?.[l] || (related?.[l] && `${T[l].related}: ${related[l]}`));
    if (this.#lang !== 'en' && i.he) texts.push(h('p', { class: 'say he', lang: 'he' }, glue(i.he), more('he') && h('small', {}, glue(more('he')))));
    if (this.#lang !== 'he' && i.en) texts.push(h('p', { class: 'say en' + (texts.length ? ' second' : ''), lang: 'en' }, i.en, more('en') && h('small', {}, more('en'))));
    const cap = i.cap && (this.#lang === 'both' ? ['he', 'en'] : [this.#lang]).map(l => h('div', { class: 'cap', dir: l === 'he' ? 'rtl' : 'ltr' }, i.cap[l]));
    const el = h('div', { class: 'scene' }, sc.type === 'board' ? this.#pressure() : sc.type === 'curve' ? this.#curve() : sc.type === 'agenda' ? this.#agenda() : sc.type === 'links' ? this.#web() : sc.type === 'clock' ? this.#dial() : h('div', { class: 'mid' }, (sc.asset || sc.type === 'weather') && h('div', { class: 'code', dir: sc.asset ? 'ltr' : 'auto' }, sc.asset?.code ?? t.stress), this.#figure(i, 'big'), ...(cap || [])), h('div', { class: 'says' }, ...texts));
    for (const old of [...$.holder.children]) { if (old.classList.contains('out') || still) old.remove(); else { old.classList.add('out'); old.inert = true; setTimeout(() => old.remove(), 450); } }
    $.holder.append(el); $.stage.classList.toggle('solo', this.#lang !== 'both');
    for (const e of [$.hush, $.microBox, $.dialBox]) e.style.visibility = FLAT.includes(sc.type) ? 'hidden' : '';
    if (sc.type === 'board') this.#pegs(el.querySelector('.field')); if (sc.type === 'curve') this.#drawCurve(el.querySelector('.chart'));
    this.#art.to_(sc.shape, i.ink ?? i.direction, this.#reduced.matches);
    const data = sc.asset && t.data(sc.asset.source, this.#date(sc.asset.asOf));
    $.src.replaceChildren(sc.type === 'news' ? this.#link(i, {}, t.read(i.source)) : sc.asset ? (related ? this.#link(related, {}, t.related) : this.#link(sc.asset, {}, data)) : h('span', {}, t.note));
    $.src.title = sc.asset?.spark ? `${t.ring}. ${data}` : '';
    const go = () => s('circle', { class: 'go', cx: 0, cy: 0, r: 100, pathLength: 100 }), a = go(), b = go();
    a.addEventListener('animationend', () => this.#step(1));
    $.dialBox.replaceChildren(s('svg', { class: 'dial', viewBox: '-100 -100 200 200', 'aria-hidden': 'true' }, s('circle', { cx: 0, cy: 0, r: 100 }), a, b));
    $.stage.style.setProperty('--secs', (Number(this.getAttribute('seconds')) || 11) + 's');
    this.#sync(); if (this.#reduced.matches) this.#art.draw(0);
  }
  #pair(k) { return (this.#lang === 'both' ? ['he', 'en'] : [this.#ui]).map(l => h('span', { class: 'pair', dir: l === 'he' ? 'rtl' : 'ltr' }, T[l][k])); }
  #words(i) { return h('div', { class: 'under' }, this.#lang !== 'en' && h('p', { lang: 'he', dir: 'rtl' }, glue(i.he)), this.#lang !== 'he' && h('p', { lang: 'en', dir: 'ltr' }, i.en)); }
  #curve() { const c = this.#data.curve, t = this.#t; return h('div', { class: 'pressure' }, h('div', {}, h('h3', {}, ...this.#pair('curve')), this.#words(c)), h('div', { class: 'chart', dir: 'ltr' }), h('div', { class: 'legend' }, h('span', {}, h('i'), t.now_), h('span', {}, h('i', { class: 'b' }), t.yearAgo))); }
  #drawCurve(box) {
    const c = this.#data.curve, W = box.clientWidth, H = box.clientHeight; if (W < 50 || H < 60) return; const all = [...c.now, ...c.year], lo = Math.min(...all), hi = Math.max(...all), n = c.now.length, X = i => 26 + i / (n - 1) * (W - 52), Y = v => 34 + (hi - v) / (hi - lo || 1) * (H - 74);
    const line = a => a.map((v, i) => { return `${i ? 'L' : 'M'}${X(i)} ${Y(v)}`; }).join(''), step = W < 560 ? 2 : 1, glow = W => s('path', { d: line(c.now), stroke: '#ffd27a', 'stroke-width': W, 'stroke-opacity': W > 3 ? .16 : 1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    box.append(s('svg', { role: 'img', 'aria-label': c[this.#ui] }, s('path', { d: line(c.year), stroke: '#c48fe6', 'stroke-width': 2.5, 'stroke-dasharray': '7 7' }), glow(16), glow(8), glow(3),
      ...c.now.flatMap((v, i) => i % step ? [] : [s('circle', { cx: X(i), cy: Y(v), r: 4.5, fill: '#ffd27a' }), s('text', { x: X(i), y: Y(v) - 17 }, v.toFixed(2)), s('text', { x: X(i), y: H - 8, class: 'yr' }, c.labels[i])])));
  }
  #agenda() {
    const now = Date.now(), t = this.#t, wide = this.#$.stage.classList.contains('wide'), rows = this.#data.events.filter(e => e.ts > now - 30 * 6e4).slice(0, this.#$.stage.clientHeight < 480 ? 3 : 5);
    return h('div', { class: 'pressure' }, h('div', {}, h('h3', {}, ...this.#pair('agenda'))), h('div', { class: 'agenda' }, ...rows.map(e => h('div', {}, h('b', {}, e.ts <= now ? t.nowT : this.#span(e.ts - now)), this.#lang === 'both' && wide ? h('span', {}, e.he, h('bdi', { lang: 'en', class: 'alt' }, e.en)) : h('span', {}, e[this.#ui]), h('em', {}, this.#when(e))))), h('div', {}));
  }
  #when(e) { return new Date(e.ts).toLocaleDateString(this.#ui === 'he' ? 'he-IL' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) + (e.dayOnly ? '' : `, ${this.#clock(e.ts)}`); }
  #web() {
    const d = this.#data.links, n = d.nodes.length, R = 74, at = (i, r = R) => { const a = i / n * 2 * Math.PI - Math.PI / 2; return [Math.cos(a) * r, Math.sin(a) * r]; }, t = this.#t;
    const edges = [...d.edges].sort((a, b) => Math.abs(a.r) - Math.abs(b.r)).filter(e => Math.abs(e.r) >= .15).map(e => { const [x, y] = at(e.a), [u, v] = at(e.b), hot = e.a === d.shift.a && e.b === d.shift.b, w = Math.abs(e.r);
      return s('path', { d: `M${x} ${y}Q${(x + u) * .16} ${(y + v) * .16} ${u} ${v}`, fill: 'none', stroke: hot ? '#ffd27a' : e.r > 0 ? '#8ff0c8' : '#ff9486', 'stroke-width': hot ? 2.2 : .3 + w * w * 4.2, 'stroke-opacity': hot ? 1 : .18 + w * .7, 'stroke-linecap': 'round' }); });
    const nodes = d.nodes.flatMap((c, i) => { const [x, y] = at(i), [a, b] = at(i, R + (Math.abs(Math.sin(i / n * 2 * Math.PI)) < .5 ? 13 : 9)), side = Math.sin(i / n * 2 * Math.PI), hot = i === d.shift.a || i === d.shift.b; return [s('circle', { cx: x, cy: y, r: hot ? 4.2 : 2.8, fill: hot ? '#ffd27a' : '#f8f1fb' }), s('text', { x: a, y: b, 'font-size': 8, style: `text-anchor:${side > .5 ? 'start' : side < -.5 ? 'end' : 'middle'}` }, c)]; });
    return h('div', {}, h('div', { class: 'ttl' }, ...this.#pair('links')), s('svg', { class: 'round', viewBox: '-125 -125 250 250', 'aria-hidden': 'true' }, ...edges, ...nodes));
  }
  #clockWords() {
    const m = this.#markets(), say = l => { const t = T[l], parts = []; if (m.open.length) parts.push(`${t.openNow}: ${m.open.map(x => x.name[l]).join(', ')}.`); else parts.push(t.closedAll + '.');
      const end = [...m.open].sort((a, b) => a.open[1] - b.open[1])[0]; if (end) parts.push(t.closes(end.name[l], this.#span(end.open[1] - Date.now(), l)) + '.'); if (m.soonest) parts.push(t.opens(m.soonest.name[l], this.#span(m.soonest.next[0] - Date.now(), l)) + '.'); if (m.list.some(x => !x.known)) parts.push(t.regular + '.'); return parts.join(' '); };
    return { he: say('he'), en: say('en') };
  }
  #dial() { // 24 hours in your own time zone; each exchange has its ring
    const now = new Date(), start = new Date(now).setHours(0, 0, 0, 0), ang = t => (t - start) / 864e5 * 360, pt = (r, a) => { const q = (a - 90) * Math.PI / 180; return `${(Math.cos(q) * r).toFixed(2)} ${(Math.sin(q) * r).toFixed(2)}`; }, m = this.#markets(), ui = this.#ui;
    const arcs = m.list.flatMap((x, i) => { const r = 97 - i * 11.5; return [s('circle', { r, fill: 'none', stroke: '#fff', 'stroke-opacity': .1, 'stroke-width': 7 }), ...x.sessions.map(([a, b]) => [Math.max(a, start), Math.min(b, start + 864e5)]).filter(([a, b]) => b > a).map(([a, b]) => { const p = ang(a), q = ang(b), live = a <= +now && +now < b; return s('path', { d: `M${pt(r, p)}A${r} ${r} 0 ${q - p > 180 ? 1 : 0} 1 ${pt(r, q)}`, fill: 'none', stroke: live ? '#8ff0c8' : '#b58ad6', 'stroke-width': 7, 'stroke-linecap': 'butt' }); })]; });
    const labels = m.list.map((x, i) => { const r = 97 - i * 11.5; return s('text', { x: 0, y: -r, 'font-size': 5.6, style: 'stroke-width:2.4px' }, x.name[ui]); });
    const hours = Array.from({ length: 12 }, (_, i) => { const [x, y] = pt(111, i * 30).split(' '); return s('text', { x, y, class: 'n', 'font-size': 7.5 }, String(i * 2).padStart(2, '0')); }), a = ang(+now), [x1, y1] = pt(47, a).split(' '), [x2, y2] = pt(104, a).split(' ');
    return h('div', {}, h('div', { class: 'ttl' }, ...this.#pair('clock')), s('svg', { class: 'round', viewBox: '-142 -142 284 284', 'aria-hidden': 'true' }, ...arcs, ...hours, ...labels, s('path', { d: `M${x1} ${y1}L${x2} ${y2}`, stroke: '#ffd27a', 'stroke-width': 2, 'stroke-linecap': 'round' }), s('text', { x: 0, y: 2, 'font-size': 34, style: 'font-family:var(--ep-num)' }, this.#clock(now))));
  }
  #watch() {
    const w = this.#$.watch, d = this.#data, t = this.#t; if (!w || !d) return; const m = this.#markets(), e = d.events?.find(x => x.ts > Date.now()), pin = d.weather && h('i'); if (pin) pin.style.left = d.weather.value + '%';
    w.replaceChildren(...[d.weather && h('span', {}, h('b', {}, d.weather.word[this.#ui]), h('span', { class: 'bar' }, pin), String(d.weather.value)), d.exchanges?.length && h('span', {}, h('b', {}, m.open.length ? t.openNow + ':' : t.closedAll), m.open.length ? ` ${m.open.map(x => x.name[this.#ui]).join(', ')}` : m.soonest ? `, ${t.opens(m.soonest.name[this.#ui], this.#span(m.soonest.next[0] - Date.now()))}` : ''), e && h('span', {}, h('b', {}, e[this.#ui]), ` ${t.inT(this.#span(e.ts - Date.now()))}`)].filter(Boolean));
  }
  #pressure() {
    const t = this.#t, two = this.#lang === 'both', pair = k => (two ? ['he', 'en'] : [this.#ui]).map(l => h('span', { class: 'pair', dir: l === 'he' ? 'rtl' : 'ltr' }, T[l][k]));
    return h('div', { class: 'pressure' }, h('div', {}, h('h3', {}, ...pair('board')), h('p', { class: 'sub' }, t.boardSub), two && h('p', { class: 'sub', dir: 'ltr' }, T.en.boardSub)),
      h('div', { class: 'field' }, h('div', { class: 'zone lo' }), h('div', { class: 'zone hi' })),
      h('div', { class: 'ends' }, h('span', {}, ...pair('oversold')), h('span', { class: 'n30' }, '30'), h('span', { class: 'n70' }, '70'), h('span', {}, ...pair('overbought'))));
  }
  #pegs(field) { // give every label its own height, so none covers another
    const list = this.#data.assets.filter(a => a.rsi != null).sort((a, b) => a.rsi - b.rsi), W = field.clientWidth, H = field.clientHeight, lanes = [];
    const pegs = list.map(a => { const p = h('div', { class: 'peg ' + (a.rsi >= 70 ? 'hi' : a.rsi <= 30 ? 'lo' : '') }, h('b', {}, a.code, h('span', {}, a.rsi.toFixed(0)))); p.style.left = a.rsi + '%'; field.append(p); return p; });
    const widths = pegs.map(p => p.firstChild.offsetWidth);
    pegs.forEach((p, i) => {
      const half = widths[i] / 2 + 7, c = list[i].rsi / 100 * W, shift = Math.max(0, half - c) - Math.max(0, c + half - W), l = c + shift - half;
      let n = lanes.findIndex(end => end <= l); if (n < 0) n = lanes.length; lanes[n] = l + half * 2; p.lane = n; p.firstChild.style.marginLeft = shift + 'px';
    });
    const room = (H - 34) / lanes.length; pegs.forEach(p => { p.style.height = 6 + (p.lane + .35) * Math.min(room, 92) + 'px'; });
  }
  #sync() {
    const { stage, play } = this.#$; if (!play) return;
    stage.classList.toggle('paused', this.#paused || this.#held || document.hidden || !this.#visible);
    play.setAttribute('aria-label', this.#paused ? this.#t.play : this.#t.pause); play.replaceChildren(icon(this.#paused ? PLAY : PAUSE));
  }
  #micro() { // live prices as microprint around the engraving
    const box = this.#$.microBox, r = (this.r ?? 0) * 1.1, list = this.#data?.assets ?? []; box.replaceChildren();
    if (r < 215 || !list.length) return;
    const c = r / 1.1 * 1.2, len = 2 * Math.PI * r, one = list.map(a => `${a.code} ${a.price} ${a.changeText}`).join('    ') + '    ', fit = Math.max(1, Math.round(len / (one.length * 7.6)));
    const text = s('textPath', { href: '#ring', textLength: len - 8, lengthAdjust: 'spacing' }, one.repeat(fit).replace(/ {4}/g, '\u2003\u2003'));
    box.append(s('path', { id: 'ring', fill: 'none', d: `M${c} ${c - r}A${r} ${r} 0 1 1 ${c - .01} ${c - r}` }), s('text', {}, text));
    text.getComputedTextLength && requestAnimationFrame(() => { try { text.removeAttribute('textLength'); const n = text.getComputedTextLength(); text.parentNode.style.fontSize = Math.min(20, Math.max(10, 13 * len / n)) + 'px'; text.setAttribute('textLength', len - 8); } catch { /* not laid out yet */ } });
  }
  #loop() {
    let last = performance.now(), id;
    const f = now => { id = requestAnimationFrame(f); const dt = (now - last) / 1000; if (dt < .014) return; last = now; if (this.#visible && !document.hidden && !this.#reduced.matches) { this.#art.draw(Math.min(dt, .05)); if (dt < .5) this.#art.pace(dt); } };
    id = requestAnimationFrame(f); this.#off.push(() => cancelAnimationFrame(id));
  }

  /* ----- focus mode ----- */
  #native = false;
  async focusMode(on = true, auto = false) {
    const { stage } = this.#$; if (on === this.#focus) return;
    this.#held = false; this.#focus = on; this.#auto = auto && this.getAttribute('view') !== 'focus'; this.#active = Date.now();
    stage.classList.toggle('focus', on); stage.classList.remove('still'); this.#chrome();
    if (on) {
      this.#wake(); let full = false;
      if (!auto && stage.requestFullscreen) try { await stage.requestFullscreen({ navigationUI: 'hide' }); full = true; } catch { /* not allowed here: cover the page instead */ }
      if (!this.#focus) { if (full && document.fullscreenElement) document.exitFullscreen().catch(() => {}); return; }
      this.#native = full;
      if (!full && stage.showPopover) { stage.popover = 'manual'; stage.showPopover(); }
    } else {
      if (this.#native && document.fullscreenElement) document.exitFullscreen().catch(() => {});
      this.#native = false; if (stage.popover) { stage.hidePopover(); stage.removeAttribute('popover'); }
      this.#lock?.release().catch(() => {}); this.#lock = null; stage.style.removeProperty('--dx'); stage.style.removeProperty('--dy');
    }
    this.#measure(); this.#watch(); this.#nightly(); if (this.#scenes.length) this.#scene(true);
    this.dispatchEvent(new CustomEvent('econ-focus', { detail: on, bubbles: true, composed: true }));
  }
  async #wake() { try { const l = await navigator.wakeLock?.request('screen'); if (this.#focus) this.#lock = l; else l?.release(); } catch { /* not supported or battery saver */ } }
  #activity(e) {
    if (e.type === 'pointermove' && !e.movementX && !e.movementY) return;
    const now = Date.now(); this.#$.stage.classList.remove('still'); if (now - this.#active > 30 * 6e4) this.#recap(this.#active); if (now - this.#away > 6e4) { this.#away = now; store.set('seen', now); }
    if (this.#focus && this.#auto && now - this.#active > 1200) this.focusMode(false); // any touch or key closes the screensaver
    this.#active = now;
  }
  #second() {
    const quiet = (Date.now() - this.#active) / 1000, idle = Number(this.getAttribute('idle')), { stage, clock, date } = this.#$;
    const at = Date.now(), tick = Math.floor(at / 15000);
    if (tick !== this.#told.tick) { this.#told.tick = tick; this.#watch(); this.#next(); this.#nightly();
      for (const e of this.#data?.events ?? []) if (e.weight >= 75 && !e.dayOnly && e.ts - at < 5 * 6e4 && e.ts > at && !this.#told.has(e.id)) { this.#told.add(e.id); this.#alert({ key: 'agenda', item: e, text: { he: `${e.he} ${T.he.inT(this.#span(e.ts - at, 'he'))}`, en: `${e.en} ${T.en.inT(this.#span(e.ts - at, 'en'))}` } }, 'soon'); this.#next(); } }
    if (this.#focus) {
      if (quiet > 3.5 && !this.#held) stage.classList.add('still');
      if (this.#still++ % 20 === 0) { const a = Math.random() * 6.28; stage.style.setProperty('--dx', (Math.cos(a) * 9).toFixed(1) + 'px'); stage.style.setProperty('--dy', (Math.sin(a) * 7).toFixed(1) + 'px'); } // protects OLED screens
      const c = this.#clock(Date.now()); if (clock.textContent !== c) { clock.textContent = c; date.textContent = this.#date(Date.now(), true); }
    } else if (idle > 0 && quiet > idle && this.#visible && !document.hidden && this.#scenes.length && !this.#reduced.matches) this.focusMode(true, true);
  }
  #nightly() { const m = /^(\d+)-(\d+)$/.exec(this.getAttribute('night') ?? ''), hr = new Date().getHours(); this.#$.night.classList.toggle('on', !!m && this.#focus && (+m[1] > +m[2] ? hr >= +m[1] || hr < +m[2] : hr >= +m[1] && hr < +m[2])); }
  #key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.composedPath()[0]?.matches?.('input,textarea,select,[contenteditable]')) return;
    const inside = e.composedPath().includes(this), rtl = this.#ui === 'he';
    if (!this.#focus && !inside) return;
    if (e.key === 'Escape' && this.#focus && this.getAttribute('view') !== 'focus') this.focusMode(false);
    else if (e.key === 'ArrowLeft') this.#step(rtl ? 1 : -1); else if (e.key === 'ArrowRight') this.#step(rtl ? -1 : 1);
    else if (e.code === 'KeyF') this.focusMode(!this.#focus);
    else if (e.key === ' ' && this.#focus && !e.composedPath()[0]?.matches?.('button,a')) { e.preventDefault(); this.#paused = !this.#paused; this.#sync(); }
  }

  /* ----- everything around the stage ----- */
  #all() { this.#plan(); this.#at = 0; this.#pinned = null; this.#chrome(); this.#micro(); this.#page(); if (this.#scenes.length) this.#scene(); else this.#$.holder.replaceChildren(h('div', { class: 'wait' }, this.#failed ? this.#t.failed : this.#data?.updatedAt ? this.#t.empty : this.#t.loading)); }
  #chrome() {
    const $ = this.#$, t = this.#t, rtl = this.#ui === 'he';
    $.stage.dir = $.page.dir = rtl ? 'rtl' : 'ltr'; $.stage.lang = $.page.lang = this.#ui; $.stage.setAttribute('aria-label', t.lead);
    $.page.className = `page l-${this.#lang} ${this.#lang === 'both' ? 'both' : 'single'}`;
    const seg = (box, label, keys, cur, set) => { const at = [...box.children].indexOf(this.#root.activeElement); box.setAttribute('aria-label', label); box.replaceChildren(...keys.map(k => h('button', { 'aria-pressed': String(cur === k), onclick: () => set(k) }, t[k]))); box.children[at]?.focus(); };
    seg($.langs, t.langs, ['both', 'he', 'en'], this.#lang, k => { this.#lang = k; store.set('lang', k); this.#all(); });
    seg($.shows, t.showing, ['all', 'news', 'tech'], this.#show, k => { this.#show = k; store.set('show', k); this.#all(); });
    $.shows.style.display = this.#focus ? '' : 'none';
    $.fbtn.style.display = this.#focus && this.getAttribute('view') === 'focus' ? 'none' : '';
    $.fbtn.replaceChildren(icon(this.#focus ? CLOSE : FULL), this.#focus ? t.exit : t.focus);
    $.prev.setAttribute('aria-label', t.prev); $.next.setAttribute('aria-label', t.next); $.prev.replaceChildren(icon(rtl ? RIGHT : LEFT)); $.next.replaceChildren(icon(rtl ? LEFT : RIGHT));
    $.clock.textContent = this.#clock(Date.now()); $.date.textContent = this.#date(Date.now(), true); this.#status();
  }
  #status() {
    const e = this.#$.status, at = this.#data?.updatedAt; if (!e) return; e.classList.toggle('off', !this.#online);
    e.textContent = !at ? '' : this.hasAttribute('static') ? this.#t.shot(`${this.#date(at)}, ${this.#clock(at)}`) : this.#online ? this.#t.live(this.#clock(at)) : this.#t.off(this.#clock(at));
  }
  #page() {
    const p = this.#$.page, x = p.querySelector('.topics')?.scrollLeft, on = p.contains(this.#root.activeElement) && this.#root.activeElement.dataset.k;
    if (this.getAttribute('view') === 'focus') { p.replaceChildren(); return; }
    if (!this.#data) return p.replaceChildren();
    const t = this.#t, A = this.#data.assets, rsi = A.filter(a => a.rsi != null), g = A.filter(a => a.rsi == null);
    const jump = k => { const sc = this.#extra(k); if (!sc) return; this.#pinned = sc; this.#scene(); this.#$.stage.scrollIntoView({ behavior: this.#reduced.matches ? 'auto' : 'smooth' }); }, ready = EXTRAS.filter(k => this.#extra(k)), next = (this.#data.events ?? []).filter(e => e.ts > Date.now()).slice(0, 6);
    p.replaceChildren(...[ready.length && h('div', { class: 'chips', role: 'group', 'aria-label': t.scenes }, ...ready.map(k => h('button', { 'data-k': 's-' + k, onclick: () => jump(k) }, t[k]))), rsi.length && h('section', {}, h('h2', {}, t.board), h('p', { class: 'sub2' }, t.boardSub), h('div', { class: 'board' }, ...rsi.map(a => this.#row(a)))),
      g.length && h('section', {}, h('h2', {}, t.gboard), h('p', { class: 'sub2' }, t.gsub), h('div', { class: 'board' }, ...g.map(a => this.#row(a)))),
      next.length && h('section', {}, h('h2', {}, t.agenda), h('div', { class: 'week' }, ...next.map(e => h('div', {}, h('b', {}, e[this.#ui]), h('span', {}, t.inT(this.#span(e.ts - Date.now()))), h('span', {}, this.#when(e)))))),
      h('section', {}, h('h2', {}, t.feed), this.#topics(), this.#list()), this.#options(), h('p', { class: 'note' }, t.note)].filter(Boolean));
    if (x) p.querySelector('.topics').scrollLeft = x; if (on) p.querySelector(`[data-k="${CSS_escape(on)}"]`)?.focus();
  }
  #options() {
    const t = this.#t, can = 'Notification' in window, on = can && Notification.permission === 'granted' && store.get('notify') === '1', blocked = can && Notification.permission === 'denied';
    return h('div', { class: 'opts' }, h('button', { 'data-k': 'o-s', 'aria-pressed': String(this.#sound), onclick: () => { this.#sound = !this.#sound; store.set('sound', this.#sound ? '1' : '0'); this.#chime(); this.#page(); } }, `${t.sound}: ${this.#sound ? t.on : t.off_}`),
      can && h('button', { 'data-k': 'o-n', 'aria-pressed': String(on), onclick: async () => { if (on) store.set('notify', '0'); else if (!blocked && await Notification.requestPermission() === 'granted') store.set('notify', '1'); this.#page(); } }, blocked ? t.blocked : `${t.notify}: ${on ? t.on : t.off_}`));
  }
  #row(a) {
    const v = a.rsi ?? a.pos * 100, dot = h('b', { class: a.signals[0].severity >= HOT ? 'hot' : '' }, v.toFixed(0)); dot.style.left = Math.max(5, Math.min(95, v)) + '%';
    return h('button', { class: 'row', 'data-k': a.id, onclick: () => { this.#pinned = this.#assetScene(a); this.#scene(); this.#$.stage.scrollIntoView({ behavior: this.#reduced.matches ? 'auto' : 'smooth' }); } },
      h('span', { class: 'nm' }, a.name[this.#ui]), h('span', { class: 'pr' }, a.price, h('i', { class: a.change > 0 ? 'pos' : a.change < 0 ? 'neg' : '' }, a.changeText)), h('span', { class: 'track' + (a.rsi == null ? ' range' : '') }, dot));
  }
  #topics() {
    const has = new Set(this.#data.items.filter(i => this.#shown(i)).map(i => i.topic));
    return h('div', { class: 'topics', role: 'group', 'aria-label': this.#t.topics }, ...(has.size > 1 ? ['all', ...TOPICS.filter(x => has.has(x))] : []).map(k => h('button', { 'data-k': 't-' + k, 'aria-pressed': String(this.#topic === k), onclick: () => { this.#topic = k; this.#page(); } }, this.#t[k])));
  }
  #list() {
    const box = h('div'), day = ts => new Date(ts).toDateString(), now = this.hasAttribute('static') ? this.#data.updatedAt : Date.now(); let cur, ul;
    for (const i of this.#data.items.filter(i => this.#shown(i) && (this.#topic === 'all' || i.topic === this.#topic))) {
      if (day(i.ts) !== cur) { cur = day(i.ts); box.append(h('h3', { class: 'day' }, cur === day(now) ? this.#t.today : cur === day(now - 864e5) ? this.#t.yesterday : this.#date(i.ts)), ul = h('ul')); }
      ul.append(h('li', { class: this.#fresh.has(i.id) ? 'fresh' : '' }, this.#link(i, {}, this.#figure(i, 'fig'), h('div', { class: 'meta' }, h('bdi', {}, i.source + (i.also?.length ? ` +${i.also.length}` : '')), h('time', { datetime: new Date(i.ts).toISOString() }, this.#clock(i.ts))),
        this.#lang !== 'en' && i.he && h('p', { class: 'he', lang: 'he' }, glue(i.he)), this.#lang !== 'he' && i.en && h('p', { class: 'en', lang: 'en' }, i.en))));
    }
    if (!ul) box.append(h('p', { class: 'note' }, this.#t.empty)); return box;
  }
}
const CSS_escape = v => window.CSS?.escape ? window.CSS.escape(v) : v;
if (!customElements.get('econ-pulse')) customElements.define('econ-pulse', EconPulse);
