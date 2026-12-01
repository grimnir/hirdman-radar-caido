import { ApiException } from "../api/api-exception";
import type { Radar } from "../api/client";
import { parseServerUrl } from "../api/connection";
import { MalformedEvent, ServerUrlError } from "../api/errors";
import {
  type Check,
  checkedAt,
  checkTextChars,
  type DbStats,
  type Done,
  isChecked,
  isHourlyLimit,
  type JobEvent,
  parseEvent,
  type ServerEvent,
  type SubdomainLimit,
} from "../api/events";
import {
  type JobPage,
  type JobRequest,
  jobRequestOfDomain,
  jobRequestOfHosts,
  type SubdomainList,
} from "../api/jobs";
import type { Meta } from "../api/meta";
import { savedChecks, scanFinishedAt } from "../api/saved-scan";
import { domainCardIsEmpty, domainCardOf } from "../model/domain-card";
import { normalize, within } from "../model/host-names";
import {
  freshAt,
  hasLeaks,
  hostChecked,
  type HostResult,
} from "../model/host-result";
import type { ResultStore } from "../model/result-store";

import type { Clock } from "./clock";
import type { Job, ServerJob } from "./job";
import type { MetaGate } from "./meta-gate";
import {
  decideRetry,
  MALFORMED,
  MALFORMED_POLL_ATTEMPTS,
  type Retry,
} from "./retry-policy";
import * as StatusText from "./status-text";

/** The settings of one project as a run reads them; read again before every request. */
export interface RunOptions {
  serverUrl: string;
  attempts: number;
  alwaysRescan: boolean;
  recheckNotChecked: boolean;
  privateProject: boolean;
  /** Direct connection with certificate check; only then does "Cannot reach" name the certificate. */
  directTls: boolean;
}

export interface RunnerDeps {
  /** The client for the Server URL of the run's settings, sending as the job's project. */
  radarFor(serverUrl: string, projectId: string): Radar;
  storeFor(projectId: string): ResultStore;
  gate: MetaGate;
  clock: Clock;
  /** Read before every request, so Private stops a running job. */
  options(projectId: string): RunOptions;
  /** Event log lines; `failure` marks the line of a failed job. */
  events(text: string, failure: boolean): void;
  /** Details for the plugin logs: crashes, malformed events, foreign hosts. */
  log(text: string): void;
  /** A server job started (`running`) or let go of, so the next load can delete one left running. */
  serverJob(projectId: string, serverJobId: string, running: boolean): void;
  /** Hours and minutes of a moment in the user's time zone; the local zone of the runtime by default. */
  formatTime?: StatusText.FormatTime;
  /** 0 to 1, for the spread of retry waits. */
  random?: () => number;
}

const FAILED = " failed: ";
const BAD_SERVER = `Server URL in ${StatusText.SETTINGS_PATH} is not valid.`;

/** Unwinds a run that has ended: the job is already failed or cancelled. */
class Stop extends Error {
  constructor() {
    super("the run has ended");
    this.name = "Stop";
  }
}

/** The server refused a batch as too large: the limits are asked again and the batch is sent in smaller parts. */
class Resize extends Stop {}

type Outcome =
  | { readonly kind: "finished" }
  | { readonly kind: "errored"; readonly message: string }
  | { readonly kind: "lost" };

/** How a call in flight ended for the run: its answer, its error, or a cancel that stopped the wait. */
type Settled<T> =
  | { readonly kind: "answer"; readonly value: T }
  | { readonly kind: "error"; readonly error: unknown }
  | { readonly kind: "abandoned" };

const FINISHED: Outcome = { kind: "finished" };
const LOST: Outcome = { kind: "lost" };

/** Hosts of a subdomain list and the server's priority of each, for the hosts it gave one. */
interface Listing {
  readonly hosts: readonly string[];
  readonly priorities: ReadonlyMap<string, number>;
}

/** State of one run. */
class Run {
  // o, store, server, host, radar and meta are set at the start of run() before any use; a crash report reads none
  // of them.
  o!: RunOptions;
  /** The rows of the job's project. */
  store!: ResultStore;
  /** The origin of the run's Server URL: the key of the meta gate. */
  server!: string;
  /** The host of the Server URL, for messages. */
  host!: string;
  radar!: Radar;
  meta!: Meta;
  attempts = 0;
  waitedOn429Ms = 0;
  runningStatus = "";
  lastError: string | undefined;
  savedScan = false;
  /** Services the server said did not answer, other than the hourly limit. */
  readonly silent = new Set<string>();
  /** Set when the server stopped checking at the hourly host limit. */
  hourlyCut = false;
  /** Hosts the server skipped after the hourly limit warning. */
  readonly cutHosts = new Set<string>();
  /** Set when the domain scan left less important subdomains unchecked. */
  limit: SubdomainLimit | undefined;
  /** The domain scan's db_stats and done events, for the domain card. */
  dbStats: DbStats | undefined;
  done: Done | undefined;
  /** Hosts this run sends itself; undefined while the server scans the whole domain. */
  toCheck: readonly string[] | undefined;
  /** Every host a host job sent; checks of other hosts are dropped. */
  readonly sent = new Set<string>();
  foreignLogged = false;
  malformed = 0;
  /** Hosts left out as checked in the last 24 h. */
  skipped = 0;
  /** Characters of finding texts kept so far. */
  textChars = 0;
  /** Rows written by this run, by host. */
  readonly rows = new Map<string, HostResult>();
  /** Set once a refused batch made the run ask for the limits again; it happens once per run. */
  resized = false;
  /** A request of this run reached the transport; Private then reads as "ticked", not "nothing was sent". */
  sentAny = false;
  /** The transport refused a request as Private: nothing more goes out, not even a delete. */
  privateSeen = false;

  constructor(readonly job: Job) {}

  get cancelled(): boolean {
    return this.job.signal.aborted;
  }
}

/**
 * Hands the answer of an abandoned call over exactly once, whichever comes first: the answer or the abandon.
 */
export class LateAnswer<T> {
  private value: { v: T } | undefined;
  private abandoned = false;
  private given = false;

  constructor(private readonly to: (answer: T) => void) {}

  /** The call's answer. */
  answered(answer: T): void {
    this.value = { v: answer };
    if (this.abandoned) this.give(answer);
  }

  /** The run no longer waits for the answer. */
  abandon(): void {
    this.abandoned = true;
    if (this.value !== undefined) this.give(this.value.v);
  }

  private give(answer: T): void {
    if (this.given) return;
    this.given = true;
    this.to(answer);
  }
}

/** Cancels a server job, best effort: the server cancels a job nobody polls within a minute anyway. */
export async function deleteQuietly(
  radar: Radar | undefined,
  serverJobId: string,
  timeoutMs: number,
): Promise<void> {
  if (radar === undefined) return;
  try {
    await radar.deleteJob(serverJobId, timeoutMs);
  } catch (e) {
    if (!(e instanceof ApiException)) throw e;
  }
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** "HH:mm" in the local zone of the runtime. */
function localTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The server's refusal of a batch larger than its max_hosts ("too many hosts: 51 (max 50)"). */
function tooManyHosts(e: ApiException): boolean {
  return (
    e.kind === "http" &&
    e.status === 400 &&
    e.serverMessage !== undefined &&
    e.serverMessage.startsWith("too many hosts")
  );
}

/** Normalized names under `domain`: a server list cannot put rows on other hosts. */
function under(domain: string, list: SubdomainList): Listing {
  const priorities = new Map<string, number>();
  const hosts = new Set<string>();
  for (const s of list.subdomains) {
    const h = normalize(s.host);
    if (h === undefined || !within(h, domain) || hosts.has(h)) continue;
    hosts.add(h);
    if (s.priority !== undefined) priorities.set(h, s.priority);
  }
  return { hosts: [...hosts], priorities };
}

/** Server jobs take at most limits.max_hosts hosts. */
function batchSize(c: Run): number {
  return Math.max(1, c.meta.limits.maxHosts);
}

function batches(c: Run, hosts: readonly string[]): (readonly string[])[] {
  const size = batchSize(c);
  const out: (readonly string[])[] = [];
  for (let i = 0; i < hosts.length; i += size) {
    out.push(hosts.slice(i, i + size));
  }
  return out;
}

function asked(c: Run, host: string): boolean {
  const domain = normalize(c.job.domain);
  return domain !== undefined ? within(host, domain) : c.sent.has(host);
}

/** How event log lines name a job: its domain, or what it checks. */
function subject(job: Job): string {
  if (job.domain !== undefined) return job.domain;
  const hosts = StatusText.hosts(job.hosts.length);
  if (job.recheck) return `re-check of ${hosts}`;
  if (job.force) return `check again of ${hosts}`;
  return `leak check of ${hosts}`;
}

function what(job: Job): string {
  if (job.domain === undefined) return subject(job);
  switch (job.kind) {
    case "FIND_SUBDOMAINS":
      return `subdomain search for ${job.domain}`;
    case "SAVED_SCAN":
      return `saved scan of ${job.domain}`;
    default:
      return `leak check for ${job.domain}`;
  }
}

function leaks(c: Run): number {
  let n = 0;
  for (const r of c.rows.values()) if (hasLeaks(r)) n++;
  return n;
}

/** Runs one job against the radar server: retries, server queue, polling, and one resume after a lost server job. */
export class JobRunner {
  /** The pause after a page with events, as the API asks. */
  static readonly POLL_PAUSE_MS = 2000;
  /** An empty page faster than this was not held by the server, so the next poll waits POLL_PAUSE. */
  static readonly HELD_PAGE_MS = 1000;
  /** Malformed events written to the logs per job; the rest are counted, not logged. */
  static readonly MALFORMED_LOGGED = 3;
  /** How long a re-check of hosts that failed waits. */
  static readonly RECHECK_DELAY_MS = 2 * 60_000;
  static readonly DELETE_TIMEOUT_MS = 10_000;
  /** A failed run frees its server slot with a short best-effort delete. */
  static readonly FAIL_DELETE_TIMEOUT_MS = 5000;
  /** Limits against a server that floods the project: rows per job, the life of a server job, silent pages. */
  static readonly MAX_ROWS = 1000;
  /** Characters of finding texts one job may keep; the real texts of 1000 hosts come to about 10 MB. */
  static readonly MAX_TEXT_CHARS = 16 * 1024 * 1024;
  static readonly MAX_SERVER_JOB_MS = 2 * 60 * 60_000;
  static readonly MAX_EMPTY_PAGES = 200;

  static readonly OFF_FOR_PROJECT =
    "Private project: nothing was sent. The switch is at the bottom of the Hirdman Radar page.";
  static readonly OFF_MID_JOB =
    "Private project was ticked, so nothing more was sent.";
  static readonly CRASHED =
    "Unexpected error. Details are in Caido's plugin logs.";
  static readonly FOREIGN =
    "Hirdman Radar: the server answered for hosts this job did not ask about; they were ignored (";
  static readonly UNEXPECTED = MALFORMED;

  /** Hours and minutes of a moment, as the statuses show them; the queue's "Retry at" uses it too. */
  readonly formatTime: StatusText.FormatTime;
  private readonly random: () => number;

  constructor(private readonly d: RunnerDeps) {
    this.formatTime = d.formatTime ?? localTime;
    this.random = d.random ?? Math.random;
  }

  /** True for the event a failed job sends; Caido shows those as errors. Subjects never hold this text. */
  static isFailure(text?: string): boolean {
    return text !== undefined && text.includes(FAILED);
  }

  /** Event log line for a job just put in the queue. */
  queued(job: Job): void {
    this.d.events(`Hirdman Radar: queued ${what(job)}`, false);
  }

  /** Event log line for a request that matched a job already waiting or running. */
  alreadyQueued(job: Job): void {
    this.d.events(`Hirdman Radar: ${what(job)} is already in the queue`, false);
  }

  /** The hosts a plain check sends: those without a successful check in the last 24 h, in order. */
  toSend(projectId: string, hosts: readonly string[]): string[] {
    return this.fresh(this.d.storeFor(projectId), hosts);
  }

  /** Runs the job to its end; resolves to the hosts to check again later, empty when there are none. Never rejects. */
  async run(job: Job): Promise<string[]> {
    const c = new Run(job);
    try {
      return await this.runJob(c);
    } catch (e) {
      if (!(e instanceof Stop)) this.crash(c, e);
      return [];
    } finally {
      this.letGo(c.job);
    }
  }

  /**
   * The queue's delete of the server job of a job it cancelled, best effort; never rejects. The job lets go of its
   * server job at once, so the run reports nothing more, and it is reported not running once the delete has settled,
   * as every other delete does. A Private project, or settings that cannot be read, send nothing and report it at once.
   */
  async deleteCancelled(job: Job, timeoutMs: number): Promise<void> {
    const live = job.serverJob;
    if (live === undefined) return;
    job.serverJob = undefined;
    try {
      if (!this.offFor(job.projectId)) {
        await deleteQuietly(live.radar, live.id, timeoutMs);
      }
    } catch (e) {
      this.log(
        `Hirdman Radar: the server job could not be deleted: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      try {
        this.d.serverJob(job.projectId, live.id, false);
      } catch (e) {
        this.log(
          `Hirdman Radar: the end of a server job could not be saved: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }

  /** A line for the plugin logs from the queue; a logger that throws is ignored. */
  log(text: string): void {
    try {
      this.d.log(text);
    } catch {
      // Nowhere left to report it.
    }
  }

  /** A run that threw: the trace goes to the logs and the job fails. */
  crashed(job: Job, error: unknown): void {
    this.crash(new Run(job), error);
  }

  private crash(c: Run, error: unknown): void {
    const trace =
      error instanceof Error ? (error.stack ?? String(error)) : String(error);
    this.error(
      c,
      `Hirdman Radar: unexpected error in ${subject(c.job)}: ${trace}`,
    );
    this.fail(c, JobRunner.CRASHED);
  }

  private async runJob(c: Run): Promise<string[]> {
    const job = c.job;
    c.o = this.d.options(job.projectId);
    if (c.o.privateProject) {
      throw this.fail(c, JobRunner.OFF_FOR_PROJECT);
    }
    try {
      const url = parseServerUrl(c.o.serverUrl);
      c.host = url.host;
      c.server = url.origin;
      c.radar = this.d.radarFor(c.o.serverUrl, job.projectId);
    } catch (e) {
      if (!(e instanceof ServerUrlError)) throw e;
      throw this.fail(c, `${BAD_SERVER} ${e.message}`);
    }
    c.store = this.d.storeFor(job.projectId);
    if (job.kind === "CHECK_HOSTS") {
      c.toCheck = job.force ? job.hosts : this.fresh(c.store, job.hosts);
      c.skipped = job.hosts.length - c.toCheck.length;
      if (c.toCheck.length === 0 && c.skipped > 0) {
        // Nothing goes out, not even /meta.
        const status = StatusText.allFresh(c.skipped);
        job.update("DONE", status);
        this.event(c, `Hirdman Radar: finished ${subject(job)}. ${status}`);
        return [];
      }
      c.runningStatus = StatusText.checking(0, c.toCheck.length, 0);
    } else if (job.kind === "SAVED_SCAN") {
      c.runningStatus = StatusText.lookingForSaved();
    } else {
      c.runningStatus = StatusText.finding();
    }
    this.running(c);
    if (job.kind === "SAVED_SCAN") {
      // One GET: it needs no limits and takes nothing from them.
      await this.showSavedScan(c);
      return [];
    }
    c.meta = await this.metaFor(c);
    switch (job.kind) {
      case "FIND_SUBDOMAINS":
        await this.findSubdomains(c);
        break;
      case "FIND_AND_CHECK":
        await this.checkDomain(c);
        break;
      case "CHECK_HOSTS":
        await this.checkHosts(c);
        break;
    }
    return this.recheckList(c);
  }

  /**
   * The server's limits, asked again once the last answer is an hour old. A refresh that fails keeps the old answer:
   * a server whose /meta fails while its jobs work does not fail every job.
   */
  private async metaFor(c: Run): Promise<Meta> {
    const known = this.d.gate.fresh(c.server);
    if (known !== undefined) return this.usable(c, known);
    const old = this.d.gate.lastFor(c.server);
    if (old === undefined) return this.askMeta(c);
    this.checkCancelled(c);
    this.checkPrivate(c);
    try {
      // One try, no retries and no failed job: the old answer is still good enough.
      return this.passed(c, await this.send(c, (r) => r.meta()));
    } catch (e) {
      if (!(e instanceof ApiException)) throw e;
      if (e.blockedBy === "private") throw this.offPrivate(c);
      this.d.gate.refreshFailed(c.server);
      this.event(
        c,
        `Hirdman Radar: the server's limits could not be asked again (${e.message}); the last ones are used`,
      );
      return this.usable(c, old);
    }
  }

  private async askMeta(c: Run): Promise<Meta> {
    return this.passed(c, await this.call(c, (r) => r.meta()));
  }

  /** Records a /meta answer. min_plugin_version is not used: Caido updates plugins from its store. */
  private passed(c: Run, m: Meta): Meta {
    this.d.gate.passed(c.server, m);
    return this.usable(c, m);
  }

  /** A server of another API version gets nothing more. */
  private usable(c: Run, m: Meta): Meta {
    const problem = this.d.gate.apiVersionProblem(m);
    if (problem !== undefined) throw this.fail(c, problem);
    return m;
  }

  private async findSubdomains(c: Run): Promise<void> {
    const domain = this.validDomain(c);
    const rescan = c.job.rescan || c.o.alwaysRescan;
    const list = await this.call(c, (r) => r.subdomains(domain, rescan));
    this.checkCancelled(c);
    const found = under(domain, list);
    c.store.found(domain, found.hosts, found.priorities);
    c.job.update("DONE", StatusText.doneFound(found.hosts.length));
    this.event(
      c,
      `Hirdman Radar: finished ${subject(c.job)}, ${StatusText.hosts(found.hosts.length)}`,
    );
  }

  /**
   * The server's last stored scan of the domain, as replayed rows with the time of their check. A row checked more
   * recently than the saved one is left as it is. Nothing is checked, so no hosts of the hourly limit are used.
   */
  private async showSavedScan(c: Run): Promise<void> {
    const domain = this.validDomain(c);
    const store = c.store;
    const scan = await this.call(c, (r) =>
      r.latest(domain, StatusText.SAVED_MAX_AGE),
    );
    this.checkCancelled(c);
    if (scan === undefined) {
      const status = StatusText.noSavedScan(domain);
      c.job.update("DONE", status);
      this.event(c, `Hirdman Radar: ${status}`);
      return;
    }
    const now = this.d.clock.now();
    const checks = savedChecks(scan);
    let newer = 0;
    for (const check of checks) {
      const have = store.host(check.domain);
      if (
        have !== undefined &&
        hostChecked(have) &&
        have.checkedAt !== undefined &&
        asked(c, have.host) &&
        checkedAt(check, now) <= have.checkedAt
      ) {
        c.rows.set(have.host, have);
        newer++;
        continue;
      }
      this.accept(c, check);
    }
    const card = domainCardOf(scan.dbStats, scan.summary, scan.subdomainLimit);
    // When every row here is newer than the saved scan, so is the card the rows came with.
    if (!domainCardIsEmpty(card) && newer < checks.length) {
      store.setCard(domain, card);
    }
    const withLeaks = leaks(c);
    let status = StatusText.savedScan(
      scanFinishedAt(scan),
      c.rows.size,
      withLeaks,
      newer,
    );
    const limit = scan.subdomainLimit;
    if (limit !== undefined) {
      status += ` Large perimeter: ${StatusText.largePerimeter(limit.count, limit.discovered, false)}`;
    }
    c.job.update("DONE", status);
    this.event(
      c,
      `Hirdman Radar: finished ${what(c.job)}, ${StatusText.hosts(c.rows.size)}, ${withLeaks} with leaks, nothing was checked now`,
    );
  }

  private async checkDomain(c: Run): Promise<void> {
    const domain = this.validDomain(c);
    const rescan = c.job.rescan || c.o.alwaysRescan;
    if (
      !rescan &&
      this.repeat(c, domain) &&
      (await this.checkNewHosts(c, domain))
    ) {
      return;
    }
    await this.scanDomain(c, domain, rescan);
  }

  /** Without a key a scan spends the hourly host limit on hosts the server checks anew; saved results are free. */
  private async scanDomain(
    c: Run,
    domain: string,
    rescan: boolean,
  ): Promise<void> {
    await this.runResumable(c, jobRequestOfDomain(domain, rescan), undefined);
    const card = domainCardOf(c.dbStats, c.done, c.limit);
    if (!domainCardIsEmpty(card)) c.store.setCard(domain, card);
    let tail = "";
    if (c.limit !== undefined) {
      this.checkCancelled(c);
      this.checkPrivate(c);
      const text = StatusText.largePerimeter(
        c.limit.count,
        c.limit.discovered,
        await this.listRest(c, domain),
      );
      this.event(c, `Hirdman Radar: large perimeter of ${domain}: ${text}`);
      tail = `. Large perimeter: ${text}`;
    } else {
      await this.listPriorities(c, domain);
    }
    this.finish(c, rescan && c.savedScan, tail);
  }

  /**
   * One cached /subdomains call after a scan, for the priority of every row (Type column). It uses no hosts of the
   * hourly limit; a failure, or a Private project ticked meanwhile, only leaves the rows without a priority.
   */
  private async listPriorities(c: Run, domain: string): Promise<void> {
    this.checkCancelled(c);
    if (this.offNow(c)) return;
    try {
      const found = under(
        domain,
        await this.send(c, (r) => r.subdomains(domain, false)),
      );
      c.store.found(domain, found.hosts, found.priorities);
    } catch (e) {
      if (!(e instanceof ApiException)) throw e;
      if (e.blockedBy === "private") return;
      this.event(
        c,
        `Hirdman Radar: the priority of the subdomains of ${domain} could not be asked: ${e.message}`,
      );
    }
  }

  /** Lists the subdomains a large scan left unchecked as "Not checked yet"; one try, a failure only logs. */
  private async listRest(c: Run, domain: string): Promise<boolean> {
    try {
      const found = under(
        domain,
        await this.send(c, (r) => r.subdomains(domain, false)),
      );
      c.store.found(domain, found.hosts, found.priorities);
      return true;
    } catch (e) {
      if (!(e instanceof ApiException)) throw e;
      if (e.blockedBy === "private") throw this.offPrivate(c);
      this.event(
        c,
        `Hirdman Radar: subdomains of ${domain} left unchecked by the scan could not be listed: ${e.message}`,
      );
      return false;
    }
  }

  /**
   * A repeat: the domain itself (the row a scan writes) was checked in the last 24 h and no row of it longer ago.
   * Older checks are refreshed by a scan, which reuses the server's saved host results for free.
   */
  private repeat(c: Run, domain: string): boolean {
    const now = this.d.clock.now();
    const store = c.store;
    const root = store.host(domain);
    return (
      root !== undefined &&
      freshAt(root, now) &&
      store
        .domain(domain)
        .filter(hostChecked)
        .every((r) => freshAt(r, now))
    );
  }

  /**
   * Sends only new subdomains and failed checks; "Not checked yet" rows wait to be selected. False when they need
   * more than one server check: a scan costs no hosts of the hourly limit.
   */
  private async checkNewHosts(c: Run, domain: string): Promise<boolean> {
    const store = c.store;
    const listing = await this.domainHosts(c, domain);
    this.checkCancelled(c);
    const failed = store
      .domain(domain)
      .filter((r) => r.status === "NOT_CHECKED")
      .map((r) => r.host);
    const send = [
      ...new Set([
        ...listing.hosts.filter((h) => store.host(h) === undefined),
        ...failed,
      ]),
    ];
    // Listed before the check, so a failed check still leaves the new names in the table.
    store.found(domain, listing.hosts, listing.priorities);
    if (send.length > c.meta.limits.maxHosts) return false;
    if (send.length === 0) {
      const status = StatusText.nothingNew(domain);
      c.job.update("DONE", status);
      this.event(c, `Hirdman Radar: ${status}`);
      // A finished domain check, so the history date moves though nothing was sent.
      store.recordCheck(domain, this.d.clock.now());
      return true;
    }
    await this.sendHosts(c, send);
    this.finish(c, false, StatusText.REPEAT);
    return true;
  }

  private fresh(store: ResultStore, hosts: readonly string[]): string[] {
    const now = this.d.clock.now();
    return hosts.filter((h) => {
      const r = store.host(h);
      return r === undefined || !freshAt(r, now);
    });
  }

  private async checkHosts(c: Run): Promise<void> {
    await this.sendHosts(c, c.toCheck ?? []);
    this.finish(c, false, StatusText.skipped(c.skipped));
  }

  /**
   * Host checks in batches of max_hosts; progress counts these hosts. A batch the server refuses as too large makes
   * the run ask for the limits again and send it in batches of the new size, once per run.
   */
  private async sendHosts(c: Run, hosts: readonly string[]): Promise<void> {
    c.toCheck = hosts;
    for (const h of hosts) {
      const n = normalize(h);
      if (n !== undefined) c.sent.add(n);
    }
    c.runningStatus = StatusText.checking(
      0,
      hosts.length,
      c.meta.limits.hostsPerSec,
    );
    this.running(c);
    let from = 0;
    while (from < hosts.length) {
      const batch = hosts.slice(from, from + batchSize(c));
      try {
        // Check again is the user's own call, so it skips the server's shared results too.
        await this.runResumable(
          c,
          jobRequestOfHosts(batch, c.job.force),
          batch,
          !c.resized,
        );
      } catch (e) {
        if (!(e instanceof Resize)) throw e;
        c.resized = true;
        c.meta = await this.askMeta(c);
        this.event(
          c,
          `Hirdman Radar: the server refused ${StatusText.hosts(batch.length)} in one check; it now takes ${StatusText.hosts(batchSize(c))} at a time`,
        );
        continue;
      }
      from += batch.length;
    }
  }

  /**
   * One server job, resumed once if the server loses it: the hosts without a Check go out again as host checks.
   * `batch` is undefined for a domain job, whose hosts come from /subdomains. `resizable`: a refusal as too many
   * hosts throws Resize instead of failing the job.
   */
  private async runResumable(
    c: Run,
    request: JobRequest,
    batch: readonly string[] | undefined,
    resizable = false,
  ): Promise<void> {
    const out = await this.serverJob(c, request, resizable);
    if (out.kind === "errored") throw this.fail(c, out.message);
    if (out.kind === "finished") return;
    const hosts =
      batch ?? (await this.domainHosts(c, request.domain ?? "")).hosts;
    const left = hosts.filter((h) => !c.rows.has(h));
    if (left.length === 0) return;
    this.event(
      c,
      `Hirdman Radar: ${subject(c.job)} was interrupted on the server, resuming`,
    );
    for (const part of batches(c, left)) {
      const again = await this.serverJob(
        c,
        jobRequestOfHosts(part, c.job.force),
        false,
      );
      if (again.kind === "lost") {
        throw this.fail(c, c.lastError ?? "The server stopped the job");
      }
      if (again.kind === "errored") throw this.fail(c, again.message);
    }
  }

  /** The domain and its subdomains as the server's last scan found them. */
  private async domainHosts(c: Run, domain: string): Promise<Listing> {
    const list = await this.call(c, (r) => r.subdomains(domain, false));
    const found = under(domain, list);
    return {
      hosts: [...new Set([domain, ...found.hosts])],
      priorities: found.priorities,
    };
  }

  private async serverJob(
    c: Run,
    request: JobRequest,
    resizable: boolean,
  ): Promise<Outcome> {
    const server = c.radar;
    const job = c.job;
    // A start abandoned by a cancel may still create the job: it is deleted when its id comes.
    const id = await this.call(c, (r) => r.startJob(request), {
      late: (late) => this.deleteAbandoned(c, server, late),
      resizable,
    });
    job.serverJob = { radar: server, id };
    this.d.serverJob(job.projectId, id, true);
    if (c.cancelled) {
      // Cancelled while the job was being created, so the queue may have missed its id. A Private project sends
      // nothing, not even this delete: the server drops a job nobody polls within a minute.
      if (!this.offNow(c)) {
        await deleteQuietly(server, id, JobRunner.DELETE_TIMEOUT_MS);
      }
      throw new Stop();
    }
    const started = this.d.clock.now();
    let after = 0;
    let emptyPages = 0;
    let runError: string | undefined;
    let sawDone = false;
    for (;;) {
      const askedAt = this.d.clock.now();
      const page = await this.poll(c, id, after);
      const held = this.d.clock.now() - askedAt >= JobRunner.HELD_PAGE_MS;
      if (page === undefined) {
        this.letGo(job);
        return LOST;
      }
      for (const e of page.events) {
        this.checkCancelled(c);
        const parsed = this.parse(c, e);
        if (parsed === undefined) continue;
        switch (parsed.type) {
          case "scan_started":
            c.savedScan ||= parsed.cached;
            if (c.toCheck === undefined) c.runningStatus = StatusText.finding();
            break;
          case "queued":
            c.runningStatus = StatusText.serverQueue(
              parsed.position,
              parsed.etaSec,
            );
            break;
          case "progress":
            if (c.toCheck === undefined) {
              c.runningStatus = StatusText.checking(
                parsed.checked,
                parsed.total,
                c.meta.limits.hostsPerSec,
              );
            }
            break;
          case "check":
            this.accept(c, parsed);
            break;
          case "error":
            runError = parsed.message;
            c.lastError = parsed.message;
            break;
          case "subdomain_limit":
            c.limit = parsed;
            break;
          case "service_warning":
            if (isHourlyLimit(parsed)) {
              c.hourlyCut = true;
            } else {
              c.silent.add(parsed.service);
            }
            break;
          case "db_stats":
            if (request.domain !== undefined) c.dbStats = parsed;
            break;
          case "done":
            sawDone = true;
            // A resumed host job has its own done event, which says nothing about the domain.
            if (request.domain !== undefined) c.done = parsed;
            break;
        }
      }
      if (c.toCheck !== undefined) {
        c.runningStatus = StatusText.checking(
          c.rows.size,
          c.toCheck.length,
          c.meta.limits.hostsPerSec,
        );
      }
      this.running(c);
      after = Math.max(after, page.next);
      if (page.done) {
        this.letGo(job);
        if (!sawDone) return LOST;
        return runError !== undefined
          ? { kind: "errored", message: runError }
          : FINISHED;
      }
      emptyPages = page.events.length === 0 ? emptyPages + 1 : 0;
      if (emptyPages >= JobRunner.MAX_EMPTY_PAGES) {
        throw this.unexpected(
          c,
          `the server sent ${JobRunner.MAX_EMPTY_PAGES} empty pages in a row`,
        );
      }
      if (this.d.clock.now() - started > JobRunner.MAX_SERVER_JOB_MS) {
        throw this.unexpected(
          c,
          `the server job ran over ${JobRunner.MAX_SERVER_JOB_MS / 3_600_000} hours`,
        );
      }
      // The API asks for a pause after a page with events. The server holds an empty page for up to 20 s, so
      // after one the next poll goes at once, unless the page came back at once from a broken server.
      if (page.events.length > 0 || !held) {
        await this.pause(c, JobRunner.POLL_PAUSE_MS);
      }
    }
  }

  /** A check of a host this job did not ask about is dropped: it would become a row, findings and a Sitemap item. */
  private accept(c: Run, check: Check): void {
    const host = normalize(check.domain);
    if (host === undefined) return;
    if (!asked(c, host)) {
      if (!c.foreignLogged) {
        c.foreignLogged = true;
        this.error(c, `${JobRunner.FOREIGN}${host})`);
      }
      return;
    }
    // A host job may ask for more hosts than the limit; it never gets rows for others.
    if (
      !c.rows.has(host) &&
      c.rows.size >= Math.max(JobRunner.MAX_ROWS, c.sent.size)
    ) {
      throw this.unexpected(
        c,
        `the server sent checks of more than ${JobRunner.MAX_ROWS} hosts`,
      );
    }
    const store = c.store;
    if (c.hourlyCut && !isChecked(check)) {
      // Skipped at the hourly limit, not failed: listed as Not checked yet, an earlier check stays.
      c.cutHosts.add(host);
      const row = store.skipped(c.job.domain, host);
      if (row !== undefined) c.rows.set(row.host, row);
      return;
    }
    c.textChars += checkTextChars(check);
    if (c.textChars > JobRunner.MAX_TEXT_CHARS) {
      throw this.unexpected(
        c,
        `the server sent more than ${JobRunner.MAX_TEXT_CHARS / (1024 * 1024)} MB of finding texts`,
      );
    }
    const row = store.apply(c.job.domain, check, this.d.clock.now());
    if (row !== undefined) c.rows.set(row.host, row);
  }

  /** Known job events; a malformed one goes to the logs and is skipped. */
  private parse(c: Run, e: JobEvent): ServerEvent | undefined {
    try {
      return parseEvent(e);
    } catch (m) {
      if (!(m instanceof MalformedEvent)) throw m;
      c.malformed++;
      if (c.malformed <= JobRunner.MALFORMED_LOGGED) {
        this.error(c, `Hirdman Radar: ${m.message}`);
      } else if (c.malformed === JobRunner.MALFORMED_LOGGED + 1) {
        this.error(
          c,
          "Hirdman Radar: more malformed events from the server were skipped without a note",
        );
      }
      return undefined;
    }
  }

  /** A poll page, or undefined when the server no longer knows the job (404). */
  private poll(
    c: Run,
    id: string,
    after: number,
  ): Promise<JobPage | undefined> {
    return this.request(c, (r) => r.poll(id, after), { poll: true });
  }

  private async call<T>(
    c: Run,
    call: (r: Radar) => Promise<T>,
    o: { late?: (answer: T) => void; resizable?: boolean } = {},
  ): Promise<T> {
    // Only a poll answers undefined; a saved scan's own undefined is "none".
    return (await this.request(c, call, o)) as T;
  }

  /**
   * Calls until an answer, retrying per the policy. `poll`: a 404 answers undefined, waits stay short and an
   * unreadable answer is tried again. `late` gets the answer of a call a cancel left behind. `resizable`: a 400
   * "too many hosts" throws Resize.
   */
  private async request<T>(
    c: Run,
    call: (r: Radar) => Promise<T>,
    o: { poll?: boolean; late?: (answer: T) => void; resizable?: boolean },
  ): Promise<T | undefined> {
    const poll = o.poll ?? false;
    for (;;) {
      this.checkCancelled(c);
      this.checkPrivate(c);
      try {
        const value = await this.send(c, call, o.late);
        // Any answer is progress: the 429 budget limits waiting without one, so a long check spans hours.
        c.attempts = 0;
        c.waitedOn429Ms = 0;
        return value;
      } catch (e) {
        if (!(e instanceof ApiException)) throw e;
        this.checkCancelled(c);
        if (e.blockedBy === "private") throw this.offPrivate(c);
        if (poll && e.kind === "http" && e.status === 404) return undefined;
        if (o.resizable === true && tooManyHosts(e)) throw new Resize();
        await this.retryOrFail(c, e, poll);
      }
    }
  }

  /**
   * Sends one call and waits for it; a cancel stops the wait at once. The call itself runs on: its answer is dropped,
   * or with `lateAnswer` handed over, so the id of a server job a cancelled start made is not lost.
   */
  private async send<T>(
    c: Run,
    call: (r: Radar) => Promise<T>,
    lateAnswer?: (answer: T) => void,
  ): Promise<T> {
    const signal = c.job.signal;
    if (signal.aborted) throw new Stop();
    const late =
      lateAnswer === undefined ? undefined : new LateAnswer(lateAnswer);
    const answer = call(c.radar);
    // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
    const settled = await new Promise<Settled<T>>((resolve) => {
      const abandon = (): void => {
        late?.abandon();
        resolve({ kind: "abandoned" });
      };
      signal.addEventListener("abort", abandon, { once: true });
      answer.then(
        (value) => {
          signal.removeEventListener("abort", abandon);
          c.sentAny = true;
          late?.answered(value);
          resolve({ kind: "answer", value });
        },
        (error: unknown) => {
          signal.removeEventListener("abort", abandon);
          if (!(
            error instanceof ApiException && error.blockedBy === "private"
          )) {
            c.sentAny = true;
          }
          resolve({ kind: "error", error });
        },
      );
    });
    if (settled.kind === "abandoned") throw new Stop();
    if (settled.kind === "error") throw settled.error;
    return settled.value;
  }

  private async retryOrFail(
    c: Run,
    e: ApiException,
    poll: boolean,
  ): Promise<void> {
    const max =
      poll && e.kind === "malformed"
        ? Math.min(c.o.attempts, MALFORMED_POLL_ATTEMPTS)
        : c.o.attempts;
    const d = decideRetry(
      e,
      c.attempts,
      max,
      c.waitedOn429Ms,
      c.host,
      this.random,
      poll,
      c.o.directTls,
    );
    if (d.outcome === "fail") {
      this.error(c, `Hirdman Radar: ${subject(c.job)}: ${e.message}`);
      throw this.fail(c, d.reason);
    }
    await this.waitToRetry(c, d, max);
  }

  private async waitToRetry(
    c: Run,
    r: Retry,
    maxAttempts: number,
  ): Promise<void> {
    let text: string;
    switch (r.kind) {
      case "BACKOFF":
        text = StatusText.retrying(
          r.reason,
          r.afterMs,
          c.attempts + 1,
          maxAttempts,
        );
        break;
      case "RATE_LIMIT":
        text = StatusText.rateLimited(r.afterMs);
        break;
      case "HOURLY_LIMIT":
        text = StatusText.hourlyLimit(
          this.d.clock.now() + r.afterMs,
          this.formatTime,
        );
        break;
      case "BUSY":
        text = StatusText.busy(r.afterMs);
        break;
    }
    if (r.countsAsAttempt) {
      c.attempts++;
    } else {
      c.waitedOn429Ms += r.afterMs;
    }
    c.job.update("RETRYING", text);
    await this.pause(c, r.afterMs);
    this.running(c);
  }

  /** Waits for the job: a cancel ends the wait at once, and Retry now ends a retry wait early. */
  private async pause(c: Run, ms: number): Promise<void> {
    await c.job.pause(ms);
    this.checkCancelled(c);
  }

  private finish(c: Run, savedScan: boolean, tailIn: string): void {
    const hosts = c.rows.size;
    const withLeaks = leaks(c);
    const rows = [...c.rows.values()];
    const unchecked = rows.filter((r) => r.status === "NOT_CHECKED").length;
    let tail = tailIn;
    let done: string;
    if (c.hourlyCut) {
      // The server stopped at the hourly limit: the unchecked hosts did not fail.
      const cut = [...c.cutHosts].filter((h) => c.rows.has(h)).length;
      const failed = rows.filter(
        (r) => r.status === "NOT_CHECKED" && !c.cutHosts.has(r.host),
      ).length;
      done = StatusText.doneAtHourlyLimit(
        hosts,
        withLeaks,
        cut,
        failed,
        savedScan,
      );
      // The cut text ends with its own period, as the saved-scan note does.
      tail =
        StatusText.HOURLY_CUT + (tail.startsWith(".") ? tail.slice(1) : tail);
    } else {
      done = StatusText.done(hosts, withLeaks, unchecked, savedScan);
    }
    // The saved-scan note ends with its own period.
    if (done.endsWith(".") && tail.startsWith(".")) tail = tail.slice(1);
    c.job.silentSources = c.silent.size;
    c.job.update("DONE", done + tail);
    if (c.job.kind === "FIND_AND_CHECK" && c.job.domain !== undefined) {
      // A finished domain check, not a check of single hosts from traffic: one more point of the domain's trend.
      c.store.recordCheck(c.job.domain, this.d.clock.now());
    }
    const counted =
      c.job.domain === undefined ? "" : `, ${StatusText.hosts(hosts)}`;
    this.event(
      c,
      `Hirdman Radar: finished ${subject(c.job)}${counted}, ${withLeaks} with leaks`,
    );
  }

  private recheckList(c: Run): string[] {
    // After the hourly limit a re-check would only be refused, and would spend the next hour's limit unasked.
    if (
      c.job.recheck ||
      !c.o.recheckNotChecked ||
      c.job.state !== "DONE" ||
      c.hourlyCut
    ) {
      return [];
    }
    return [...c.rows.values()]
      .filter((r) => r.status === "NOT_CHECKED")
      .map((r) => r.host);
  }

  private validDomain(c: Run): string {
    const d = normalize(c.job.domain);
    if (d === undefined) throw this.fail(c, "Not a valid domain name");
    return d;
  }

  private running(c: Run): void {
    c.job.update("RUNNING", c.runningStatus);
  }

  private fail(c: Run, reason: string | undefined): Stop {
    c.job.update("FAILED", StatusText.failed(reason));
    this.event(c, `Hirdman Radar: ${subject(c.job)}${FAILED}${reason}`);
    this.deleteLive(c);
    return new Stop();
  }

  /** The server sent more than a job can hold: the job ends and nothing more is added. */
  private unexpected(c: Run, why: string): Stop {
    this.error(c, `Hirdman Radar: ${subject(c.job)}: ${why}`);
    return this.fail(c, JobRunner.UNEXPECTED);
  }

  /** Private, as the switch or the transport said: the text tells whether anything of this run went out. */
  private offPrivate(c: Run): Stop {
    c.privateSeen = true;
    return this.fail(
      c,
      c.sentAny ? JobRunner.OFF_MID_JOB : JobRunner.OFF_FOR_PROJECT,
    );
  }

  /** A failed run frees the slot its server job holds; a cancel does that itself, a Private project sends nothing. */
  private deleteLive(c: Run): void {
    const live = c.job.serverJob;
    if (live === undefined || c.cancelled || this.offNow(c)) return;
    c.job.serverJob = undefined;
    this.deleteLater(c.job.projectId, live, JobRunner.FAIL_DELETE_TIMEOUT_MS);
  }

  /** The id of a server job a cancelled start made: running until its delete is done, or at once let go in Private. */
  private deleteAbandoned(c: Run, radar: Radar, id: string): void {
    const projectId = c.job.projectId;
    this.d.serverJob(projectId, id, true);
    if (this.offNow(c)) {
      // Private: no delete goes out; the server drops a job nobody polls within a minute.
      this.d.serverJob(projectId, id, false);
      return;
    }
    this.deleteLater(projectId, { radar, id }, JobRunner.DELETE_TIMEOUT_MS);
  }

  /** Deletes without waiting; the job counts as running until the delete is done. */
  private deleteLater(
    projectId: string,
    live: ServerJob,
    timeoutMs: number,
  ): void {
    void deleteQuietly(live.radar, live.id, timeoutMs)
      .catch((e: unknown) => {
        this.d.log(
          `Hirdman Radar: the server job could not be deleted: ${e instanceof Error ? e.message : String(e)}`,
        );
      })
      .finally(() => this.d.serverJob(projectId, live.id, false));
  }

  /** The run no longer holds its server job: it ended, failed or was cancelled. */
  private letGo(job: Job): void {
    const live = job.serverJob;
    if (live === undefined) return;
    job.serverJob = undefined;
    this.d.serverJob(job.projectId, live.id, false);
  }

  /** Private for the job's project, as the switch or the transport said; settings that cannot be read count too. */
  private offNow(c: Run): boolean {
    return c.privateSeen || this.offFor(c.job.projectId);
  }

  /** Private for the project as the switch says; settings that cannot be read count too. */
  private offFor(projectId: string): boolean {
    try {
      return this.d.options(projectId).privateProject;
    } catch {
      return true;
    }
  }

  /** The switch is read again before every request, so ticking it stops a running job. */
  private checkPrivate(c: Run): void {
    if (this.d.options(c.job.projectId).privateProject) {
      throw this.offPrivate(c);
    }
  }

  private checkCancelled(c: Run): void {
    if (c.cancelled) throw new Stop();
  }

  private event(c: Run, text: string): void {
    if (!c.cancelled) this.d.events(text, JobRunner.isFailure(text));
  }

  private error(c: Run, text: string): void {
    if (!c.cancelled) this.d.log(text);
  }
}
