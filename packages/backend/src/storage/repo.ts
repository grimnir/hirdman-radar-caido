import {
  type BreachSource,
  cardFromJson,
  cardToJson,
  type Check,
  type Clock,
  type DomainCard,
  domainCardIsEmpty,
  type DomainHistory,
  type Finding,
  historyFromJson,
  historyToJson,
  type HostResult,
  MAX_ROWS,
  parseSavedScan,
  type PlannedFinding,
  ResultStore,
  RISKS,
  rowFromJson,
  rowToJson,
  type SavedScan,
} from "core";

import {
  type Db,
  type Log,
  runInTransaction,
  sqlLiteral,
  type SqlParam,
} from "./db";

// not ported: Burp's project-file plumbing in ProjectStore (Montoya PersistedObject keys, the background load thread,
// unload, the move of the 0.1 and 0.2 keys and the copies set aside). Caido has no project file: the plugin's database
// holds every project, keyed by project id, and is read before a project's jobs start.

/**
 * A project's switch and what the plugin must remember of it between loads.
 *
 * @public for the backend wiring, which reads and changes it
 */
export interface ProjectState {
  /** "Private project": nothing about this project is sent anywhere. Off by default. */
  readonly private: boolean;
  /** The Caido scope the plugin uses in this project. */
  readonly scopeId?: string | undefined;
  /** Server jobs that were running: the next load sends a DELETE for each, as Caido has no unload event. */
  readonly runningServerJobs: readonly string[];
}

const FINDING_STATES = ["created", "pending", "deleted"] as const;

type FindingState = (typeof FINDING_STATES)[number];

/** One Caido finding the plugin made or is about to make, by project, host and kind. */
export interface FindingRecord {
  readonly projectId: string;
  readonly host: string;
  readonly kind: string;
  readonly state: FindingState;
  readonly findingId?: string | undefined;
  readonly requestId?: string | undefined;
  /** What to create; kept while the finding is pending, so it can be made after a reload. */
  readonly payload?: PlannedFinding | undefined;
}

interface FindingStore {
  get(
    projectId: string,
    host: string,
    kind: string,
  ): Promise<FindingRecord | undefined>;
  /** Saves the record whole, replacing the one of the same project, host and kind. */
  put(rec: FindingRecord): Promise<void>;
  /** The pending records of the project, in the order they were first saved. */
  pending(projectId: string): Promise<FindingRecord[]>;
}

interface RepoOptions {
  /** Check times further ahead than a few minutes load as now. */
  readonly clock: Clock;
  readonly log: Log;
}

const SKIPPED_ROWS = (n: number): string =>
  `Hirdman Radar: skipped ${n} saved rows that could not be read`;
const SKIPPED_DOMAINS = (n: number): string =>
  `Hirdman Radar: skipped the saved card or history of ${n} domains that could not be read`;
const TOO_MANY_ROWS = `Hirdman Radar: the project holds more saved rows than the plugin loads (${MAX_ROWS}), the rest were left out`;
const ODD_STATE =
  "Hirdman Radar: the saved state of a project could not be read in full";
const ODD_FINDING = "Hirdman Radar: a saved finding could not be read in full";
const ODD_SAVED_SCAN = "Hirdman Radar: a saved scan could not be read";
const LISTENER_FAILED = "Hirdman Radar: a listener of the results failed";

const DEFAULT_STATE: ProjectState = { private: false, runningServerJobs: [] };

/** Rows come back from SQLite with numbers as number or bigint, depending on the driver. */
function isOne(v: unknown): boolean {
  return v === 1 || v === 1n;
}

function text(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function parse(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** The parts of a state that live in state_json; an odd part gives its default and `ok` false. */
function stateOf(json: string | undefined): {
  readonly scopeId: string | undefined;
  readonly runningServerJobs: readonly string[];
  readonly ok: boolean;
} {
  if (json === undefined) {
    return { scopeId: undefined, runningServerJobs: [], ok: true };
  }
  const o = parse(json);
  if (!isRecord(o))
    return { scopeId: undefined, runningServerJobs: [], ok: false };
  const scope = o["scopeId"];
  const jobs = o["runningServerJobs"];
  const scopeOk =
    scope === undefined || scope === null || typeof scope === "string";
  const jobsOk = jobs === undefined || isStringArray(jobs);
  return {
    scopeId: typeof scope === "string" ? scope : undefined,
    runningServerJobs: isStringArray(jobs) ? jobs : [],
    ok: scopeOk && jobsOk,
  };
}

function stateJson(s: ProjectState): string {
  return JSON.stringify({
    scopeId: s.scopeId,
    runningServerJobs: s.runningServerJobs,
  });
}

function plannedOf(json: string): PlannedFinding | undefined {
  const o = parse(json);
  if (!isRecord(o)) return undefined;
  const { host, kind, dedupeKey, title, description, severity, loginPage } = o;
  if (
    typeof host !== "string" ||
    typeof kind !== "string" ||
    typeof dedupeKey !== "string" ||
    typeof title !== "string" ||
    typeof description !== "string" ||
    typeof loginPage !== "boolean" ||
    !RISKS.some((r) => r === severity)
  ) {
    return undefined;
  }
  return {
    host,
    kind,
    dedupeKey,
    title,
    description,
    severity: severity as PlannedFinding["severity"],
    loginPage,
  };
}

function plannedJson(p: PlannedFinding): string {
  return JSON.stringify({
    host: p.host,
    kind: p.kind,
    dedupeKey: p.dedupeKey,
    title: p.title,
    description: p.description,
    severity: p.severity,
    loginPage: p.loginPage,
  });
}

// A saved scan is written back in the server's own shape, so parseSavedScan reads it as it read the answer.

function findingJson(f: Finding): object {
  return {
    kind: f.kind,
    severity: f.severity,
    confidence: f.confidence,
    name: f.name,
    detail: f.detail,
    background: f.background,
    remediation: f.remediation,
    review: f.review,
  };
}

function sourceJson(b: BreachSource): object {
  return { name: b.name, date: b.date, count: b.count };
}

function checkJson(c: Check): object {
  return {
    domain: c.domain,
    hc_corp_found: c.hcCorpFound,
    hc_origin_found: c.hcOriginFound,
    db_email_count: c.dbEmailCount,
    db_url_count: c.dbUrlCount,
    stealer_count: c.stealerCount,
    hc_checked: c.hcChecked,
    findings: c.findings.map(findingJson),
    breach_sources: c.breachSources.map(sourceJson),
    scanned_at: c.scannedAt,
    replayed: c.replayed,
  };
}

function savedScanJson(s: SavedScan): string {
  return JSON.stringify({
    domain: s.domain,
    status: s.status,
    scanned_at: s.scannedAt,
    db_stats:
      s.dbStats === undefined
        ? undefined
        : {
            domain: s.dbStats.domain,
            email_count: s.dbStats.emailCount,
            url_count: s.dbStats.urlCount,
            total: s.dbStats.total,
            risk: s.dbStats.risk,
          },
    domain_check:
      s.domainCheck === undefined ? undefined : checkJson(s.domainCheck),
    subdomains: s.subdomains.map(checkJson),
    subdomain_limit:
      s.subdomainLimit === undefined
        ? undefined
        : {
            count: s.subdomainLimit.count,
            discovered: s.subdomainLimit.discovered,
          },
    summary:
      s.summary === undefined
        ? undefined
        : {
            total_subdomains: s.summary.totalSubdomains,
            unchecked_hosts: s.summary.uncheckedHosts,
          },
  });
}

interface FindingRow {
  readonly host: unknown;
  readonly kind: unknown;
  readonly state: unknown;
  readonly finding_id: unknown;
  readonly request_id: unknown;
  readonly payload_json: unknown;
}

/**
 * The plugin's data in sdk.meta.db(), per Caido project. Writes go one after another in the order they were asked for,
 * so a read-modify-write never loses a change made at the same time and two saves of one row never swap.
 */
export class Repo {
  readonly log: Log;
  readonly findings: FindingStore;
  private readonly clock: Clock;
  /** The last write; the next one starts when it has settled, whatever its outcome. */
  // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: Db,
    options: RepoOptions,
  ) {
    this.clock = options.clock;
    this.log = options.log;
    this.findings = {
      get: (projectId, host, kind) => this.finding(projectId, host, kind),
      put: (rec) => this.putFinding(rec),
      pending: (projectId) => this.pendingFindings(projectId),
    };
  }

  private serial<T>(write: () => Promise<T>): Promise<T> {
    const run = this.tail.then(write);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async all<T extends object>(
    sql: string,
    ...p: SqlParam[]
  ): Promise<T[]> {
    return (await this.db.prepare(sql)).all<T>(...p);
  }

  private async get<T extends object>(
    sql: string,
    ...p: SqlParam[]
  ): Promise<T | undefined> {
    return (await this.db.prepare(sql)).get<T>(...p);
  }

  private async run(sql: string, ...p: SqlParam[]): Promise<void> {
    await (await this.db.prepare(sql)).run(...p);
  }

  /**
   * The project's rows, cards and histories in a new store, read before any of the project's jobs start. A row, card or
   * history that does not read is skipped with a line in the log and stays in the database as it is, until the plugin
   * saves that host or domain again. Writes nothing. Rejects when the database fails.
   */
  async loadProject(projectId: string): Promise<{ store: ResultStore }> {
    const nowMs = this.clock.now();
    const hosts = await this.all<{ host: unknown; row_json: unknown }>(
      "SELECT host, row_json FROM hosts WHERE project_id = ? ORDER BY rowid",
      projectId,
    );
    const rows: HostResult[] = [];
    let skipped = 0;
    for (const h of hosts) {
      const json = text(h.row_json);
      const row = json === undefined ? undefined : rowFromJson(json, nowMs);
      if (row === undefined || row.host !== h.host) {
        skipped++;
      } else {
        rows.push(row);
      }
    }
    const domains = await this.all<{
      domain: unknown;
      card_json: unknown;
      history_json: unknown;
    }>(
      "SELECT domain, card_json, history_json FROM domains WHERE project_id = ? ORDER BY rowid",
      projectId,
    );
    const cards = new Map<string, DomainCard>();
    const histories = new Map<string, DomainHistory>();
    let oddDomains = 0;
    for (const d of domains) {
      const domain = text(d.domain);
      const cardText = text(d.card_json);
      const historyText = text(d.history_json);
      const card = cardText === undefined ? undefined : cardFromJson(cardText);
      const history =
        historyText === undefined ? undefined : historyFromJson(historyText);
      if (
        domain === undefined ||
        (cardText !== undefined && card === undefined) ||
        (historyText !== undefined && history === undefined)
      ) {
        oddDomains++;
      }
      if (domain === undefined) continue;
      if (card !== undefined) cards.set(domain, card);
      if (history !== undefined) histories.set(domain, history);
    }

    const store = new ResultStore({
      onListenerError: (e) => this.log(LISTENER_FAILED, e),
    });
    store.restore(rows);
    store.restoreCards(cards);
    store.restoreHistories(histories);
    if (skipped > 0) this.log(SKIPPED_ROWS(skipped));
    if (oddDomains > 0) this.log(SKIPPED_DOMAINS(oddDomains));
    if (rows.length > MAX_ROWS) this.log(TOO_MANY_ROWS);
    return { store };
  }

  /**
   * Upserts the rows and deletes the removed hosts of the project in one transaction: all of it lands or none of it.
   * The script runs as one exec with every value written as a SQL literal, as Caido's pool would not keep a BEGIN sent
   * apart on the connection of the statements after it. "Seen in responses" is not part of a row, so it is never saved.
   */
  async saveRows(
    projectId: string,
    rows: readonly HostResult[],
    removed: readonly string[],
  ): Promise<void> {
    if (rows.length === 0 && removed.length === 0) return;
    const p = sqlLiteral(projectId);
    const statements = [
      ...removed.map(
        (host) =>
          `DELETE FROM hosts WHERE project_id = ${p} AND host = ${sqlLiteral(host)}`,
      ),
      ...rows.map(
        (r) =>
          `INSERT INTO hosts (project_id, host, domain, row_json) VALUES (${p}, ${sqlLiteral(r.host)}, ` +
          `${sqlLiteral(r.domain)}, ${sqlLiteral(rowToJson(r))}) ` +
          "ON CONFLICT (project_id, host) DO UPDATE SET domain = excluded.domain, row_json = excluded.row_json",
      ),
    ];
    await this.serial(() => runInTransaction(this.db, statements));
  }

  /**
   * Saves what is known about a domain as a whole. A part left undefined keeps what was saved, as does an empty card:
   * the store never drops a card or a history either.
   */
  async saveDomain(
    projectId: string,
    domain: string,
    card?: DomainCard,
    history?: DomainHistory,
    savedScan?: SavedScan,
  ): Promise<void> {
    const cardJson =
      card === undefined || domainCardIsEmpty(card) ? null : cardToJson(card);
    const historyJson = history === undefined ? null : historyToJson(history);
    const scanJson = savedScan === undefined ? null : savedScanJson(savedScan);
    if (cardJson === null && historyJson === null && scanJson === null) {
      return;
    }
    await this.serial(() =>
      this.run(
        "INSERT INTO domains (project_id, domain, card_json, history_json, saved_scan_json) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT (project_id, domain) DO UPDATE SET " +
          "card_json = COALESCE(excluded.card_json, card_json), " +
          "history_json = COALESCE(excluded.history_json, history_json), " +
          "saved_scan_json = COALESCE(excluded.saved_scan_json, saved_scan_json)",
        projectId,
        domain,
        cardJson,
        historyJson,
        scanJson,
      ),
    );
  }

  /** The domain's last saved scan, as saveDomain got it; undefined when there is none or it does not read. */
  async savedScan(
    projectId: string,
    domain: string,
  ): Promise<SavedScan | undefined> {
    const row = await this.get<{ saved_scan_json: unknown }>(
      "SELECT saved_scan_json FROM domains WHERE project_id = ? AND domain = ?",
      projectId,
      domain,
    );
    const json = text(row?.saved_scan_json);
    if (json === undefined) return undefined;
    try {
      return parseSavedScan(JSON.parse(json));
    } catch (e) {
      this.log(ODD_SAVED_SCAN, e);
      return undefined;
    }
  }

  /** A global setting (settings are not per project), as it was saved; undefined when unset or unreadable. */
  async getSetting<T>(key: string): Promise<T | undefined> {
    const row = await this.get<{ value: unknown }>(
      "SELECT value FROM settings WHERE key = ?",
      key,
    );
    const json = text(row?.value);
    if (json === undefined) return undefined;
    const value = parse(json);
    if (value === undefined) {
      this.log(
        `Hirdman Radar: the saved setting ${key} could not be read, the default is used`,
      );
      return undefined;
    }
    return value as T;
  }

  /** Saves a global setting as JSON; undefined deletes it. */
  setSetting(key: string, v: unknown): Promise<void> {
    if (v === undefined) {
      return this.serial(() =>
        this.run("DELETE FROM settings WHERE key = ?", key),
      );
    }
    const json = JSON.stringify(v) as string | undefined;
    if (json === undefined) {
      return Promise.reject(
        new TypeError(`the setting ${key} cannot be saved as JSON`),
      );
    }
    return this.serial(() =>
      this.run(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        key,
        json,
      ),
    );
  }

  private async readState(projectId: string): Promise<ProjectState> {
    const row = await this.get<{ private: unknown; state_json: unknown }>(
      "SELECT private, state_json FROM project_state WHERE project_id = ?",
      projectId,
    );
    if (row === undefined) return DEFAULT_STATE;
    const { scopeId, runningServerJobs, ok } = stateOf(text(row.state_json));
    if (!ok) this.log(ODD_STATE);
    return {
      private: isOne(row.private),
      ...(scopeId === undefined ? {} : { scopeId }),
      runningServerJobs,
    };
  }

  /** The project's state; a project the plugin never saw is not Private and has no running server jobs. */
  projectState(projectId: string): Promise<ProjectState> {
    return this.readState(projectId);
  }

  /**
   * Changes the parts of the project's state that `p` names and keeps the others; `scopeId: undefined` given on purpose
   * clears the scope. The scope and the running server jobs live in state_json.
   */
  setProjectState(projectId: string, p: Partial<ProjectState>): Promise<void> {
    return this.serial(async () => {
      const now = await this.readState(projectId);
      const next: ProjectState = {
        private: p.private ?? now.private,
        scopeId: Object.hasOwn(p, "scopeId") ? p.scopeId : now.scopeId,
        runningServerJobs: [...(p.runningServerJobs ?? now.runningServerJobs)],
      };
      await this.run(
        "INSERT INTO project_state (project_id, private, state_json) VALUES (?, ?, ?) " +
          "ON CONFLICT (project_id) DO UPDATE SET private = excluded.private, state_json = excluded.state_json",
        projectId,
        next.private ? 1 : 0,
        stateJson(next),
      );
    });
  }

  private record(projectId: string, r: FindingRow): FindingRecord | undefined {
    const host = text(r.host);
    const kind = text(r.kind);
    const state = FINDING_STATES.find((s) => s === r.state);
    if (host === undefined || kind === undefined || state === undefined) {
      this.log(ODD_FINDING);
      return undefined;
    }
    const findingId = text(r.finding_id);
    const requestId = text(r.request_id);
    const payloadText = text(r.payload_json);
    const payload =
      payloadText === undefined ? undefined : plannedOf(payloadText);
    if (payloadText !== undefined && payload === undefined) {
      this.log(ODD_FINDING);
    }
    return {
      projectId,
      host,
      kind,
      state,
      ...(findingId === undefined ? {} : { findingId }),
      ...(requestId === undefined ? {} : { requestId }),
      ...(payload === undefined ? {} : { payload }),
    };
  }

  private async finding(
    projectId: string,
    host: string,
    kind: string,
  ): Promise<FindingRecord | undefined> {
    const row = await this.get<FindingRow>(
      "SELECT host, kind, state, finding_id, request_id, payload_json FROM created_findings " +
        "WHERE project_id = ? AND host = ? AND kind = ?",
      projectId,
      host,
      kind,
    );
    return row === undefined ? undefined : this.record(projectId, row);
  }

  private putFinding(rec: FindingRecord): Promise<void> {
    return this.serial(() =>
      this.run(
        "INSERT INTO created_findings (project_id, host, kind, state, finding_id, request_id, payload_json) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, host, kind) DO UPDATE SET " +
          "state = excluded.state, finding_id = excluded.finding_id, request_id = excluded.request_id, " +
          "payload_json = excluded.payload_json",
        rec.projectId,
        rec.host,
        rec.kind,
        rec.state,
        rec.findingId ?? null,
        rec.requestId ?? null,
        rec.payload === undefined ? null : plannedJson(rec.payload),
      ),
    );
  }

  private async pendingFindings(projectId: string): Promise<FindingRecord[]> {
    const rows = await this.all<FindingRow>(
      "SELECT host, kind, state, finding_id, request_id, payload_json FROM created_findings " +
        "WHERE project_id = ? AND state = 'pending' ORDER BY rowid",
      projectId,
    );
    return rows
      .map((r) => this.record(projectId, r))
      .filter((r): r is FindingRecord => r !== undefined);
  }

  /**
   * How many projects the database holds data of (rows, domains, findings or state) that are not in `known`, the
   * projects Caido lists now: what is left of projects deleted in Caido. Settings belong to no project.
   */
  async orphanProjects(known: string[]): Promise<number> {
    const ids = await this.all<{ project_id: unknown }>(
      "SELECT project_id FROM hosts UNION SELECT project_id FROM domains " +
        "UNION SELECT project_id FROM created_findings UNION SELECT project_id FROM project_state",
    );
    const listed = new Set(known);
    return ids.filter((r) => {
      const id = text(r.project_id);
      return id !== undefined && !listed.has(id);
    }).length;
  }
}
