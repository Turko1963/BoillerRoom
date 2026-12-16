// The hourly watchdog (cron on the server, in the app folder): is everything up, is MT4 connected, back up the database.
//   npm run watchdog            check, restart what is down, back up, write data/watchdog.json (the room shows it)
// Crontab (as root):  17 * * * * cd /root/BoillerRoom && PATH=<node and pm2 dir>:$PATH npm run -s watchdog >> data/watchdog.log 2>&1
// It restarts only a process that is down (never a running tunnel: its URL would change). No secret is read or printed.
import { execSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { assess, prune } from '../server/engine/watchdog.js';

const DB = process.env.DB_PATH || 'data/boilerroom.db', OUT = process.env.WATCHDOG_FILE || 'data/watchdog.json', DIR = 'data/backups';
const PORT = parseInt(process.env.PORT, 10) || 3000, now = Date.now();
const sh = cmd => { try { return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 }); } catch { return ''; } };
const wait = ms => new Promise(r => setTimeout(r, ms));
const get = async (url, opts = {}) => { try { const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(10000) }); return { status: r.status }; } catch { return null; } };
const pm2 = () => { try { return JSON.parse(sh('pm2 jlist') || '[]').map(p => ({ name: p.name, status: p.pm2_env?.status, restarts: p.pm2_env?.restart_time })); } catch { return []; } };
const tunnelUrl = () => (sh('pm2 logs tunnel --lines 300 --nostream').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g) || []).at(-1) || null;

const facts = { now, pm2: pm2() };
facts.app = (await get(`http://127.0.0.1:${PORT}/api/health`)) || (await wait(10000), await get(`http://127.0.0.1:${PORT}/api/health`));
const url = tunnelUrl();
// the EA's own path without its token: a 401 from the app means the tunnel and the app both answer
facts.tunnel = { url, status: url ? (await get(`${url}/api/mt4/ea/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))?.status ?? null : null };
try { const s = statfsSync('.'); facts.diskMb = Math.round(s.bavail * s.bsize / 1048576); } catch { facts.diskMb = null; }
// the database: settings read, then a consistent copy (VACUUM INTO works while the app writes, under WAL)
try {
  const db = new DatabaseSync(DB); db.exec('PRAGMA busy_timeout = 10000');
  const S = k => { const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value; return v == null ? null : JSON.parse(v); };
  const t = S('mt4.terminal'); facts.terminal = t && { seenAt: t.seenAt, connected: t.connected, terminalTradeAllowed: t.terminalTradeAllowed, eaVersion: t.eaVersion, openOrders: t.openOrders };
  facts.mt4 = { live: S('mt4.live')?.on === true, kill: S('mt4.kill')?.on === true }; facts.auto = S('auto'); facts.day = S('auto.day');
  mkdirSync(DIR, { recursive: true });
  const d = new Date(now), name = `boilerroom-${d.toISOString().slice(0, 10)}-${String(d.getUTCHours()).padStart(2, '0')}.db`, file = `${DIR}/${name}`;
  rmSync(file, { force: true }); db.exec(`VACUUM INTO '${file}'`); db.close();
  facts.backup = { file, mb: +(statSync(file).size / 1048576).toFixed(1) };
  for (const old of prune(readdirSync(DIR), now)) rmSync(`${DIR}/${old}`, { force: true });
} catch (e) { facts.backup = { error: String(e.message).slice(0, 160) }; }

const r = assess(facts), done = [];
for (const a of r.actions) { sh(`pm2 restart ${a.restart}`); done.push(`restarted ${a.restart}`); }
if (r.actions.some(a => a.restart === 'tunnel')) { await wait(15000); r.tunnelUrl = tunnelUrl(); done.push(`the tunnel's URL is now ${r.tunnelUrl}: put it in the EA's BackStageUrl and in MT4's WebRequest list`); }
r.done = done;
writeFileSync(OUT, JSON.stringify(r, null, 2));
console.log(`[watchdog] ${r.at} ${r.ok ? 'all good' : 'PROBLEMS: ' + r.problems.join(' | ')}${done.length ? ' | ' + done.join('; ') : ''}`);
process.exitCode = r.ok ? 0 : 1;
