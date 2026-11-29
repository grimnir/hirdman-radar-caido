import type { Radar } from "../api/client";
import { normalize } from "../model/host-names";

import { type Clock, isAbortError, realClock } from "./clock";
import { type JobKind, jobKindLabel } from "./job-kind";
import { type JobState, jobStateFinished } from "./job-state";
import * as StatusText from "./status-text";

/** How often a long wait looks at the wall clock, which goes on while the machine sleeps. */
const CLOCK_CHECK_MS = 10_000;

let lastId = 0;

/** A server job and the client of the server it was created on, so a delete goes there even after a URL change. */
export interface ServerJob {
  readonly radar: Radar;
  readonly id: string;
}

export interface JobInit {
  readonly kind: JobKind;
  /** The Caido project the job belongs to. */
  readonly projectId: string;
  readonly domain?: string | undefined;
  readonly hosts: readonly string[];
  readonly rescan: boolean;
  /** Re-check jobs never spawn another. */
  readonly recheck: boolean;
  /** Force jobs send hosts checked in the last 24 h too. */
  readonly force?: boolean;
  readonly onChange: (job: Job) => void;
}

/** One plugin job as the Jobs list shows it. State changes are reported to the queue. */
export class Job {
  readonly id = ++lastId;
  readonly kind: JobKind;
  readonly projectId: string;
  /** The domain for domain jobs, undefined for host checks. */
  readonly domain: string | undefined;
  readonly hosts: readonly string[];
  readonly rescan: boolean;
  readonly recheck: boolean;
  readonly force: boolean;

  /** How many sources of a finished domain check did not answer; 0 until the run ends. */
  silentSources = 0;
  /** Queued by the plugin itself (traffic, re-check), so jobs the user asks for go first. */
  automatic: boolean;
  /** The server job still running for this run, or undefined. */
  serverJob: ServerJob | undefined;

  private readonly onChange: (job: Job) => void;
  private readonly clock: Clock;
  private currentState: JobState = "WAITING";
  private currentStatus = StatusText.waiting();
  private controller = new AbortController();
  /** A waiting job the worker does not take yet: a re-check before its delay is up. */
  private isHeld = false;
  private wakeRequested = false;
  private wakePause: (() => void) | undefined;

  /** Hosts are normalized and de-duplicated; invalid names are dropped. */
  constructor(init: JobInit, clock: Clock = realClock) {
    this.kind = init.kind;
    this.projectId = init.projectId;
    this.domain =
      init.domain === undefined
        ? undefined
        : (normalize(init.domain) ?? init.domain);
    this.hosts = [
      ...new Set(
        init.hosts
          .map((h) => normalize(h))
          .filter((h): h is string => h !== undefined),
      ),
    ];
    this.rescan = init.rescan;
    this.recheck = init.recheck;
    this.force = init.force ?? false;
    this.onChange = init.onChange;
    this.automatic = init.recheck;
    this.clock = clock;
    this.watch(this.controller);
  }

  get state(): JobState {
    return this.currentState;
  }

  get status(): string {
    return this.currentStatus;
  }

  /** Aborts when this run of the job is cancelled; a retry gets a new one. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get held(): boolean {
    return this.isHeld;
  }

  /** The same request: kind, domain, host set and force; rescan is not compared. */
  sameWork(other: Job): boolean {
    return (
      this.kind === other.kind &&
      this.force === other.force &&
      this.domain === other.domain &&
      this.hosts.length === other.hosts.length &&
      this.hosts.every((h) => other.hosts.includes(h))
    );
  }

  /** How a waiting job names this one: kind and label, as the Jobs list shows them. */
  displayName(): string {
    return `${jobKindLabel(this.kind)}: ${this.label()}`;
  }

  /** Undefined only for a domain job without a domain, which the queue never makes. */
  label(): string | undefined {
    if (this.recheck) return "Re-check failed";
    if (this.kind === "CHECK_HOSTS") return StatusText.hosts(this.hosts.length);
    return this.domain;
  }

  /** Runs `hook` when this run is cancelled, or at once if it already is. */
  onCancel(hook: () => void): void {
    if (this.signal.aborted) {
      hook();
    } else {
      this.signal.addEventListener("abort", hook, { once: true });
    }
  }

  /** Runner updates; ignored once the job is cancelled, so a late answer cannot revive it, and when nothing changes. */
  update(newState: JobState, newStatus: string): void {
    if (
      this.currentState === "CANCELLED" ||
      (this.currentState === newState && this.currentStatus === newStatus)
    ) {
      return;
    }
    this.currentState = newState;
    this.currentStatus = newStatus;
    this.onChange(this);
  }

  /** Marks the job cancelled; returns false if it had already finished. */
  markCancelled(notify: boolean): boolean {
    if (jobStateFinished(this.currentState)) return false;
    this.currentState = "CANCELLED";
    this.currentStatus = StatusText.cancelled();
    this.controller.abort();
    if (notify) this.onChange(this);
    return true;
  }

  /** Keeps this waiting job from the worker until `release`; the status says when it starts. */
  hold(waitStatus: string): void {
    this.isHeld = true;
    this.currentStatus = waitStatus;
  }

  /** Sets the status of a job still waiting for a worker; false (and no change) for any other job. */
  showWaiting(text: string): boolean {
    if (
      this.currentState !== "WAITING" ||
      this.isHeld ||
      this.currentStatus === text
    ) {
      return false;
    }
    this.currentStatus = text;
    return true;
  }

  /** Lets a held job run; false if it was not held or has been cancelled meanwhile. */
  release(): boolean {
    if (!this.isHeld) return false;
    this.isHeld = false;
    if (this.currentState !== "WAITING") return false;
    this.currentStatus = StatusText.waiting();
    this.onChange(this);
    return true;
  }

  /** Puts a failed job back to waiting with a fresh signal; false if it had not failed. */
  resetForRetry(): boolean {
    if (this.currentState !== "FAILED") return false;
    this.controller = new AbortController();
    this.watch(this.controller);
    this.serverJob = undefined;
    this.wakeRequested = false;
    this.currentState = "WAITING";
    this.currentStatus = StatusText.waiting();
    this.onChange(this);
    return true;
  }

  /** Ends the current or the next pause early: the user pressed Retry now, or the job was cancelled. */
  wake(): void {
    this.wakeRequested = true;
    this.wakePause?.();
  }

  /** True while a wake waits to end the next pause; for tests. */
  wakePending(): boolean {
    return this.wakeRequested;
  }

  /**
   * Waits `ms` by the sleeps' own time or by the wall clock, whichever ends first. Sleeps stand still while the
   * machine sleeps, so after a sleep the wall clock ends the wait; a wall clock set back does not make it longer,
   * because the time actually slept is counted too. The wall clock is looked at every ten seconds. Resolves early on
   * `wake` or when the job is cancelled; never rejects.
   */
  async pause(ms: number): Promise<void> {
    const end = this.clock.now() + ms;
    let slept = 0;
    while (!this.wakeRequested && !this.signal.aborted) {
      const left = Math.min(ms - slept, end - this.clock.now());
      if (left <= 0) break;
      const step = new AbortController();
      this.wakePause = () => step.abort();
      const chunk = Math.min(left, CLOCK_CHECK_MS);
      try {
        await this.clock.sleep(chunk, step.signal);
        slept += chunk;
      } catch (e) {
        if (!isAbortError(e)) throw e;
      } finally {
        this.wakePause = undefined;
      }
    }
    this.wakeRequested = false;
  }

  /** A cancel wakes a pause, so the runner sees it at once. */
  private watch(controller: AbortController): void {
    controller.signal.addEventListener("abort", () => this.wake(), {
      once: true,
    });
  }
}
