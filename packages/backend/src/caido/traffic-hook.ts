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
  /** The settings of the moment, read on every response. */
  options(): Options;
  isPrivate(projectId: string): boolean;
  /** Whether the request is in the project's scope; asked only for a host whose answer the traffic check wants. */
  inScope(req: Request): Promise<boolean>;
  /**
   * Whether the project is still the open one, by a read of Caido made after the call; false when Caido gave no answer.
   * `currentProjectId` is cached and may still name the project that was left: what a response notes in the table, and
   * every batch, wait for this.
   */
  isCurrent(projectId: string): Promise<boolean>;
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

  /**
   * The batch's host check, queued only once a fresh read of Caido says its project is still the open one and it is not
   * Private. Until then it waits, so the next batch waits behind it; a "no" cancels it, so its hosts are let go and
   * taken again when traffic shows them.
   */
  function confirmedCheck(hosts: string[], projectId: string): TrafficCheck {
    let job: TrafficCheck | undefined;
    let dropped = false;
    deps.isCurrent(projectId).then(
      (open) => {
        try {
          if (
            open &&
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

  /** Queues the scope test of a host whose answer the traffic check wants; only an in-scope answer is noted. */
  function askScope(request: Request, host: string, store: ResultStore): void {
    if (asking.has(host) || !watcher.wantsScope(host)) return;
    asking.add(host);
    const asked = generation;
    const queued = steps.add(REQUEST_SKIPPED, async () => {
      try {
        const inScope = await deps.inScope(request);
        // A reset since (another project, or Private ticked): the answer belongs to what was dropped.
        if (asked !== generation) return;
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

  /** Queues the colour of a High or Medium host's request; the step leaves a colour the user set. */
  function highlight(
    projectId: string,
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
      await marks.color(requestId, color, projectId);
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
    try {
      askScope(request, host, store);
    } catch (e) {
      logOnce(REQUEST_SKIPPED, e);
    }
    // What the response notes in the table waits for Caido to say the project is still the open one: right after a
    // project change Caido did not tell of, the cached project is the one that was left.
    const seen = seenResponse(request, response, host);
    deps.isCurrent(projectId).then(
      (open) => {
        if (!open || closed) return;
        try {
          // Every response's host, whatever the settings: the Traffic column marks it.
          trafficMarks.seen(projectId, host);
        } catch (e) {
          logOnce(REQUEST_SKIPPED, e);
        }
        look(store, options, seen);
      },
      (e: unknown) => {
        logOnce(RESPONSE_SKIPPED, e);
      },
    );
    if (options.highlight) {
      try {
        highlight(projectId, store, request, host);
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
