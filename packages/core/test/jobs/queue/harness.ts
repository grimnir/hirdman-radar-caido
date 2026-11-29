import {
  check as checkOf,
  type Clock,
  type Job,
  JobQueue,
  type RunnerDeps,
  type SubdomainList,
} from "../../../src/index";
import { check, done, hang, page, rootCheck } from "../../fakes/fake-radar";
import { TestClock } from "../../fakes/test-clock";
import { flush, Harness } from "../runner/harness";

/** 09:00 UTC, so a re-check two minutes on reads "Retry at 09:02". */
const NINE = Date.parse("2026-11-26T09:00:00Z");

/** The project of every queue test job unless a test names another. */
export const P = "p1";

/** Every sleep asked of the clock it wraps, in milliseconds. */
class RecordingClock implements Clock {
  readonly sleeps: number[] = [];

  constructor(private readonly inner: Clock) {}

  now(): number {
    return this.inner.now();
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    this.sleeps.push(ms);
    return this.inner.sleep(ms, signal);
  }
}

/** Queues made by the tests of a file, shut down after each test as Burp's tearDown did. */
const open: JobQueue[] = [];

export function closeQueues(): void {
  for (const q of open.splice(0)) void q.shutdown();
}

/**
 * Lets ready code run, one microtask turn at a time, until `condition` holds; Burp's waitUntil. Fails when it does
 * not hold after `turns` turns.
 */
export async function until(
  condition: () => boolean,
  turns = 20_000,
): Promise<void> {
  for (let i = 0; i < turns; i++) {
    if (condition()) return;
    await flush(1);
  }
  throw new Error(`condition not met in ${turns} turns`);
}

/**
 * One queue test: the runner harness and a queue on one clock. "instant": sleeps end at once and move the clock on
 * by their length, as Burp's skipping timer did. "manual": sleeps end only when the test moves `manual` on.
 */
export class QueueHarness extends Harness {
  readonly manual = new TestClock(NINE);
  /** The clock of the queue, its runner and its jobs. */
  readonly queueClock: RecordingClock;
  /** Changes the queue reported. */
  changes = 0;

  constructor(mode: "instant" | "manual" = "instant") {
    super(NINE);
    this.queueClock = new RecordingClock(
      mode === "instant" ? this.clock : this.manual,
    );
  }

  /** Every sleep of the queue's clock: runner waits and re-check delays. */
  get sleeps(): number[] {
    return this.queueClock.sleeps;
  }

  queue(
    over: Partial<RunnerDeps> = {},
    onChange: (j: Job) => void = () => {
      this.changes++;
    },
  ): JobQueue {
    const q = new JobQueue(
      this.runner({ clock: this.queueClock, ...over }),
      onChange,
      this.queueClock,
    );
    open.push(q);
    return q;
  }

  /** Holds the hosts worker on a first domain job, so later jobs stay waiting. */
  async holdWorker(q: JobQueue): Promise<{ job: Job; release: () => void }> {
    const held = hang(page(1, true, rootCheck("hold.example.com"), done(0, 0)));
    this.radar.polls.push(held);
    const polls = this.radar.pollAfters.length;
    const job = q.submit("FIND_AND_CHECK", "hold.example.com", [], false, P);
    // Burp waited for "poll j1 0"; the poll of this job is the next one, whatever its id.
    await until(() => this.radar.pollAfters.length > polls);
    return { job, release: held.release };
  }

  /**
   * One explicit step of the hosts worker: a job that sends nothing goes through the queue and is taken off the list.
   * The worker runs jobs in order, so everything queued before it has been dealt with.
   */
  async drain(q: JobQueue): Promise<void> {
    this.store.apply(
      undefined,
      checkOf({ root: false, domain: "marker.example.com", hcChecked: true }),
      this.queueClock.now(),
    );
    const marker = q.submit(
      "CHECK_HOSTS",
      undefined,
      ["marker.example.com"],
      false,
      P,
    );
    await until(() => marker.state === "DONE");
    q.remove(marker);
  }

  /** What each started server job was for: its domain, or its first host. */
  startedNames(): string[] {
    return this.radar.started.map((r) => r.domain ?? r.hosts?.[0] ?? "");
  }

  /** Event lines of jobs queued, or found already in the queue. */
  queueEvents(): string[] {
    return this.events.filter(
      (e) => e.includes("queued") || e.includes("already in the queue"),
    );
  }

  /** Runs a domain job with one unchecked host; returns the re-check waiting for its delay. */
  async pendingRecheck(q: JobQueue): Promise<Job> {
    this.radar.polls.push(
      page(
        2,
        true,
        rootCheck("a.example.com"),
        check("x.a.example.com", false),
        done(1, 1),
      ),
    );
    const j = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
    await until(() => j.state === "DONE" && q.jobs().length === 2);
    const recheck = q.jobs()[1];
    if (recheck === undefined) throw new Error("no re-check");
    return recheck;
  }
}

export function list(domain: string, ...hosts: string[]): SubdomainList {
  return {
    domain,
    subdomains: hosts.map((host) => ({ host, priority: 0 })),
    failedSources: [],
  };
}
