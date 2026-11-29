import {
  check as checkOf,
  type Clock,
  Job,
  type JobEvent,
  type JobKind,
  JobRunner,
  MetaGate,
  type Radar,
  ResultStore,
  type RunnerDeps,
  type RunOptions,
  type SubdomainList,
} from "../../../src/index";
import { check, ev, FakeRadar } from "../../fakes/fake-radar";
import { recheck } from "../../fakes/test-jobs";

const START = Date.parse("2026-11-26T10:00:00Z");
export const SERVER = "https://scan.example.com";
export const OFFLINE =
  "Cannot reach scan.example.com. The plugin needs internet access, directly or through Caido's upstream proxy. Behind a proxy that re-signs HTTPS, turn off the certificate check in Hirdman Radar > Settings.";
export const SAVED =
  ". Not rescanned: the domain was scanned less than an hour ago, so that scan is shown.";
export const OFF =
  "Failed: Private project: nothing was sent. The switch is at the bottom of the Hirdman Radar page.";
export const OFF_MID_JOB =
  "Failed: Private project was ticked, so nothing more was sent.";
export const FOREIGN =
  "Hirdman Radar: the server answered for hosts this job did not ask about; they were ignored (";
export const BAD_SERVER =
  "Failed: Server URL in Hirdman Radar > Settings is not valid.";
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const sec = (n: number): number => n * 1000;

/** Hours and minutes in UTC, so tests read the same in every zone. */
const utcTime = (ms: number): string =>
  new Date(ms).toISOString().slice(11, 16);

/**
 * A clock whose sleeps end at once and move it on by their length, as Burp's test sleeper did; `tick` moves it on
 * without a sleep, as a request that took that long.
 */
export class InstantClock implements Clock {
  private at: number;

  constructor(start = START) {
    this.at = start;
  }

  now(): number {
    return this.at;
  }

  tick(ms: number): void {
    this.at += ms;
  }

  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) throw abortError();
    this.at += Math.max(0, ms);
    await turn();
  }
}

function abortError(): Error {
  const e = new Error("The sleep was aborted");
  e.name = "AbortError";
  return e;
}

/** Lets every promise chain that is ready run to its next wait. */
export async function flush(turns = 200): Promise<void> {
  for (let i = 0; i < turns; i++) await turn();
}

// An async no-op: awaiting it costs one microtask turn.
async function turn(): Promise<void> {}

export function options(o: Partial<RunOptions> = {}): RunOptions {
  return {
    serverUrl: SERVER,
    attempts: 5,
    alwaysRescan: false,
    recheckNotChecked: true,
    privateProject: false,
    ...o,
  };
}

/** One runner test: a scripted radar, a store, and everything the runner reports. */
export class Harness {
  readonly radar = new FakeRadar();
  readonly clock: InstantClock;
  readonly store = new ResultStore();
  readonly gate: MetaGate;
  /** The waits the runner asked for, in milliseconds. */
  readonly pauses: number[] = [];
  readonly events: string[] = [];
  /** Events the runner marked as failures. */
  readonly failures: string[] = [];
  readonly errors: string[] = [];
  readonly statuses: string[] = [];
  /** "project id running": every report of a server job. */
  readonly serverJobs: string[] = [];
  /** Projects the runner asked settings, stores and clients for. */
  readonly asked: string[] = [];
  opts: RunOptions = options();
  /** Settings by project; `opts` for any other. */
  readonly byProject = new Map<string, RunOptions>();
  /** Runs at each wait, before it; records it by default. */
  onPause: (ms: number, job: Job) => void = (ms) => {
    this.pauses.push(ms);
  };

  radarFor: (serverUrl: string, projectId: string) => Radar = () => this.radar;

  constructor(start = START) {
    this.clock = new InstantClock(start);
    this.gate = new MetaGate(this.clock);
  }

  deps(over: Partial<RunnerDeps> = {}): RunnerDeps {
    return {
      radarFor: (url, projectId) => {
        this.asked.push(`radar ${projectId} ${url}`);
        return this.radarFor(url, projectId);
      },
      storeFor: (projectId) => {
        this.asked.push(`store ${projectId}`);
        return this.store;
      },
      gate: this.gate,
      clock: this.clock,
      options: (projectId) => {
        this.asked.push(`options ${projectId}`);
        return this.byProject.get(projectId) ?? this.opts;
      },
      events: (text, failure) => {
        this.events.push(text);
        if (failure) this.failures.push(text);
      },
      log: (text) => this.errors.push(text),
      serverJob: (projectId, id, running) =>
        this.serverJobs.push(`${projectId} ${id} ${running}`),
      formatTime: utcTime,
      random: () => 0.5,
      ...over,
    };
  }

  runner(over: Partial<RunnerDeps> = {}): JobRunner {
    return new JobRunner(this.deps(over));
  }

  /** A job on this clock whose waits go through `onPause` first. */
  job(
    kind: JobKind,
    domain: string | undefined,
    hosts: readonly string[],
    rescan: boolean,
    extra: { force?: boolean; projectId?: string } = {},
  ): Job {
    return this.watch(
      new Job(
        {
          kind,
          projectId: extra.projectId ?? "p1",
          domain,
          hosts,
          rescan,
          recheck: false,
          force: extra.force ?? false,
          onChange: (j) => this.statuses.push(j.status),
        },
        this.clock,
      ),
    );
  }

  domainJob(projectId = "p1"): Job {
    return this.job("FIND_AND_CHECK", "example.com", [], false, { projectId });
  }

  recheckJob(hosts: readonly string[], projectId = "p1"): Job {
    return this.watch(recheck(hosts, projectId, this.clock));
  }

  run(j: Job, over: Partial<RunnerDeps> = {}): Promise<string[]> {
    return this.runner(over).run(j);
  }

  /** Every host checked earlier, `ok` or failed, `agoMs` before now. */
  checkedAgo(host: string, ok: boolean, agoMs: number): void {
    this.store.apply(
      "example.com",
      checkOf({ root: false, domain: host, hcChecked: ok }),
      this.clock.now() - agoMs,
    );
  }

  count(call: string): number {
    return this.radar.calls.filter((c) => c === call).length;
  }

  callsStarting(prefix: string): string[] {
    return this.radar.calls.filter((c) => c.startsWith(prefix));
  }

  private watch(j: Job): Job {
    const pause = j.pause.bind(j);
    j.pause = (ms: number): Promise<void> => {
      this.onPause(ms, j);
      return pause(ms);
    };
    return j;
  }
}

export function started(): JobEvent {
  return ev(
    "scan_started",
    '{"scan_id":"s","domain":"example.com","mode":"basic"}',
  );
}

export function hosts(from: number, to: number): string[] {
  const out: string[] = [];
  for (let i = from; i < to; i++) out.push(`h${i}.example.com`);
  return out;
}

export function subdomains(...names: string[]): SubdomainList {
  return {
    domain: "example.com",
    subdomains: names.map((host) => ({ host, priority: 1 })),
    failedSources: [],
  };
}

export function limit(): JobEvent {
  return ev(
    "subdomain_limit",
    '{"count":400,"discovered":403,"message":"Large perimeter: the most important subdomains were checked automatically"}',
  );
}

/** Clean checks of every host. */
export function checks(names: readonly string[]): JobEvent[] {
  return names.map((h) => check(h, true));
}
