/* eslint-disable compat/compat -- tests run in Node */
import { describe, expect, it } from "vitest";

import { migrate, SCHEMA_VERSION } from "../../src/storage/schema";
import { NodeDb } from "../fakes/node-db";

/** Schema v1 as the plan has it, word for word. */
const V1 = [
  "CREATE TABLE schema_version (version INTEGER NOT NULL)",
  "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE project_state (project_id TEXT PRIMARY KEY, private INTEGER NOT NULL DEFAULT 0, scope_id TEXT, state_json TEXT)",
  "CREATE TABLE hosts (project_id TEXT NOT NULL, host TEXT NOT NULL, domain TEXT, row_json TEXT NOT NULL, PRIMARY KEY (project_id, host))",
  "CREATE INDEX hosts_domain ON hosts (project_id, domain)",
  "CREATE TABLE domains (project_id TEXT NOT NULL, domain TEXT NOT NULL, card_json TEXT, history_json TEXT, saved_scan_json TEXT, PRIMARY KEY (project_id, domain))",
  "CREATE TABLE created_findings (project_id TEXT NOT NULL, host TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('created','pending','deleted')), finding_id TEXT, request_id TEXT, payload_json TEXT, PRIMARY KEY (project_id, host, kind))",
];

function schema(db: NodeDb): string[] {
  return db.sync
    .prepare(
      "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid",
    )
    .all()
    .map((r) => String(r["sql"]));
}

describe("schema", () => {
  it("migrates an empty database to version 1 and is idempotent", async () => {
    const db = new NodeDb();
    expect(await migrate(db)).toBe(1);
    expect(SCHEMA_VERSION).toBe(1);
    expect(schema(db)).toEqual(V1);
    expect(db.rows("schema_version")).toEqual([{ version: 1 }]);
    db.sync.exec(
      "INSERT INTO settings (key, value) VALUES ('kept', '\"yes\"')",
    );
    const writes = db.written.length;
    expect(await migrate(db)).toBe(1);
    expect(await migrate(db)).toBe(1);
    expect(db.written.length, "a second migrate writes nothing").toBe(writes);
    expect(schema(db)).toEqual(V1);
    expect(db.rows("schema_version")).toEqual([{ version: 1 }]);
    expect(db.rows("settings")).toEqual([{ key: "kept", value: '"yes"' }]);
  });

  it("two migrations at once leave one schema", async () => {
    const db = new NodeDb();
    expect(await Promise.all([migrate(db), migrate(db)])).toEqual([1, 1]);
    expect(schema(db)).toEqual(V1);
    expect(db.rows("schema_version")).toEqual([{ version: 1 }]);
  });

  it("a migration that fails half way leaves none of its tables", async () => {
    const db = new NodeDb();
    // The last table of v1 is in the way, so the script fails after creating all the others.
    db.sync.exec("CREATE TABLE created_findings (x)");
    await expect(migrate(db)).rejects.toThrow(/already exists/);
    expect(schema(db)).toEqual(["CREATE TABLE created_findings (x)"]);
    expect(db.sync.isTransaction).toBe(false);
    db.sync.exec("DROP TABLE created_findings");
    expect(await migrate(db)).toBe(1);
    expect(schema(db)).toEqual(V1);
  });

  it("a database of a newer plugin is refused and left as it is", async () => {
    const db = new NodeDb();
    await migrate(db);
    db.sync.exec("UPDATE schema_version SET version = 2");
    await expect(migrate(db)).rejects.toThrow(
      "Hirdman Radar: the saved data has schema version 2, this plugin knows up to 1",
    );
    expect(db.rows("schema_version")).toEqual([{ version: 2 }]);
  });
});
