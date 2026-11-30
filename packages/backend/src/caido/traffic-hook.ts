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

/** Queued steps run in order, at most this many per tick of the clock, so Caido's own work goes on between them. */
export const STEPS_PER_TICK = 50;
/** Steps waiting beyond this many are dropped: under a burst the scope tests and colours of the excess are skipped. */
export const MAX_WAITING_STEPS = 10_000;

const REQUEST_SKIPPED = "Hirdman Radar: traffic check skipped a request";
const RESPONSE_SKIPPED = "Hirdman Radar: login page check skipped a response";
const HIGHLIGHT_SKIPPED =
  "Hirdman Radar: HTTP History highlight skipped a response";
const CHECK_FAILED = "Hirdman Radar: traffic check failed";
const FELL_BEHIND =
  "Hirdman Radar: the traffic work fell behind and skipped some responses";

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
  /** Where a batch of new hosts becomes a host check; JobQueue's checkFromTraffic. */
  readonly queue: {
    checkFromTraffic(hosts: readonly string[], projectId: string): TrafficCheck;
  };
  /** A login page noted on a host of the table, with the request that showed it. */
  onLogin(host: string, page: LoginPage, requestId: string): void;
  /** Names found under a table domain, already added to the table as Found rows seen in responses. */
  onHarvest(domain: string, hosts: string[]): void;
  /** Every response's host, whatever the settings, for the Traffic column (HostTraffic.seen of the project's table). */
  onHost(projectId: string, host: string): void;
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

/** A step and the log line its failure gets. */
interface Step {
  readonly run: () => Promise<void>;
  readonly failure: string;
}

/**
 * Work the handler hands on: a queue run in order on the microtask queue, at most STEPS_PER_TICK steps per tick of the
 * clock, so the proxy is never held up by it.
 */
class Steps {
  private readonly waiting: Step[] = [];
  private running = false;

  constructor(
    private readonly clock: Clock,
    private readonly failed: (failure: string, cause: unknown) => void,
  ) {}

  add(failure: string, run: () => Promise<void>): void {
    if (this.waiting.length >= MAX_WAITING_STEPS) {
      this.failed(FELL_BEHIND, undefined);
      return;
    }
    this.waiting.push({ run, failure });
    if (this.running) return;
    this.running = true;
    // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
    void Promise.resolve().then(() => this.work());
  }

  private async work(): Promise<void> {
    try {
      let done = 0;
      for (
        let step = this.waiting.shift();
        step !== undefined;
        step = this.waiting.shift()
      ) {
        try {
          await step.run();
        } catch (e) {
          this.failed(step.failure, e);
        }
        if (++done >= STEPS_PER_TICK && this.waiting.length > 0) {
          done = 0;
          await this.clock.sleep(0);
        }
      }
    } finally {
      this.running = false;
    }
  }
}

/** A value read once, when first asked for. */
function lazy<T>(get: () => T): () => T {
  let read = false;
  let value: T | undefined;
  return () => {
    if (!read) {
      value = get();
      read = true;
    }
    return value as T;
  };
}

/**
 * The response as core's decisions read it. Only the host is read up front; everything else is read from Caido when a
 * decision asks for it, and the body only when one needs the body.
 */
function seenResponse(
  request: Request,
  response: Response,
  host: string,
): SeenResponse {
  const body = lazy(() => response.getBody());
  const contentType = lazy(() => response.getHeader("Content-Type")?.[0]);
  const headerNames = lazy(() => Object.keys(response.getHeaders()));
  return {
    host,
    get port() {
      return request.getPort();
    },
    get tls() {
      return request.getTls();
    },
    get method() {
      return request.getMethod();
    },
    // Caido keeps the query apart from the path.
    get path() {
      return request.getPath();
    },
    get status() {
      return response.getCode();
    },
    headers: (name) => response.getHeader(name)?.[0],
    get headerNames() {
      return headerNames();
    },
    get contentType() {
      return contentType();
    },
    get bodyLength() {
      return body()?.length ?? 0;
    },
    bodyStart: () => body()?.toRaw() ?? new Uint8Array(0),
    get requestId() {
      return request.getId();
    },
  };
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
 * Watches the responses Caido's proxy passes, port of the Caido side of Java's TrafficWatcher, LoginWatch, HostHarvest
 * and ProxyHighlight wiring. The handler does nothing without an open project and its own work is synchronous over
 * cheap getters, with the body read only when a decision needs it. The scope test, the colour write and their Caido
 * calls are queued (see Steps). Nothing is sent to any target and no response is changed; only the traffic check sends
 * host names to the radar server, through the job queue, and never for a Private project.
 */
export function installTrafficHook(
  sdk: TrafficSdk,
  deps: TrafficHookDeps,
): { stats(): TrafficStats } {
  const logged = new Set<string>();
  /** A failure on the proxy's path is logged once, as Burp did: it would come back on every response. */
  const logOnce = (message: string, cause: unknown): void => {
    if (logged.has(message)) return;
    logged.add(message);
    deps.log(message, cause);
  };
  const steps = new Steps(deps.clock, logOnce);
  const marks = new HistoryMarks(sdk);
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
          ? deps.queue.checkFromTraffic(hosts, projectId)
          : undefined,
    },
    project,
    (flush, tick) =>
      new NewHostBatcher(deps.clock, flush, {
        serverHost: () => serverHost(deps.options()),
        onError: (e) => {
          deps.log(CHECK_FAILED, e);
        },
        onTick: () => {
          tick();
          // Before the drain: a batch of a project that was left, or went Private, is dropped here.
          follow();
        },
      }),
  );

  /**
   * Resets the watch when the open project changed or went Private since it was last looked at: at start-up, on
   * Caido's project change, on every response and at every tick of the batcher, so a missed event is caught there.
   */
  function follow(): void {
    const open = deps.currentProjectId() ?? "";
    const isPrivate = open !== "" && deps.isPrivate(open);
    if (open !== project || (isPrivate && !wasPrivate)) {
      project = open;
      generation++;
      asking.clear();
      watcher.reset(open);
    }
    wasPrivate = isPrivate;
  }

  if (project !== "") watcher.reset(project);
  sdk.events.onProjectChange(() => {
    follow();
  });

  /** Queues the scope test of a host whose answer the traffic check wants; only an in-scope answer is noted. */
  function askScope(request: Request, host: string, store: ResultStore): void {
    if (asking.has(host) || !watcher.wantsScope(host)) return;
    asking.add(host);
    const asked = generation;
    steps.add(REQUEST_SKIPPED, async () => {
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
    const projectId = deps.currentProjectId();
    if (projectId === undefined) return;
    follow();
    const host = request.getHost();
    if (host === "") return;
    const options = deps.options();
    const store = deps.storeFor(projectId);
    try {
      deps.onHost(projectId, host);
    } catch (e) {
      logOnce(REQUEST_SKIPPED, e);
    }
    try {
      askScope(request, host, store);
    } catch (e) {
      logOnce(REQUEST_SKIPPED, e);
    }
    look(store, options, seenResponse(request, response, host));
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
  };
}
