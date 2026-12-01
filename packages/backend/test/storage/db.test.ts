import { describe, expect, it } from "vitest";

import {
  ROLLBACK_TRIES,
  runInTransaction,
  sqlLiteral,
} from "../../src/storage/db";
import { NodeDb } from "../fakes/node-db";

async function selectLiteral(db: NodeDb, literal: string): Promise<unknown> {
  const st = await db.prepare(`SELECT ${literal} AS v`);
  const row = await st.get<{ v: unknown }>();
  return row?.v;
}

describe("db", () => {
  it("sqlLiteral writes text, numbers, bytes and null as SQLite reads them back", async () => {
    const db = new NodeDb();
    const texts = [
      "",
      "plain",
      "it's",
      "''",
      "line\nbreak\r\ttab",
      "; DROP TABLE hosts; --",
      '{"v":3,"note":"a \\"b\\" \'c\'"}',
      "Пример, 例子, \u{1F600}",
      "\u2028\u2029",
    ];
    for (const t of texts) {
      expect(await selectLiteral(db, sqlLiteral(t)), t).toBe(t);
    }
    for (const n of [0, 1, -5, 2_147_483_648, 0.5, Number.MAX_SAFE_INTEGER]) {
      expect(await selectLiteral(db, sqlLiteral(n)), String(n)).toBe(n);
    }
    expect(await selectLiteral(db, sqlLiteral(null))).toBeNull();
    expect(await selectLiteral(db, sqlLiteral(12n))).toBe(12);
    expect(
      await selectLiteral(db, sqlLiteral(new Uint8Array([0, 1, 254, 255]))),
    ).toEqual(new Uint8Array([0, 1, 254, 255]));
  });

  it("sqlLiteral refuses what a SQL text cannot carry", () => {
    expect(() => sqlLiteral("a\u0000b")).toThrow(TypeError);
    expect(() => sqlLiteral("lone \ud800 surrogate")).toThrow(TypeError);
    expect(() => sqlLiteral("lone \udc00 surrogate")).toThrow(TypeError);
    expect(() => sqlLiteral(Number.NaN)).toThrow(TypeError);
    expect(() => sqlLiteral(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(sqlLiteral("pair 😀")).toBe("'pair 😀'");
  });

  it("a transaction script writes all of its statements or none of them", async () => {
    const db = new NodeDb();
    await db.exec("CREATE TABLE t (a TEXT PRIMARY KEY, b TEXT NOT NULL)");
    await runInTransaction(db, [
      "INSERT INTO t VALUES ('x', '1')",
      "INSERT INTO t VALUES ('y', '2')",
    ]);
    expect(db.rows("t")).toEqual([
      { a: "x", b: "1" },
      { a: "y", b: "2" },
    ]);
    // The second statement fails and SQLite aborts only it, leaving the transaction open: the worst case.
    await expect(
      runInTransaction(db, [
        "UPDATE t SET b = 'changed' WHERE a = 'x'",
        "INSERT INTO t VALUES ('x', 'duplicate')",
        "DELETE FROM t WHERE a = 'y'",
      ]),
    ).rejects.toThrow(/UNIQUE/);
    expect(db.rows("t")).toEqual([
      { a: "x", b: "1" },
      { a: "y", b: "2" },
    ]);
    expect(db.sync.isTransaction).toBe(false);
    await runInTransaction(db, ["DELETE FROM t WHERE a = 'y'"]);
    expect(db.rows("t")).toEqual([{ a: "x", b: "1" }]);
  });

  it("an empty transaction writes nothing", async () => {
    const db = new NodeDb();
    await runInTransaction(db, []);
    expect(db.written).toEqual([]);
  });

  it("the rollback is tried on as many connections as Caido's pool holds by default", () => {
    expect(ROLLBACK_TRIES).toBe(5);
  });

  it("the fake refuses undefined and booleans, as Caido binds neither", async () => {
    const db = new NodeDb();
    const st = await db.prepare("SELECT ? AS v");
    await expect(
      (st.get as (...p: unknown[]) => Promise<unknown>)(undefined),
    ).rejects.toThrow(TypeError);
    await expect(
      (st.get as (...p: unknown[]) => Promise<unknown>)(true),
    ).rejects.toThrow(TypeError);
  });
});
