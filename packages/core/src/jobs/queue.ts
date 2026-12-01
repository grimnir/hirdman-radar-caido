import type { Clock } from "./clock";
import { Job } from "./job";
import type { JobKind } from "./job-kind";
import { jobStateFinished } from "./job-state";
import { JobRunner } from "./runner";
import * as StatusText from "./status-text";

function describe(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

/** Which lane runs a job. */
type Lane = "HOSTS" | "SUBDOMAINS";

const LANES: readonly Lane[] = ["HOSTS", "SUBDOMAINS"];

function laneOf(job: Job): Lane {
  // A subdomain search and a saved scan are one GET each, with no server job.
  return job.kind === "FIND_SUBDOMAINS" || job.kind === "SAVED_SCAN"
    ? "SUBDOMAINS"
    : "HOSTS";
}

/**
 * The plugin's job queue. One async worker loop starts jobs on two lanes: jobs with hosts run one at a time, so at
 * most one server job is live; subdomain searches and saved scans (one GET each, no server job) have a lane of their
 * own, so they never wait behind a long check. At most two jobs run at once. Among jobs with hosts, those the user
 * asks for go before traffic checks and re-checks. One queue serves every project: each job carries its own.
 */
export class JobQueue {
  /** Finished jobs shown in the Jobs strip; older ones drop off, waiting and running ones always stay. */
  static readonly KEEP_FINISHED = 50;
  static readonly CANCEL_DELETE_TIMEOUT_MS = 10_000;
  /** How long a shutdown waits for the workers and the deletes of the server jobs it stops. */
  static readonly SHUTDOWN_BUDGET_MS = 2000;

  private readonly list: Job[] = [];
  /** The job each lane runs now. */
  private readonly current = new Map<Lane, Job>();
  /** The runs in flight, one per busy lane. */
  private readonly runs = new Set<Promise<void>>();
  private readonly worker: Promise<void>;
  private wakeWorker: (() => void) | undefined;
  private closed = false;
  /** Jobs wait in the list instead of running. */
  private paused = false;
  private stopping: Promise<void> | undefined;

  /**
   * `clock` must be the clock the runner was given: the queue builds the jobs, and their waits and the 2-minute
   * re-check delay run on it.
   */
  constructor(
    private readonly runner: JobRunner,
    private readonly onChange: (job: Job) => void,
    private readonly clock: Clock,
  ) {
    this.worker = this.work();
  }

  /** Queues a job, or returns the same one already waiting or running. */
  submit(
    kind: JobKind,
    domain: string | undefined,
    hosts: readonly string[],
    rescan: boolean,
    projectId: string,
  ): Job {
    return this.add(this.job(kind, domain, hosts, rescan, projectId));
  }

  /** A check of new hosts seen in traffic: it waits behind the jobs the user asks for. */
  checkFromTraffic(hosts: readonly string[], projectId: string): Job {
    const job = this.job("CHECK_HOSTS", undefined, hosts, false, projectId);
    job.automatic = true;
    return this.add(job);
  }

  /** A host check that also sends hosts checked in the last 24 h. */
  checkAgain(hosts: readonly string[], projectId: string): Job {
    return this.add(
      this.job("CHECK_HOSTS", undefined, hosts, false, projectId, {
        force: true,
      }),
    );
  }

  /** What a plain check of these hosts would send; for the "more than 50" question. */
  toSend(hosts: readonly string[], projectId: string): string[] {
    return this.runner.toSend(projectId, hosts);
  }

  /** No job starts until `resume`: jobs wait in the list, as while the saved results load. */
  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.wake();
  }

  /** Whether either lane runs a job now. */
  busy(): boolean {
    return this.current.size > 0;
  }

  jobs(): Job[] {
    return [...this.list];
  }

  /**
   * Stops a waiting or running job. The server job, if any, is deleted in the background and counts as running until
   * that delete has settled.
   */
  cancel(job: Job): void {
    if (!job.markCancelled(true)) return;
    // Read after markCancelled: a run that sets it later sees the cancel and deletes it itself.
    if (job.serverJob !== undefined) {
      this.background(
        this.runner.deleteCancelled(job, JobQueue.CANCEL_DELETE_TIMEOUT_MS),
        "the server job could not be deleted",
      );
    }
  }

  /** Ends the current wait of a retrying job. */
  retryNow(job: Job): void {
    if (job.state === "RETRYING") job.wake();
  }

  /** Puts a failed job back in the queue. */
  retry(job: Job): void {
    if (!job.resetForRetry()) return;
    this.wake();
    this.showWaiting(laneOf(job)).forEach((j) => this.changed(j));
  }

  /** Removes a finished job from the list; jobs still waiting or running stay. */
  remove(job: Job): void {
    const i = this.list.indexOf(job);
    if (!jobStateFinished(job.state) || i < 0) return;
    this.list.splice(i, 1);
    this.changed(job);
  }

  /** Takes every finished job off the list; waiting and running ones stay. */
  removeFinished(): void {
    const gone = this.list.filter((j) => jobStateFinished(j.state));
    for (const j of gone) this.list.splice(this.list.indexOf(j), 1);
    gone.forEach((j) => this.changed(j));
  }

  /**
   * Unload: cancels every job quietly and deletes the server job of the running one. Resolves once the worker has
   * stopped and those deletes are done, or after SHUTDOWN_BUDGET_MS, whichever comes first. The delete of a job
   * cancelled earlier is not waited for: the server cancels a job nobody polls within a minute.
   */
  shutdown(): Promise<void> {
    if (this.stopping !== undefined) return this.stopping;
    this.closed = true;
    const all = [...this.list];
    const running = [...this.current.values()];
    for (const j of all) j.markCancelled(false);
    this.wake();
    // Only jobs with hosts make server jobs, and one runs at a time; a subdomain search has none.
    const deletes = running
      .filter((j) => j.serverJob !== undefined)
      .map((j) =>
        this.background(
          this.runner.deleteCancelled(j, JobQueue.SHUTDOWN_BUDGET_MS),
          "the server job could not be deleted",
        ),
      );
    this.stopping = this.stopped(deletes);
    return this.stopping;
  }

  /** Never rejects: the worker and the deletes are waited for as settled, and the budget's sleep is always ended. */
  private async stopped(deletes: Promise<void>[]): Promise<void> {
    const budget = new AbortController();
    try {
      const end = this.clock
        .sleep(JobQueue.SHUTDOWN_BUDGET_MS, budget.signal)
        .catch(() => undefined);
      // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
      const settled = Promise.allSettled([this.worker, ...deletes]);
      // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
      await Promise.race([settled, end]);
    } finally {
      budget.abort();
    }
  }

  /** A promise the queue does not wait for: a rejection goes to the plugin logs, never to the runtime. */
  private background(p: Promise<void>, what: string): Promise<void> {
    return p.catch((e: unknown) => {
      this.runner.log(`Hirdman Radar: ${what}: ${describe(e)}`);
    });
  }

  /** Calls code outside the queue; what it throws goes to the plugin logs, and the queue goes on. */
  private guard(what: string, call: () => void): void {
    try {
      call();
    } catch (e) {
      this.runner.log(`Hirdman Radar: ${what}: ${describe(e)}`);
    }
  }

  private job(
    kind: JobKind,
    domain: string | undefined,
    hosts: readonly string[],
    rescan: boolean,
    projectId: string,
    o: { force?: boolean; recheck?: boolean } = {},
  ): Job {
    return new Job(
      {
        kind,
        projectId,
        domain,
        hosts,
        rescan,
        recheck: o.recheck ?? false,
        force: o.force ?? false,
        onChange: (j) => this.changed(j),
      },
      this.clock,
    );
  }

  /** The worker loop: starts the next job of each free lane, then sleeps until something changes. */
  private async work(): Promise<void> {
    for (;;) {
      // Made before the lanes are looked at, so a change while they are (an onChange that submits) is not missed.
      // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
      const woken = new Promise<void>((resolve) => {
        this.wakeWorker = resolve;
      });
      if (this.closed) break;
      for (const lane of LANES) this.startNext(lane);
      await woken;
    }
    // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
    await Promise.allSettled(this.runs);
  }

  private wake(): void {
    this.wakeWorker?.();
  }

  private startNext(lane: Lane): void {
    if (this.paused || this.current.has(lane)) return;
    const next = this.nextWaiting(lane);
    if (next === undefined) return;
    this.current.set(lane, next);
    this.showWaiting(lane).forEach((j) => this.changed(j));
    const run = this.background(
      this.runOne(lane, next),
      "the job queue failed after a job",
    );
    this.runs.add(run);
    void run.finally(() => this.runs.delete(run));
  }

  private async runOne(lane: Lane, job: Job): Promise<void> {
    let again: string[] = [];
    try {
      again = await this.run(job);
    } finally {
      // Whatever happened, the lane is free again and takes its next job.
      this.current.delete(lane);
      this.wake();
    }
    const pruned = this.pruneFinished();
    // Until the next job starts (none while paused), no job is named as the one they wait for.
    const waiting = this.showWaiting(lane);
    if (pruned) this.changed(job);
    waiting.forEach((j) => this.changed(j));
    if (again.length > 0) this.scheduleRecheck(again, job.projectId);
  }

  /** Whatever the run throws, the job ends and the worker goes on with the next one. */
  private async run(job: Job): Promise<string[]> {
    try {
      return await this.runner.run(job);
    } catch (e) {
      job.update("FAILED", StatusText.failed(JobRunner.CRASHED));
      // If logging fails too, the job is already marked failed.
      this.guard("a failed job could not be logged", () =>
        this.runner.crashed(job, e),
      );
      return [];
    }
  }

  private pruneFinished(): boolean {
    let extra =
      this.list.filter((j) => jobStateFinished(j.state)).length -
      JobQueue.KEEP_FINISHED;
    let pruned = false;
    for (let i = 0; extra > 0 && i < this.list.length;) {
      const j = this.list[i];
      if (j !== undefined && jobStateFinished(j.state)) {
        this.list.splice(i, 1);
        extra--;
        pruned = true;
      } else {
        i++;
      }
    }
    return pruned;
  }

  /** Jobs the user asked for first, then the plugin's own; in the order they came within each. */
  private nextWaiting(lane: Lane): Job | undefined {
    let firstAutomatic: Job | undefined;
    for (const j of this.list) {
      if (laneOf(j) !== lane || j.state !== "WAITING" || j.held) continue;
      if (!j.automatic) return j;
      firstAutomatic ??= j;
    }
    return firstAutomatic;
  }

  /** Names the running job in the status of the jobs waiting for it; returns the changed ones. */
  private showWaiting(lane: Lane): Job[] {
    const running = this.current.get(lane);
    const text =
      running === undefined
        ? StatusText.waiting()
        : StatusText.waitingFor(running.displayName());
    return this.list.filter(
      (j) => j !== running && laneOf(j) === lane && j.showWaiting(text),
    );
  }

  /** Hosts the server could not check get one more try, as a job of their own that waits in the list, cancellable. */
  private scheduleRecheck(hosts: string[], projectId: string): void {
    if (this.closed) return;
    const recheck = this.job(
      "CHECK_HOSTS",
      undefined,
      hosts,
      false,
      projectId,
      {
        recheck: true,
      },
    );
    if (!this.makeRoomForRecheck(recheck)) return;
    recheck.hold(
      StatusText.recheckAt(
        this.clock.now() + JobRunner.RECHECK_DELAY_MS,
        this.runner.formatTime,
      ),
    );
    if (this.add(recheck) !== recheck) return;
    this.background(this.releaseWhenDue(recheck), "a re-check failed");
  }

  /**
   * A project keeps one re-check per host set in the list. Returns false when one for the same hosts is still waiting
   * (held or not) or running: the new one is not needed. A done or failed one for the same hosts is dropped to make
   * room; a cancelled one is the user's decision and stays. (Burp keeps them all; this is a deliberate difference.)
   */
  private makeRoomForRecheck(recheck: Job): boolean {
    const earlier = this.list.filter(
      (j) =>
        j.recheck && j.projectId === recheck.projectId && j.sameWork(recheck),
    );
    if (earlier.some((j) => !jobStateFinished(j.state))) return false;
    for (const j of earlier) {
      if (j.state === "CANCELLED") continue;
      this.list.splice(this.list.indexOf(j), 1);
      this.changed(j);
    }
    return true;
  }

  /**
   * Lets the re-check go once its delay is up. The job's own pause counts both the time its sleeps took and the
   * wall clock, looked at every ten seconds, so a machine that slept does not hold it back; a cancel or the
   * shutdown ends the wait at once, and a cancelled re-check is not released.
   */
  private async releaseWhenDue(recheck: Job): Promise<void> {
    try {
      await recheck.pause(JobRunner.RECHECK_DELAY_MS);
    } catch (e) {
      // A clock that fails must not hold the re-check for good: it goes now.
      this.runner.log(
        `Hirdman Radar: the re-check wait failed: ${describe(e)}`,
      );
    }
    if (recheck.release()) {
      this.wake();
      this.showWaiting(laneOf(recheck)).forEach((j) => this.changed(j));
    }
  }

  /** Queues the job unless the queue is closed; an active job of the same project doing the same work is returned instead. */
  private add(job: Job): Job {
    if (this.closed) return job;
    // A held re-check does not swallow a check the user asks for now.
    const same = this.list.find(
      (j) =>
        !jobStateFinished(j.state) &&
        !j.held &&
        j.projectId === job.projectId &&
        j.sameWork(job),
    );
    if (same !== undefined) {
      // The user asks for a check the plugin queued: it goes with the user's jobs now.
      if (!job.automatic) same.automatic = false;
      this.guard("the event log failed", () => this.runner.alreadyQueued(same));
      return same;
    }
    this.list.push(job);
    this.wake();
    const waiting = this.showWaiting(laneOf(job));
    this.guard("the event log failed", () => this.runner.queued(job));
    this.changed(job);
    waiting.filter((j) => j !== job).forEach((j) => this.changed(j));
    return job;
  }

  /** Every report of a job goes through here: a listener that throws is logged and never stops the queue. */
  private changed(job: Job): void {
    if (this.closed) return;
    this.guard("a Jobs list update failed", () => this.onChange(job));
  }
}
