import { type Finding, type Request, RequestSpec } from "caido:utils";
import { type HostResult, jobStateFinished, type RowMarks } from "core";
import type {
  DomainDto,
  JobsDto,
  MetaDto,
  PendingDto,
  ProjectDto,
  RadarEvents,
  RowDto,
  Snapshot,
} from "shared";

import { describe } from "../caido/logger";
import type { ProjectStamp } from "../caido/traffic-hook";
import type { PendingCount } from "../storage/repo";

import { ROWS_EVERY_MS } from "./emitter";
import type { RadarPlugin } from "./plugin";
import type { ProjectData } from "./project-data";
import type { ResultsContext } from "./results-api";

const SEND_FAILED = "Hirdman Radar: the page could not be told of a change";
const SCOPE_FAILED = "Hirdman Radar: Caido's scope could not be asked";
const PENDING_FAILED =
  "Hirdman Radar: the findings that wait for their project could not be counted";
const COUNTS_FAILED =
  "Hirdman Radar: the findings of other reporters could not be counted";

/**
 * What the page is sent: the DTOs of the snapshot and of the events, and what Caido says about the hosts of the rows
 * (scope, other reporters' findings, traffic), asked once and kept per project.
 */
export class PageView {
  private pendingDto: PendingDto = { projects: [] };
  private lastProject = "";
  private readonly trafficDue = new Set<string>();
  private trafficTimer = false;

  /** Reads nothing of the plugin until it is called: the plugin builds its parts after this. */
  constructor(private readonly p: RadarPlugin) {}

  send<K extends keyof RadarEvents>(name: K, payload: RadarEvents[K]): void {
    if (this.p.isClosed) return;
    try {
      (this.p.sdk.api.send as (n: string, payload: unknown) => void)(
        name,
        payload,
      );
    } catch (e) {
      this.p.logOnce(SEND_FAILED, `${SEND_FAILED}: ${describe(e)}`);
    }
  }

  /** "radar:project", only when it says something new. */
  emitProject(): void {
    const dto = this.projectDto();
    const key = JSON.stringify(dto);
    if (key === this.lastProject) return;
    this.lastProject = key;
    this.send("radar:project", dto);
  }

  projectDto(): ProjectDto {
    const c = this.p.current;
    if (c === undefined) {
      return {
        private: false,
        loadFailed: false,
        savingFails: false,
        privateSaveFailed: false,
        switchLoadFailed: false,
      };
    }
    const pd = this.p.projects.loaded(c.id);
    return {
      projectId: c.id,
      ...(c.name === undefined ? {} : { projectName: c.name }),
      private: this.p.switch.isPrivate(c.id),
      ...(pd?.scopeId === undefined ? {} : { scopeId: pd.scopeId }),
      loadFailed: pd?.loadFailed ?? false,
      savingFails: this.p.saves.savingFails(c.id),
      privateSaveFailed: this.p.privateSaveFailed.has(c.id),
      switchLoadFailed: this.p.switchLoadFailed.has(c.id),
    };
  }

  /** The current project's jobs, and how many of other projects still wait or run. */
  jobsDto(): JobsDto {
    const id = this.p.current?.id;
    const all = this.p.queue.jobs();
    return {
      jobs: all
        .filter((j) => j.projectId === id)
        .map((j) => ({
          id: j.id,
          kind: j.kind,
          name: j.displayName(),
          state: j.state,
          status: j.status,
          automatic: j.automatic,
          ...(j.domain === undefined ? {} : { domain: j.domain }),
          silentSources: j.silentSources,
        })),
      otherProjectJobs: all.filter(
        (j) => j.projectId !== id && !jobStateFinished(j.state),
      ).length,
    };
  }

  metaDto(): MetaDto {
    const meta = this.p.gate.last();
    return {
      line: this.p.status.line,
      footer: this.p.status.footer,
      ...(meta === undefined ? {} : { meta }),
    };
  }

  domainDto(pd: ProjectData, domain: string): DomainDto {
    const card = pd.store.card(domain);
    return {
      domain,
      ...(card === undefined ? {} : { card }),
      history: pd.store.history(domain),
    };
  }

  /** Everything the page shows of the current project; the other reporters' counts follow as row events. */
  snapshot(pd: ProjectData | undefined): Snapshot {
    if (pd !== undefined) void this.refreshOthers(pd);
    return {
      project: this.projectDto(),
      rows:
        pd === undefined
          ? []
          : pd.store
              .all()
              .map((r) => ({ result: r, marks: this.marks(pd, r) })),
      domains:
        pd === undefined
          ? []
          : pd.store.domains().map((d) => this.domainDto(pd, d)),
      jobs: this.jobsDto(),
      meta: this.metaDto(),
      options: this.p.settings.options(),
      pending: this.pendingDto,
      pluginVersion: this.p.version,
      settingsLoadFailed: this.p.settingsLoadFailed,
      noticeSeen: this.p.noticeSeen,
    };
  }

  row(projectId: string, host: string): RowDto | undefined {
    const pd = this.p.projects.loaded(projectId);
    const r = pd?.store.peek(host);
    return pd === undefined || r === undefined
      ? undefined
      : { result: r, marks: this.marks(pd, r) };
  }

  marks(pd: ProjectData, r: HostResult): RowMarks {
    const m: RowMarks = {};
    const inScope = this.scopeOf(pd, r.host);
    if (inScope !== undefined) m.inScope = inScope;
    const findings = pd.others.get(r.host);
    if (findings !== undefined) m.findings = findings;
    const traffic = this.p.hook.traffic(pd.id, r.host);
    if (traffic !== undefined) m.traffic = traffic;
    if (pd.store.seenInResponses(r.host)) m.seen = true;
    return m;
  }

  /**
   * Whether the host is in the project's scope: asked of Caido once per host until the cache is cleared (at a scope
   * selection and whenever the page is opened), and only in the current project, whose scopes Caido knows. Undefined
   * while no scope is selected or the answer is not known.
   */
  scopeOf(pd: ProjectData, host: string): boolean | undefined {
    if (pd.scopeId === undefined) return undefined;
    const known = pd.scope.get(host);
    if (known !== undefined || pd.id !== this.p.current?.id) return known;
    return this.askScope(pd, host);
  }

  /**
   * The same question asked of Caido now, whatever the cache holds; the answer replaces the cached one. Undefined while
   * no scope is selected or when Caido cannot answer.
   */
  askScope(pd: ProjectData, host: string): boolean | undefined {
    const scopeId = pd.scopeId;
    // Only the open project's scopes are Caido's to answer: another project's host is not asked and nothing is kept.
    if (scopeId === undefined || pd.id !== this.p.current?.id) return undefined;
    try {
      const inScope = this.p.sdk.requests.inScope(
        new RequestSpec(`https://${host}/`),
        [scopeId],
      );
      pd.scope.set(host, inScope);
      return inScope;
    } catch (e) {
      // Not kept: asked again next time.
      pd.scope.delete(host);
      this.p.logOnce(SCOPE_FAILED, `${SCOPE_FAILED}: ${describe(e)}`);
      return undefined;
    }
  }

  /**
   * The traffic check's scope test of a request, for the project stamped when its response came; without a scope
   * nothing is in scope. Every host the traffic check sends passes here.
   *
   * Caido is asked which project is open, by a read made after this call. The request is tested against the stamped
   * project's scope only when that read finds the stamped project and the plugin saw no project change since the stamp
   * (RadarPlugin.generation), so a project the user left and came back to while the test waited drops it. Without an
   * answer nothing is in scope. Caido's Request does not say which project it came in: what this cannot see is a change
   * that no read of Caido saw, made and undone between the stamp and the hook's first read after the response (see
   * installTrafficHook's handle, which bounds that read to ARRIVAL_READ_MS).
   */
  async requestInScope(req: Request, stamp: ProjectStamp): Promise<boolean> {
    if (!(await this.p.sync())) return false;
    if (this.p.generation !== stamp.generation) return false;
    const pd = this.p.currentLoaded();
    if (pd === undefined || pd.id !== stamp.projectId) return false;
    const scopeId = pd.scopeId;
    return scopeId !== undefined && this.p.sdk.requests.inScope(req, [scopeId]);
  }

  /** The Traffic column changed: the rows whose flag differs from what the page has are sent again. */
  trafficChanged(projectId: string): void {
    this.trafficDue.add(projectId);
    if (this.trafficTimer) return;
    this.trafficTimer = true;
    this.p.clock
      .sleep(ROWS_EVERY_MS)
      .then(() => {
        this.trafficTimer = false;
        const due = [...this.trafficDue];
        this.trafficDue.clear();
        for (const id of due) this.sendTraffic(id);
      })
      .catch((e: unknown) => {
        this.trafficTimer = false;
        this.p.log(SEND_FAILED, e);
      });
  }

  private sendTraffic(projectId: string): void {
    const pd = this.p.projects.loaded(projectId);
    if (pd === undefined || projectId !== this.p.current?.id) return;
    const hosts: string[] = [];
    for (const r of pd.store.all()) {
      const t = this.p.hook.traffic(projectId, r.host);
      if (pd.trafficSent.get(r.host) !== t) {
        pd.trafficSent.set(r.host, t);
        hosts.push(r.host);
      }
    }
    if (hosts.length > 0) this.p.rows.changed(projectId, hosts);
  }

  /** "radar:pending": every project with findings waiting, named when Caido named it this session. */
  async refreshPending(): Promise<void> {
    let counts: Map<string, PendingCount>;
    try {
      counts = await this.p.repo.findings.pendingCounts();
    } catch (e) {
      this.p.log(PENDING_FAILED, e);
      return;
    }
    this.pendingDto = {
      projects: [...counts].map(([projectId, { findings, ifInScope }]) => {
        const name = this.p.names.get(projectId);
        return name === undefined
          ? { projectId, findings, ifInScope }
          : { projectId, projectName: name, findings, ifInScope };
      }),
    };
    this.send("radar:pending", this.pendingDto);
  }

  /** Other reporters' findings per host, read anew for the current project. */
  private async refreshOthers(pd: ProjectData): Promise<void> {
    try {
      const counts = await this.p.findings.otherReporterCounts(
        pd.store.all().map((r) => r.host),
      );
      if (pd.id !== this.p.current?.id) return;
      const changed: string[] = [];
      for (const [host, n] of counts) {
        if (pd.others.get(host) !== n) {
          pd.others.set(host, n);
          changed.push(host);
        }
      }
      if (changed.length > 0) this.p.rows.changed(pd.id, changed);
    } catch (e) {
      this.p.logOnce(COUNTS_FAILED, `${COUNTS_FAILED}: ${describe(e)}`);
    }
  }

  /** Caido's onFindingCreated: another reporter's finding on a host of the table adds to its count. */
  async findingCreated(f: Finding): Promise<void> {
    const hit = await this.p.findings.findingCreated(f);
    const pd = this.p.currentLoaded();
    if (hit === undefined || pd === undefined) return;
    const row = pd.store.peek(hit.host);
    if (row === undefined) return;
    pd.others.set(row.host, hit.count);
    this.p.rows.changed(pd.id, [row.host]);
  }

  /** What the exports and copies read besides the rows. */
  resultsContext(pd: ProjectData): ResultsContext {
    return {
      version: this.p.version,
      nowMs: this.p.clock.now(),
      site: this.p.findingOptions(pd.id).site,
      inScope: (host) => this.scopeOf(pd, host) === true,
      marks: (row) => this.marks(pd, row),
      scopeSet: pd.scopeId !== undefined,
    };
  }
}
