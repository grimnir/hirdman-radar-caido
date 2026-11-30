import type { Clock } from "core";
import type { RowDto, RowsDelta } from "shared";

import type { Log } from "../storage/db";

/** The most often the page hears of a project's row changes. */
export const ROWS_EVERY_MS = 250;

const FAILED = "Hirdman Radar: the results page could not be updated";

interface RowsEmitterDeps {
  /** Sends "radar:rows" to the page. */
  readonly send: (delta: RowsDelta) => void;
  /** The host's row as it is now, or undefined when it is no longer in the project's results. */
  readonly row: (projectId: string, host: string) => RowDto | undefined;
  readonly clock: Clock;
  readonly log: Log;
}

/**
 * Folds bursts of row changes into one "radar:rows" event per project every ROWS_EVERY_MS, in place of Burp's
 * UpdateCoalescer. The event carries the changed rows as they are when it is sent, and the hosts that are gone.
 */
export class RowsEmitter {
  /** The hosts changed since the last event, by project. */
  private changes = new Map<string, Set<string>>();
  private timer = false;

  constructor(private readonly deps: RowsEmitterDeps) {}

  /** Notes hosts whose row changed, was added or was removed. */
  changed(projectId: string, hosts: Iterable<string>): void {
    let pending = this.changes.get(projectId);
    if (pending === undefined) {
      pending = new Set();
      this.changes.set(projectId, pending);
    }
    for (const host of hosts) pending.add(host);
    if (pending.size > 0) this.schedule();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = true;
    this.deps.clock
      .sleep(ROWS_EVERY_MS)
      .then(() => {
        this.timer = false;
        this.emit();
      })
      .catch((e: unknown) => {
        this.timer = false;
        this.deps.log(FAILED, e);
      });
  }

  private emit(): void {
    const changes = this.changes;
    this.changes = new Map();
    for (const [projectId, hosts] of changes) {
      if (hosts.size === 0) continue;
      try {
        const rows: RowDto[] = [];
        const removed: string[] = [];
        for (const host of hosts) {
          const row = this.deps.row(projectId, host);
          if (row === undefined) removed.push(host);
          else rows.push(row);
        }
        this.deps.send({ projectId, rows, removed });
      } catch (e) {
        this.deps.log(FAILED, e);
      }
    }
  }
}
