// The parts of Caido's sdk.meta.db() the storage uses. Storage gets a Db handed in and never imports Caido itself.

/** What Caido binds to a parameter: no undefined and no booleans (map them to null and 0 or 1). */
// eslint-disable-next-line @typescript-eslint/no-restricted-types -- SQL NULL, as Caido's own Parameter type has it
export type SqlParam = null | number | bigint | string | Uint8Array;

export interface Stmt {
  run(...p: SqlParam[]): Promise<{ changes: number }>;
  all<T extends object>(...p: SqlParam[]): Promise<T[]>;
  get<T extends object>(...p: SqlParam[]): Promise<T | undefined>;
}

/** The shape of sdk.meta.db(). Caido's database is a pool of connections: two calls may run on two connections. */
export interface Db {
  /** Runs one or more statements, on one connection. */
  exec(sql: string): Promise<void>;
  prepare(sql: string): Promise<Stmt>;
}

/** A line for the plugin's log, with the error behind it when there is one. */
export type Log = (message: string, cause?: unknown) => void;

/**
 * How many times a ROLLBACK is sent after a transaction script failed: Caido's default pool size. The script may leave
 * its transaction open on the connection that ran it, and a later call may get another connection; one ROLLBACK per
 * connection reaches it while nothing else holds the pool. On a connection without a transaction it fails, harmlessly.
 */
export const ROLLBACK_TRIES = 5;

const LONE_SURROGATE =
  /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function hex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

/**
 * A value as a SQL literal, for scripts that run as one exec: text in single quotes with each quote doubled, bytes as
 * X'..', numbers as digits. Throws a TypeError for what a SQL text cannot carry: U+0000 ends the text for SQLite, a
 * lone surrogate has no UTF-8 form, and NaN and the infinities are no SQL number.
 */
export function sqlLiteral(value: SqlParam): string {
  if (value === null) return "NULL";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${value} cannot be written as a SQL number`);
    }
    return String(value);
  }
  if (value instanceof Uint8Array) return `X'${hex(value)}'`;
  if (value.includes("\u0000")) {
    throw new TypeError("a SQL text cannot hold U+0000");
  }
  if (LONE_SURROGATE.test(value)) {
    throw new TypeError("a SQL text cannot hold a lone surrogate");
  }
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Runs the statements as one transaction, in one exec: a pooled database does not promise that BEGIN and the
 * statements after it, sent as separate calls, share a connection. Either every statement is written or none is. When
 * the script fails, the transaction may still be open on its connection (SQLite ends only the failing statement), so a
 * ROLLBACK is sent ROLLBACK_TRIES times and its own errors are ignored; the script's error is then thrown.
 */
export async function runInTransaction(
  db: Db,
  statements: readonly string[],
): Promise<void> {
  if (statements.length === 0) return;
  const script = `BEGIN IMMEDIATE;\n${statements.join(";\n")};\nCOMMIT;`;
  try {
    await db.exec(script);
  } catch (e) {
    for (let i = 0; i < ROLLBACK_TRIES; i++) {
      try {
        await db.exec("ROLLBACK");
      } catch {
        // No transaction on that connection: nothing to undo there.
      }
    }
    throw e;
  }
}
