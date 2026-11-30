import type { Clock } from "core";
import type { DomainDto, DomainsDelta } from "shared";

import type { Log } from "../storage/db";

import { ROWS_EVERY_MS } from "./emitter";

const FAILED = "Hirdman Radar: the domain lines could not be updated";

interface DomainsEmitterDeps {
  /** Sends "radar:domains" to the page. */
  readonly send: (delta: DomainsDelta) => void;
  /** The domain's card and history as they are now. */
  readonly domain: (projectId: string, domain: string) => DomainDto;
  readonly clock: Clock;
  readonly log: Log;
}

/** RowsEmitter's twin for the lines above the table: one "radar:domains" per project every ROWS_EVERY_MS at most. */
export class DomainsEmitter {
  private changes = new Map<string, Set<string>>();
  private timer = false;

  constructor(private readonly deps: DomainsEmitterDeps) {}

  changed(projectId: string, domains: Iterable<string>): void {
    let pending = this.changes.get(projectId);
    if (pending === undefined) {
      pending = new Set();
      this.changes.set(projectId, pending);
    }
    for (const d of domains) pending.add(d);
    if (pending.size === 0 || this.timer) return;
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
    for (const [projectId, domains] of changes) {
      if (domains.size === 0) continue;
      try {
        this.deps.send({
          projectId,
          domains: [...domains].map((d) => this.deps.domain(projectId, d)),
        });
      } catch (e) {
        this.deps.log(FAILED, e);
      }
    }
  }
}
