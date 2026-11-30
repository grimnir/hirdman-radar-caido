import {
  type Clock,
  type FindingOptions,
  type HostResult,
  type Notes,
  planFindings,
  planLoginFinding,
} from "core";

import type { CaidoFindings } from "../caido/findings";
import type { Log } from "../storage/db";

/** Checked rows and login notes are gathered this long into one batch, as Burp's BurpIssues did. */
const GATHER_MS = 1000;

const FAILED = "Hirdman Radar: automatic findings could not be created";

interface AutoFindingsDeps {
  readonly clock: Clock;
  /** The finding settings of the project now; `auto` off makes nothing. */
  options(projectId: string): FindingOptions;
  /**
   * Whether the host is in the project's scope; undefined when that cannot be known now (Caido answers scope only for
   * the open project).
   */
  inScope(projectId: string, host: string): boolean | undefined;
  /** The server's /meta notes, which descriptions may end with. */
  notes(): Notes | undefined;
  /** The requests of the project's noted login pages, by host. */
  loginRequests(projectId: string): ReadonlyMap<string, string>;
  readonly findings: Pick<CaidoFindings, "create">;
  /** Runs after each project's batch: pending findings of the project may have changed. */
  created(projectId: string): void;
  readonly log: Log;
}

/** A row to plan; `loginOnly` when only its login page is new. */
interface Ask {
  readonly row: HostResult;
  readonly loginOnly: boolean;
}

/**
 * The automatic findings of checks and login pages, port of the gathering part of Java's BurpIssues: rows are gathered
 * per project for GATHER_MS, then planned with the settings of that moment and created in their own project, or kept
 * pending while another project is open. Burp could always ask its scope; here a host whose scope is not known is
 * planned as in scope and its findings wait, to be made once the project is open and Caido says it is in scope.
 */
export class AutoFindings {
  private pending = new Map<string, Map<string, Ask>>();
  private queued = false;
  private closed = false;

  constructor(private readonly deps: AutoFindingsDeps) {}

  /** A checked row, or a row whose login page was just noted. */
  offer(projectId: string, row: HostResult, loginOnly: boolean): void {
    if (this.closed) return;
    let asks = this.pending.get(projectId);
    if (asks === undefined) {
      asks = new Map();
      this.pending.set(projectId, asks);
    }
    const before = asks.get(row.host);
    asks.set(row.host, {
      row,
      loginOnly:
        before === undefined || before.loginOnly === loginOnly
          ? loginOnly
          : false,
    });
    if (this.queued) return;
    this.queued = true;
    this.deps.clock
      .sleep(GATHER_MS)
      .then(() => this.drain())
      .catch((e: unknown) => {
        this.deps.log(FAILED, e);
      });
  }

  /** Unload: rows still gathered are dropped. */
  close(): void {
    this.closed = true;
    this.pending.clear();
  }

  private async drain(): Promise<void> {
    this.queued = false;
    const batches = this.pending;
    this.pending = new Map();
    if (this.closed) return;
    for (const [projectId, asks] of batches) {
      try {
        const o = this.deps.options(projectId);
        if (!o.auto) continue;
        const notes = this.deps.notes();
        const ifInScope = new Set<string>();
        const planned = [...asks.values()].flatMap(({ row, loginOnly }) => {
          let inScope = o.includeOutOfScope
            ? false
            : this.deps.inScope(projectId, row.host);
          if (inScope === undefined) {
            ifInScope.add(row.host);
            inScope = true;
          }
          return loginOnly
            ? planLoginFinding(row, inScope, o, notes)
            : planFindings(row, inScope, o, notes);
        });
        await this.deps.findings.create(projectId, planned, {
          force: false,
          loginRequests: this.deps.loginRequests(projectId),
          ifInScope,
        });
      } catch (e) {
        this.deps.log(FAILED, e);
      }
      this.deps.created(projectId);
    }
  }
}
