// The economy screen (Econ Pulse) mounted inside our app: routes, guards and the room's button.
// The real Econ Pulse server polls the network, so every test here uses a fake handler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../server/app.js';
import { openStore } from '../server/store/db.js';
import * as demo from '../server/market/demo.js';
import { withFeatures } from '../server/features.js';

/** A stand-in for createEconPulse(): answers the same paths, records what it was asked for. */
function fakeEcon() {
  const seen = [];
  return {
    seen,
    handler(req, res, next) {
      const path = req.originalUrl ?? req.url;
      seen.push(path);
      if (path.startsWith('/api/econ/')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, path })); }
      if (path === '/focus.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end('<econ-pulse view="focus">'); }
      if (path === '/econ-pulse.js' || path === '/button.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); return res.end('export {}'); }
      if (path.startsWith('/fonts/')) { res.writeHead(200, { 'content-type': 'font/woff2' }); return res.end('woff'); }
      return next ? next() : res.end();
    }
  };
}

const appWith = (econ, opts = {}) => createApp({ store: openStore(':memory:'), market: demo, openRoom: true, econ, ...opts });
const get = async (app, path, headers) => {
  const srv = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { headers, redirect: 'manual' });
    return { status: r.status, type: r.headers.get('content-type') || '', body: await r.text() };
  } finally { srv.close(); }
};

test('the economy screen, its data and its files are served', async () => {
  const econ = fakeEcon(), app = appWith(econ);

  const feed = await get(app, '/api/econ/feed');
  assert.equal(feed.status, 200);
  assert.equal(JSON.parse(feed.body).path, '/api/econ/feed', 'the handler gets the full path, not a stripped one');

  const page = await get(app, '/economy');
  assert.equal(page.status, 200);
  assert.match(page.body, /<econ-pulse /, 'the component is on the page');
  assert.match(page.body, /href="\/room"/, 'and a way back to the room');
  assert.match(page.body, /src="\/econ-pulse\.js"/);

  for (const p of ['/focus.html', '/econ-pulse.js', '/button.js', '/fonts/x.woff2']) {
    assert.equal((await get(app, p)).status, 200, p);
  }
});

test('the /api router still answers everything else, and unknown econ paths 404', async () => {
  const app = appWith(fakeEcon());
  assert.equal((await get(app, '/api/health')).status, 200, '/api/econ must not swallow the rest of the API');
  assert.equal((await get(app, '/api/nope')).status, 404);
});

test('the public gate page is ours, not the widget\'s', async () => {
  const app = appWith(fakeEcon());
  for (const p of ['/', '/index.html']) {
    const r = await get(app, p);
    assert.equal(r.status, 200);
    assert.match(r.body, /BackStage/i, `${p} is the BackStage gate`);
    assert.doesNotMatch(r.body, /<econ-pulse[ >]/, `${p} must not be the economy screen`);
  }
});

test('without a session the data and the screen are refused', async () => {
  const store = openStore(':memory:');
  const app = createApp({ store, market: demo, code: '123456', econ: fakeEcon() });
  assert.equal((await get(app, '/api/econ/feed')).status, 401, 'the feed needs a session');
  const page = await get(app, '/economy');
  assert.ok(page.status === 302 || page.status === 401, `the screen needs a session (got ${page.status})`);
});

test('the economy screen does not spend the room\'s one page load', async () => {
  // A code opens the room once (auth.js: pageGuard). Opening the economy screen must not use that up,
  // or the room would be thrown back to the intro: the bug the owner hit on the first day.
  const store = openStore(':memory:'), app = createApp({ store, market: demo, code: '123456', econ: fakeEcon() });
  const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const unlock = await fetch(base + '/api/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: '123456' }) });
    assert.equal(unlock.status, 200);
    const cookie = unlock.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const go = p => fetch(base + p, { headers: { cookie }, redirect: 'manual' });

    for (let i = 0; i < 3; i++) {
      assert.equal((await go('/economy')).status, 200, `the screen opens every time (try ${i + 1})`);
      assert.equal((await go('/focus.html')).status, 200, 'and so does the second screen');
      assert.equal((await go('/api/econ/feed')).status, 200, 'and its data keeps answering');
    }
    // the session is still whole: the room has not been opened yet, so it still opens
    assert.equal((await go('/room')).status, 200, 'the room still opens after the economy screen');
  } finally { srv.close(); store.close(); }
});

test('with no econ server mounted, nothing of it is served', async () => {
  const app = appWith(null);
  assert.equal((await get(app, '/economy')).status, 404);
  assert.equal((await get(app, '/api/econ/feed')).status, 404);
});

test('the room carries the button, the gate never does', () => {
  const room = withFeatures(readFileSync(new URL('../server/views/room.html', import.meta.url), 'utf8'), 'room');
  assert.match(room, /<econ-pulse-button[^>]*href="\/economy"/, 'the button is in the room header');
  assert.match(room, /src="\/button\.js/, 'and its script is added');
  assert.ok(room.indexOf('/button.js') < room.lastIndexOf('</body>'), 'the script is inside the body');

  const gate = withFeatures(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), 'gate');
  assert.doesNotMatch(gate, /econ-pulse/, 'the public page stays clean');
});
