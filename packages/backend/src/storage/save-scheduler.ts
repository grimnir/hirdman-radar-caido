import type { Clock, HostResult } from "core";

import type { Log } from "./db";
import { HeldBack, type Repo, StaleBatch } from "./repo";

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

/** A removed host is pending as `undefined`; `epoch` is the Repo's holdEpoch when the change came. */
type Pending = Map<string, { row: HostResult | undefined; epoch: number }>;

/**
 * A failure that comes back on every try: its first time with the cause, then a line every REPEAT_MS, and its end.
 * Changes held back by a failed load count too: logged once, and they end with a save after the hold is lifted.
 */
class RepeatedFailure {
  private count = 0;
  private loggedAt = 0;
  /** Changes were lost to a hold, or a write worked while the project was held: not saved again yet. */
  private held = false;

  constructor(
    private readonly log: Log,
    private readonly clock: Clock,
  ) {}

  failed(cause: unknown): void {
    const now = this.clock.now();
    this.count++;
    if (this.count === 1) {
      this.loggedAt = now;
      if (!this.held) this.log(FAILED, cause);
    } else if (now - this.loggedAt >= REPEAT_MS) {
      this.loggedAt = now;
      this.log(`${FAILED}, still failing, ${this.count} times`);
    }
  }

  heldBack(cause: HeldBack): void {
    if (!this.held && this.count === 0) this.log(FAILED, cause);
    this.held = true;
  }

  failing(): boolean {
    return this.count > 0;
  }

  /** A write worked; while the project is still held, its results are not all saved yet. */
  worked(stillHeld: boolean): void {
    if (stillHeld) {
      if (this.count > 0) this.held = true;
      this.count = 0;
      return;
    }
    if (this.count === 0 && !this.held) return;
    this.count = 0;
    this.held = false;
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
    const epoch = this.repo.holdEpoch(projectId);
    for (const host of removed) p.pending.set(host, { row: undefined, epoch });
    for (const row of rows) p.pending.set(row.host, { row, epoch });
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

  /** Whether the project's last write failed, or a failed load holds it: its results are not all saved. */
  savingFails(projectId: string): boolean {
    return (
      this.repo.isHeld(projectId) ||
      (this.projects.get(projectId)?.failure.failing() ?? false)
    );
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
    // Changes from before a working load lifted a hold came from the empty store of the failed load: stale.
    const epoch = this.repo.holdEpoch(projectId);
    for (const [host, change] of batch) {
      if (change.epoch !== epoch) batch.delete(host);
    }
    if (batch.size === 0) return;
    const rows: HostResult[] = [];
    const removed: string[] = [];
    for (const [host, { row }] of batch) {
      if (row === undefined) removed.push(host);
      else rows.push(row);
    }
    const done = this.repo.saveRows(projectId, rows, removed, epoch).then(
      () => p.failure.worked(this.repo.isHeld(projectId)),
      (e: unknown) => {
        // A load worked while the batch waited: the batch is stale and nothing of it was written.
        if (e instanceof StaleBatch) return;
        // The rest of the batch is written, and the held hosts cannot be written until a load of the project works,
        // which gives the caller a new store: they are dropped, not tried again.
        if (e instanceof HeldBack) {
          p.failure.heldBack(e);
          return;
        }
        p.failure.failed(e);
        // Changes made while the write ran are newer than the batch: they stay, the rest of the batch goes back.
        const merged: Pending = new Map(batch);
        for (const [host, change] of p.pending) merged.set(host, change);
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
