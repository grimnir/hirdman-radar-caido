import type {
  Finding,
  FindingsSDK,
  GraphQLSDK,
  Request,
  RequestsSDK,
  Response,
} from "caido:utils";
import {
  detectLoginPage,
  isHtml,
  type LoginPage,
  type PlannedFinding,
  readableEncoding,
  showsPasswordField,
} from "core";

import type { Log } from "../storage/db";
import type { Repo } from "../storage/repo";

import { createRootRecord, findingNodes, type LeftOut } from "./graphql";
import type { CaidoProjects } from "./projects";

/** The reporter of the radar's findings; Caido groups findings by it. */
const REPORTER = "Hirdman Radar";

/** Other reporters' findings kept per host: more than this is shown as this many. */
export const MAX_OTHER_PER_HOST = 200;

/**
 * How many of the newest stored GET requests under a login path are checked for the login page. Burp walked all it had;
 * Caido is asked for a page of them, so an older login page behind more than this many is not found.
 */
export const LOGIN_CANDIDATES = 50;

const COUNT_SKIPPED = "Hirdman Radar: Caido findings count skipped a finding";
const hostFailed = (host: string): string =>
  `Hirdman Radar: findings for ${host} could not be created`;
const findingFailed = (title: string, host: string): string =>
  `Hirdman Radar: finding "${title}" for ${host} could not be created`;
// Burp's sentence; its clause "so the issues have no request and response" is not true in Caido, where a finding
// always shows a request.
const loginUnread = (host: string): string =>
  `Hirdman Radar: the login pages of ${host} could not be read from Caido, so the findings show another request to the host`;
const loginNotStored = (host: string): string =>
  `Hirdman Radar: the login page of ${host} is not stored in Caido, so its finding shows another request to the host`;
const loginNotNamed = (host: string): string =>
  `Hirdman Radar: the saved login page finding of ${host} does not say which page it is, so it shows another request to the host`;

/** The part of Caido's SDK the findings use. */
interface FindingsSdk {
  readonly findings: Pick<FindingsSDK, "get" | "create">;
  readonly requests: Pick<RequestsSDK, "query" | "get">;
  readonly graphql: GraphQLSDK;
}

interface CreateOptions {
  /** "Create findings for selected hosts": a finding the user deleted in Caido is created again. */
  readonly force: boolean;
  /** The stored request of each host's login page, by host, as the traffic noted it; it wins over the lookup. */
  readonly loginRequests?: ReadonlyMap<string, string>;
  /**
   * Hosts whose scope was not known when their findings were planned (as in scope): their project was not open, and
   * Caido answers scope only for the open project. Their findings wait as pending in any case, and drainPending makes
   * them only for hosts in scope then.
   */
  readonly ifInScope?: ReadonlySet<string>;
}

/** A finding to place and, for a login page finding, the request of the page the traffic noted. */
interface Ask {
  readonly planned: PlannedFinding;
  readonly loginRequestId: string | undefined;
  /** Made only once the host is known to be in scope; see CreateOptions.ifInScope. */
  readonly ifInScope?: boolean;
}

/** A request a finding can show: its id and Caido's object. */
interface Anchor {
  readonly id: string;
  readonly request: Request;
}

interface Placed {
  created: number;
  pending: number;
}

/** Quoted for HTTPQL: its quotes and backslashes escaped. */
function quoted(s: string): string {
  return `"${s.replace(/["\\]/g, (c) => `\\${c}`)}"`;
}

/** An HTTPQL filter on one host. */
function hostFilter(host: string): string {
  return `req.host.eq:${quoted(host)}`;
}

/**
 * GET requests to the host with a response, under the login path as Burp's LoginLookup matched it: "/owa/" also takes
 * "/owa", "/" takes every path, and case is ignored (Caido's like is case-insensitive). Only GET: the form's own POST
 * carries the credentials typed in and may sit under the same path. An "_" in the path stays a wildcard (Caido has no
 * escape for it), which only lets in more candidates for the check below.
 */
function loginFilter(host: string, path: string): string {
  const prefix = path.endsWith("/") ? path.slice(0, -1) : path;
  return `${hostFilter(host)} and req.method.eq:"GET" and resp.code.gt:0 and req.path.like:${quoted(`${prefix}%`)}`;
}

/** The first value of a response header, any case. */
function headerOf(response: Response): (name: string) => string | undefined {
  return (name) => response.getHeader(name)?.[0];
}

/** `shows`, with a stored response that cannot be read counting as not showing it: the next candidate is tried. */
function showsSafely(
  request: Request,
  response: Response,
  login: LoginPage,
): boolean {
  try {
    return shows(request, response, login);
  } catch {
    return false;
  }
}

/**
 * Whether the stored response shows the noted login page, as Burp's LoginLookup.shows: core's detector, run on the
 * stored request's path and response (the body only for HTML, at most its start), gives the same kind, label and path.
 */
function shows(
  request: Request,
  response: Response,
  login: LoginPage,
): boolean {
  const header = headerOf(response);
  const body = response.getBody();
  const stored = {
    bodyLength: body?.length ?? 0,
    headers: header,
    bodyStart: () => body?.toRaw() ?? new Uint8Array(0),
  };
  const page = detectLoginPage(
    request.getPath(),
    response.getCode(),
    header,
    () =>
      isHtml(header("Content-Type")) &&
      readableEncoding(stored) &&
      showsPasswordField(stored),
  );
  return (
    page !== undefined &&
    page.kind === login.kind &&
    page.label === login.label &&
    page.path === login.path
  );
}

/** The items by host, hosts and items in the order given. */
function byHost<T>(
  items: readonly T[],
  host: (t: T) => string,
): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const t of items) {
    const list = out.get(host(t));
    if (list === undefined) out.set(host(t), [t]);
    else list.push(t);
  }
  return out;
}

/**
 * Writes the radar's findings into Caido, only into the project they belong to: Caido's API writes into the current
 * project, so a finding of another project is kept as pending in created_findings and made when that project is open
 * again. One call runs at a time, so two calls never make the same finding or two GET / records of one host.
 *
 * A finding shows the last stored request to its host, or the host's `GET /` record, made once with createRequest and
 * never sent; a login page finding shows the stored request of the login page. Caido forgets a dedupe key once its
 * finding is deleted (spike 5), so a finding the plugin made and the user deleted is marked deleted and made again only
 * when forced.
 */
export class CaidoFindings {
  // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
  private tail: Promise<unknown> = Promise.resolve();
  /** Other reporters' finding ids per host, for the project they were read in. */
  private others:
    | { readonly projectId: string; readonly ids: Map<string, Set<string>> }
    | undefined;
  private countSkipLogged = false;
  /** Hosts of a project whose login page was not found: logged once each, in each project. */
  private readonly loginLogged = new Set<string>();
  /** What reads of the findings list left out, by kind: logged once a session, as the page reads them on each open. */
  private readonly leftOutLogged = new Set<LeftOut["kind"]>();

  constructor(
    private readonly sdk: FindingsSdk,
    private readonly repo: Repo,
    private readonly projects: Pick<CaidoProjects, "currentId">,
    private readonly log: Log,
  ) {}

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Creates the planned findings in Caido when `projectId` is the current project; otherwise, and from the moment the
   * current project changes, they are kept as pending. A finding Caido has already is only recorded. Failures are
   * logged per host or per finding and tried again on the next call.
   */
  create(
    projectId: string,
    planned: readonly PlannedFinding[],
    opts: CreateOptions,
  ): Promise<{ created: number; pending: number }> {
    if (planned.length === 0) {
      return Promise.resolve({ created: 0, pending: 0 });
    }
    return this.serial(async () => {
      const done: Placed = { created: 0, pending: 0 };
      for (const [host, list] of byHost(planned, (p) => p.host)) {
        const asks = list.map((p) => ({
          planned: p,
          loginRequestId: p.loginPage
            ? opts.loginRequests?.get(host)
            : undefined,
          ifInScope: opts.ifInScope?.has(host) === true,
        }));
        await this.placeHost(projectId, host, asks, opts.force, done);
      }
      return done;
    });
  }

  /**
   * Creates the project's pending findings when it is the current project, and returns how many were made. The caller
   * decides whether they may be made now (Private and the automatic setting): see PendingFindings. A finding that
   * waited for its host's scope is made when `inScope` says yes and dropped otherwise, as it would not have been
   * planned had the project been open.
   */
  drainPending(
    projectId: string,
    inScope: (host: string) => boolean,
  ): Promise<number> {
    return this.serial(async () => {
      if (!(await this.isCurrent(projectId))) return 0;
      const asks: Ask[] = [];
      for (const rec of await this.repo.findings.pending(projectId)) {
        // A record whose payload did not read was logged by the repo; it stays as it is.
        if (rec.payload === undefined) continue;
        if (rec.ifInScope === true && !inScope(rec.host)) {
          await this.repo.findings.dropPending(projectId, rec.host, rec.kind);
          continue;
        }
        asks.push({ planned: rec.payload, loginRequestId: undefined });
      }
      const done: Placed = { created: 0, pending: 0 };
      for (const [host, list] of byHost(asks, (a) => a.planned.host)) {
        await this.placeHost(projectId, host, list, true, done);
      }
      return done.created;
    });
  }

  /**
   * One host's findings, in order; the host's anchor is found once. The project is asked for before each finding and
   * again after each answer from Caido, right before anything is written: the user may switch projects at any time.
   */
  private async placeHost(
    projectId: string,
    host: string,
    asks: readonly Ask[],
    force: boolean,
    done: Placed,
  ): Promise<void> {
    let anchor: Anchor | undefined;
    try {
      for (const ask of asks) {
        const { planned } = ask;
        const rec = await this.repo.findings.get(projectId, host, planned.kind);
        // A pending login finding keeps the login request the traffic noted.
        const loginId = planned.loginPage
          ? (ask.loginRequestId ??
            (rec?.state === "pending" ? rec.requestId : undefined))
          : undefined;
        const toPending = async (): Promise<void> => {
          const made = rec?.state === "created" || rec?.state === "deleted";
          if (made && !force) return;
          // A finding that already waited without a scope question keeps waiting so.
          const ifInScope =
            ask.ifInScope === true &&
            !(rec?.state === "pending" && rec.ifInScope !== true);
          await this.repo.findings.put({
            projectId,
            host,
            kind: planned.kind,
            state: "pending",
            findingId: rec?.findingId,
            requestId: planned.loginPage ? loginId : rec?.requestId,
            payload: planned,
            ...(ifInScope ? { ifInScope: true } : {}),
          });
          done.pending++;
        };
        if (ask.ifInScope === true || !(await this.isCurrent(projectId))) {
          await toPending();
          continue;
        }
        if (rec?.state === "deleted" && !force) continue;
        const had = await this.sdk.findings.get(planned.dedupeKey);
        if (!(await this.isCurrent(projectId))) {
          await toPending();
          continue;
        }
        if (had !== undefined) {
          if (rec?.state !== "created" || rec.findingId !== had.getId()) {
            await this.repo.findings.put({
              projectId,
              host,
              kind: planned.kind,
              state: "created",
              findingId: had.getId(),
              requestId: rec?.requestId ?? had.getRequestId(),
            });
          }
          continue;
        }
        if (rec?.state === "created") {
          // The user deleted it in Caido.
          await this.repo.findings.put({ ...rec, state: "deleted" });
          if (!force) continue;
        }
        let shown = planned.loginPage
          ? await this.loginAnchor(projectId, host, planned.login, loginId)
          : undefined;
        if (shown === undefined) {
          anchor ??= await this.hostAnchor(projectId, host);
          shown = anchor;
        }
        if (shown === undefined || !(await this.isCurrent(projectId))) {
          await toPending();
          continue;
        }
        let made: Finding;
        try {
          made = await this.sdk.findings.create({
            title: planned.title,
            description: planned.description,
            reporter: REPORTER,
            dedupeKey: planned.dedupeKey,
            request: shown.request,
          });
        } catch (e) {
          this.log(findingFailed(planned.title, host), e);
          continue;
        }
        await this.repo.findings.put({
          projectId,
          host,
          kind: planned.kind,
          state: "created",
          findingId: made.getId(),
          requestId: shown.id,
        });
        done.created++;
      }
    } catch (e) {
      this.log(hostFailed(host), e);
    }
  }

  private async isCurrent(projectId: string): Promise<boolean> {
    return (await this.projects.currentId()) === projectId;
  }

  /**
   * The stored request of the host's login page: the one the traffic noted (when it is that host's), else the newest of the last
   * LOGIN_CANDIDATES GET requests under the login path whose stored response still shows the noted page, an HTML one
   * first, as Burp's LoginLookup. Undefined when none does (logged once per host in each project) or Caido cannot be
   * read (logged); the finding then shows another request to the host.
   */
  private async loginAnchor(
    projectId: string,
    host: string,
    login: LoginPage | undefined,
    id: string | undefined,
  ): Promise<Anchor | undefined> {
    try {
      if (id !== undefined) {
        const noted = await this.sdk.requests.get(id);
        // Caido's request ids are per project: an id noted in another one can name another host's request here.
        if (
          noted !== undefined &&
          noted.request.getHost().toLowerCase() === host.toLowerCase()
        ) {
          return { id, request: noted.request };
        }
      }
      if (login === undefined) {
        this.logLogin(projectId, host, loginNotNamed(host));
        return undefined;
      }
      const page = await this.sdk.requests
        .query()
        .filter(loginFilter(host, login.path))
        .descending("req", "created_at")
        .first(LOGIN_CANDIDATES)
        .execute();
      let newest: Anchor | undefined;
      for (const { request, response } of page.items) {
        if (response === undefined || !showsSafely(request, response, login)) {
          continue;
        }
        // An HTML page beats a script or an image that shows the same login.
        if (isHtml(headerOf(response)("Content-Type"))) {
          return { id: request.getId(), request };
        }
        newest ??= { id: request.getId(), request };
      }
      if (newest !== undefined) return newest;
    } catch (e) {
      this.log(loginUnread(host), e);
      return undefined;
    }
    this.logLogin(projectId, host, loginNotStored(host));
    return undefined;
  }

  private logLogin(projectId: string, host: string, line: string): void {
    const at = `${projectId}\n${host}`;
    if (this.loginLogged.has(at)) return;
    this.loginLogged.add(at);
    this.log(line);
  }

  /**
   * The last stored request to the host; else a request any record of the host in the project showed before, which is
   * how the GET / record is reused; else a new GET / record, made only while the project is still the current one
   * (undefined when it is not).
   */
  private async hostAnchor(
    projectId: string,
    host: string,
  ): Promise<Anchor | undefined> {
    const page = await this.sdk.requests
      .query()
      .filter(hostFilter(host))
      .descending("req", "created_at")
      .first(1)
      .execute();
    const last = page.items[0]?.request;
    if (last !== undefined) return { id: last.getId(), request: last };
    for (const id of new Set(
      await this.repo.findings.requestIds(projectId, host),
    )) {
      const found = await this.sdk.requests.get(id);
      if (found !== undefined) return { id, request: found.request };
    }
    if (!(await this.isCurrent(projectId))) return undefined;
    const id = await createRootRecord(this.sdk.graphql, host);
    const made = await this.sdk.requests.get(id);
    if (made === undefined) {
      throw new Error(`the GET / record of ${host} could not be read`);
    }
    return { id, request: made.request };
  }

  /**
   * The stored request and response of the host's login page, for the page's read-only view: the request the traffic
   * noted, else the one the login finding would show (see loginAnchor). Undefined when none is stored or `projectId` is
   * not the current project, whose requests Caido would not give.
   */
  async loginExchange(
    projectId: string,
    host: string,
    login: LoginPage,
    notedId: string | undefined,
  ): Promise<{ request: Request; response?: Response } | undefined> {
    if (!(await this.isCurrent(projectId))) return undefined;
    const anchor = await this.loginAnchor(projectId, host, login, notedId);
    if (anchor === undefined) return undefined;
    const stored = await this.sdk.requests.get(anchor.id);
    if (stored === undefined) return undefined;
    return stored.response === undefined
      ? { request: stored.request }
      : { request: stored.request, response: stored.response };
  }

  /**
   * How many findings of other reporters Caido holds for each of the hosts in the current project, read anew; none
   * without a current project. Hidden findings are not counted. The counts are kept for findingCreated.
   */
  async otherReporterCounts(
    hosts: readonly string[],
  ): Promise<Map<string, number>> {
    const projectId = await this.projects.currentId();
    if (projectId === undefined) return new Map();
    const ids = new Map<string, Set<string>>(
      hosts.map((h) => [h.toLowerCase(), new Set<string>()]),
    );
    const list = await findingNodes(this.sdk.graphql);
    for (const { kind, line } of list.leftOut) {
      if (this.leftOutLogged.has(kind)) continue;
      this.leftOutLogged.add(kind);
      this.log(line);
    }
    for (const node of list.nodes) {
      if (node.reporter === REPORTER || node.hidden) continue;
      const set = ids.get(node.host.toLowerCase());
      if (set !== undefined && set.size < MAX_OTHER_PER_HOST) set.add(node.id);
    }
    const kept =
      this.others?.projectId === projectId ? this.others.ids : new Map();
    for (const [host, set] of ids) kept.set(host, set);
    this.others = { projectId, ids: kept };
    return new Map([...ids].map(([host, set]) => [host, set.size]));
  }

  /**
   * Caido's onFindingCreated: a finding of another reporter on a host already counted in the current project adds to
   * its count. Returns the host's new count, or undefined when nothing changed. Never throws; the first finding that
   * cannot be read is logged.
   */
  async findingCreated(
    f: Finding,
  ): Promise<{ host: string; count: number } | undefined> {
    try {
      if (f.getReporter() === REPORTER || this.others === undefined) {
        return undefined;
      }
      const { projectId, ids } = this.others;
      if ((await this.projects.currentId()) !== projectId) return undefined;
      const found = await this.sdk.requests.get(f.getRequestId());
      if (found === undefined) return undefined;
      const host = found.request.getHost().toLowerCase();
      const set = ids.get(host);
      const id = f.getId();
      if (set === undefined || set.has(id) || set.size >= MAX_OTHER_PER_HOST) {
        return undefined;
      }
      set.add(id);
      return { host, count: set.size };
    } catch (e) {
      if (!this.countSkipLogged) {
        this.countSkipLogged = true;
        this.log(COUNT_SKIPPED, e);
      }
      return undefined;
    }
  }
}
