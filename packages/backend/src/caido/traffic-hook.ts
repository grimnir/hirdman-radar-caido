import type { Request, Response } from "caido:utils";
import {
  type Clock,
  highlightColor,
  HostHarvest,
  type LoginPage,
  LoginWatch,
  NewHostBatcher,
  type Options,
  type ResultStore,
  type SeenResponse,
  serverHost,
  type TrafficCheck,
  TrafficWatcher,
} from "core";

import type { Log } from "../storage/db";
import type { BackendSDK } from "../types";

import { HistoryMarks, type HistorySdk } from "./history";
import { seenResponse } from "./seen-response";
import { Steps } from "./steps";
import { TrafficMarks } from "./traffic-marks";

const REQUEST_SKIPPED = "Hirdman Radar: traffic check skipped a request";
const RESPONSE_SKIPPED = "Hirdman Radar: login page check skipped a response";
const HIGHLIGHT_SKIPPED =
  "Hirdman Radar: HTTP History highlight skipped a response";
const CHECK_FAILED = "Hirdman Radar: traffic check failed";
const PROJECT_SKIPPED = "Hirdman Radar: traffic check skipped a project change";

/**
 * How long after a response the read that confirms its project may take to answer. Caido's Request does not say which
 * project it came in, so that project is known only from reads of Caido made after it; an answer that comes later says
 * too little about the moment the response came, and the response is left alone.
 */
export const ARRIVAL_READ_MS = 1000;

/**
 * The project a response came in, as the plugin had it when the handler was given the response: the open project it
 * followed and how many project changes it had seen (see RadarPlugin.generation). Work deferred past the handler acts
 * only while both are still the same, so a project left and opened again in between drops it.
 */
export interface ProjectStamp {
  readonly projectId: string;
  readonly generation: number;
}

/** The part of Caido's SDK the hook uses. */
interface TrafficSdk extends HistorySdk {
  readonly events: Pick<
    BackendSDK["events"],
    "onInterceptResponse" | "onProjectChange"
  >;
}

interface TrafficHookDeps {
  /** The results table of a project. */
  storeFor(projectId: string): ResultStore;
  /** The open project, read on every response; undefined while none is open. */
  currentProjectId(): string | undefined;
  /** How many times the open project the plugin follows changed; read on every response, so cheap. */
  projectGeneration(): number;
  /** The settings of the moment, read on every response. */
  options(): Options;
  isPrivate(projectId: string): boolean;
  /**
   * Whether the request is in the scope of the stamped project; asked only for a host whose answer the traffic check
   * wants. False unless a read of Caido made after the call finds the stamped project with no project change since.
   */
  inScope(req: Request, stamp: ProjectStamp): Promise<boolean>;
  /**
   * Whether the stamped project is still the open one, by a read of Caido made after the call, with no project change
   * seen since the stamp; false when Caido gave no answer. `currentProjectId` is cached and may still name the project
   * that was left: what a response notes in the table, and every batch, wait for this.
   */
  isCurrent(stamp: ProjectStamp): Promise<boolean>;
  /** Where a batch of new hosts becomes a host check; JobQueue's checkFromTraffic. */
  readonly queue: {
    checkFromTraffic(hosts: readonly string[], projectId: string): TrafficCheck;
  };
  /** A login page noted on a host of the table, with the request that showed it. */
  onLogin(host: string, page: LoginPage, requestId: string): void;
  /** Names found under a table domain, already added to the table as Found rows seen in responses. */
  onHarvest(domain: string, hosts: string[]): void;
  /**
   * A Traffic column flag of the project's table changed, so the table is redrawn. Every response's host can change one,
   * so this runs on the proxy's path and must be cheap.
   */
  trafficChanged(projectId: string): void;
  readonly log: Log;
  readonly clock: Clock;
}

interface TrafficStats {
  /** Responses the handler was given. */
  readonly responses: number;
  /** The handler's own time, summed and at most, in milliseconds; the queued steps are not counted. */
  readonly handlerMs: number;
  readonly maxMs: number;
}

export interface TrafficHook {
  stats(): TrafficStats;
  /** The Traffic column of a host of the project's table: true with traffic, false without, undefined while not known. */
  traffic(projectId: string, host: string): boolean | undefined;
  /** The project's saved results are in: its hosts with leaks are looked up, as after a project change. */
  loaded(projectId: string): void;
  /** Unload: no more lookups, walks, colours or traffic checks; later responses are left alone. */
  close(): void;
}

/** The clock the handler is timed with: performance.now where the runtime has it (Caido's types do not say), else Date. */
function elapsedClock(): () => number {
  const perf = (globalThis as { performance?: { now?: () => number } })
    .performance;
  const now = perf?.now;
  return typeof now === "function" ? () => now.call(perf) : () => Date.now();
}

/** What the hook keeps for one results table: its login watch and its name harvest, each with its own budgets. */
interface Watches {
  readonly login: LoginWatch;
  readonly harvest: HostHarvest;
}

/**
 * Watches the responses Caido's proxy passes, port of the Caido side of Java's TrafficWatcher, LoginWatch, HostHarvest,
 * ProxyHighlight, HistoryMarks and HostTraffic wiring. The handler does nothing without an open project and its own work
 * is synchronous over cheap getters, with the body read only when a decision needs it. The scope test, the colour write,
 * the Traffic column lookups and their Caido calls are queued (see Steps); the history walk runs on the clock (see
 * TrafficMarks). Nothing is sent to any target and no response is changed; only the traffic check sends host names to
 * the radar server, through the job queue, and never for a Private project.
 */
export function installTrafficHook(
  sdk: TrafficSdk,
  deps: TrafficHookDeps,
): TrafficHook {
  const logged = new Set<string>();
  /** A failure on the proxy's path is logged once, as Burp did: it would come back on every response. */
  const logOnce = (message: string, cause: unknown): void => {
    if (logged.has(message)) return;
    logged.add(message);
    try {
      deps.log(message, cause);
    } catch {
      // A log that throws must not reach Caido's thread.
    }
  };
  const steps = new Steps(deps.clock, logOnce);
  const marks = new HistoryMarks(sdk);
  const trafficMarks = new TrafficMarks({
    storeFor: (id) => deps.storeFor(id),
    currentProjectId: () => deps.currentProjectId(),
    options: () => deps.options(),
    isPrivate: (id) => deps.isPrivate(id),
    trafficChanged: (id) => {
      deps.trafficChanged(id);
    },
    clock: deps.clock,
    steps,
    marks,
    logOnce,
  });
  let closed = false;
  let batcher: NewHostBatcher | undefined;
  const watches = new WeakMap<ResultStore, Watches>();
  const watchesOf = (store: ResultStore): Watches => {
    let w = watches.get(store);
    if (w === undefined) {
      w = { login: new LoginWatch(store), harvest: new HostHarvest(store) };
      watches.set(store, w);
    }
    return w;
  };

  /** The project the watch collects for ("" while none is open), and whether it was Private when last looked at. */
  let project = deps.currentProjectId() ?? "";
  let wasPrivate = project !== "" && deps.isPrivate(project);
  /** Counts the resets, so a scope answer that comes after one is dropped. */
  let generation = 0;
  /** Hosts whose scope test is queued, so a burst of one host's responses asks once. */
  const asking = new Set<string>();

  const watcher = new TrafficWatcher(
    {
      enabled: () => deps.options().watchTraffic,
      isPrivate: () => {
        const open = deps.currentProjectId();
        return open === undefined || deps.isPrivate(open);
      },
      // Caido has nothing like Burp's paused task engine: the watch never waits for one.
      paused: () => false,
      // A batch belongs to the project it was collected in. Once another project is open, or that one went Private,
      // it is dropped, and the watcher lets its hosts go (batcher.forget) for the next time traffic shows them.
      queueCheck: (hosts, projectId) =>
        projectId !== "" &&
        projectId === deps.currentProjectId() &&
        !deps.isPrivate(projectId)
          ? confirmedCheck(hosts, projectId)
          : undefined,
    },
    project,
    (flush, tick) => {
      batcher = new NewHostBatcher(deps.clock, flush, {
        serverHost: () => serverHost(deps.options()),
        onError: (e) => {
          deps.log(CHECK_FAILED, e);
        },
        onTick: () => {
          tick();
          // Before the drain: a batch of a project that was left, or went Private, is dropped here.
          follow();
        },
      });
      return batcher;
    },
  );

  /** Whether the stamped project is still the one the plugin follows, with no project change seen since the stamp. */
  function stamped(stamp: ProjectStamp): boolean {
    return (
      deps.projectGeneration() === stamp.generation &&
      deps.currentProjectId() === stamp.projectId
    );
  }

  /**
   * The batch's host check, queued only once a fresh read of Caido says its project is still the open one, with no
   * project change seen since the drain, and it is not Private. Until then it waits, so the next batch waits behind it;
   * a "no" cancels it, so its hosts are let go and taken again when traffic shows them.
   */
  function confirmedCheck(hosts: string[], projectId: string): TrafficCheck {
    let job: TrafficCheck | undefined;
    let dropped = false;
    const stamp = { projectId, generation: deps.projectGeneration() };
    deps.isCurrent(stamp).then(
      (open) => {
        try {
          if (
            open &&
            stamped(stamp) &&
            !closed &&
            deps.options().watchTraffic &&
            !deps.isPrivate(projectId)
          ) {
            job = deps.queue.checkFromTraffic(hosts, projectId);
            return;
          }
        } catch (e) {
          deps.log(CHECK_FAILED, e);
        }
        dropped = true;
      },
      (e: unknown) => {
        dropped = true;
        deps.log(CHECK_FAILED, e);
      },
    );
    return {
      hosts,
      get state() {
        return job?.state ?? (dropped ? "CANCELLED" : "WAITING");
      },
    };
  }

  /**
   * Resets the watch when the open project changed or went Private since it was last looked at: at start-up, on
   * Caido's project change, on every response and at every tick of the batcher, so a missed event is caught there.
   */
  function follow(): void {
    const open = deps.currentProjectId() ?? "";
    const isPrivate = open !== "" && deps.isPrivate(open);
    const changed = open !== project;
    if (changed || (isPrivate && !wasPrivate)) {
      project = open;
      generation++;
      asking.clear();
      watcher.reset(open);
    }
    const unPrivate = wasPrivate && !isPrivate;
    wasPrivate = isPrivate;
    // The Traffic column lookups skipped while the project was closed or Private are made now.
    if (open !== "" && !isPrivate && (changed || unPrivate)) {
      trafficMarks.reopened(open);
    }
  }

  if (project !== "") {
    watcher.reset(project);
    if (!wasPrivate) trafficMarks.reopened(project);
  }
  sdk.events.onProjectChange(() => {
    try {
      follow();
    } catch (e) {
      // Caido's own thread: never throw back.
      logOnce(PROJECT_SKIPPED, e);
    }
  });

  /**
   * Queues the scope test of a host whose answer the traffic check wants; only an in-scope answer is noted. The test is
   * made only once the response's project is confirmed (see `handle`), and the answer is noted only while that project
   * is still the one followed, with no project change seen since the response came.
   */
  function askScope(
    request: Request,
    host: string,
    store: ResultStore,
    stamp: ProjectStamp,
    confirmed: Promise<boolean>,
  ): void {
    if (asking.has(host) || !watcher.wantsScope(host)) return;
    asking.add(host);
    const asked = generation;
    const queued = steps.add(REQUEST_SKIPPED, async () => {
      try {
        if (!(await confirmed) || !stamped(stamp)) return;
        const inScope = await deps.inScope(request, stamp);
        // A reset since (another project, or Private ticked), or a project change: the answer belongs to what was left.
        if (asked !== generation || !stamped(stamp)) return;
        // The time of the last check is read now: a check that ended while the test waited counts.
        watcher.noteRequest(host, () => inScope, store.peek(host)?.checkedAt);
      } finally {
        if (asked === generation) asking.delete(host);
      }
    });
    // Dropped under a burst: the host is asked again with its next response.
    if (!queued) asking.delete(host);
  }

  /** Login pages and, when its setting is on, names under the table's domains; both only read what Caido has. */
  function look(
    store: ResultStore,
    options: Options,
    seen: SeenResponse,
  ): void {
    const w = watchesOf(store);
    try {
      const page = w.login.seen(seen);
      if (page !== undefined) {
        deps.onLogin(
          store.peek(seen.host)?.host ?? seen.host,
          page,
          seen.requestId,
        );
      }
    } catch (e) {
      logOnce(RESPONSE_SKIPPED, e);
    }
    if (!options.harvest) return;
    try {
      const byDomain = new Map<string, string[]>();
      for (const name of w.harvest.seen(seen)) {
        const domain = store.peek(name)?.domain;
        if (domain !== undefined) {
          byDomain.set(domain, [...(byDomain.get(domain) ?? []), name]);
        }
      }
      for (const [domain, names] of byDomain) deps.onHarvest(domain, names);
    } catch (e) {
      logOnce(RESPONSE_SKIPPED, e);
    }
  }

  /**
   * Queues the colour of a High or Medium host's request; the step leaves a colour the user set, and colours only once
   * the response's project is confirmed and still the one followed (see `handle`).
   */
  function highlight(
    stamp: ProjectStamp,
    confirmed: Promise<boolean>,
    store: ResultStore,
    request: Request,
    host: string,
  ): void {
    const color = highlightColor(store.peek(host), undefined);
    if (color === undefined) return;
    const requestId = request.getId();
    steps.add(HIGHLIGHT_SKIPPED, async () => {
      // Turned off while the step waited: the user wants no colours.
      if (!deps.options().highlight) return;
      if (!(await confirmed) || !stamped(stamp)) return;
      await marks.color(requestId, color, stamp.projectId);
    });
  }

  function handle(request: Request, response: Response): void {
    if (closed) return;
    const projectId = deps.currentProjectId();
    if (projectId === undefined) return;
    follow();
    const host = request.getHost();
    if (host === "") return;
    const options = deps.options();
    const store = deps.storeFor(projectId);
    // Right after a project change Caido did not tell of, the cached project is the one that was left, and the user may
    // go back to it before the work below runs. So the project is stamped now, and all of that work waits for a read of
    // Caido started now, or right after the read under way, that finds the stamped project with no project change seen
    // in between, within ARRIVAL_READ_MS; each piece checks the stamp again when it acts. Caido's Request does not say
    // which project it came in: a change made and undone before such a read is not seen, and the time limit bounds
    // that window.
    const stamp: ProjectStamp = {
      projectId,
      generation: deps.projectGeneration(),
    };
    const arrived = deps.clock.now();
    const confirmed = deps.isCurrent(stamp).then(
      (open) => open && deps.clock.now() - arrived <= ARRIVAL_READ_MS,
      (e: unknown) => {
        logOnce(RESPONSE_SKIPPED, e);
        return false;
      },
    );
    try {
      askScope(request, host, store, stamp, confirmed);
    } catch (e) {
      logOnce(REQUEST_SKIPPED, e);
    }
    const seen = seenResponse(request, response, host);
    void confirmed.then((open) => {
      if (!open || closed || !stamped(stamp)) return;
      try {
        // Every response's host, whatever the settings: the Traffic column marks it.
        trafficMarks.seen(projectId, host);
      } catch (e) {
        logOnce(REQUEST_SKIPPED, e);
      }
      look(store, options, seen);
    });
    if (options.highlight) {
      try {
        highlight(stamp, confirmed, store, request, host);
      } catch (e) {
        logOnce(HIGHLIGHT_SKIPPED, e);
      }
    }
  }

  const elapsed = elapsedClock();
  let responses = 0;
  let handlerMs = 0;
  let maxMs = 0;
  sdk.events.onInterceptResponse((_sdk, request, response) => {
    const start = elapsed();
    try {
      handle(request, response);
    } catch (e) {
      // Caido's own thread: never throw back.
      logOnce(REQUEST_SKIPPED, e);
    } finally {
      const ms = elapsed() - start;
      responses++;
      handlerMs += ms;
      maxMs = Math.max(maxMs, ms);
    }
  });

  return {
    stats: () => ({ responses, handlerMs, maxMs }),
    traffic: (projectId, host) => trafficMarks.traffic(projectId, host),
    loaded: (projectId) => {
      if (!deps.isPrivate(projectId)) trafficMarks.reopened(projectId);
    },
    close: () => {
      closed = true;
      trafficMarks.close();
      batcher?.close();
    },
  };
}
