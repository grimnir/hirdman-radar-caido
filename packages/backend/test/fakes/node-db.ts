/* eslint-disable compat/compat -- tests run in Node */
import { DatabaseSync } from "node:sqlite";

import type { Db, SqlParam, Stmt } from "../../src/storage/db";

/** Caido binds only these; anything else (undefined, a boolean, an object) is refused, as Caido's binding would. */
function bindable(params: readonly unknown[]): SqlParam[] {
  return params.map((p, i) => {
    if (
      p === null ||
      typeof p === "number" ||
      typeof p === "bigint" ||
      typeof p === "string" ||
      p instanceof Uint8Array
    ) {
      return p;
    }
    throw new TypeError(
      `parameter ${i + 1} cannot be bound: ${typeof p} is no SQLite value`,
    );
  });
}

interface NodeDbOptions {
  /** A file to open; an in-memory database without it. */
  readonly path?: string;
  /** Throws this error from every exec or run whose SQL makes it return one: a disk that is full, a locked file. */
  readonly failWhen?: (sql: string) => Error | undefined;
  /** Hands a SQL NULL back as an empty text, as Caido 0.60's sdk.meta.db does (Task 29a, live). */
  readonly nullAsEmpty?: boolean;
}

/** Makes a read whose SQL makes it return an error throw it, as a busy or broken database would. */
type FailRead = (sql: string) => Error | undefined;

/**
 * node:sqlite's DatabaseSync behind Caido's async Database interface: exec runs a whole script on one connection, and
 * every call settles on a later microtask, as Caido's worker threads do.
 */
export class NodeDb implements Db {
  readonly sync: DatabaseSync;
  /** The SQL of every exec and every run, in order: what the code wrote. */
  readonly written: string[] = [];
  failWhen: ((sql: string) => Error | undefined) | undefined;
  failReadWhen: FailRead | undefined;
  /** How many all and get calls ran. */
  reads = 0;
  private readonly nullAsEmpty: boolean;

  constructor(options: NodeDbOptions = {}) {
    this.sync = new DatabaseSync(options.path ?? ":memory:");
    this.failWhen = options.failWhen;
    this.nullAsEmpty = options.nullAsEmpty === true;
  }

  private shaped<T extends object>(row: T): T {
    if (!this.nullAsEmpty) return row;
    return Object.fromEntries(
      Object.entries(row).map(([k, v]) => [k, v === null ? "" : v]),
    ) as T;
  }

  private fail(sql: string): void {
    const e = this.failWhen?.(sql);
    if (e !== undefined) throw e;
  }

  private read(sql: string): void {
    this.reads++;
    const e = this.failReadWhen?.(sql);
    if (e !== undefined) throw e;
  }

  async exec(sql: string): Promise<void> {
    await Promise.resolve();
    this.written.push(sql);
    this.fail(sql);
    this.sync.exec(sql);
  }

  async prepare(sql: string): Promise<Stmt> {
    await Promise.resolve();
    const st = this.sync.prepare(sql);
    return {
      run: async (...p: unknown[]) => {
        await Promise.resolve();
        this.written.push(sql);
        this.fail(sql);
        const r = st.run(...bindable(p));
        return {
          changes: Number(r.changes),
          lastInsertRowid: Number(r.lastInsertRowid),
        };
      },
      all: async <T extends object>(...p: unknown[]) => {
        await Promise.resolve();
        this.read(sql);
        return (st.all(...bindable(p)) as T[]).map((r) => this.shaped(r));
      },
      get: async <T extends object>(...p: unknown[]) => {
        await Promise.resolve();
        this.read(sql);
        const r = st.get(...bindable(p)) as T | undefined;
        return r === undefined ? undefined : this.shaped(r);
      },
    };
  }

  /** Every row of a table, for asserts. */
  rows(table: string): Record<string, unknown>[] {
    return this.sync
      .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
      .all()
      .map((r) => ({ ...r }));
  }
}

/**
 * A pool of connections to one file, handed out in turn, as Caido's pool may: two calls in a row need not share a
 * connection, so a transaction opened by one call is not seen by the next.
 */
export class NodePool implements Db {
  private next = 0;

  constructor(readonly connections: readonly NodeDb[]) {}

  private take(): NodeDb {
    const c = this.connections[this.next % this.connections.length]!;
    this.next++;
    return c;
  }

  exec(sql: string): Promise<void> {
    return this.take().exec(sql);
  }

  prepare(sql: string): Promise<Stmt> {
    return this.take().prepare(sql);
  }
}
