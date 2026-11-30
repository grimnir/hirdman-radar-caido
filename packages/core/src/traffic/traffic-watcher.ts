import { type JobState, jobStateFinished } from "../jobs/job-state";

import type { NewHostBatcher } from "./new-host-batcher";

// not ported: HttpHandler, ToolType filters, OwnRequests, RepeatedFailure and the shared Burp timer (Burp plumbing; the adapter picks the requests and the batcher times itself on the Clock)

/** The job a batch of traffic hosts became. */
export interface TrafficCheck {
  readonly state: JobState;
  readonly hosts: readonly string[];
}

export interface TrafficDeps {
  /** The "new hosts from traffic" setting, read afresh at each request and each batch. */
  readonly enabled: () => boolean;
  /**
   * Whether the current project is Private. While it is, nothing is noted or queued, as if the setting were off. The adapter
   * also calls `reset()` on every project change and when Private is ticked.
   */
  readonly isPrivate: () => boolean;
  /** Whether the host application's tasks are paused; asked only while the watch is on. */
  readonly paused: () => boolean;
  /**
   * Queues one host check for the batch, which belongs to `projectId`: the project the watcher was last reset to. The
   * adapter returns undefined, and queues nothing, when that project is no longer the open one.
   */
  readonly queueCheck: (
    hosts: string[],
    projectId: string,
  ) => TrafficCheck | undefined;
  /** Hears when the wait for the pause starts and ends. */
  readonly waiting?: (waiting: boolean) => void;
}

/**
 * Read-only look at Caido's traffic: decides which hosts become a check, never changes a request or a response. Which
 * requests reach `noteRequest` (the plugin's own and automated tools' are left out) is the adapter's choice.
 */
export class TrafficWatcher {
  /** Raw host names noted since the last drain; past this many the set starts over. */
  static readonly MAX_NOTED = 10_000;

  readonly batcher: NewHostBatcher;
  /** In-scope hosts already offered since the last drain: their requests skip the scope check and the batcher. */
  private readonly noted = new Set<string>();
  private last: TrafficCheck | undefined;
  /** The project the pending hosts and the last check belong to, as of the last `reset`. */
  private project: string;
  /** Counts resets, so a call that was under way when one happened can tell. */
  private generation = 0;
  /** Last state told to `waiting`. */
  private told = false;

  /**
   * `makeBatcher` gets the function that takes each batch and the one to call at every timer fire (the batcher's `onTick`),
   * and returns the batcher that calls them; the watcher holds the batcher to hand hosts back to it.
   */
  constructor(
    private readonly deps: TrafficDeps,
    /** The project open now; batches are stamped with it until `reset` says another is. */
    projectId: string,
    makeBatcher: (
      flush: (hosts: string[]) => void,
      tick: () => void,
    ) => NewHostBatcher,
  ) {
    this.project = projectId;
    this.batcher = makeBatcher(
      (hosts) => {
        this.flush(hosts);
      },
      () => {
        // Java cleared the set every 60 s, whether a batch left or not: a host the 24 h rule skipped is offered again later.
        this.noted.clear();
      },
    );
  }

  private active(): boolean {
    return this.deps.enabled() && !this.deps.isPrivate();
  }

  /**
   * A project change (to `projectId`), or Private being ticked: drops the pending hosts, the noted set, the hosts the batcher holds out for a
   * day and the last check without settling it, so a check that failed in one project is never queued into another.
   */
  reset(projectId: string): void {
    this.project = projectId;
    this.generation++;
    this.noted.clear();
    this.last = undefined;
    this.batcher.reset();
    this.tell(false);
  }

  /**
   * Whether `noteRequest` for this host would ask its scope now: the watch is on, the project is not Private and the host
   * is not noted yet. The Caido adapter tests scope asynchronously, so it asks this first and skips a test it does not
   * need.
   */
  wantsScope(host: string | undefined): boolean {
    return (
      host !== undefined &&
      host !== "" &&
      !this.noted.has(host) &&
      this.active()
    );
  }

  /**
   * A request passed. Scope can depend on the path, so only an in-scope answer is remembered; `inScope` is asked only for
   * a host not yet noted. `checkedAtMs`: when the host's row was last checked, if it was.
   */
  noteRequest(
    host: string | undefined,
    inScope: () => boolean,
    checkedAtMs?: number,
  ): void {
    // A check that ended since the last batch hands its hosts back now, not only with the next batch.
    const again = this.settle();
    if (again.length > 0) this.batcher.retry(again);
    if (host === undefined || host === "" || !this.active()) return;
    if (this.noted.has(host) || !inScope()) return;
    if (this.noted.size >= TrafficWatcher.MAX_NOTED) this.noted.clear();
    this.noted.add(host);
    this.batcher.offer(host, checkedAtMs);
  }

  /** One batch is due. */
  private flush(batch: string[]): void {
    const hosts = [...new Set([...batch, ...this.settle()])];
    if (!this.active()) {
      // Turned off: what was collected is dropped, and the hosts are taken again when traffic shows them.
      this.batcher.forget(hosts);
      this.batcher.clear();
      this.tell(false);
      return;
    }
    // Paused tasks in the host application are paused here too: the hosts stay for the first batch after the resume.
    const wait = this.deps.paused();
    this.tell(wait);
    if (wait) {
      this.batcher.retry(hosts);
      return;
    }
    // While the last check waits (hourly limit, busy server), new hosts stay queued instead of piling up jobs.
    if (this.last !== undefined) {
      this.batcher.retry(hosts);
      return;
    }
    if (hosts.length === 0) return;
    const generation = this.generation;
    const job = this.deps.queueCheck(hosts, this.project);
    // A reset during the call (a project change) means the job belongs to the old project: it is not kept as `last`.
    // Dropped by the adapter (another project is open): the hosts are not held out for a day.
    if (job === undefined) this.batcher.forget(hosts);
    if (generation === this.generation) this.last = job;
  }

  /**
   * Only a finished check keeps its hosts out for a day: a failed one is queued again (its hosts come back to be sent
   * with this batch), a cancelled one lets go.
   */
  private settle(): string[] {
    const job = this.last;
    if (job === undefined || !jobStateFinished(job.state)) return [];
    this.last = undefined;
    if (job.state === "FAILED") {
      this.batcher.forget(job.hosts);
      return [...job.hosts];
    }
    if (job.state === "CANCELLED") this.batcher.forget(job.hosts);
    return [];
  }

  private tell(wait: boolean): void {
    if (wait !== this.told) {
      this.told = wait;
      this.deps.waiting?.(wait);
    }
  }
}
