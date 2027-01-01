// Persistence: every round the room runs, and every ticket you approve
// (paper trading only, nothing is sent to a broker).
// Uses node:sqlite, built into Node 22.13+, so there is nothing to install.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hashOf } from '../engine/predictions.js';
// the signal chain covers these fields (the same as server/engine/signals.js chainRow)
const sigRow = r => ({ createdAt: r.createdAt, symbol: r.symbol, rule: r.rule, ruleHash: r.ruleHash, side: r.side, allowed: !!r.allowed, regime: r.regime, candleDate: r.candleDate, price: r.price, benchmark: r.benchmark || null, horizon: r.horizon, why: r.why || null });
const sigHash = hashOf;
const camel = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), v]));
const sigOut = s => ({ id: s.id, createdAt: s.created_at, universe: s.universe, market: s.market, symbol: s.symbol, rule: s.rule, ruleHash: s.rule_hash, side: s.side, allowed: !!s.allowed, regime: s.regime,
  candleDate: s.candle_date, price: s.price, priceAsOf: s.price_as_of, source: s.source, currency: s.currency, benchmark: s.benchmark, horizon: s.horizon, why: s.why, prevHash: s.prev_hash, hash: s.hash,
  ...(s.status !== undefined ? { status: s.status, exitDate: s.exit_date, ret: s.ret, benchRet: s.bench_ret, excess: s.excess, cost: s.cost, worst: s.worst } : {}) });

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS rounds (
      id          TEXT PRIMARY KEY,
      created_at  TEXT NOT NULL,
      brief       TEXT NOT NULL,
      mode        TEXT NOT NULL,
      ticker      TEXT NOT NULL,
      call        TEXT NOT NULL,
      conviction  INTEGER NOT NULL,
      data        TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS rounds_created ON rounds(created_at DESC);
    CREATE TABLE IF NOT EXISTS orders (
      id          TEXT PRIMARY KEY,
      round_id    TEXT NOT NULL UNIQUE REFERENCES rounds(id),
      created_at  TEXT NOT NULL,
      ticker      TEXT NOT NULL,
      side        TEXT NOT NULL,
      size_pct    REAL NOT NULL,
      leverage    REAL NOT NULL,
      entry       REAL NOT NULL,
      stop        REAL NOT NULL,
      target      REAL NOT NULL,
      avg_price   REAL NOT NULL,
      fills       TEXT NOT NULL,
      status      TEXT NOT NULL
    );
    -- members' sessions (only a hash of the token is stored)
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash  TEXT PRIMARY KEY,
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL,
      ip          TEXT
    );
    -- graded calls: how each round turned out once its holding period passed
    CREATE TABLE IF NOT EXISTS outcomes (
      round_id     TEXT PRIMARY KEY REFERENCES rounds(id),
      evaluated_at TEXT NOT NULL,
      mode         TEXT NOT NULL,
      ret          REAL NOT NULL,
      call         TEXT NOT NULL,
      call_right   INTEGER NOT NULL,
      desks        TEXT NOT NULL
    );
    -- members with their own code (scrypt hash with a salt; the code itself is never stored)
    CREATE TABLE IF NOT EXISTS members (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      role        TEXT NOT NULL,
      salt        TEXT NOT NULL,
      code_hash   TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      disabled    INTEGER NOT NULL DEFAULT 0
    );
    -- volatility watches: a browser holds the key, only its hash is stored; it keeps working after logout
    CREATE TABLE IF NOT EXISTS watches (
      token_hash  TEXT PRIMARY KEY,
      symbol      TEXT NOT NULL,
      created_at  INTEGER NOT NULL
    );
    -- the broker link (cTrader): settings and the OAuth tokens (encrypted with a key from the app secret)
    CREATE TABLE IF NOT EXISTS broker_kv (
      key         TEXT PRIMARY KEY,
      value       TEXT NOT NULL
    );
    -- orders sent to the broker, and the plan the position manager follows for each
    CREATE TABLE IF NOT EXISTS broker_orders (
      id          TEXT PRIMARY KEY,
      round_id    TEXT,
      created_at  INTEGER NOT NULL,
      member      TEXT,
      ticker      TEXT NOT NULL,
      symbol_id   INTEGER NOT NULL,
      symbol_name TEXT,
      side        TEXT NOT NULL,
      volume      INTEGER NOT NULL,
      entry       REAL NOT NULL,
      stop        REAL NOT NULL,
      target      REAL,
      risk        REAL NOT NULL,
      position_id INTEGER,
      status      TEXT NOT NULL,
      plan        TEXT NOT NULL,
      closed_at   INTEGER,
      pnl         REAL
    );
    -- what the broker link did, newest last (fills, stop moves, closes): the room shows these as toasts
    CREATE TABLE IF NOT EXISTS broker_log (
      ts          INTEGER NOT NULL,
      order_id    TEXT,
      kind        TEXT NOT NULL,
      text        TEXT NOT NULL
    );
    -- translated sentences (Hebrew rounds), by a hash of the English text, so a sentence is translated once
    CREATE TABLE IF NOT EXISTS translations (
      lang        TEXT NOT NULL,
      src_hash    TEXT NOT NULL,
      text        TEXT NOT NULL,
      PRIMARY KEY (lang, src_hash)
    );
    -- the prediction log: every decision once, never edited (server/engine/predictions.js); each row chains to the one before
    CREATE TABLE IF NOT EXISTS predictions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      round_id    TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      version     TEXT,
      input       TEXT NOT NULL,
      output      TEXT NOT NULL,
      horizon     INTEGER NOT NULL,
      benchmark   TEXT NOT NULL,
      prev_hash   TEXT NOT NULL,
      hash        TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS predictions_no_update BEFORE UPDATE ON predictions BEGIN SELECT RAISE(ABORT, 'the prediction log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS predictions_no_delete BEFORE DELETE ON predictions BEGIN SELECT RAISE(ABORT, 'the prediction log is append-only'); END;
    -- notes on logged decisions, kept apart from the log and append-only like it: 'exclude' takes a decision out of the
    -- edge figures and the weight training (an acceptance check, not a real decision); the prediction itself is untouched
    CREATE TABLE IF NOT EXISTS prediction_annotations (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      round_id    TEXT NOT NULL,
      kind        TEXT NOT NULL,
      reason      TEXT NOT NULL,
      evidence    TEXT,
      by          TEXT,
      created_at  TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS annotations_no_update BEFORE UPDATE ON prediction_annotations BEGIN SELECT RAISE(ABORT, 'annotations are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS annotations_no_delete BEFORE DELETE ON prediction_annotations BEGIN SELECT RAISE(ABORT, 'annotations are append-only'); END;
    -- the signal log: every stage-1 setup, once per name, rule and session; append-only with a hash chain
    CREATE TABLE IF NOT EXISTS signals (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at  TEXT NOT NULL,
      universe    TEXT, market TEXT, symbol TEXT NOT NULL, rule TEXT NOT NULL, rule_hash TEXT NOT NULL, side TEXT NOT NULL,
      allowed     INTEGER NOT NULL, regime TEXT, candle_date TEXT NOT NULL, price REAL NOT NULL, price_as_of TEXT, source TEXT,
      currency    TEXT, benchmark TEXT, horizon INTEGER NOT NULL, why TEXT,
      prev_hash   TEXT NOT NULL, hash TEXT NOT NULL,
      UNIQUE (symbol, rule, candle_date)
    );
    CREATE TRIGGER IF NOT EXISTS signals_no_update BEFORE UPDATE ON signals BEGIN SELECT RAISE(ABORT, 'the signal log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS signals_no_delete BEFORE DELETE ON signals BEGIN SELECT RAISE(ABORT, 'the signal log is append-only'); END;
    -- what each signal did over its horizon: one row per signal, written once
    CREATE TABLE IF NOT EXISTS signal_outcomes (
      signal_id   INTEGER PRIMARY KEY,
      graded_at   TEXT NOT NULL, status TEXT NOT NULL, exit_date TEXT, exit_price REAL,
      ret REAL, bench_ret REAL, excess REAL, cost REAL, worst REAL
    );
    CREATE TRIGGER IF NOT EXISTS signal_outcomes_no_update BEFORE UPDATE ON signal_outcomes BEGIN SELECT RAISE(ABORT, 'signal outcomes are written once'); END;
    CREATE TRIGGER IF NOT EXISTS signal_outcomes_no_delete BEFORE DELETE ON signal_outcomes BEGIN SELECT RAISE(ABORT, 'signal outcomes are written once'); END;
    -- the paper account (server/engine/paper.js): every table append-only, every row tagged with its series (the frozen
    -- rules version it ran under). Positions are fills without an exit.
    CREATE TABLE IF NOT EXISTS paper_cash_flows (
      id INTEGER PRIMARY KEY AUTOINCREMENT, series TEXT NOT NULL, flow_date TEXT NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL, currency TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE (series, flow_date)
    );
    CREATE TABLE IF NOT EXISTS paper_fills (
      id INTEGER PRIMARY KEY AUTOINCREMENT, series TEXT NOT NULL, signal_id INTEGER NOT NULL UNIQUE, symbol TEXT NOT NULL, market TEXT NOT NULL, rule TEXT NOT NULL, side TEXT NOT NULL,
      signal_time TEXT NOT NULL, signal_price REAL NOT NULL, fill_date TEXT NOT NULL, fill_time TEXT NOT NULL, raw_price REAL NOT NULL, fill_price REAL NOT NULL,
      units REAL NOT NULL, lot REAL NOT NULL, currency TEXT NOT NULL, fx REAL NOT NULL, fx_source TEXT, atr REAL NOT NULL, stop REAL NOT NULL, target REAL NOT NULL,
      horizon INTEGER NOT NULL, risk_account REAL NOT NULL, notional_account REAL NOT NULL, commission REAL NOT NULL, commission_basis TEXT, slippage_bps REAL NOT NULL, slippage_cost REAL NOT NULL,
      cash_delta REAL NOT NULL, sector TEXT, benchmark TEXT, bench_open REAL, checks TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS paper_skips (
      id INTEGER PRIMARY KEY AUTOINCREMENT, series TEXT NOT NULL, signal_id INTEGER NOT NULL UNIQUE, symbol TEXT NOT NULL, skip_date TEXT, reason TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS paper_exits (
      id INTEGER PRIMARY KEY AUTOINCREMENT, series TEXT NOT NULL, fill_id INTEGER NOT NULL UNIQUE, exit_date TEXT NOT NULL, exit_time TEXT NOT NULL, reason TEXT NOT NULL,
      raw_price REAL NOT NULL, exit_price REAL NOT NULL, fx REAL NOT NULL, commission REAL NOT NULL, commission_basis TEXT, slippage_cost REAL NOT NULL, cash_delta REAL NOT NULL,
      pnl_gross REAL NOT NULL, pnl_net REAL NOT NULL, ret_net_pct REAL, bench_ret REAL, excess REAL, sessions INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS paper_snapshots (
      series TEXT NOT NULL, snap_date TEXT NOT NULL, rules_version TEXT NOT NULL, rules_hash TEXT NOT NULL, cash REAL NOT NULL, positions TEXT NOT NULL, equity REAL NOT NULL,
      commission_cum REAL NOT NULL, slippage_cum REAL NOT NULL, deposits REAL NOT NULL, flow_today REAL NOT NULL, spy REAL, ta35 REAL, created_at TEXT NOT NULL,
      PRIMARY KEY (series, snap_date)
    );
    -- the MT4 bridge (server/broker/mt4.js): previews (never executable), approved tickets (immutable, signed) and every
    -- step of a ticket (claimed, submitting, result, fill, reconciled, needs_review): all append-only; one of each step a ticket
    CREATE TABLE IF NOT EXISTS mt4_previews (
      id TEXT PRIMARY KEY, round_id TEXT NOT NULL, created_at TEXT NOT NULL, hash TEXT, ok INTEGER NOT NULL, body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mt4_tickets (
      id TEXT PRIMARY KEY, preview_id TEXT NOT NULL, round_id TEXT NOT NULL, created_at TEXT NOT NULL, approved_by TEXT NOT NULL,
      expires_at INTEGER NOT NULL, ord TEXT NOT NULL, signature TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mt4_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id TEXT NOT NULL, kind TEXT NOT NULL, instance TEXT, at TEXT NOT NULL, data TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS mt4_events_once ON mt4_events (ticket_id, kind) WHERE kind IN ('claimed', 'submitting', 'result', 'fill', 'needs_review', 'refused');
    -- small server settings (the engine's paper account and its limits)
    CREATE TABLE IF NOT EXISTS settings (
      key         TEXT PRIMARY KEY,
      value       TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    -- idempotency: a key the room sends with a brief, so the same request twice gives the same saved round
    CREATE TABLE IF NOT EXISTS round_keys (
      key         TEXT PRIMARY KEY,
      round_id    TEXT NOT NULL,
      created_at  INTEGER NOT NULL
    );
    -- the person's watch list (added to every scan) and the AI debates started from the scanner (the daily budget)
    CREATE TABLE IF NOT EXISTS watchlist (
      symbol      TEXT PRIMARY KEY,
      added_at    TEXT NOT NULL,
      note        TEXT
    );
    CREATE TABLE IF NOT EXISTS scan_debates (
      round_id    TEXT PRIMARY KEY,
      symbol      TEXT,
      brain       TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );
    -- the AI reviews of a scan (server/engine/scanreview.js): one row per review and one per pick, written once; each pick is
    -- graded 10 sessions later against its market's benchmark, so the reviewer earns a record like the brains
    CREATE TABLE IF NOT EXISTS scan_reviews (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at  TEXT NOT NULL, universe TEXT, model TEXT NOT NULL, summary TEXT, names INTEGER, usage TEXT, usd REAL, who TEXT
    );
    CREATE TRIGGER IF NOT EXISTS scan_reviews_no_update BEFORE UPDATE ON scan_reviews BEGIN SELECT RAISE(ABORT, 'scan reviews are written once'); END;
    CREATE TRIGGER IF NOT EXISTS scan_reviews_no_delete BEFORE DELETE ON scan_reviews BEGIN SELECT RAISE(ABORT, 'scan reviews are written once'); END;
    CREATE TABLE IF NOT EXISTS scan_review_picks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id   INTEGER NOT NULL, symbol TEXT NOT NULL, verdict TEXT NOT NULL, side TEXT NOT NULL, why TEXT, trap TEXT,
      price REAL, currency TEXT, market TEXT, benchmark TEXT, candle_date TEXT NOT NULL, horizon INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS scan_review_picks_no_update BEFORE UPDATE ON scan_review_picks BEGIN SELECT RAISE(ABORT, 'scan review picks are written once'); END;
    CREATE TRIGGER IF NOT EXISTS scan_review_picks_no_delete BEFORE DELETE ON scan_review_picks BEGIN SELECT RAISE(ABORT, 'scan review picks are written once'); END;
    CREATE TABLE IF NOT EXISTS scan_review_outcomes (
      pick_id     INTEGER PRIMARY KEY,
      graded_at   TEXT NOT NULL, status TEXT NOT NULL, exit_date TEXT, ret REAL, bench_ret REAL, excess REAL
    );
    CREATE TRIGGER IF NOT EXISTS scan_review_outcomes_no_update BEFORE UPDATE ON scan_review_outcomes BEGIN SELECT RAISE(ABORT, 'scan review outcomes are written once'); END;
    CREATE TRIGGER IF NOT EXISTS scan_review_outcomes_no_delete BEFORE DELETE ON scan_review_outcomes BEGIN SELECT RAISE(ABORT, 'scan review outcomes are written once'); END;
    -- the trial of the auto-trader: one equity reading a day from the MT4 terminal, and every closed trade the EA reports
    CREATE TABLE IF NOT EXISTS mt4_equity (
      date TEXT PRIMARY KEY, at TEXT NOT NULL, equity REAL, balance REAL
    );
    CREATE TABLE IF NOT EXISTS mt4_closed (
      ticket INTEGER PRIMARY KEY, seen_at TEXT NOT NULL, symbol TEXT NOT NULL, type TEXT, lots REAL, magic INTEGER, comment TEXT,
      open_time INTEGER, open_price REAL, close_time INTEGER, close_price REAL, sl REAL, tp REAL, profit REAL, swap REAL, commission REAL
    );
    CREATE TRIGGER IF NOT EXISTS mt4_equity_no_update BEFORE UPDATE ON mt4_equity BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TRIGGER IF NOT EXISTS mt4_equity_no_delete BEFORE DELETE ON mt4_equity BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TRIGGER IF NOT EXISTS mt4_closed_no_update BEFORE UPDATE ON mt4_closed BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TRIGGER IF NOT EXISTS mt4_closed_no_delete BEFORE DELETE ON mt4_closed BEGIN SELECT RAISE(ABORT, 'written once'); END;
    -- the auto-trader's funnel (the owner's decision, 2026-12-19): every name with an allowed setup, at each stage it reached,
    -- passed or dropped with the reason, graded 10 sessions later against its benchmark. Written once, never changed.
    CREATE TABLE IF NOT EXISTS ai_spend (
      id INTEGER PRIMARY KEY, at TEXT NOT NULL, purpose TEXT NOT NULL, ref TEXT, model TEXT, input INTEGER, output INTEGER, usd REAL NOT NULL);
    CREATE TRIGGER IF NOT EXISTS ai_spend_no_update BEFORE UPDATE ON ai_spend BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TRIGGER IF NOT EXISTS ai_spend_no_delete BEFORE DELETE ON ai_spend BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TABLE IF NOT EXISTS ai_notes (
      id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT, market TEXT, symbol TEXT, model TEXT, body TEXT NOT NULL, UNIQUE(kind, ref));
    CREATE TRIGGER IF NOT EXISTS ai_notes_no_update BEFORE UPDATE ON ai_notes BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TRIGGER IF NOT EXISTS ai_notes_no_delete BEFORE DELETE ON ai_notes BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TABLE IF NOT EXISTS auto_funnel (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, date TEXT NOT NULL, market TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL,
      stage TEXT NOT NULL, passed INTEGER NOT NULL, reason TEXT, price REAL NOT NULL, benchmark TEXT, UNIQUE (date, symbol, stage)
    );
    CREATE TABLE IF NOT EXISTS auto_funnel_outcomes (
      funnel_id INTEGER PRIMARY KEY, graded_at TEXT NOT NULL, status TEXT NOT NULL, exit_date TEXT, ret REAL, bench_ret REAL, excess REAL
    );
    CREATE TRIGGER IF NOT EXISTS auto_funnel_no_update BEFORE UPDATE ON auto_funnel BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TRIGGER IF NOT EXISTS auto_funnel_no_delete BEFORE DELETE ON auto_funnel BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TRIGGER IF NOT EXISTS auto_funnel_outcomes_no_update BEFORE UPDATE ON auto_funnel_outcomes BEGIN SELECT RAISE(ABORT, 'written once'); END;
    CREATE TRIGGER IF NOT EXISTS auto_funnel_outcomes_no_delete BEFORE DELETE ON auto_funnel_outcomes BEGIN SELECT RAISE(ABORT, 'written once'); END;
    -- every attempt at the members' code
    CREATE TABLE IF NOT EXISTS auth_attempts (
      ts          INTEGER NOT NULL,
      ip          TEXT,
      result      TEXT NOT NULL
    );
  `);

  // older databases: add the column that records whether the room page was already opened
  try { db.exec('ALTER TABLE sessions ADD COLUMN room_opened INTEGER NOT NULL DEFAULT 0'); } catch { /* already there */ }
  // graded at the decision's own horizon, against its benchmark, net of costs (server/engine/scoreboard.js)
  for (const col of ['horizon INTEGER', 'bench_ret REAL', 'excess REAL', 'conviction INTEGER', "status TEXT NOT NULL DEFAULT 'graded'"]) { try { db.exec(`ALTER TABLE outcomes ADD COLUMN ${col}`); } catch { /* already there */ } }
  // paper tables from before the rules were versioned (2026-12-02): rebuilt into the shape with a series, every row kept and
  // tagged as its own series 'paper-unversioned' (never counted under a frozen rules version)
  const cols = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name), OLD = "'paper-unversioned'";
  if (!cols('paper_snapshots').includes('series')) db.exec(`
    DROP TRIGGER IF EXISTS paper_snapshots_no_update; DROP TRIGGER IF EXISTS paper_snapshots_no_delete;
    ALTER TABLE paper_snapshots RENAME TO paper_snapshots_old;
    CREATE TABLE paper_snapshots (
      series TEXT NOT NULL, snap_date TEXT NOT NULL, rules_version TEXT NOT NULL, rules_hash TEXT NOT NULL, cash REAL NOT NULL, positions TEXT NOT NULL, equity REAL NOT NULL,
      commission_cum REAL NOT NULL, slippage_cum REAL NOT NULL, deposits REAL NOT NULL, flow_today REAL NOT NULL, spy REAL, ta35 REAL, created_at TEXT NOT NULL,
      PRIMARY KEY (series, snap_date));
    INSERT INTO paper_snapshots SELECT ${OLD}, snap_date, 'unversioned', 'unversioned', cash, positions, equity, equity_gross - equity, 0, deposits, flow_today, spy, ta35, created_at FROM paper_snapshots_old;
    DROP TABLE paper_snapshots_old;`);
  if (!cols('paper_cash_flows').includes('series')) db.exec(`
    DROP TRIGGER IF EXISTS paper_cash_flows_no_update; DROP TRIGGER IF EXISTS paper_cash_flows_no_delete;
    ALTER TABLE paper_cash_flows RENAME TO paper_cash_flows_old;
    CREATE TABLE paper_cash_flows (
      id INTEGER PRIMARY KEY AUTOINCREMENT, series TEXT NOT NULL, flow_date TEXT NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL, currency TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE (series, flow_date));
    INSERT INTO paper_cash_flows (series, flow_date, kind, amount, currency, created_at) SELECT ${OLD}, flow_date, kind, amount, currency, created_at FROM paper_cash_flows_old ORDER BY id;
    DROP TABLE paper_cash_flows_old;`);
  for (const t of ['paper_fills', 'paper_skips', 'paper_exits']) if (!cols(t).includes('series')) db.exec(`ALTER TABLE ${t} ADD COLUMN series TEXT NOT NULL DEFAULT ${OLD}`);
  for (const t of ['paper_fills', 'paper_exits']) if (!cols(t).includes('commission_basis')) db.exec(`ALTER TABLE ${t} ADD COLUMN commission_basis TEXT`);
  for (const t of ['paper_cash_flows', 'paper_fills', 'paper_skips', 'paper_exits', 'paper_snapshots', 'mt4_previews', 'mt4_tickets', 'mt4_events']) db.exec(`
    CREATE TRIGGER IF NOT EXISTS ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, 'the paper account is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, 'the paper account is append-only'); END;`);
  // which member opened the session (null: the shared code)
  try { db.exec('ALTER TABLE sessions ADD COLUMN member_id TEXT'); } catch { /* already there */ }

  const q = {
    insRound: db.prepare('INSERT INTO rounds (id, created_at, brief, mode, ticker, call, conviction, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    getRound: db.prepare('SELECT * FROM rounds WHERE id = ?'),
    listRounds: db.prepare('SELECT id, created_at, brief, mode, ticker, call, conviction FROM rounds ORDER BY created_at DESC LIMIT ?'),
    insOrder: db.prepare(`INSERT INTO orders (id, round_id, created_at, ticker, side, size_pct, leverage, entry, stop, target, avg_price, fills, status)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    orderByRound: db.prepare('SELECT * FROM orders WHERE round_id = ?'),
    listOrders: db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT ?')
  };

  const orderRow = o => o && ({
    id: o.id, roundId: o.round_id, createdAt: o.created_at, ticker: o.ticker, side: o.side,
    sizePct: o.size_pct, leverage: o.leverage, entry: o.entry, stop: o.stop, target: o.target,
    avgPrice: o.avg_price, fills: JSON.parse(o.fills), status: o.status
  });

  const brokerRow = o => o && ({
    id: o.id, roundId: o.round_id, createdAt: o.created_at, member: o.member, ticker: o.ticker, symbolId: o.symbol_id, symbolName: o.symbol_name, side: o.side,
    volume: o.volume, entry: o.entry, stop: o.stop, target: o.target, risk: o.risk, positionId: o.position_id, status: o.status, plan: JSON.parse(o.plan), closedAt: o.closed_at, pnl: o.pnl
  });

  return {
    // createdAt is passed only by tests that must sit in a known period (see SPLITS); normally it is now
    saveRound(c, at) {
      const id = randomUUID(), createdAt = at || new Date().toISOString();
      q.insRound.run(id, createdAt, c.brief, c.mode, c.tk || '', c.call, c.conv, JSON.stringify(c));
      return { id, createdAt };
    },
    getRound(id) {
      const r = q.getRound.get(id);
      return r && { id: r.id, createdAt: r.created_at, ...JSON.parse(r.data) };
    },
    listRounds(limit = 20) {
      return q.listRounds.all(limit).map(r => ({
        id: r.id, createdAt: r.created_at, brief: r.brief, mode: r.mode, ticker: r.ticker, call: r.call, conviction: r.conviction
      }));
    },
    saveOrder(o) {
      const id = randomUUID(), createdAt = new Date().toISOString();
      q.insOrder.run(id, o.roundId, createdAt, o.ticker, o.side, o.sizePct, o.leverage, o.entry, o.stop, o.target,
        o.avgPrice, JSON.stringify(o.fills), 'filled');
      return orderRow(q.orderByRound.get(o.roundId));
    },
    orderForRound: id => orderRow(q.orderByRound.get(id)),
    // sessions and code attempts (see server/auth.js)
    // one page load per code: the first /room load marks the session, a reload ends it
    markRoomOpened: hash => db.prepare('UPDATE sessions SET room_opened = 1 WHERE token_hash = ? AND room_opened = 0').run(hash).changes === 1,
    addSession: (hash, created, expires, ip, memberId = null) => db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at, ip, member_id) VALUES (?, ?, ?, ?, ?)').run(hash, created, expires, ip, memberId),
    getSession: (hash, now) => db.prepare(`SELECT s.*, m.name AS member_name, m.role AS member_role FROM sessions s LEFT JOIN members m ON m.id = s.member_id AND m.disabled = 0
      WHERE s.token_hash = ? AND s.expires_at > ? AND (s.member_id IS NULL OR m.id IS NOT NULL)`).get(hash, now),
    // members (server/auth.js; added with scripts/members.mjs)
    addMember: m => db.prepare('INSERT INTO members (id, name, role, salt, code_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(m.id, m.name, m.role, m.salt, m.codeHash, m.createdAt),
    activeMembers: () => db.prepare('SELECT * FROM members WHERE disabled = 0').all(),
    listMembers: () => db.prepare('SELECT id, name, role, created_at, disabled FROM members ORDER BY created_at').all(),
    setMember: (id, fields) => db.prepare('UPDATE members SET disabled = COALESCE(?, disabled), role = COALESCE(?, role) WHERE id = ?').run(fields.disabled ?? null, fields.role ?? null, id).changes > 0,
    // a new code for a member: their open sessions end too
    resetMemberCode: (id, salt, codeHash) => { db.prepare('UPDATE members SET salt = ?, code_hash = ?, disabled = 0 WHERE id = ?').run(salt, codeHash, id); db.prepare('DELETE FROM sessions WHERE member_id = ?').run(id); },
    dropSession: hash => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash),
    pruneSessions: now => db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now),
    // graded calls (see server/engine/scoreboard.js)
    roundsWithoutOutcome: () => db.prepare(`SELECT r.id, r.created_at, r.data FROM rounds r LEFT JOIN outcomes o ON o.round_id = r.id
      WHERE o.round_id IS NULL ORDER BY r.created_at LIMIT 2000`).all().map(r => ({ id: r.id, createdAt: r.created_at, ...JSON.parse(r.data) })),
    saveOutcome: o => db.prepare('INSERT OR REPLACE INTO outcomes (round_id, evaluated_at, mode, ret, call, call_right, desks, horizon, bench_ret, excess, conviction, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(o.roundId, o.evaluatedAt, o.mode, o.ret ?? 0, o.call, o.callRight ? 1 : 0, JSON.stringify(o.desks || {}), o.horizon ?? null, o.benchRet ?? null, o.excess ?? null, o.conviction ?? null, o.status || 'graded'),
    // calls that could not be graded (the asset has no prices any more): counted, never dropped
    ungradable: () => db.prepare("SELECT o.round_id AS roundId, r.ticker, r.created_at AS createdAt, o.evaluated_at AS evaluatedAt FROM outcomes o JOIN rounds r ON r.id = o.round_id WHERE o.status = 'no-data' ORDER BY o.evaluated_at DESC").all(),
    // brain: which brain made the call (rules, claude, gemini, both), read from the saved round
    listOutcomes: mode => db.prepare(`SELECT o.*, r.ticker, r.created_at AS round_created, json_extract(r.data, '$.brain.id') AS brain FROM outcomes o JOIN rounds r ON r.id = o.round_id WHERE o.status = 'graded' AND NOT EXISTS (SELECT 1 FROM prediction_annotations a WHERE a.round_id = o.round_id AND a.kind = 'exclude') ${mode ? 'AND o.mode = ?' : ''} ORDER BY o.evaluated_at DESC`)
      .all(...(mode ? [mode] : [])).map(o => ({ roundId: o.round_id, evaluatedAt: o.evaluated_at, mode: o.mode, ret: o.ret, call: o.call, callRight: !!o.call_right, desks: JSON.parse(o.desks), ticker: o.ticker, brain: o.brain || 'rules',
        horizon: o.horizon, benchRet: o.bench_ret, excess: o.excess, conviction: o.conviction, createdAt: o.round_created })),
    logAttempt: (ts, ip, result) => db.prepare('INSERT INTO auth_attempts (ts, ip, result) VALUES (?, ?, ?)').run(ts, ip, result),
    listOrders: (limit = 50) => q.listOrders.all(limit).map(orderRow),
    addWatch: (hash, symbol, now) => db.prepare('INSERT INTO watches (token_hash, symbol, created_at) VALUES (?, ?, ?)').run(hash, symbol, now),
    getWatch: hash => db.prepare('SELECT symbol, created_at FROM watches WHERE token_hash = ?').get(hash) || null,
    dropWatch: hash => db.prepare('DELETE FROM watches WHERE token_hash = ?').run(hash).changes > 0,
    // the broker link (server/broker/service.js)
    kvGet: key => db.prepare('SELECT value FROM broker_kv WHERE key = ?').get(key)?.value ?? null,
    kvSet: (key, value) => db.prepare('INSERT INTO broker_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value)),
    kvPrefix: prefix => db.prepare("SELECT key, value FROM broker_kv WHERE substr(key, 1, length(?)) = ?").all(prefix, prefix),
    kvDel: key => db.prepare('DELETE FROM broker_kv WHERE key = ?').run(key),
    addBrokerOrder: o => db.prepare(`INSERT INTO broker_orders (id, round_id, created_at, member, ticker, symbol_id, symbol_name, side, volume, entry, stop, target, risk, position_id, status, plan)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(o.id, o.roundId ?? null, o.createdAt, o.member ?? null, o.ticker, o.symbolId, o.symbolName ?? null, o.side, o.volume, o.entry, o.stop, o.target ?? null, o.risk, o.positionId ?? null, o.status, JSON.stringify(o.plan)),
    updateBrokerOrder: (id, f) => db.prepare(`UPDATE broker_orders SET volume = COALESCE(?, volume), stop = COALESCE(?, stop), status = COALESCE(?, status), plan = COALESCE(?, plan),
      closed_at = COALESCE(?, closed_at), pnl = COALESCE(?, pnl), position_id = COALESCE(?, position_id) WHERE id = ?`)
      .run(f.volume ?? null, f.stop ?? null, f.status ?? null, f.plan ? JSON.stringify(f.plan) : null, f.closedAt ?? null, f.pnl ?? null, f.positionId ?? null, id),
    listBrokerOrders: (status = null, limit = 200) => db.prepare(`SELECT * FROM broker_orders ${status ? 'WHERE status = ?' : ''} ORDER BY created_at DESC LIMIT ?`).all(...(status ? [status, limit] : [limit])).map(brokerRow),
    brokerOrderByRound: id => brokerRow(db.prepare("SELECT * FROM broker_orders WHERE round_id = ? AND status != 'rejected' ORDER BY created_at DESC LIMIT 1").get(id)),
    brokerLog: (ts, orderId, kind, text) => db.prepare('INSERT INTO broker_log (ts, order_id, kind, text) VALUES (?, ?, ?, ?)').run(ts, orderId ?? null, kind, text),
    listBrokerLog: (since = 0, limit = 50) => db.prepare('SELECT ts, order_id AS orderId, kind, text FROM broker_log WHERE ts > ? ORDER BY ts DESC, rowid DESC LIMIT ?').all(since, limit).reverse(),
    watchlist: () => db.prepare('SELECT symbol, added_at AS addedAt, note FROM watchlist ORDER BY added_at').all(),
    watch: (symbol, note = null) => db.prepare('INSERT OR REPLACE INTO watchlist (symbol, added_at, note) VALUES (?, ?, ?)').run(symbol, new Date().toISOString(), note),
    unwatch: symbol => db.prepare('DELETE FROM watchlist WHERE symbol = ?').run(symbol).changes > 0,
    logScanDebate: (roundId, symbol, brain) => db.prepare('INSERT OR IGNORE INTO scan_debates (round_id, symbol, brain, created_at) VALUES (?, ?, ?, ?)').run(roundId, symbol, brain, new Date().toISOString()),
    saveScanReview: (r, picks) => { const id = db.prepare('INSERT INTO scan_reviews (created_at, universe, model, summary, names, usage, usd, who) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(r.at, r.universe ?? null, r.model, r.summary ?? null, r.names ?? null, r.usage ? JSON.stringify(r.usage) : null, r.usd ?? null, r.who ?? null).lastInsertRowid;
      const ins = db.prepare('INSERT INTO scan_review_picks (review_id, symbol, verdict, side, why, trap, price, currency, market, benchmark, candle_date, horizon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const p of picks) ins.run(id, p.symbol, p.verdict, p.side, p.why ?? null, p.trap ?? null, p.price ?? null, p.currency ?? null, p.market ?? null, p.benchmark ?? null, p.candleDate, p.horizon);
      return Number(id); },
    scanReviewsSince: since => db.prepare('SELECT COUNT(*) AS n FROM scan_reviews WHERE created_at >= ?').get(since).n,
    scanReviewSpendSince: since => db.prepare('SELECT COALESCE(SUM(usd), 0) AS s FROM scan_reviews WHERE created_at >= ?').get(since).s,
    scanReviewPicks: () => db.prepare('SELECT p.id, p.review_id AS reviewId, p.symbol, p.verdict, p.side, p.price, p.benchmark, p.candle_date AS candleDate, p.horizon, r.model, o.status, o.ret, o.bench_ret AS benchRet, o.excess FROM scan_review_picks p JOIN scan_reviews r ON r.id = p.review_id LEFT JOIN scan_review_outcomes o ON o.pick_id = p.id ORDER BY p.id').all(),
    saveScanReviewOutcome: o => db.prepare('INSERT OR IGNORE INTO scan_review_outcomes (pick_id, graded_at, status, exit_date, ret, bench_ret, excess) VALUES (?, ?, ?, ?, ?, ?, ?)').run(o.pickId, o.gradedAt, o.status, o.exitDate ?? null, o.ret ?? null, o.benchRet ?? null, o.excess ?? null),
    scanDebatesSince: since => db.prepare("SELECT COUNT(*) AS n FROM scan_debates WHERE brain != 'rules' AND created_at >= ?").get(since).n,
    roundForKey: key => db.prepare('SELECT round_id FROM round_keys WHERE key = ?').get(key)?.round_id || null,
    keyRound: (key, roundId) => db.prepare('INSERT OR IGNORE INTO round_keys (key, round_id, created_at) VALUES (?, ?, ?)').run(key, roundId, Date.now()),
    // the prediction log: append only (the triggers above refuse UPDATE and DELETE)
    logPrediction(roundId, e) {
      const createdAt = new Date().toISOString(), input = JSON.stringify(e.input), output = JSON.stringify(e.output);
      const prev = db.prepare('SELECT hash FROM predictions ORDER BY id DESC LIMIT 1').get()?.hash || 'genesis';
      const hash = hashOf(prev, { roundId, createdAt, version: e.version, input, output, horizon: e.horizon, benchmark: e.benchmark });
      db.prepare('INSERT INTO predictions (round_id, created_at, version, input, output, horizon, benchmark, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(roundId, createdAt, e.version, input, output, e.horizon, e.benchmark, prev, hash);
      return { createdAt, hash };
    },
    // the signal log (server/engine/signals.js): a duplicate (same name, rule, session) is ignored, so the chain is untouched
    logSignal(r) {
      if (db.prepare('SELECT 1 FROM signals WHERE symbol = ? AND rule = ? AND candle_date = ?').get(r.symbol, r.rule, r.candleDate)) return false;
      const prev = db.prepare('SELECT hash FROM signals ORDER BY id DESC LIMIT 1').get()?.hash || 'genesis', hash = sigHash(prev, sigRow(r));
      db.prepare('INSERT INTO signals (created_at, universe, market, symbol, rule, rule_hash, side, allowed, regime, candle_date, price, price_as_of, source, currency, benchmark, horizon, why, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(r.createdAt, r.universe, r.market, r.symbol, r.rule, r.ruleHash, r.side, r.allowed ? 1 : 0, r.regime, r.candleDate, r.price, r.priceAsOf || null, r.source || null, r.currency || null, r.benchmark || null, r.horizon, r.why || null, prev, hash);
      return true;
    },
    signalCount: () => db.prepare('SELECT COUNT(*) AS n FROM signals').get().n,
    signalRows: () => db.prepare('SELECT * FROM signals ORDER BY id').all().map(sigOut),
    listSignals: (limit = 100) => db.prepare('SELECT s.*, o.status, o.exit_date, o.ret, o.bench_ret, o.excess, o.cost, o.worst FROM signals s LEFT JOIN signal_outcomes o ON o.signal_id = s.id ORDER BY s.id DESC LIMIT ?').all(limit).map(sigOut),
    gradedSignals: () => db.prepare('SELECT s.*, o.status, o.exit_date, o.ret, o.bench_ret, o.excess, o.cost, o.worst FROM signals s JOIN signal_outcomes o ON o.signal_id = s.id ORDER BY s.id').all().map(sigOut),
    ungradedSignals: before => db.prepare('SELECT s.* FROM signals s LEFT JOIN signal_outcomes o ON o.signal_id = s.id WHERE o.signal_id IS NULL AND s.candle_date <= ? ORDER BY s.id').all(before).map(sigOut),
    saveSignalOutcome: o => db.prepare('INSERT OR IGNORE INTO signal_outcomes (signal_id, graded_at, status, exit_date, exit_price, ret, bench_ret, excess, cost, worst) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(o.signalId, o.gradedAt, o.status, o.exitDate ?? null, o.exitPrice ?? null, o.ret ?? null, o.benchRet ?? null, o.excess ?? null, o.cost ?? null, o.worst ?? null),
    setting: key => { const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value; return v == null ? null : JSON.parse(v); },
    setSetting: (key, value) => db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(key, JSON.stringify(value), new Date().toISOString()),
    // the paper account: each insert is once only (a second one with the same key is ignored and returns false)
    paperFlow: f => db.prepare('INSERT OR IGNORE INTO paper_cash_flows (series, flow_date, kind, amount, currency, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(f.series, f.date, f.kind, f.amount, f.currency, new Date().toISOString()).changes > 0,
    paperFill: f => db.prepare(`INSERT OR IGNORE INTO paper_fills (series, signal_id, symbol, market, rule, side, signal_time, signal_price, fill_date, fill_time, raw_price, fill_price, units, lot, currency, fx, fx_source, atr, stop, target,
      horizon, risk_account, notional_account, commission, commission_basis, slippage_bps, slippage_cost, cash_delta, sector, benchmark, bench_open, checks, created_at) VALUES (${Array(33).fill('?').join(', ')})`)
      .run(f.series, f.signalId, f.symbol, f.market, f.rule, f.side, f.signalTime, f.signalPrice, f.fillDate, f.fillTime, f.rawPrice, f.fillPrice, f.units, f.lot, f.currency, f.fx, f.fxSource || null, f.atr, f.stop, f.target,
        f.horizon, f.riskAccount, f.notionalAccount, f.commission, f.commissionBasis || null, f.slippageBps, f.slippageCost, f.cashDelta, f.sector || null, f.benchmark || null, f.benchOpen ?? null, JSON.stringify(f.checks || []), new Date().toISOString()).changes > 0,
    paperSkip: s => db.prepare('INSERT OR IGNORE INTO paper_skips (series, signal_id, symbol, skip_date, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(s.series, s.signalId, s.symbol, s.date || null, s.reason, new Date().toISOString()).changes > 0,
    paperExit: e => db.prepare(`INSERT OR IGNORE INTO paper_exits (series, fill_id, exit_date, exit_time, reason, raw_price, exit_price, fx, commission, commission_basis, slippage_cost, cash_delta, pnl_gross, pnl_net, ret_net_pct, bench_ret, excess, sessions, created_at)
      VALUES (${Array(19).fill('?').join(', ')})`).run(e.series, e.fillId, e.exitDate, e.exitTime, e.reason, e.rawPrice, e.exitPrice, e.fx, e.commission, e.commissionBasis || null, e.slippageCost, e.cashDelta, e.pnlGross, e.pnlNet, e.retNetPct ?? null, e.benchRet ?? null, e.excess ?? null, e.sessions, new Date().toISOString()).changes > 0,
    paperSnapshot: s => db.prepare('INSERT OR IGNORE INTO paper_snapshots (series, snap_date, rules_version, rules_hash, cash, positions, equity, commission_cum, slippage_cum, deposits, flow_today, spy, ta35, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(s.series, s.date, s.rulesVersion, s.rulesHash, s.cash, JSON.stringify(s.positions), s.equity, s.commissionCum, s.slippageCum, s.deposits, s.flowToday, s.spy ?? null, s.ta35 ?? null, new Date().toISOString()).changes > 0,
    // read by series; with no series given, every row (a signal is traded by one series at most)
    paperFlows: (series = null) => db.prepare(`SELECT series, flow_date AS date, kind, amount, currency FROM paper_cash_flows ${series ? 'WHERE series = ?' : ''} ORDER BY flow_date`).all(...(series ? [series] : [])),
    paperFills: (series = null) => db.prepare(`SELECT * FROM paper_fills ${series ? 'WHERE series = ?' : ''} ORDER BY id`).all(...(series ? [series] : [])).map(f => ({ ...camel(f), checks: JSON.parse(f.checks || '[]') })),
    paperSkips: (series = null) => db.prepare(`SELECT * FROM paper_skips ${series ? 'WHERE series = ?' : ''} ORDER BY id`).all(...(series ? [series] : [])).map(camel),
    paperExits: (series = null) => db.prepare(`SELECT * FROM paper_exits ${series ? 'WHERE series = ?' : ''} ORDER BY id`).all(...(series ? [series] : [])).map(camel),
    paperSnapshots: (series = null) => db.prepare(`SELECT * FROM paper_snapshots ${series ? 'WHERE series = ?' : ''} ORDER BY snap_date`).all(...(series ? [series] : [])).map(s => ({ ...camel(s), date: s.snap_date, positions: JSON.parse(s.positions) })),
    // the MT4 bridge
    mt4Preview: p => db.prepare('INSERT INTO mt4_previews (id, round_id, created_at, hash, ok, body) VALUES (?, ?, ?, ?, ?, ?)').run(p.id, p.roundId, p.at, p.hash, p.ok ? 1 : 0, JSON.stringify(p.body)),
    mt4PreviewRow: id => { const r = db.prepare('SELECT * FROM mt4_previews WHERE id = ?').get(id); return r && { id: r.id, roundId: r.round_id, hash: r.hash, ok: !!r.ok, body: JSON.parse(r.body) }; },
    mt4Ticket_create: t => db.prepare('INSERT INTO mt4_tickets (id, preview_id, round_id, created_at, approved_by, expires_at, ord, signature) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(t.id, t.previewId, t.roundId, t.createdAt, t.approvedBy, t.expiresAt, JSON.stringify(t.order), t.signature),
    mt4Ticket: id => { const r = db.prepare('SELECT * FROM mt4_tickets WHERE id = ?').get(id); return r && { id: r.id, previewId: r.preview_id, roundId: r.round_id, createdAt: r.created_at, approvedBy: r.approved_by, expiresAt: r.expires_at, order: JSON.parse(r.ord), signature: r.signature }; },
    // tickets not yet claimed and not expired (seconds), oldest first
    mt4OpenTickets: nowSec => db.prepare("SELECT t.* FROM mt4_tickets t WHERE t.expires_at >= ? AND NOT EXISTS (SELECT 1 FROM mt4_events e WHERE e.ticket_id = t.id AND e.kind = 'claimed') ORDER BY t.created_at")
      .all(nowSec * 1000).map(r => ({ id: r.id, expiresAt: r.expires_at, order: JSON.parse(r.ord), signature: r.signature })),
    mt4Tickets: (limit = 50) => db.prepare('SELECT id FROM mt4_tickets ORDER BY created_at DESC LIMIT ?').all(limit).map(r => r.id),
    // one row per step; a second claim, submission, result, fill or review of the same ticket is refused (returns false)
    mt4Event: e => { try { db.prepare('INSERT INTO mt4_events (ticket_id, kind, instance, at, data) VALUES (?, ?, ?, ?, ?)').run(e.ticketId, e.kind, e.instance || null, e.at, JSON.stringify(e.data || {})); return true; } catch (x) { if (/UNIQUE/.test(x.message)) return false; throw x; } },
    // every paid AI call outside the scan reviews (which keep their own table): the debates, the chief, the lessons, the weekly review
    aiSpend: r => db.prepare('INSERT INTO ai_spend (at, purpose, ref, model, input, output, usd) VALUES (?, ?, ?, ?, ?, ?, ?)').run(r.at, r.purpose, r.ref ?? null, r.model ?? null, r.input ?? null, r.output ?? null, r.usd).changes > 0,
    aiSpendSince: since => db.prepare('SELECT COALESCE(SUM(usd), 0) AS s FROM ai_spend WHERE at >= ?').get(since).s,
    aiSpendRows: since => db.prepare('SELECT at, purpose, ref, model, input, output, usd FROM ai_spend WHERE at >= ? ORDER BY id').all(since),
    // what the AI wrote and the machine keeps: the chief's verdicts, a lesson per closed trade, the weekly review (kind, ref unique)
    aiNote: n => db.prepare('INSERT OR IGNORE INTO ai_notes (at, kind, ref, market, symbol, model, body) VALUES (?, ?, ?, ?, ?, ?, ?)').run(n.at, n.kind, n.ref ?? null, n.market ?? null, n.symbol ?? null, n.model ?? null, JSON.stringify(n.body)).changes > 0,
    aiNotes: (kind, limit = 20) => db.prepare('SELECT * FROM ai_notes WHERE kind = ? ORDER BY id DESC LIMIT ?').all(kind, limit).map(r => ({ ...r, body: JSON.parse(r.body) })),
    aiNoteRefs: kind => new Set(db.prepare('SELECT ref FROM ai_notes WHERE kind = ?').all(kind).map(r => r.ref)),
    funnelLog: f => db.prepare('INSERT OR IGNORE INTO auto_funnel (at, date, market, symbol, side, stage, passed, reason, price, benchmark) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(f.at, f.date, f.market, f.symbol, f.side, f.stage, f.passed ? 1 : 0, f.reason ?? null, f.price, f.benchmark ?? null).changes > 0,
    funnelUngraded: before => db.prepare('SELECT f.* FROM auto_funnel f LEFT JOIN auto_funnel_outcomes o ON o.funnel_id = f.id WHERE o.funnel_id IS NULL AND f.date <= ? ORDER BY f.id').all(before),
    funnelOutcome: o => db.prepare('INSERT OR IGNORE INTO auto_funnel_outcomes (funnel_id, graded_at, status, exit_date, ret, bench_ret, excess) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(o.funnelId, o.gradedAt, o.status, o.exitDate ?? null, o.ret ?? null, o.benchRet ?? null, o.excess ?? null).changes > 0,
    funnelRows: (since = '0000') => db.prepare('SELECT f.*, o.status, o.exit_date, o.ret, o.bench_ret, o.excess FROM auto_funnel f LEFT JOIN auto_funnel_outcomes o ON o.funnel_id = f.id WHERE f.date >= ? ORDER BY f.id').all(since),
    mt4Equity: e => db.prepare('INSERT OR IGNORE INTO mt4_equity (date, at, equity, balance) VALUES (?, ?, ?, ?)').run(e.date, e.at, e.equity ?? null, e.balance ?? null).changes > 0,
    mt4EquitySince: date => db.prepare('SELECT date, at, equity, balance FROM mt4_equity WHERE date >= ? ORDER BY date').all(date),
    mt4Closed: c => db.prepare('INSERT OR IGNORE INTO mt4_closed (ticket, seen_at, symbol, type, lots, magic, comment, open_time, open_price, close_time, close_price, sl, tp, profit, swap, commission) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.ticket, c.seenAt, c.symbol, c.type ?? null, c.lots ?? null, c.magic ?? null, c.comment ?? null, c.openTime ?? null, c.openPrice ?? null, c.closeTime ?? null, c.closePrice ?? null, c.sl ?? null, c.tp ?? null, c.profit ?? null, c.swap ?? null, c.commission ?? null).changes > 0,
    mt4ClosedSince: sec => db.prepare('SELECT ticket, symbol, type, lots, magic, comment, open_time AS openTime, open_price AS openPrice, close_time AS closeTime, close_price AS closePrice, sl, tp, profit, swap, commission FROM mt4_closed WHERE close_time >= ? ORDER BY close_time').all(sec),
    mt4Events: id => db.prepare('SELECT * FROM mt4_events WHERE ticket_id = ? ORDER BY id').all(id).map(r => ({ kind: r.kind, instance: r.instance, at: r.at, data: JSON.parse(r.data || '{}') })),
    // for tests: run a statement directly (the triggers still apply)
    tryRaw: sql => db.exec(sql),
    annotate: (roundId, kind, reason, evidence = null, by = null) => db.prepare('INSERT INTO prediction_annotations (round_id, kind, reason, evidence, by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(roundId, kind, reason, evidence, by, new Date().toISOString()).lastInsertRowid,
    annotations: () => db.prepare('SELECT id, round_id AS roundId, kind, reason, evidence, by, created_at AS createdAt FROM prediction_annotations ORDER BY id').all(),
    excludedIds: () => new Set(db.prepare("SELECT DISTINCT round_id FROM prediction_annotations WHERE kind = 'exclude'").all().map(r => r.round_id)),
    predictionRows: () => db.prepare('SELECT * FROM predictions ORDER BY id').all(),
    predictionFor: roundId => { const r = db.prepare('SELECT * FROM predictions WHERE round_id = ?').get(roundId); return r && { ...r, input: JSON.parse(r.input), output: JSON.parse(r.output) }; },
    listPredictions: (limit = 50) => db.prepare('SELECT id, round_id, created_at, version, horizon, benchmark, hash, output FROM predictions ORDER BY id DESC LIMIT ?').all(limit)
      .map(r => { const o = JSON.parse(r.output); return { id: r.id, roundId: r.round_id, createdAt: r.created_at, version: r.version, horizon: r.horizon, benchmark: r.benchmark, hash: r.hash, call: o.call, direction: o.direction, conviction: o.conviction }; }),
    // the translation cache (server/engine/translate.js)
    translations: {
      get(lang, hashes) {
        const out = new Map(), q = db.prepare('SELECT text FROM translations WHERE lang = ? AND src_hash = ?');
        for (const h of hashes) { const r = q.get(lang, h); if (r) out.set(h, r.text); }
        return out;
      },
      put(lang, rows) { const q = db.prepare('INSERT OR REPLACE INTO translations (lang, src_hash, text) VALUES (?, ?, ?)'); for (const [h, t] of rows) q.run(lang, h, t); }
    },
    close: () => db.close()
  };
}
