/* The economy screen inside the room.
   A code opens the room for one page load only (auth.js: pageGuard), so leaving the room for another
   page ends the session. The header button therefore never navigates: it opens the screen in a frame
   over the room, and closing it leaves the room exactly as it was. */
(function () {
  var btn = document.getElementById('econbtn');
  if (!btn) return;
  btn.hidden = false;
  btn.style.setProperty('--epb-bg', '#1b2a3f');
  btn.style.setProperty('--epb-ink', '#e8f0fb');
  btn.style.setProperty('--epb-hot', '#ffd27a');

  var css = '.econ-wrap{position:fixed;inset:0;z-index:9999;background:#1d0b2b;animation:econ-in .18s ease-out}'
    + '.econ-wrap iframe{width:100%;height:100%;border:0;display:block}'
    + '.econ-x{position:fixed;top:14px;right:14px;z-index:10000;width:46px;height:46px;border-radius:50%;'
    + 'border:1px solid rgba(255,255,255,.22);background:rgba(27,16,48,.82);color:#f6effa;font:300 27px/1 system-ui,sans-serif;'
    + 'cursor:pointer;-webkit-backdrop-filter:blur(7px);backdrop-filter:blur(7px)}'
    + '.econ-x:hover{background:rgba(58,26,85,.92)}.econ-x:focus-visible{outline:3px solid #ffd27a;outline-offset:2px}'
    + '@keyframes econ-in{from{opacity:0}to{opacity:1}}'
    + '@media(prefers-reduced-motion:reduce){.econ-wrap{animation:none}}';
  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  var wrap = null;
  function close() {
    if (!wrap) return;
    wrap.remove(); wrap = null;
    document.documentElement.style.overflow = '';
    try { btn.focus(); } catch (e) { /* nothing focusable */ }
  }
  function open() {
    if (wrap) return;
    wrap = document.createElement('div');
    wrap.className = 'econ-wrap';
    var f = document.createElement('iframe');
    f.src = '/economy';
    f.title = 'Economy';
    f.setAttribute('allow', 'fullscreen');
    f.setAttribute('allowfullscreen', '');
    var x = document.createElement('button');
    x.type = 'button';
    x.className = 'econ-x';
    x.innerHTML = '&times;';
    x.setAttribute('aria-label', 'Close the economy screen');
    x.addEventListener('click', close);
    wrap.appendChild(f); wrap.appendChild(x);
    document.body.appendChild(wrap);
    document.documentElement.style.overflow = 'hidden';
  }

  // the button asks to navigate: we open it in place instead
  btn.addEventListener('econ-enter', function (e) { e.preventDefault(); open(); });
  addEventListener('keydown', function (e) { if (e.key === 'Escape' && wrap) close(); });
  addEventListener('message', function (e) { if (e.data === 'econ-close') close(); });
})();
