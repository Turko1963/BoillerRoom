// The hourly watchdog's verdict (scripts/watchdog.mjs gathers the facts, cron runs it). Pure: facts in, checks and the
// actions to take out. It restarts only what is down; it never restarts a running tunnel (a restart changes its URL, and
// the EA would lose the server) and never touches orders, live execution, the kill switch or the auto-trader.
export const WATCH = { eaMaxAgeSec: 300, diskMinMb: 1024, keepHourly: 24, keepDailyDays: 14 };

/**
 * facts: { pm2: [{ name, status, restarts }], app: { status } | null (no answer), tunnel: { url, status } | null,
 *   terminal: the EA's last report, mt4: { live, kill }, auto: { on }, day: auto.day, diskMb, backup: { file, mb } | { error }, now }
 */
export function assess(f) {
  const checks = [], actions = [], c = (name, ok, detail) => checks.push({ name, ok, detail });
  for (const name of ['boiler-room', 'tunnel']) {
    const p = (f.pm2 || []).find(x => x.name === name);
    c(`process ${name}`, p?.status === 'online', p ? `${p.status}, ${p.restarts ?? '?'} restarts` : 'not in pm2');
    if (p?.status !== 'online') actions.push({ restart: name });
  }
  c('app answers', !!f.app, f.app ? `HTTP ${f.app.status} on /api/health` : 'no answer on localhost');
  if (!f.app && !actions.some(a => a.restart === 'boiler-room')) actions.push({ restart: 'boiler-room' });
  c('tunnel reachable', !!f.tunnel?.status, f.tunnel?.url ? `${f.tunnel.url}: ${f.tunnel.status ? 'HTTP ' + f.tunnel.status : 'no answer'}` : 'no tunnel URL in the tunnel log');
  const t = f.terminal, age = t?.seenAt ? Math.round((f.now - Date.parse(t.seenAt)) / 1000) : null;
  c('MT4 EA reporting', age != null && age <= WATCH.eaMaxAgeSec, t ? `last seen ${age} s ago, EA ${t.eaVersion || '?'}` : 'never seen');
  c('MT4 connected to Colmex', !!t?.connected && !!t?.terminalTradeAllowed, t ? `connected ${!!t.connected}, AutoTrading ${!!t.terminalTradeAllowed}` : 'n/a');
  c('MT4 reports open orders', Number.isFinite(t?.openOrders), Number.isFinite(t?.openOrders) ? `${t.openOrders} open (limit 10)` : 'EA older than 1.05: the auto-trader waits');
  c('live on, kill switch off', !!f.mt4?.live && !f.mt4?.kill, `live ${!!f.mt4?.live}, kill ${!!f.mt4?.kill}`);
  c('auto-trader on', !!f.auto?.on, f.auto?.on ? `on; today ${f.day?.trades?.length ?? 0} order(s)` : 'off');
  c('disk space', f.diskMb >= WATCH.diskMinMb, `${f.diskMb} MB free`);
  c('database backup', !!f.backup?.file, f.backup?.file ? `${f.backup.file} (${f.backup.mb} MB)` : `failed: ${f.backup?.error || '?'}`);
  return { at: new Date(f.now).toISOString(), ok: checks.every(x => x.ok), problems: checks.filter(x => !x.ok).map(x => `${x.name}: ${x.detail}`), checks, actions, tunnelUrl: f.tunnel?.url || null };
}

/** Which backups to delete: keep the last 24 hourly files, and the first file of each day for 14 days. names: boilerroom-YYYY-MM-DD-HH.db */
export function prune(names, now) {
  const re = /^boilerroom-(\d{4}-\d{2}-\d{2})-(\d{2})\.db$/, all = names.filter(n => re.test(n)).sort(), keep = new Set(all.slice(-WATCH.keepHourly));
  const firstOfDay = new Map(); for (const n of all) { const d = re.exec(n)[1]; if (!firstOfDay.has(d)) firstOfDay.set(d, n); }
  const cutoff = new Date(now - WATCH.keepDailyDays * 864e5).toISOString().slice(0, 10);
  for (const [d, n] of firstOfDay) if (d >= cutoff) keep.add(n);
  return all.filter(n => !keep.has(n));
}
