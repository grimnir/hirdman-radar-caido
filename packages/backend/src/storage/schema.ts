import { type Db, runInTransaction } from "./db";

// One database for every Caido project (sdk.meta.db() is per plugin, not per project), so every table but settings
// has a project_id. Rows are stored as the core codec writes them: there is one tested format.

/** Version 1. A later version adds its own list below; a list never changes once released. */
const V1 = [
  "CREATE TABLE schema_version (version INTEGER NOT NULL)",
  "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE project_state (project_id TEXT PRIMARY KEY, private INTEGER NOT NULL DEFAULT 0, scope_id TEXT, state_json TEXT)",
  "CREATE TABLE hosts (project_id TEXT NOT NULL, host TEXT NOT NULL, domain TEXT, row_json TEXT NOT NULL, PRIMARY KEY (project_id, host))",
  "CREATE INDEX hosts_domain ON hosts (project_id, domain)",
  "CREATE TABLE domains (project_id TEXT NOT NULL, domain TEXT NOT NULL, card_json TEXT, history_json TEXT, saved_scan_json TEXT, PRIMARY KEY (project_id, domain))",
  "CREATE TABLE created_findings (project_id TEXT NOT NULL, host TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('created','pending','deleted')), finding_id TEXT, request_id TEXT, payload_json TEXT, PRIMARY KEY (project_id, host, kind))",
  "INSERT INTO schema_version (version) VALUES (1)",
];

/** MIGRATIONS[i] takes the database from version i to version i + 1. */
const MIGRATIONS: readonly (readonly string[])[] = [V1];

export const SCHEMA_VERSION = MIGRATIONS.length;

async function storedVersion(db: Db): Promise<number> {
  const table = await (
    await db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'",
    )
  ).get<{ name: string }>();
  if (table === undefined) return 0;
  const row = await (
    await db.prepare("SELECT MAX(version) AS version FROM schema_version")
  ).get<{ version: unknown }>();
  const v = row?.version;
  return typeof v === "number" || typeof v === "bigint" ? Number(v) : 0;
}

/**
 * Brings the database to SCHEMA_VERSION, each step in one transaction, and returns the version. Idempotent: a database
 * already there is not written. A database of a newer plugin is refused and left as it is.
 */
export async function migrate(db: Db): Promise<number> {
  const found = await storedVersion(db);
  if (found > SCHEMA_VERSION) {
    throw new Error(
      `Hirdman Radar: the saved data has schema version ${found}, this plugin knows up to ${SCHEMA_VERSION}`,
    );
  }
  for (let v = found; v < SCHEMA_VERSION; v++) {
    const step = MIGRATIONS[v]!;
    const statements =
      v === 0
        ? step
        : [...step, `UPDATE schema_version SET version = ${v + 1}`];
    try {
      await runInTransaction(db, statements);
    } catch (e) {
      // Another migrate may have taken this step meanwhile; then the step failed only because it was done.
      if ((await storedVersion(db)) > v) continue;
      throw e;
    }
  }
  return SCHEMA_VERSION;
}
