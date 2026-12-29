// The one database all sessions of this user share. Changes are short synchronous transactions; waiting for the lock of
// another process happens between attempts, so that a busy or stopped process never freezes the screen of this one.
import { chmodSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ensurePrivateDir } from "../core/private-files.ts";
import { callSignal } from "../core/call-signal.ts";
import { CancelledWait, LockWait } from "./errors.ts";
import { lockWaitMs } from "./limits.ts";

export type Value = string | number | null;
export type Row = Record<string, Value>;
export interface Tx {
  all(sql: string, ...values: Value[]): Row[];
  one(sql: string, ...values: Value[]): Row | undefined;
  /** Runs a change and returns how many rows it touched. */
  run(sql: string, ...values: Value[]): number;
  /** Does something outside the database once the change is committed, and never when it is undone. */
  after(effect: () => void): void;
}
export interface Store {
  dir: string;
  /** Marks this process as the one that began a call. */
  instance: string;
  now(): number;
  write<T>(change: (tx: Tx) => T, waitMs?: number): Promise<T>;
  read<T>(look: (tx: Tx) => T): Promise<T>;
  /** Changes whenever another process has written. */
  version(): Promise<number>;
  close(): void;
}

const schema: readonly string[][] = [
  [
    `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`,
    // A session that is or was open: where it can be reached, and the mark of the process that holds it.
    `CREATE TABLE sessions (
      id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL DEFAULT 0, holder TEXT, socket TEXT, secret TEXT, pid INTEGER, started TEXT,
      surface TEXT, cwd TEXT, file TEXT, name TEXT, opened_at INTEGER) WITHOUT ROWID`,
    `CREATE TABLE messages (
      id TEXT PRIMARY KEY, target TEXT NOT NULL, seq INTEGER NOT NULL, sender TEXT NOT NULL, sender_turn TEXT, actor TEXT NOT NULL,
      origin TEXT NOT NULL, chain TEXT NOT NULL, hop INTEGER NOT NULL, body TEXT NOT NULL, bytes INTEGER NOT NULL, mode TEXT NOT NULL,
      lane TEXT, expected_turn INTEGER, state TEXT NOT NULL CHECK (state IN ('queued','admitting','admitted','applied','refused')),
      reason TEXT, claimed_by TEXT, outcome TEXT, turn INTEGER, binding TEXT, binding_revision INTEGER,
      created_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, UNIQUE (target, seq))`,
    `CREATE INDEX messages_open ON messages (target, state, seq)`,
    `CREATE INDEX messages_chain ON messages (chain)`,
    `CREATE INDEX messages_turn ON messages (sender, sender_turn)`,
    `CREATE INDEX messages_binding ON messages (binding, state)`,
    `CREATE TABLE receipts (
      principal TEXT NOT NULL, operation TEXT NOT NULL, key TEXT NOT NULL, args TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('begun','done','unclear')), instance TEXT NOT NULL, message TEXT, result TEXT, note TEXT,
      expires_at INTEGER NOT NULL, PRIMARY KEY (principal, operation, key))`,
    `CREATE INDEX receipts_message ON receipts (message)`,
    `CREATE TABLE chains (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) WITHOUT ROWID`,
    `CREATE TABLE links (chain TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (chain, source, target)) WITHOUT ROWID`,
    `CREATE TABLE buckets (sender TEXT NOT NULL, target TEXT NOT NULL, tokens REAL NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (sender, target)) WITHOUT ROWID`,
    `CREATE TABLE bindings (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active','detached','expired')), platform TEXT NOT NULL, account TEXT NOT NULL, chat TEXT NOT NULL,
      thread TEXT NOT NULL, root_message TEXT, progress_message TEXT, session TEXT NOT NULL, inbound INTEGER NOT NULL, outbound INTEGER NOT NULL,
      inbound_mode TEXT NOT NULL, events TEXT NOT NULL, policy TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      lease_at INTEGER NOT NULL, ttl INTEGER, expires_at INTEGER)`,
    `CREATE UNIQUE INDEX bindings_active ON bindings (platform, account, chat, thread) WHERE status = 'active'`,
    `CREATE INDEX bindings_session ON bindings (session, status)`,
    `CREATE TABLE outbox (
      cursor INTEGER PRIMARY KEY AUTOINCREMENT, binding TEXT NOT NULL, revision INTEGER NOT NULL, session TEXT NOT NULL, event TEXT NOT NULL,
      body TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', provider_message TEXT, created_at INTEGER NOT NULL, acked_at INTEGER, outcome TEXT,
      token TEXT UNIQUE, holder TEXT, request TEXT, request_kind TEXT, question TEXT, handover TEXT, answer TEXT, answered_at INTEGER, answered_by TEXT)`,
    `CREATE INDEX outbox_binding ON outbox (binding, cursor)`,
    `CREATE TABLE cursors (binding TEXT PRIMARY KEY, acked INTEGER NOT NULL) WITHOUT ROWID`,
    // One row per request: a later run must not take over what an earlier one asked for.
    `CREATE TABLE arms (seq INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, binding TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL)`,
    `CREATE INDEX arms_session ON arms (session)`,
  ],
  [
    `ALTER TABLE messages ADD COLUMN collapse_key TEXT`,
    `CREATE INDEX messages_collapse ON messages (target, sender, collapse_key) WHERE collapse_key IS NOT NULL`,
    // Writers of version 1 leave the key empty, which means no collapse, so they may go on using the store.
    `INSERT OR REPLACE INTO meta (key, value) VALUES ('reader_floor', '1')`,
  ],
  [
    // How a session without a terminal is started again, and when a message last did that. Older writers leave both alone.
    `ALTER TABLE sessions ADD COLUMN launch TEXT`,
    `ALTER TABLE sessions ADD COLUMN woken_at INTEGER`,
  ],
  [
    // The session that opened this one with thread_create.
    `ALTER TABLE sessions ADD COLUMN created_by TEXT`,
  ],
];

type Sqlite = typeof import("node:sqlite");
/** Loads the database module of Node without the notice it prints: a line on stderr would tear the screen. */
function sqlite(): Sqlite {
  const loud = process.emitWarning;
  process.emitWarning = () => {};
  try {
    const found = process.getBuiltinModule("node:sqlite") as Sqlite | undefined;
    if (!found) throw new Error("This Node.js has no node:sqlite. numaru needs Node.js 22.19 or newer.");
    return found;
  } finally {
    process.emitWarning = loud;
  }
}

const busy = (error: unknown): boolean => /database (is|table is) locked|SQLITE_BUSY|database schema is locked/i.test(String(error instanceof Error ? error.message : error));
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export const gatewayDir = (agentDir: string) => join(agentDir, "gateway");
export const databaseFile = (agentDir: string) => join(gatewayDir(agentDir), "gateway.sqlite");
export const storeExists = (agentDir: string) => existsSync(databaseFile(agentDir));

export function openStore(agentDir: string, now: () => number = Date.now): Store {
  const dir = gatewayDir(agentDir);
  let db: DatabaseSync | undefined;
  let tx: Tx | undefined;
  let closed = false;
  let effects: (() => void)[] | undefined;

  async function patiently<T>(work: () => T, waitMs: number): Promise<T> {
    const until = Date.now() + waitMs;
    const signal = callSignal();
    for (let delay = 5; ; delay = Math.min(100, delay * 2)) {
      try {
        return work();
      } catch (error) {
        if (!busy(error)) throw error;
        if (signal?.aborted) throw new CancelledWait("The call was cancelled while it waited for the message store. Nothing was changed.");
        if (Date.now() + delay > until) throw new LockWait(`Another process has kept the message store locked for ${Math.round(waitMs / 1000)} seconds. Nothing was changed.`);
      }
      await pause(delay);
    }
  }
  function connect(): { db: DatabaseSync; tx: Tx } {
    if (closed) throw new Error("The message store is closed.");
    if (db && tx) return { db, tx };
    ensurePrivateDir(dir);
    const file = databaseFile(agentDir);
    const fresh = new (sqlite().DatabaseSync)(file);
    try {
      chmodSync(file, 0o600);
      fresh.exec("PRAGMA busy_timeout = 0");
      fresh.exec("PRAGMA journal_mode = WAL");
      // A sender that was told its message is stored must find it there after a power cut too.
      fresh.exec("PRAGMA synchronous = FULL");
      const made: Tx = {
        all: (sql, ...values) => fresh.prepare(sql).all(...values) as Row[],
        one: (sql, ...values) => (fresh.prepare(sql).get(...values) as Row | null | undefined) ?? undefined,
        run: (sql, ...values) => Number(fresh.prepare(sql).run(...values).changes),
        after(effect) {
          if (!effects) throw new Error("Only a change can be followed by an effect.");
          effects.push(effect);
        },
      };
      migrate(fresh, made);
      db = fresh;
      tx = made;
      return { db: fresh, tx: made };
    } catch (error) {
      fresh.close();
      throw error;
    }
  }
  function migrate(database: DatabaseSync, view: Tx): void {
    const level = () => Number(view.one("PRAGMA user_version")?.user_version ?? 0);
    /** A newer numaru names in the store the oldest version that can still work with it. */
    const readable = () => level() > schema.length && Number(view.one("SELECT value FROM meta WHERE key = 'reader_floor'")?.value ?? Infinity) <= schema.length;
    if (level() === schema.length || readable()) return;
    transact(database, () => {
      const from = level();
      if (from > schema.length) throw new Error(`The message store was written by a newer numaru (version ${from}, this one knows ${schema.length}). Update numaru.`);
      for (const step of schema.slice(from)) for (const statement of step) database.exec(statement);
      if (from === 0) view.run("INSERT INTO meta (key, value) VALUES ('secret', ?), ('realm', ?)", randomBytes(32).toString("hex"), `realm-${randomUUID()}`);
      database.exec(`PRAGMA user_version = ${schema.length}`);
    });
  }
  function transact<T>(database: DatabaseSync, change: () => T): T {
    database.exec("BEGIN IMMEDIATE");
    try {
      const value = change();
      database.exec("COMMIT");
      return value;
    } catch (error) {
      try {
        database.exec("ROLLBACK");
      } catch {
        // SQLite already undid it.
      }
      throw error;
    }
  }

  return {
    dir,
    instance: randomUUID(),
    now,
    write: (change, waitMs = lockWaitMs) =>
      patiently(() => {
        const open = connect();
        const done: (() => void)[] = [];
        effects = done;
        try {
          const value = transact(open.db, () => change(open.tx));
          for (const effect of done) effect();
          return value;
        } finally {
          effects = undefined;
        }
      }, waitMs),
    read: (look) => patiently(() => look(connect().tx), lockWaitMs),
    version: () => patiently(() => Number(connect().tx.one("PRAGMA data_version")?.data_version ?? 0), lockWaitMs),
    close() {
      closed = true;
      db?.close();
      db = undefined;
      tx = undefined;
    },
  };
}

/** Tells programs that carry reports to a chat that something is waiting. A hint only: they read their outbox again. */
export function touchOutbox(store: Store, binding: string, cursor: number): void {
  const target = join(store.dir, "outbox.marker");
  const temporary = `${target}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify({ binding_id: binding, cursor, written_at: new Date(store.now()).toISOString() }), { mode: 0o600 });
  renameSync(temporary, target);
}

export const text = (value: Value | undefined): string | null => (value === null || value === undefined ? null : String(value));
export const number = (value: Value | undefined): number | null => (value === null || value === undefined ? null : Number(value));
