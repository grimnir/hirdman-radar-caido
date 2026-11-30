import type { Clock, HostResult } from "core";

import type { Log } from "./db";
import { HeldBack, type Repo } from "./repo";

// not ported: ProjectStore's job throttle (a domain written at most every 5 minutes or 200 rows while a job runs) and
// its urgent triage path. Burp rewrote a whole domain into the project file on each save; here a save upserts only the
// changed rows, so every change waits at most SAVE_DELAY_MS, triage included. Also not ported: the save listeners the
// Burp tab heard; the page can ask savingFails.

/** The most often a project's changed rows are written; a flush writes at once. */
export const SAVE_DELAY_MS = 1000;
/** After a failed write, when it is tried again if nothing else asks for a write first. */
export const RETRY_MS = 60_000;
/** While saving keeps failing, a line every this long. */
const REPEAT_MS = 10 * 60 * 1000;

const FAILED = "Hirdman Radar: results could not be saved";
const RECOVERED = "Hirdman Radar: results are saved again";

/** A removed host is pending as `undefined`. */
type Pending = Map<string, HostResult | undefined>;

/** A failure that comes back on every try: its first time with the cause, then a line every REPEAT_MS, and its end. */
class RepeatedFailure {
  private count = 0;
  private loggedAt = 0;

  constructor(
    private readonly log: Log,
    private readonly clock: Clock,
  ) {}

  failed(cause: unknown): void {
    const now = this.clock.now();
    this.count++;
    if (this.count === 1) {
      this.loggedAt = now;
      this.log(FAILED, cause);
    } else if (now - this.loggedAt >= REPEAT_MS) {
      this.loggedAt = now;
      this.log(`${FAILED}, still failing, ${this.count} times`);
    }
  }

  failing(): boolean {
    return this.count > 0;
  }

  worked(): void {
    if (this.count === 0) return;
    this.count = 0;
    this.log(RECOVERED);
  }
}

interface ProjectSaves {
  pending: Pending;
  /** A timer is running for this project. */
  timer: boolean;
  /** The write that runs now; the next one waits for it, so two writes of a host never swap. */
  writing: Promise<void> | undefined;
  readonly failure: RepeatedFailure;
}

/**
 * Collects the row changes of each project and writes them through the Repo: at most once per `delayMs` per project,
 * at once on flush. Projects never wait for one another. A failed write is logged, kept and tried again; nothing here
 * throws into the caller.
 */
export class SaveScheduler {
  private readonly projects = new Map<string, ProjectSaves>();

  constructor(
    private readonly repo: Repo,
    private readonly clock: Clock,
    private readonly delayMs = SAVE_DELAY_MS,
    private readonly log: Log = repo.log,
  ) {}

  private project(projectId: string): ProjectSaves {
    let p = this.projects.get(projectId);
    if (p === undefined) {
      p = {
        pending: new Map(),
        timer: false,
        writing: undefined,
        failure: new RepeatedFailure(this.log, this.clock),
      };
      this.projects.set(projectId, p);
    }
    return p;
  }

  /** Notes rows that changed and hosts that were removed; a later change of a host replaces an earlier one. */
  rowsChanged(
    projectId: string,
    rows: readonly HostResult[],
    removed: readonly string[],
  ): void {
    const p = this.project(projectId);
    for (const host of removed) p.pending.set(host, undefined);
    for (const row of rows) p.pending.set(row.host, row);
    if (p.pending.size > 0) this.schedule(projectId, p, this.delayMs);
  }

  private schedule(projectId: string, p: ProjectSaves, ms: number): void {
    if (p.timer) return;
    p.timer = true;
    this.clock
      .sleep(ms)
      .then(() => {
        p.timer = false;
        return this.write(projectId);
      })
      .catch((e: unknown) => this.log(FAILED, e));
  }

  /** Whether the project's last write failed: its results are not all saved. */
  savingFails(projectId: string): boolean {
    return this.projects.get(projectId)?.failure.failing() ?? false;
  }

  /** Writes what is pending of one project, or of every project, now; resolves once it is written or has failed. */
  async flush(projectId?: string): Promise<void> {
    const ids =
      projectId === undefined ? [...this.projects.keys()] : [projectId];
    // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
    await Promise.all(ids.map((id) => this.write(id)));
  }

  /** Waits for the project's write that runs now, then writes the rest; never rejects. */
  private async write(projectId: string): Promise<void> {
    const p = this.projects.get(projectId);
    if (p === undefined) return;
    while (p.writing !== undefined) await p.writing;
    if (p.pending.size === 0) return;
    const batch = p.pending;
    p.pending = new Map();
    const rows: HostResult[] = [];
    const removed: string[] = [];
    for (const [host, row] of batch) {
      if (row === undefined) removed.push(host);
      else rows.push(row);
    }
    const done = this.repo.saveRows(projectId, rows, removed).then(
      () => p.failure.worked(),
      (e: unknown) => {
        p.failure.failed(e);
        // The rest of the batch is written, and the held hosts cannot be written until a load of the project works,
        // which gives the caller a new store: they are dropped, not tried again.
        if (e instanceof HeldBack) return;
        // Changes made while the write ran are newer than the batch: they stay, the rest of the batch goes back.
        const merged: Pending = new Map(batch);
        for (const [host, row] of p.pending) merged.set(host, row);
        p.pending = merged;
        this.schedule(projectId, p, RETRY_MS);
      },
    );
    p.writing = done;
    try {
      await done;
    } finally {
      p.writing = undefined;
    }
  }
}
