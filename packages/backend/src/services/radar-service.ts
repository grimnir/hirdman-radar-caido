import * as os from "os";

import {
  type Clock,
  diagnostics,
  domainAsk,
  importantCount,
  type Job,
  type JobKind,
  jobStateFinished,
  NONE_LEFT,
  normalize,
  NOT_A_DOMAIN,
  type Options,
  parseTriageStatus,
  planFindings,
  restHosts,
  SCOPE_MAX_REQUESTS,
  SCOPE_REQUESTS_LEFT_OUT,
  scopeCheckPlan,
  serverHost,
  StatusText,
  triage,
} from "core";
import type {
  CopyKind,
  ExportKind,
  HostFactsDto,
  ImportResult,
  LoginExchange,
  RadarApi,
  ScopeCheckDto,
  Snapshot,
} from "shared";

import { projectIds } from "../caido/graphql";
import { startTimer, type Wake, wakingSdk } from "../caido/runtime-wake";
import type { BackendSDK } from "../types";

import { registerApi } from "./api";
import { NOTICE_SEEN, RadarPlugin } from "./plugin";
import type { ProjectData } from "./project-data";
import { copyText, exportText, importInto, rowsOf } from "./results-api";

/** Requests read per page when "Check in-scope hosts" collects the hosts of the project; see SCOPE_MAX_REQUESTS. */
const SCOPE_PAGE = 500;
/** Characters of a login page's request or response the page gets at most. */
const EXCHANGE_CHARS = 1_000_000;

const SCOPE_SAVE_FAILED = "Hirdman Radar: the scope could not be saved";
const PRIVATE_SAVE_FAILED =
  "Hirdman Radar: the Private switch could not be saved; it is on until the plugin is reloaded";
const ORPHANS_FAILED =
  "Hirdman Radar: the projects Caido lists could not be read";

/** The OS line of the diagnostics: the system's name and release, without the machine's name. */
function osName(): string {
  try {
    return `${os.type()} ${os.release()}`;
  } catch {
    return "unknown";
  }
}

function capped(text: string): string {
  return text.length <= EXCHANGE_CHARS ? text : text.slice(0, EXCHANGE_CHARS);
}

interface StartOptions {
  readonly clock: Clock;
  /** Wakes Caido's runtime after each call into the plugin; a timer by default (see Wake). */
  readonly wake?: Wake;
}

/**
 * An optional text argument as the page meant it. Caido carries the arguments as JSON, where an undefined one arrives
 * as null: anything that is not a string means "not given".
 */
function optionalText(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** What a call says when the project the page showed is not the one open now. */
export const PROJECT_CHANGED = "The open project changed; the action stopped.";
export const IMPORT_PROJECT_CHANGED =
  "The open project changed; the import stopped.";

/**
 * The RadarApi the page calls, which always acts on the current Caido project, over the plugin's parts (RadarPlugin)
 * and what the page is sent (PageView). Registered with Caido's RPC before anything is loaded: each call waits for the
 * start.
 */
export class RadarService implements RadarApi {
  /** Resolves once the database, the settings and the current project are loaded; never rejects. */
  readonly started: Promise<void>;
  private readonly p: RadarPlugin;

  constructor(caido: BackendSDK, o: StartOptions) {
    // Every API method and event handler wakes Caido's runtime when it is done, or the plugin's timers stop.
    const sdk = wakingSdk(caido, o.wake ?? startTimer);
    this.p = new RadarPlugin(sdk, o.clock);
    this.started = this.p.started;
    registerApi(sdk, this);
  }

  /** A job of the current project; other projects' jobs are not the page's to change. */
  private jobOf(id: number): Job | undefined {
    const project = this.p.current?.id;
    return this.p.queue
      .jobs()
      .find((j) => j.id === id && j.projectId === project);
  }

  async snapshot(): Promise<Snapshot> {
    await this.p.synced();
    const c = this.p.current;
    const pd = c === undefined ? undefined : await this.p.projects.get(c.id);
    // Opening the page is where an edit of the selected scope shows: every row is asked again.
    pd?.scope.clear();
    return this.p.view.snapshot(pd);
  }

  /**
   * The current project, loaded. A page that names the project it showed (`expected`, null when not given) is refused
   * when another is open now, so a call that was made for one project never lands in the next.
   */
  private async hereFor(
    expected: unknown,
    refusal = PROJECT_CHANGED,
  ): Promise<ProjectData> {
    const pd = await this.p.here();
    const id = optionalText(expected);
    if (id !== undefined && id !== pd.id) throw new Error(refusal);
    return pd;
  }

  /** Port of Java RadarTab.submit: the typed text gives the domain, or the reason nothing is queued. */
  private async domainJob(
    kind: JobKind,
    raw: string,
    rescan: boolean,
  ): Promise<void> {
    const pd = await this.p.here();
    const ask = domainAsk(raw, this.p.switch.isPrivate(pd.id));
    if (ask.kind === "problem") {
      throw new Error(ask.text === "" ? NOT_A_DOMAIN : ask.text);
    }
    // A saved scan is never rescanned: it sends no check.
    this.p.queue.submit(
      kind,
      ask.domain,
      [],
      kind !== "SAVED_SCAN" && rescan,
      pd.id,
    );
  }

  findAndCheck(domainOrUrl: string, rescan: boolean): Promise<void> {
    return this.domainJob("FIND_AND_CHECK", domainOrUrl, rescan);
  }

  findSubdomains(d: string, rescan: boolean): Promise<void> {
    return this.domainJob("FIND_SUBDOMAINS", d, rescan);
  }

  showSavedScan(d: string): Promise<void> {
    return this.domainJob("SAVED_SCAN", d, false);
  }

  async checkHosts(hosts: string[], again: boolean): Promise<void> {
    const pd = await this.p.sending();
    if (hosts.length === 0) return;
    if (again) this.p.queue.checkAgain(hosts, pd.id);
    else this.p.queue.submit("CHECK_HOSTS", undefined, hosts, false, pd.id);
  }

  /** Port of Java RadarTab's "Check the most important": as many as this hour allows, asked afresh. */
  async checkTop(n: number, domainArg?: string): Promise<void> {
    const domain = optionalText(domainArg);
    const pd = await this.p.sending();
    const rows =
      domain === undefined
        ? pd.store.all()
        : pd.store.domain(normalize(domain) ?? domain);
    const ordered = restHosts(rows, (h) => this.p.view.scopeOf(pd, h) === true);
    if (ordered.length === 0 || n <= 0) return;
    const limits = await this.p.status.limitsNow(this.p.statusOptions(pd.id));
    const count = Math.min(
      Math.floor(n),
      importantCount(limits, ordered.length),
    );
    if (count <= 0) throw new Error(NONE_LEFT);
    this.p.queue.submit(
      "CHECK_HOSTS",
      undefined,
      ordered.slice(0, count),
      false,
      pd.id,
    );
  }

  /** Port of Java ScopeCheckButton's plan: the hosts of the project's requests in its scope; nothing is sent here. */
  async checkInScope(): Promise<ScopeCheckDto> {
    const pd = await this.p.sending();
    const { hosts, allRead } = await this.scopeHosts(pd);
    const plan = scopeCheckPlan(
      hosts,
      serverHost(this.p.settings.options()),
      (h) => pd.store.lastChecked(h),
      this.p.clock.now(),
    );
    // Every planned host is listed, as Burp did: the server's hourly limit paces them.
    if (!allRead) this.p.sdk.console.log(SCOPE_REQUESTS_LEFT_OUT);
    const limits =
      plan.hosts.length === 0
        ? undefined
        : await this.p.status.limitsNow(this.p.statusOptions(pd.id));
    return {
      hosts: plan.hosts,
      recent: plan.recent,
      internal: plan.internal,
      ...(limits?.hostsLeft === undefined
        ? {}
        : { hostsLeft: limits.hostsLeft }),
      ...(allRead ? {} : { requestsLeftOut: true }),
    };
  }

  /**
   * The distinct hosts of the project's requests that are in its scope, from at most SCOPE_MAX_REQUESTS requests, and
   * whether every request was read; no host without a scope.
   */
  private async scopeHosts(
    pd: ProjectData,
  ): Promise<{ hosts: string[]; allRead: boolean }> {
    if (pd.scopeId === undefined) return { hosts: [], allRead: true };
    const seen = new Set<string>();
    const hosts: string[] = [];
    let after: string | undefined;
    for (let read = 0; read < SCOPE_MAX_REQUESTS; read += SCOPE_PAGE) {
      let q = this.p.sdk.requests.query().first(SCOPE_PAGE);
      if (after !== undefined) q = q.after(after);
      const found = await q.execute();
      for (const item of found.items) {
        const h = item.request.getHost().toLowerCase();
        if (seen.has(h)) continue;
        seen.add(h);
        // Asked fresh, as the traffic check does: an edit of the selected scope sends no event to the plugin.
        if (this.p.view.askScope(pd, h) === true) hosts.push(h);
      }
      if (!found.pageInfo.hasNextPage) return { hosts, allRead: true };
      after = found.pageInfo.endCursor;
    }
    return { hosts, allRead: false };
  }

  async cancelJob(id: number): Promise<void> {
    await this.p.synced();
    const job = this.jobOf(id);
    if (job !== undefined) this.p.queue.cancel(job);
  }

  async retryJob(id: number): Promise<void> {
    await this.p.synced();
    const job = this.jobOf(id);
    if (job === undefined) return;
    if (job.state === "RETRYING") this.p.queue.retryNow(job);
    else this.p.queue.retry(job);
  }

  /** The finished jobs of the current project; other projects' jobs stay. */
  async removeFinished(): Promise<void> {
    await this.p.synced();
    const project = this.p.current?.id;
    for (const j of this.p.queue.jobs()) {
      if (j.projectId === project && jobStateFinished(j.state)) {
        this.p.queue.remove(j);
      }
    }
  }

  /** Port of Java "Create issues for selected hosts": goes by what Caido has now, so deleted findings come back. */
  async createFindings(hosts: string[]): Promise<number> {
    const pd = await this.p.here();
    const rows = rowsOf(pd.store, hosts).filter((r) => r.status === "CHECKED");
    const o = this.p.findingOptions(pd.id);
    const notes = this.p.gate.last()?.notes;
    const planned = rows.flatMap((r) =>
      planFindings(r, this.p.view.scopeOf(pd, r.host) === true, o, notes),
    );
    const { created } = await this.p.findings.create(pd.id, planned, {
      force: true,
      loginRequests: pd.loginRequests,
    });
    this.p.sdk.console.log(
      `Hirdman Radar: created ${StatusText.count(created, "finding")} for ${StatusText.count(rows.length, "host")}`,
    );
    await this.p.view.refreshPending();
    return created;
  }

  async triage(
    hosts: string[],
    statusArg?: string,
    noteArg?: string,
    expectedProject?: string,
  ): Promise<void> {
    const status = optionalText(statusArg);
    const note = optionalText(noteArg);
    const pd = await this.hereFor(expectedProject);
    pd.store.triage(hosts, (t) =>
      triage(
        status === undefined ? t.status : parseTriageStatus(status),
        note ?? t.note,
      ),
    );
  }

  async remove(hosts: string[], expectedProject?: string): Promise<void> {
    const pd = await this.hereFor(expectedProject);
    pd.store.remove(hosts);
  }

  /**
   * Ticks or unticks Private for the current project. It counts at once; when it cannot be saved the promise rejects
   * and the page says so, and a tick stays on until the plugin is reloaded.
   */
  async setPrivate(on: boolean): Promise<void> {
    const id = await this.privateTarget(on);
    try {
      await this.p.switch.setPrivate(id, on);
      this.p.privateSaveFailed.delete(id);
    } catch (e) {
      this.p.privateSaveFailed.add(id);
      this.p.log(PRIVATE_SAVE_FAILED, e);
      throw e;
    } finally {
      this.p.view.emitProject();
      this.p.status.watch();
    }
  }

  /**
   * The project the Private box is for. When Caido cannot say which project is open, ticking Private still counts for
   * the last known one: turning Private on can never send more, and a job of that project keeps sending until it does.
   */
  private async privateTarget(on: boolean): Promise<string> {
    try {
      return (await this.p.here()).id;
    } catch (e) {
      const known = this.p.current?.id;
      if (on && known !== undefined) return known;
      throw e;
    }
  }

  /** The scope selected at the top of Caido: every row's scope is asked again, and rows that came into scope may get findings. */
  async setScope(
    scopeIdArg: string | undefined,
    expectedProject?: string,
  ): Promise<void> {
    const scopeId = optionalText(scopeIdArg);
    const pd = await this.hereFor(expectedProject);
    pd.scopeId = scopeId;
    pd.scope.clear();
    this.p.rows.changed(
      pd.id,
      pd.store.all().map((r) => r.host),
    );
    this.p.view.emitProject();
    void pd.scopeFindings?.scopeChanged();
    try {
      await this.p.repo.setProjectState(pd.id, { scopeId });
    } catch (e) {
      this.p.log(SCOPE_SAVE_FAILED, e);
      throw e;
    }
  }

  async getOptions(): Promise<Options> {
    await this.p.synced();
    return this.p.settings.options();
  }

  async setOptions(o: Partial<Options>): Promise<Options> {
    await this.p.synced();
    try {
      return await this.p.settings.update(o);
    } finally {
      this.p.status.watch();
    }
  }

  async exportFile(
    kind: ExportKind,
    hostsArg?: string[],
    domainArg?: string,
  ): Promise<{ name: string; text: string }> {
    const pd = await this.p.here();
    return exportText(
      pd.store,
      kind,
      Array.isArray(hostsArg) ? hostsArg : undefined,
      optionalText(domainArg),
      this.p.view.resultsContext(pd),
    );
  }

  async importJson(
    text: string,
    expectedProject?: string,
  ): Promise<ImportResult> {
    const pd = await this.hereFor(expectedProject, IMPORT_PROJECT_CHANGED);
    return importInto(
      pd.store,
      text,
      this.p.clock.now(),
      (line) => {
        this.p.sdk.console.log(line);
      },
      (line) => {
        this.p.sdk.console.error(line);
      },
    );
  }

  async copyText(kind: CopyKind, hosts: string[]): Promise<string> {
    const pd = await this.p.here();
    return copyText(
      rowsOf(pd.store, hosts),
      kind,
      this.p.view.resultsContext(pd),
    );
  }

  async diagnostics(): Promise<string> {
    await this.p.synced();
    const c = this.p.current;
    const pd = c === undefined ? undefined : await this.p.projects.get(c.id);
    let orphanProjects = 0;
    try {
      orphanProjects = await this.p.repo.orphanProjects(
        await projectIds(this.p.sdk.graphql),
      );
    } catch (e) {
      this.p.log(ORPHANS_FAILED, e);
    }
    return diagnostics({
      caidoVersion: this.p.sdk.runtime.version,
      pluginVersion: this.p.version,
      os: osName(),
      options: this.p.settings.options(),
      privateProject: pd !== undefined && this.p.switch.isPrivate(pd.id),
      rows: pd?.store.all().length ?? 0,
      jobs: this.p.queue.jobs().filter((j) => j.projectId === pd?.id).length,
      orphanProjects,
    });
  }

  /**
   * Port of the Try again button (Java ServerStatus.check): /meta once more, for the open project only. The status
   * shows a Private project's line without asking, and its meta() sends nothing for a Private project or without one.
   */
  async checkServer(): Promise<void> {
    await this.p.synced();
    if (this.p.currentLoaded() === undefined) return;
    await this.p.status.check();
  }

  /** Port of the notice's Got it (Java RadarTab.notice): kept for every project; a failed save rejects. */
  async dismissNotice(): Promise<void> {
    await this.p.synced();
    this.p.noticeSeen = true;
    await this.p.repo.setSetting(NOTICE_SEEN, true);
  }

  async loginExchange(host: string): Promise<LoginExchange | undefined> {
    const pd = await this.p.here();
    const row = pd.store.host(host);
    if (row?.login === undefined) return undefined;
    const ex = await this.p.findings.loginExchange(
      pd.id,
      row.host,
      row.login,
      pd.loginRequests.get(row.host),
    );
    if (ex === undefined) return undefined;
    const request = capped(ex.request.getRaw().toText());
    return ex.response === undefined
      ? { page: row.login, request }
      : {
          page: row.login,
          request,
          response: capped(ex.response.getRaw().toText()),
        };
  }

  async hostFacts(host: string): Promise<HostFactsDto | undefined> {
    const pd = await this.p.here();
    const r = pd.store.host(host);
    return r === undefined ? undefined : this.p.view.row(pd.id, r.host);
  }

  /**
   * Stops what the plugin started: the timers, the traffic hook, the gathered findings and the jobs, whose server jobs
   * are deleted. Caido's backend has no unload event, so only tests call it.
   */
  close(): void {
    this.p.close();
  }
}

/** Wires the plugin into Caido; init calls it with the real clock. */
export function startRadar(sdk: BackendSDK, o: StartOptions): RadarService {
  return new RadarService(sdk, o);
}
