import {
  ApiException,
  type JobEvent,
  type JobPage,
  type JobRequest,
  jobRequestJson,
  type Meta,
  type Radar,
  reply,
  type SavedScan,
  type SubdomainList,
} from "../../src/index";

/** A call that answers only when the test releases it, as a request the server holds. */
interface Hang<T> {
  readonly kind: "hang";
  readonly value: T;
  readonly answered: Promise<void>;
  release(): void;
}

export function hang<T>(value: T): Hang<T> {
  let release = (): void => undefined;
  // eslint-disable-next-line compat/compat -- runs in Node
  const answered = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { kind: "hang", value, answered, release: () => release() };
}

type Scripted<T> = T | ApiException | Hang<T>;

function isHang<T>(a: Scripted<T>): a is Hang<T> {
  return (
    typeof a === "object" &&
    a !== null &&
    (a as { kind?: unknown }).kind === "hang"
  );
}

export const META: Meta = {
  apiVersion: 1,
  minPluginVersion: "0.1.0",
  keyName: "anonymous",
  limits: {
    maxHosts: 50,
    hostsPerSec: 1.5,
    hostsPerHour: 300,
    hostsLeft: undefined,
  },
  notes: {
    database: "db",
    coverage: "coverage",
    countsOnly: "Counts only: no accounts, passwords, raw records or dumps.",
    announcement: undefined,
  },
  latestPluginVersion: undefined,
  releaseUrl: undefined,
};

/** /meta with other limits. */
export function metaWith(
  maxHosts: number,
  hostsPerSec = 1.5,
  hostsPerHour = 300,
): Meta {
  return {
    ...META,
    limits: { ...META.limits, maxHosts, hostsPerSec, hostsPerHour },
  };
}

// Answer helpers.

export function unreachable(): ApiException {
  return ApiException.unreachable("Connection refused");
}

export function http(
  status: number,
  body: string,
  headers?: Record<string, string>,
): ApiException {
  return ApiException.http(reply(status, headers, body));
}

export function malformed(): ApiException {
  return ApiException.malformed("answer is not a JSON object");
}

export function ev(name: string, data: string): JobEvent {
  return { seq: 0, event: name, data: JSON.parse(data) as unknown };
}

export function check(
  host: string,
  checked: boolean,
  ...findingSeverities: string[]
): JobEvent {
  const f = findingSeverities
    .map(
      (s) =>
        `{"kind":"stealer_logs","severity":"${s}","confidence":"tentative","name":"Infostealer records linked to host","detail":"d","background":"b","remediation":"r"}`,
    )
    .join(",");
  return ev(
    "subdomain_check",
    `{"domain":"${host}","stealer_count":${findingSeverities.length},"hc_checked":${checked},"findings":[${f}]}`,
  );
}

export function rootCheck(host: string): JobEvent {
  return ev(
    "domain_check",
    `{"domain":"${host}","hc_checked":true,"findings":[]}`,
  );
}

export function done(total: number, unchecked: number): JobEvent {
  return ev(
    "done",
    `{"total_subdomains":${total},"unchecked_hosts":${unchecked}}`,
  );
}

export function error(message: string): JobEvent {
  return ev("error", `{"message":"${message}","recoverable":false}`);
}

export function page(
  next: number,
  isDone: boolean,
  ...events: JobEvent[]
): JobPage {
  return { events, next, done: isDone };
}

/** Scripted radar: each method answers from its own queue and every call is recorded. */
export class FakeRadar implements Radar {
  readonly metas: Scripted<Meta>[] = [];
  readonly subdomainLists: Scripted<SubdomainList>[] = [];
  readonly latests: Scripted<SavedScan | undefined>[] = [];
  readonly starts: Scripted<string>[] = [];
  readonly polls: Scripted<JobPage>[] = [];
  readonly calls: string[] = [];
  readonly started: JobRequest[] = [];
  readonly pollAfters: number[] = [];
  readonly deleted: string[] = [];
  /** The timeout of each delete, in milliseconds. */
  readonly deleteTimeouts: number[] = [];
  /** While set, a delete answers only when it is released. */
  deleteHang: Hang<undefined> | undefined;
  /** Domain jobs started whose after-scan priority list has not been asked yet. */
  private priorityCredit = 0;
  private jobIds = 0;

  async meta(): Promise<Meta> {
    this.calls.push("meta");
    return answer(this.metas, META);
  }

  async subdomains(domain: string, rescan: boolean): Promise<SubdomainList> {
    this.calls.push(`subdomains ${domain} ${rescan}`);
    // The one list a domain scan asks for afterwards, for priorities, is answered empty when nobody scripted it.
    // Any other unscripted list is a test that did not expect the call, and fails loudly.
    if (this.subdomainLists.length === 0 && this.priorityCredit > 0) {
      this.priorityCredit--;
      return { domain, subdomains: [], failedSources: [] };
    }
    return answer(this.subdomainLists, undefined);
  }

  async latest(domain: string, maxAge: string): Promise<SavedScan | undefined> {
    this.calls.push(`latest ${domain} ${maxAge}`);
    // No saved scan unless one is scripted.
    return this.latests.length === 0 ? undefined : settle(this.latests.shift());
  }

  async startJob(request: JobRequest): Promise<string> {
    this.calls.push(`start ${jobRequestJson(request)}`);
    this.started.push(request);
    if (request.domain !== undefined) this.priorityCredit++;
    this.jobIds++;
    return answer(this.starts, `j${this.jobIds}`);
  }

  async poll(jobId: string, after: number): Promise<JobPage> {
    this.calls.push(`poll ${jobId} ${after}`);
    this.pollAfters.push(after);
    if (this.polls.length === 0) throw new Error("no scripted poll");
    return answer(this.polls, undefined);
  }

  async deleteJob(jobId: string, timeoutMs: number): Promise<void> {
    this.calls.push(`delete ${jobId}`);
    this.deleted.push(jobId);
    this.deleteTimeouts.push(timeoutMs);
    const h = this.deleteHang;
    if (h !== undefined) await h.answered;
  }
}

async function answer<T>(
  q: Scripted<T>[],
  fallback: T | undefined,
): Promise<T> {
  const a = q.shift();
  if (a === undefined) {
    if (fallback === undefined) throw new Error("no scripted answer");
    return fallback;
  }
  return settle(a);
}

async function settle<T>(a: Scripted<T>): Promise<T> {
  if (a instanceof ApiException) throw a;
  if (isHang(a)) {
    await a.answered;
    return a.value;
  }
  return a;
}
