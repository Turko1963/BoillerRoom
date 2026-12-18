// The EA cannot be compiled here (MetaEditor is Windows only), so this catches what broke a build before: an unclosed
// string, unbalanced brackets, a call to an undeclared function name of ours, a version that does not match.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../mt4/BackStageBridge.mq4', import.meta.url), 'utf8');
// the code with strings and comments blanked out, keeping line numbers; throws on a string left open at the end of a line
function strip(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    let r = '', inS = false, inC = false;
    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (inS) { if (c === '\\') j++; else if (c === '"') { inS = false; r += '""'; } continue; }
      if (c === '/' && line[j + 1] === '/') break;
      if (c === '"') { inS = true; continue; }
      if (c === "'") { const e = line.indexOf("'", j + (line[j + 1] === '\\' ? 3 : 2)); r += '0'; j = e; continue; }
      r += c;
    }
    if (inS) throw new Error(`line ${i + 1}: a string is not closed`);
    out.push(r);
  });
  return out.join('\n');
}

test('the EA: strings closed, brackets balanced', () => {
  const code = strip(src);
  const pairs = { ')': '(', ']': '[', '}': '{' }, st = [];
  code.split('\n').forEach((line, i) => { for (const c of line) {
    if ('([{'.includes(c)) st.push([c, i + 1]);
    else if (pairs[c]) { const t = st.pop(); assert.ok(t && t[0] === pairs[c], `line ${i + 1}: '${c}' does not close '${t?.[0]}' from line ${t?.[1]}`); }
  } });
  assert.deepEqual(st, [], 'every bracket is closed');
  // no operator followed directly by a comma or another "+": the broken line of 1.07 had "+ ,"
  code.split('\n').forEach((l, i) => assert.ok(!/(^|[^+])\+\s*[,;)]/.test(l), `line ${i + 1}: "+" with nothing after it`));
});

test('the EA: every function of ours that is called is defined, and the version is the same in both places', () => {
  const code = strip(src);
  const defined = new Set([...code.matchAll(/^\s*(?:void|bool|int|long|double|string|datetime)\s+([A-Z]\w*)\s*\(/gm)].map(m => m[1]));
  const called = new Set([...code.matchAll(/\b([A-Z][A-Za-z0-9]*)\s*\(/g)].map(m => m[1]));
  // MQL4's own functions start with a capital too: these are ours by name (defined in this file)
  const ours = ['JsonGet', 'JsonObj', 'JsonObjs', 'JsonStrings', 'Post', 'Hello', 'Manage', 'Managed', 'Process', 'Refuse', 'Protect', 'Positions', 'Closed', 'Spec', 'Sub', 'Guard', 'Reconcile', 'JWrite', 'JRead', 'SWrite', 'SRead', 'FindOrder', 'OnGrid', 'TradeMode', 'ExecMode', 'TypeName', 'Outcome', 'Offset', 'KillFile', 'ReadKeys', 'HmacSha256', 'Caps', 'Bars2', 'Fetch', 'Catalog', 'DayStart', 'PendingSweep', 'UWrite', 'URead'];
  for (const f of ours) if (called.has(f)) assert.ok(defined.has(f), `${f}() is called but not defined`);
  const v = /#property version\s+"([\d.]+)"/.exec(src)[1];
  assert.match(src, new RegExp(`eaVersion\\\\":\\\\"${v.replace('.', '\\.')}\\\\"`), 'eaVersion in hello matches #property version');
});
