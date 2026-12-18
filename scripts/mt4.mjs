// The MT4 bridge, from the server's terminal (in the app folder). Only the owner, at the server, turns live execution on.
//   npm run mt4 -- status
//   npm run mt4 -- keys                              new EA token and ticket key: written to .env, shown ONCE for the EA's keys file
//   npm run mt4 -- allow <login> <server>            the only account and server an order may go to (repeat to add)
//   npm run mt4 -- disallow <login> <server>
//   npm run mt4 -- map <TICKER> <MT4 symbol>         e.g. map XOM XOM.US, after checking the symbol in the terminal
//   npm run mt4 -- map-colmex                        map every Colmex US and Tel Aviv share the owner listed (keeps existing mappings)
//   npm run mt4 -- search <TICKER>                   ask the EA to list the terminal's symbols that contain TICKER
//   npm run mt4 -- risk <pct>                        risk per order, % of equity (0.1 to 1)
//   npm run mt4 -- commission <pct a side> "<source>"   Colmex's commission, for the scanner's cost line (off to clear)
//   npm run mt4 -- live on "<how the broker approved it>"   live execution ON (asks you to type the account number)
//   npm run mt4 -- live off
//   npm run mt4 -- kill on | kill off                the kill switch: no new submissions; existing orders untouched
//   npm run mt4 -- tickets                           the latest tickets and their state
//   npm run mt4 -- auto on "<decision>" | auto off | auto   automatic trading (limits in server/engine/autotrade.js)
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { openStore } from '../server/store/db.js';
import { createMt4Bridge, MT4 } from '../server/broker/mt4.js';
import { AUTO } from '../server/engine/autotrade.js';

const store = openStore(process.env.DB_PATH || 'data/boilerroom.db');
const [cmd, a, b, ...rest] = process.argv.slice(2);
const set = (k, v) => store.setSetting(k, v), get = k => store.setting(k);
try {
  if (cmd === 'status') {
    const t = get('mt4.terminal');
    console.log(JSON.stringify({ bridge: process.env.MT4_BRIDGE === 'on' ? 'on' : 'off (MT4_BRIDGE=on in .env)', keys: !!(process.env.MT4_EA_TOKEN && process.env.MT4_TICKET_KEY),
      live: get('mt4.live') || { on: false }, kill: get('mt4.kill') || { on: false }, allowlist: get('mt4.allowlist') || [], symbols: get('mt4.symbols') || {}, riskPct: get('mt4.riskPct') ?? MT4.riskPct.value,
      terminal: t && { login: t.login, server: t.server, company: t.company, currency: t.currency, seenAt: t.seenAt, connected: t.connected, tradeAllowed: t.tradeAllowed, expertEnabled: t.expertEnabled,
        terminalTradeAllowed: t.terminalTradeAllowed, liveInput: t.liveInput, eaVersion: t.eaVersion, specs: Object.keys(t.specs || {}), search: t.search } }, null, 2));
  } else if (cmd === 'keys') {
    // new keys, written straight into .env (old ones replaced), shown once for the EA's keys file; the app keeps only a hash of the token
    const tok = randomBytes(24).toString('hex'), key = randomBytes(32).toString('hex'), envPath = new URL('../.env', import.meta.url);
    const lines = (existsSync(envPath) ? readFileSync(envPath, 'utf8') : '').split('\n').filter(l => !/^(MT4_EA_TOKEN|MT4_TICKET_KEY|MT4_BRIDGE)=/.test(l));
    while (lines.length && lines.at(-1) === '') lines.pop();
    writeFileSync(envPath, [...lines, 'MT4_BRIDGE=on', `MT4_EA_TOKEN=${tok}`, `MT4_TICKET_KEY=${key}`, ''].join('\n'), { mode: 0o600 }); chmodSync(envPath, 0o600);
    console.log(`New keys written to .env. Now: pm2 restart boiler-room\n\nOn the MT4 computer, put exactly these two lines in Common\\Files\\BackStage\\keys.txt (replace the file's contents):\n\n${tok}\n${key}\n\nLeave BackStageToken and TicketKey empty in the EA's inputs. Shown only now: do not paste them in a chat, a ticket or a screenshot. Then type: clear`);
  } else if (cmd === 'allow' || cmd === 'disallow') {
    if (!/^\d{3,12}$/.test(a || '') || !b) throw new Error('usage: allow <login> <server> (the exact server name the terminal shows)');
    const L = (get('mt4.allowlist') || []).filter(x => !(x.login === a && x.server === b));
    set('mt4.allowlist', cmd === 'allow' ? [...L, { login: a, server: b, at: new Date().toISOString() }] : L); console.log(get('mt4.allowlist'));
  } else if (cmd === 'map-colmex') {
    // the Colmex names the owner read from his terminal (server/broker/colmex-symbols.json); a mapping already set is kept
    const c = JSON.parse(readFileSync(new URL('../server/broker/colmex-symbols.json', import.meta.url), 'utf8')), cur = get('mt4.symbols') || {};
    const add = Object.fromEntries(Object.entries({ ...c.us, ...c.tase }).filter(([k]) => !(k in cur)));
    set('mt4.symbols', { ...add, ...cur });
    console.log(`Mapped ${Object.keys(add).length} Colmex symbols (${Object.keys(cur).length} already set, kept). Every preview still checks the symbol and its price in the terminal.`);
  } else if (cmd === 'map') {
    if (!/^[A-Z0-9.\-]{1,12}$/.test(a || '') || !/^[\w.#&\-]{1,30}$/.test(b || '')) throw new Error('usage: map <TICKER> <MT4 symbol>');
    set('mt4.symbols', { ...(get('mt4.symbols') || {}), [a]: b }); console.log(get('mt4.symbols'));
  } else if (cmd === 'search') {
    if (!/^[A-Z0-9]{1,12}$/.test(a || '')) throw new Error('usage: search <TICKER>');
    set('mt4.search', [...new Set([...(get('mt4.search') || []), a])].slice(-20)); console.log('The EA will list matching symbols on its next report: npm run mt4 -- status');
  } else if (cmd === 'risk') {
    const v = Number(a); if (!(v >= MT4.riskPct.min && v <= MT4.riskPct.max)) throw new Error(`risk must be between ${MT4.riskPct.min} and ${MT4.riskPct.max}`);
    set('mt4.riskPct', v); console.log(`Risk per order: ${v}% of equity.`);
  } else if (cmd === 'commission') {
    if (a === 'off') { set('mt4.commission', null); console.log('Commission cleared: the scanner shows the spread only.'); }
    else { const v = Number(a), src = [b, ...rest].filter(Boolean).join(' ');
      if (!(v >= 0 && v <= 2) || src.length < 5) throw new Error('usage: commission <% of value a side, 0 to 2> "<where the number comes from>" | commission off');
      set('mt4.commission', { pctPerSide: v, source: src, at: new Date().toISOString() }); console.log(`Commission ${v}% a side (${src}): the scanner adds it to the spread.`); }
  } else if (cmd === 'kill') {
    if (a !== 'on' && a !== 'off') throw new Error('usage: kill on | kill off');
    set('mt4.kill', { on: a === 'on', at: new Date().toISOString(), by: 'owner (terminal)' }); console.log(`Kill switch ${a.toUpperCase()}. Existing orders and positions are not touched.`);
  } else if (cmd === 'live') {
    if (a === 'off') { set('mt4.live', { on: false, at: new Date().toISOString(), by: 'owner (terminal)' }); console.log('Live execution OFF: previews only.'); }
    else if (a === 'on') {
      const approval = [b, ...rest].join(' ').trim();
      if (approval.length < 10) throw new Error('usage: live on "<how and when the broker approved automated trading on this account>"');
      const allow = get('mt4.allowlist') || []; if (!allow.length) throw new Error('No account on the allowlist yet.');
      if (!process.stdin.isTTY) throw new Error('Run this in a terminal: you will be asked to type the account number.');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const typed = (await rl.question(`Live orders will go to ${allow.map(x => `${x.login} on ${x.server}`).join(', ')}.\nType the account number to turn live execution ON: `)).trim(); rl.close();
      if (!allow.some(x => x.login === typed)) throw new Error('Not turned on: the number does not match the allowlist.');
      set('mt4.live', { on: true, at: new Date().toISOString(), by: 'owner (terminal)', brokerApproval: approval, account: typed }); console.log('Live execution ON. Each order still needs its own approval in BackStage, and LiveTrading=true in the EA.');
    } else throw new Error('usage: live on "<broker approval>" | live off');
  } else if (cmd === 'bars') {
    // the broker's own candles from MT4 (EA 1.08): npm run mt4 -- bars <symbol> [tf minutes, default 1440] ; again after a poll to read them
    const br = createMt4Bridge({ store, secrets: {}, log: () => {} }), tf = +(b || 1440), got = br.bars(a, tf);
    if (got) console.log(JSON.stringify({ at: got.at, have: got.have, n: got.bars.length, last: got.bars.slice(-3) }));
    else console.log(JSON.stringify(br.wantBars({ symbol: a, tf, count: +(rest[0] || 300) })), '(asked; run again in a few seconds)');
  } else if (cmd === 'fetch') {
    // a Maya page through MT4 (EA 1.10): npm run mt4 -- fetch <url> ; then fetch show [id] after a poll
    const br = createMt4Bridge({ store, secrets: {}, log: () => {} });
    if (a === 'show') { const r = br.fetched(b); console.log(JSON.stringify(b && r ? { ...r, body: r.body.slice(0, 2000), size: r.body.length } : r, null, 1)); }
    else console.log(JSON.stringify(br.wantFetch(a)), '(asked; "fetch show <id>" after a few seconds)');
  } else if (cmd === 'catalog') {
    // every symbol Colmex offers (EA 1.08): npm run mt4 -- catalog [search]
    const br = createMt4Bridge({ store, secrets: {}, log: () => {} }), c = store.setting('mt4.catalog');
    if (!c || a === 'refresh') { console.log(JSON.stringify(br.wantCatalog()), '(asked; run again in a few seconds)'); }
    else { const q = (a || '').toUpperCase(), hit = c.symbols.filter(x => !q || (x.name + ' ' + x.description).toUpperCase().includes(q));
      console.log(JSON.stringify({ at: c.at, total: c.symbols.length, shown: Math.min(hit.length, 50), symbols: hit.slice(0, 50) }, null, 1)); }
  } else if (cmd === 'close' || cmd === 'stop' || cmd === 'target' || cmd === 'cancel') {
    // the owner's command for an open position: npm run mt4 -- close <broker ticket> | stop <ticket> <price> | target <ticket> <price> | cancel <pending ticket>
    if (!process.env.MT4_TICKET_KEY) { console.log('MT4_TICKET_KEY is not set here (run it where .env is loaded)'); process.exit(1); }
    const br = createMt4Bridge({ store, secrets: { ticketKey: process.env.MT4_TICKET_KEY } });
    console.log(JSON.stringify(br.command({ ticket: a, kind: cmd, level: b != null ? +b : null, why: 'the owner, from the terminal' })));
  } else if (cmd === 'learn') {
    const { budget } = await import('../server/engine/aibudget.js');
    console.log(JSON.stringify({ budget: budget(store), lessons: store.aiNotes('lesson', 10), chief: store.aiNotes('chief', 10), weekly: store.aiNotes('weekly', 2) }, null, 2));
  } else if (cmd === 'funnel') {
    const { funnelStats } = await import('../server/engine/funnel.js'), rows = store.funnelRows(a || '0000');
    console.log(JSON.stringify({ rows: rows.length, stats: funnelStats(rows) }, null, 2));
  } else if (cmd === 'brake') {
    // the account's brake and ladder (server/engine/throttle.js): brake | brake reset (the peak counts from today) | brake ladder on|off
    if (a === 'reset') { set('throttle.since', new Date().toISOString().slice(0, 10)); console.log('The equity peak is counted from today.'); }
    else if (a === 'ladder' && (b === 'on' || b === 'off')) { set('throttle.ladder', { on: b === 'on', at: new Date().toISOString(), by: 'owner (terminal)' }); console.log(`The risk ladder is ${b.toUpperCase()}.`); }
    else console.log(JSON.stringify({ state: get('throttle.state') || null, since: get('throttle.since') || null, ladder: get('throttle.ladder') || { on: false } }, null, 2));
  } else if (cmd === 'auto') {
    // the auto-trader (server/engine/autotrade.js): its limits are in code; this only turns it on or off
    if (a === 'off') { set('auto', { on: false, at: new Date().toISOString(), by: 'owner (terminal)' }); console.log('Automatic trading OFF. Open positions are not touched.'); }
    else if (a === 'on') { const why = [b, ...rest].join(' ').trim(); if (why.length < 10) throw new Error('usage: auto on "<the owner\'s decision: when and how>"');
      if (!get('auto.trial')) set('auto.trial', { start: new Date().toISOString(), equity: get('mt4.terminal')?.equity ?? null });
      set('auto', { on: true, at: new Date().toISOString(), by: 'owner (terminal)', decision: why }); console.log(`Automatic trading ON. Limits: ${Object.entries(AUTO).map(([k, v]) => `${k} ${typeof v.value === 'object' ? JSON.stringify(v.value) : v.value}`).join(', ')}. Live execution and the kill switch still apply.`); }
    else console.log(JSON.stringify({ auto: get('auto') || { on: false }, day: get('auto.day') || null, log: (get('auto.log') || []).slice(-15), limits: Object.fromEntries(Object.entries(AUTO).map(([k, v]) => [k, v.value])) }, null, 2));
  } else if (cmd === 'tickets') {
    const bridge = createMt4Bridge({ store, secrets: { eaToken: 'x', ticketKey: 'x' }, log: () => {} });
    for (const id of store.mt4Tickets(20)) { const s = bridge.status(id); console.log(`${id} ${s.state.padEnd(12)} ${s.order.side} ${s.order.lots} ${s.order.symbol} approved ${s.approvedAt} by ${s.approvedBy}${s.broker ? ` broker #${s.broker.ticket ?? '?'} ${s.broker.price ?? ''} ${s.broker.error ? 'error ' + s.broker.error : ''}` : ''}`); }
  } else console.log('usage: status | keys | allow | disallow | map | map-colmex | search | risk | commission | live on|off | kill on|off | auto on|off | tickets');
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { store.close(); }
