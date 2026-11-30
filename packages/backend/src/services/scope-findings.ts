import {
  type Clock,
  type FindingOptions,
  type HostResult,
  type Notes,
  planFindings,
} from "core";

import type { CaidoFindings } from "../caido/findings";
import type { Log } from "../storage/db";

/** "Add to scope" on many hosts makes one change per host: they are gathered this long into one pass. */
export const GATHER_MS = 1000;

const PASS_FAILED =
  "Hirdman Radar: findings after a scope change could not be created";

interface ScopeFindingsDeps {
  /** The project's rows now. */
  rows(): readonly HostResult[];
  options(): FindingOptions;
  /** Whether a base URL (https://<host>/) is in the project's scope now. */
  inScope(baseUrl: string): boolean | Promise<boolean>;
  /** Creates the findings of rows that came into scope; see scopeReport. */
  report(rows: readonly HostResult[]): Promise<number>;
  log: Log;
  clock: Clock;
}

/** The base URL Burp asked its scope about. */
function baseUrl(host: string): string {
  return `https://${host}/`;
}

/**
 * Port of Java ScopeIssues. After a scope change, checked rows that came into scope may now be due their findings.
 * Only those are offered: rows in scope before got theirs at their check, and offering them again would bring back
 * findings deleted in Caido as false ones ("Create findings for selected hosts" does that on purpose). With out-of-scope
 * hosts included every finding was created at the check, so there is no pass at all. One per project; the wiring calls
 * seed once the project's rows are loaded and scopeChanged when its scope changes.
 */
export class ScopeFindings {
  /** Whether each checked host was in scope when last looked at. */
  private readonly known = new Map<string, boolean>();
  /** `known` holds the scope of the saved rows. */
  private seeded = false;
  /** The pass that waits for the gathering to end, if any. */
  private waiting: Promise<void> | undefined;
  // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ScopeFindingsDeps) {}

  /** Seed and passes run one at a time, as Java's synchronized methods did. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Once the saved results are in: notes the scope of every checked row, whatever the settings say now, so a host that
   * comes into scope after the finding settings change still gets its finding.
   */
  seed(): Promise<void> {
    return this.serial(async () => {
      try {
        await this.note();
      } catch (e) {
        this.deps.log(PASS_FAILED, e);
      }
    });
  }

  /**
   * Scope edits come in bursts: changes made while a pass waits are covered by that pass. When no pass can create a
   * finding (out-of-scope hosts included, or no automatic findings), nothing is scheduled at all. Resolves when the
   * pass this change belongs to has run.
   */
  scopeChanged(): Promise<void> {
    if (!this.passCanFollow()) return Promise.resolve();
    this.waiting ??= this.deps.clock
      .sleep(GATHER_MS)
      .then(() => this.serial(() => this.pass()));
    return this.waiting;
  }

  /** The settings only, no row and no scope question. A failed read leaves the decision to the pass. */
  private passCanFollow(): boolean {
    try {
      const o = this.deps.options();
      return o.auto && !o.includeOutOfScope;
    } catch {
      return true;
    }
  }

  private async pass(): Promise<void> {
    // A change from now on waits for a pass of its own.
    this.waiting = undefined;
    let due: HostResult[] = [];
    try {
      const o = this.deps.options();
      if (!o.auto || o.includeOutOfScope) return;
      due = await this.cameIn();
      if (due.length > 0) await this.deps.report(due);
    } catch (e) {
      // Offered again on the next change.
      for (const r of due) this.known.set(r.host, false);
      this.deps.log(PASS_FAILED, e);
    }
  }

  /** Checked rows in scope now that were not before; a row not looked at yet counts as out. The first call only notes. */
  private async cameIn(): Promise<HostResult[]> {
    if (!this.seeded) {
      await this.note();
      return [];
    }
    const due: HostResult[] = [];
    for (const r of this.deps.rows()) {
      if (r.status !== "CHECKED") continue;
      const now = await this.inScope(r.host);
      const before = this.known.get(r.host);
      this.known.set(r.host, now);
      if (now && before !== true) due.push(r);
    }
    return due;
  }

  private async note(): Promise<void> {
    for (const r of this.deps.rows()) {
      if (r.status === "CHECKED") {
        this.known.set(r.host, await this.inScope(r.host));
      }
    }
    this.seeded = true;
  }

  private async inScope(host: string): Promise<boolean> {
    try {
      return await this.deps.inScope(baseUrl(host));
    } catch {
      return false;
    }
  }
}

/**
 * The report of ScopeFindings for one project: plans the rows' findings as in scope (they are now) and creates them,
 * or keeps them pending while another project is open. Returns how many were created or wait.
 */
export function scopeReport(
  findings: Pick<CaidoFindings, "create">,
  projectId: string,
  options: () => FindingOptions,
  notes?: () => Notes | undefined,
): (rows: readonly HostResult[]) => Promise<number> {
  return async (rows) => {
    const o = options();
    const n = notes?.();
    const planned = rows.flatMap((r) => planFindings(r, true, o, n));
    const { created, pending } = await findings.create(projectId, planned, {
      force: false,
    });
    return created + pending;
  };
}
