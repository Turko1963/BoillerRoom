// The room's script is one inline block with no build step: a syntax error there breaks the whole page, so compile it here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('every inline script in the room and the public page compiles', () => {
  for (const f of ['../server/views/room.html', '../public/index.html']) {
    const html = readFileSync(new URL(f, import.meta.url), 'utf8'), scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    assert.ok(scripts.length, f);
    scripts.forEach((code, i) => assert.doesNotThrow(() => new vm.Script(code, { filename: `${f} script ${i + 1}` }), `${f} script ${i + 1}`));
  }
  for (const f of ['../public/i18n.js', '../public/watch.js']) assert.doesNotThrow(() => new vm.Script(readFileSync(new URL(f, import.meta.url), 'utf8')), f);
});
