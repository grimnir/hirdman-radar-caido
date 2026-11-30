import {
  type Clock,
  hasLeaks,
  highlightColor,
  HistoryMarks as HistoryQueue,
  type HostResult,
  HostTraffic,
  type Options,
  type ResultStore,
  type Unsubscribe,
} from "core";

import type { HistoryMarks } from "./history";
import type { Steps } from "./steps";

const LOOKUP_FAILED = "Hirdman Radar: the Traffic column lookup failed";
const REDRAW_FAILED = "Hirdman Radar: the Traffic column could not be redrawn";
const HISTORY_SKIPPED = "Hirdman Radar: HTTP History marks skipped an item";

interface TrafficMarksDeps {
  storeFor(projectId: string): ResultStore;
  currentProjectId(): string | undefined;
  options(): Options;
  isPrivate(projectId: string): boolean;
  /** A Traffic column flag of the project's table changed. Called on the proxy's path too, so it must be cheap. */
  trafficChanged(projectId: string): void;
  readonly clock: Clock;
  readonly steps: Steps;
  /** Caido's HTTP History, read and coloured. */
  readonly marks: HistoryMarks;
  /** The hook's log, once per message. */
  logOnce(message: string, cause: unknown): void;
}

/** What one project's table keeps: its Traffic column flags and the hosts waiting for a history walk. */
interface ProjectMarks {
  readonly projectId: string;
  readonly store: ResultStore;
  readonly traffic: HostTraffic;
  readonly history: HistoryQueue;
  unsubscribe: Unsubscribe;
}

/**
 * The Caido side of Java's HostTraffic and HistoryMarks, for each project's table.
 *
 * The Traffic column: the hosts with leaks are looked up in Caido's requests, one host per queued step with core's pause
 * between steps, in the project's own Caido and never while it is Private; a host whose lookup could not be made stays
 * unknown until the project is open again. Traffic that passes marks a host at once (`seen`).
 *
 * The history walk: a host whose check gives High or Medium while the highlight is on waits for the next walk, and every
 * 30 s the open project's batch is walked, page by page of its answered requests, with each request coloured by the
 * live highlight's rules: never over a colour, only while the project is current, and nothing once the setting is off.
 *
 * Nothing is sent anywhere: both only read and colour what Caido holds.
 */
export class TrafficMarks {
  private readonly projects = new Map<ResultStore, ProjectMarks>();
  private closed = false;

  constructor(private readonly deps: TrafficMarksDeps) {
    void this.ticking();
  }

  /** The project's flag for the host: true with traffic, false without, undefined while not known. */
  traffic(projectId: string, host: string): boolean | undefined {
    return this.of(projectId).traffic.traffic(host);
  }

  /** A response of the host passed Caido in the project. A redraw that throws reaches the caller. */
  seen(projectId: string, host: string): void {
    if (!this.closed) this.of(projectId).traffic.seen(host);
  }

  /** The project is open again, or no longer Private: its hosts still unknown are looked up. */
  reopened(projectId: string): void {
    if (this.closed) return;
    const p = this.of(projectId);
    if (p.traffic.lookUpRows(p.store.all()))
      this.later(p, HostTraffic.PAUSE_MS);
  }

  /** No more lookups, walks or flags. */
  close(): void {
    this.closed = true;
    for (const p of this.projects.values()) {
      p.unsubscribe();
      p.traffic.close();
      p.history.close();
    }
  }

  /** The project's marks; made on first use, when its rows with leaks are looked up and its checks are listened to. */
  private of(projectId: string): ProjectMarks {
    const store = this.deps.storeFor(projectId);
    const known = this.projects.get(store);
    if (known !== undefined) return known;
    const p: ProjectMarks = {
      projectId,
      store,
      traffic: new HostTraffic(
        (h) => store.peek(h) !== undefined,
        () => {
          this.deps.trafficChanged(projectId);
        },
      ),
      history: new HistoryQueue(),
      unsubscribe: () => undefined,
    };
    this.projects.set(store, p);
    if (this.closed) return p;
    p.unsubscribe = store.addCheckListener((row) => {
      this.checked(p, row);
    });
    if (p.traffic.lookUpRows(store.all())) this.later(p, HostTraffic.PAUSE_MS);
    return p;
  }

  /** A check came in: a host that leaks gets its lookup, and a High or Medium host waits for the walk. */
  private checked(p: ProjectMarks, row: HostResult): void {
    try {
      if (hasLeaks(row) && p.traffic.lookUp([row.host])) {
        this.later(p, HostTraffic.PAUSE_MS);
      }
      p.history.offer(row, this.deps.options().highlight);
    } catch (e) {
      // The store's listener runs on the job's path: never throw back.
      this.deps.logOnce(LOOKUP_FAILED, e);
    }
  }

  /** Queues the next lookup after the pause. */
  private later(p: ProjectMarks, delayMs: number): void {
    void this.deps.clock.sleep(delayMs).then(() => {
      if (this.closed) return;
      // Dropped by a full queue: it waits a pause more, so a lookup is always on its way while hosts wait.
      if (!this.deps.steps.add(LOOKUP_FAILED, () => this.lookUpOne(p))) {
        this.later(p, HostTraffic.PAUSE_MS);
      }
    });
  }

  /** One host's lookup; whatever happens, the answer (or its absence) goes back and the next lookup is scheduled. */
  private async lookUpOne(p: ProjectMarks): Promise<void> {
    const host = p.traffic.next();
    if (host === undefined) return;
    let found: boolean | undefined;
    let tookMs = 0;
    try {
      if (
        this.deps.currentProjectId() === p.projectId &&
        !this.deps.isPrivate(p.projectId)
      ) {
        const start = this.deps.clock.now();
        found = await this.deps.marks.hasTraffic(host, p.projectId);
        tookMs = this.deps.clock.now() - start;
      }
    } finally {
      const out = p.traffic.record(host, found, tookMs);
      for (const e of out.errors) this.deps.logOnce(REDRAW_FAILED, e);
      if (out.delayMs !== undefined) this.later(p, out.delayMs);
    }
  }

  /** Every PERIOD_MS, after the last walk ended, the open project's batch may be walked. */
  private async ticking(): Promise<void> {
    while (!this.closed) {
      await this.deps.clock.sleep(HistoryQueue.PERIOD_MS);
      if (this.closed) return;
      try {
        await this.walk();
      } catch (e) {
        this.deps.logOnce(HISTORY_SKIPPED, e);
      }
    }
  }

  private async walk(): Promise<void> {
    const projectId = this.deps.currentProjectId();
    if (projectId === undefined) return;
    const p = this.of(projectId);
    const start = this.deps.clock.now();
    const hosts = p.history.next(start, this.deps.options().highlight);
    if (hosts === undefined) return;
    try {
      for (const host of hosts) {
        try {
          await this.walkHost(p, host);
        } catch (e) {
          // A page that cannot be read ends this host's walk, not the batch's.
          this.deps.logOnce(HISTORY_SKIPPED, e);
        }
      }
    } finally {
      p.history.walked(start, this.deps.clock.now() - start);
    }
  }

  /** The host's answered requests, page by page; each one is coloured unless it has a colour. */
  private async walkHost(p: ProjectMarks, host: string): Promise<void> {
    let after: string | undefined;
    do {
      if (!this.going()) return;
      const page = await this.deps.marks.requestsOf(host, p.projectId, after);
      // Another project is open: its requests are not this project's.
      if (page === undefined) return;
      for (const id of page.ids) {
        // Read for each request: a risk that fell, or the setting turned off, leaves the rest alone.
        const color = highlightColor(p.store.peek(host), undefined);
        if (!this.going() || color === undefined) return;
        try {
          await this.deps.marks.color(id, color, p.projectId);
        } catch (e) {
          // One request that cannot be read must not stop the walk.
          this.deps.logOnce(HISTORY_SKIPPED, e);
        }
      }
      after = page.next;
    } while (after !== undefined);
  }

  private going(): boolean {
    return !this.closed && this.deps.options().highlight;
  }
}
