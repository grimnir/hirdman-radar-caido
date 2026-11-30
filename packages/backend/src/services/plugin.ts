import type { Project } from "caido:utils";
import {
  type Clock,
  type FindingOptions,
  findingOptions,
  type Job,
  JobQueue,
  JobRunner,
  type JobState,
  jobStateFinished,
  MetaGate,
  OFF_FOR_PROJECT,
  type Radar,
  radarClient,
  ServerStatus,
  type StatusOptions,
  type Transport,
} from "core";

import type { LeafTransport } from "../caido/answer";
import { fetchTransport } from "../caido/fetch-transport";
import { CaidoFindings } from "../caido/findings";
import { describe, repeatedFailureLog } from "../caido/logger";
import { caidoProjects } from "../caido/projects";
import { guardedTransport } from "../caido/radar-guard";
import { radarRouter } from "../caido/radar-router";
import { sendTransport } from "../caido/send-transport";
import {
  installTrafficHook,
  type ProjectStamp,
  type TrafficHook,
} from "../caido/traffic-hook";
import type { Db, Log } from "../storage/db";
import { Repo } from "../storage/repo";
import { SaveScheduler } from "../storage/save-scheduler";
import { migrate } from "../storage/schema";
import type { BackendSDK } from "../types";

import { AutoFindings } from "./auto-findings";
import { DomainsEmitter } from "./domains-emitter";
import { RowsEmitter } from "./emitter";
import { MetaSchedule } from "./meta-schedule";
import { PageView } from "./page-view";
import { PendingFindings } from "./pending-findings";
import { ProjectData, Projects } from "./project-data";
import { ProjectSwitch } from "./project-state";
import { ScopeFindings, scopeReport } from "./scope-findings";
import { ServerJobs } from "./server-jobs";
import { Settings } from "./settings";

/** What an action that needs an open project says without one. */
export const NO_PROJECT = "Open a Caido project first.";
/** Caido did not say which project is open: nothing is sent or changed until it does. */
export const PROJECT_UNREAD =
  "Caido did not say which project is open. Try again in a moment.";

const DB_FAILED = "Hirdman Radar: the plugin's database could not be prepared";
const SETTINGS_FAILED = "Hirdman Radar: the settings could not be read";
/** The settings-table key of the first-run notice's "Got it", Burp's NOTICE_SEEN preference. */
export const NOTICE_SEEN = "noticeSeen";
const NOTICE_FAILED =
  "Hirdman Radar: whether the first-run notice was dismissed could not be read";
const PROJECT_FAILED = "Hirdman Radar: the current project could not be read";
/** How long a read of Caido's current project may take before it counts as failed. */
const PROJECT_READ_MS = 5000;
const SWITCH_FAILED =
  "Hirdman Radar: the Private switch of a project could not be read";
const STATE_FAILED = "Hirdman Radar: the scope of a project could not be read";
const CHANGE_FAILED = "Hirdman Radar: a project change could not be handled";
const DRAIN_FAILED =
  "Hirdman Radar: the findings that waited for this project could not be created";
const DOMAIN_SAVE_FAILED =
  "Hirdman Radar: a domain's card or history could not be saved";

/**
 * sdk.meta.db() opened on first use: Caido's init is not async, so nothing waits for the database before the API and
 * the hooks are registered.
 */
function lazyDb(open: () => Promise<Db>): Db {
  let db: Promise<Db> | undefined;
  const get = (): Promise<Db> => (db ??= open());
  return {
    exec: async (sql) => (await get()).exec(sql),
    prepare: async (sql) => (await get()).prepare(sql),
  };
}

/** The Caido project the plugin works for: the one open in Caido, with the name it gave. */
interface Current {
  readonly id: string;
  readonly name: string | undefined;
}

/**
 * The plugin's parts and their lifecycle, port of Java HirdmanRadar's wiring: one JobQueue for every project, one
 * ResultStore per project loaded when first needed and kept for the session, the saves, the server line, the findings
 * and the traffic hook. The RadarApi (RadarService) and what the page is sent (PageView) work on these parts.
 */
export class RadarPlugin {
  /**
   * Resolves once the database, the settings and the current project are loaded and the jobs may run; never rejects.
   * The deletes of server jobs a former load left running go on after it, so a slow server holds up nothing.
   */
  readonly started: Promise<void>;
  readonly version: string;
  readonly log: Log;
  readonly logOnce: (key: string, text: string) => void;
  readonly repo: Repo;
  readonly settings: Settings;
  readonly switch: ProjectSwitch;
  readonly saves: SaveScheduler;
  readonly gate: MetaGate;
  readonly status: ServerStatus;
  readonly queue: JobQueue;
  readonly findings: CaidoFindings;
  readonly rows: RowsEmitter;
  readonly domains: DomainsEmitter;
  readonly projects: Projects;
  readonly hook: TrafficHook;
  readonly view: PageView;
  /** Project names as Caido gave them, for the projects seen this session. */
  readonly names = new Map<string, string>();
  /** Projects whose last Private change could not be saved. */
  readonly privateSaveFailed = new Set<string>();
  /** Projects whose saved Private switch could not be read: they count as Private. */
  readonly switchLoadFailed = new Set<string>();
  /** The saved settings could not be read at start. */
  settingsLoadFailed = false;
  /** "Got it" was pressed on the first-run notice; kept in the settings table, as Burp kept it in its preferences. */
  noticeSeen = false;

  private readonly db: Db;
  private readonly pending: PendingFindings;
  private readonly serverJobs: ServerJobs;
  private readonly auto: AutoFindings;
  private readonly schedule: MetaSchedule;
  private readonly transport: Transport;
  private currentProject: Current | undefined;
  /** Counts the changes of `currentProject`: see generation. */
  private projectChanges = 0;
  /** A project change came: the start keeps it rather than what it read. */
  private changeHeard = false;
  private readonly jobStates = new WeakMap<Job, JobState>();
  // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
  private changes: Promise<void> = Promise.resolve();
  private closed = false;
  /** The read of Caido's current project in flight, if any: see sync. */
  private reading: Promise<boolean> | undefined;
  /** The read that starts once `reading` ends, shared by every caller that came while it ran: see sync. */
  private nextRead: Promise<boolean> | undefined;

  constructor(
    readonly sdk: BackendSDK,
    readonly clock: Clock,
  ) {
    this.version = sdk.meta.version();
    this.log = (message, cause) => {
      sdk.console.error(
        cause === undefined ? message : `${message}: ${describe(cause)}`,
      );
    };
    this.logOnce = repeatedFailureLog((s) => {
      sdk.console.error(s);
    });
    this.view = new PageView(this);
    this.db = lazyDb(() => sdk.meta.db());
    this.repo = new Repo(this.db, { clock, log: this.log });
    this.settings = new Settings(this.repo);
    this.switch = new ProjectSwitch(this.repo);
    this.saves = new SaveScheduler(this.repo, clock);
    this.gate = new MetaGate(clock);
    this.transport = this.radarTransport();
    // No formatTime: the times in job statuses ("Retry at 14:05") are in the time zone of Caido's backend process, which
    // is the user's own on a local Caido and may differ on a remote one.
    const runner = new JobRunner({
      radarFor: (serverUrl, projectId) => this.radar(serverUrl, projectId),
      storeFor: (projectId) => this.loadedProject(projectId).store,
      gate: this.gate,
      clock,
      options: (projectId) => {
        const s = this.settings.options();
        return {
          serverUrl: s.serverUrl,
          attempts: s.attempts,
          alwaysRescan: s.alwaysRescan,
          recheckNotChecked: s.recheckNotChecked,
          privateProject: this.switch.isPrivate(projectId),
          directTls: s.directTls,
        };
      },
      events: (text, failure) => {
        if (failure) sdk.console.error(text);
        else sdk.console.log(text);
      },
      log: (text) => {
        sdk.console.error(text);
      },
      serverJob: (projectId, id, running) => {
        this.serverJobs.changed(projectId, id, running);
      },
    });
    this.queue = new JobQueue(runner, (job) => this.jobChanged(job), clock);
    // Jobs wait until the saved results are in.
    this.queue.pause();
    this.status = new ServerStatus({
      options: () => this.statusOptions(this.current?.id),
      gate: this.gate,
      meta: async () => {
        // Asked again here: /meta never goes out as a project that is no longer open, or that is Private.
        if (!(await this.sync())) throw new Error(PROJECT_UNREAD);
        const c = this.current;
        if (c === undefined) throw new Error(NO_PROJECT);
        if (this.switch.isPrivate(c.id)) throw new Error(OFF_FOR_PROJECT.text);
        return this.radar(this.settings.options().serverUrl, c.id).meta();
      },
      log: this.log,
      nowMs: () => clock.now(),
    });
    this.status.onChange(() => {
      this.view.send("radar:meta", this.view.metaDto());
    });
    this.findings = new CaidoFindings(
      sdk,
      this.repo,
      caidoProjects(sdk),
      this.log,
    );
    this.pending = new PendingFindings(
      this.findings,
      this.switch,
      this.settings,
      (projectId, host) => {
        const pd = this.projects.loaded(projectId);
        return pd !== undefined && this.view.scopeOf(pd, host) === true;
      },
    );
    this.rows = new RowsEmitter({
      send: (delta) => {
        this.view.send("radar:rows", delta);
      },
      row: (projectId, host) => this.view.row(projectId, host),
      clock,
      log: this.log,
    });
    this.domains = new DomainsEmitter({
      send: (delta) => {
        this.view.send("radar:domains", delta);
      },
      domain: (projectId, d) =>
        this.view.domainDto(this.loadedProject(projectId), d),
      clock,
      log: this.log,
    });
    this.projects = new Projects((id) => this.open(id));
    this.serverJobs = new ServerJobs({
      repo: this.repo,
      isPrivate: async (projectId) => {
        await this.loadSwitch(projectId);
        return this.switch.isPrivate(projectId);
      },
      radarFor: (projectId) =>
        this.radar(this.settings.options().serverUrl, projectId),
      log: this.log,
    });
    this.auto = new AutoFindings({
      clock,
      options: (projectId) => this.findingOptions(projectId),
      inScope: (projectId, host) => {
        const pd = this.projects.loaded(projectId);
        if (pd === undefined) return undefined;
        // Without a scope no host is in scope, in any project.
        if (pd.scopeId === undefined) return false;
        return this.view.scopeOf(pd, host);
      },
      notes: () => this.gate.last()?.notes,
      loginRequests: (projectId) =>
        this.projects.loaded(projectId)?.loginRequests ?? new Map(),
      findings: this.findings,
      created: (projectId) => {
        // Findings that waited for the scope of the open project are made now.
        if (projectId === this.current?.id) void this.drain(projectId);
        else void this.view.refreshPending();
      },
      log: this.log,
    });
    this.schedule = new MetaSchedule(
      clock,
      () => {
        // Follows a project change Caido did not tell of within a second, with no call from the page. The line is looked
        // at once the read is in, so it never asks the server as the project that was left.
        void this.sync().then((known) => {
          if (!known || this.closed || this.currentLoaded() === undefined) {
            return;
          }
          this.status.watch();
          this.view.emitProject();
        });
      },
      () => {
        // The hour's allowance comes back: the line asks the server again, never in a Private project.
        void this.sync().then((known) => {
          if (known && !this.closed) this.status.jobFinished();
        });
      },
      this.log,
    );
    this.switch.addListener((projectId, value) => {
      this.privateChanged(projectId, value);
    });
    // caido-cli 0.59 registers this handler and never calls it (seen live): sync() reads getCurrent as well, on every
    // API call that needs the project, before each /meta, for the traffic hook's work and on the 1 s tick.
    sdk.events.onProjectChange((_sdk, project) => this.projectChanged(project));
    sdk.events.onFindingCreated((_sdk, finding) =>
      this.view.findingCreated(finding),
    );
    this.hook = installTrafficHook(sdk, {
      storeFor: (projectId) => this.loadedProject(projectId).store,
      currentProjectId: () => this.currentLoaded()?.id,
      projectGeneration: () => this.generation,
      options: () => this.settings.options(),
      isPrivate: (projectId) => this.switch.isPrivate(projectId),
      inScope: (req, stamp) => this.view.requestInScope(req, stamp),
      isCurrent: (stamp) => this.isCurrent(stamp),
      queue: this.queue,
      onLogin: (host, _page, requestId) => {
        this.currentLoaded()?.loginRequests.set(host, requestId);
      },
      // The names are rows already; the store's listeners save and show them.
      onHarvest: () => undefined,
      trafficChanged: (projectId) => {
        this.view.trafficChanged(projectId);
      },
      log: this.log,
      clock,
    });
    this.started = this.start();
  }

  /** The project open in Caido, as last told. */
  get current(): Current | undefined {
    return this.currentProject;
  }

  /**
   * How many times `current` changed to another project, or to none, this session. Every change the plugin sees moves
   * it, so a project left and opened again (A, B, A) is told from one that stayed open, which comparing ids cannot do.
   */
  get generation(): number {
    return this.projectChanges;
  }

  // ----- start, projects and the Private switch -----

  private async start(): Promise<void> {
    try {
      await migrate(this.db);
    } catch (e) {
      this.log(DB_FAILED, e);
    }
    try {
      await this.settings.load();
    } catch (e) {
      this.settingsLoadFailed = true;
      this.log(SETTINGS_FAILED, e);
    }
    try {
      // Unread or unset, the notice shows, as Burp's did without the preference.
      this.noticeSeen = (await this.repo.getSetting(NOTICE_SEEN)) === true;
    } catch (e) {
      this.log(NOTICE_FAILED, e);
    }
    try {
      const project = await this.readProject();
      if (!this.changeHeard) this.setCurrent(project);
    } catch (e) {
      this.log(PROJECT_FAILED, e);
    }
    const c = this.current;
    if (c !== undefined) await this.ready(c.id, false);
    this.queue.resume();
    this.schedule.start();
    if (this.currentLoaded() !== undefined) this.status.watch();
    void this.view.refreshPending();
    // Never rejects; each delete waits up to 10 s, so nothing waits for them.
    void this.serverJobs.cleanUp();
  }

  // eslint-disable-next-line @typescript-eslint/no-restricted-types -- Caido gives null while no project is open
  private setCurrent(project: Project | null): void {
    const before = this.currentProject?.id;
    if (project === null) {
      this.currentProject = undefined;
    } else {
      const id = project.getId();
      const name = project.getName();
      this.currentProject = { id, name };
      this.names.set(id, name);
    }
    if (this.currentProject?.id !== before) this.projectChanges++;
  }

  /** The current project once it is loaded; cheap, for the proxy's path. */
  currentLoaded(): ProjectData | undefined {
    return this.projects.loaded(this.current?.id);
  }

  loadedProject(projectId: string): ProjectData {
    const pd = this.projects.loaded(projectId);
    if (pd === undefined) {
      throw new Error(`the results of project ${projectId} are not loaded`);
    }
    return pd;
  }

  /**
   * Asks Caido which project is open and, when it is not the one the plugin follows, runs the project change (flush,
   * load, radar:project, drain) and waits for it. Caido's onProjectChange cannot be relied on (caido-cli 0.59 never
   * calls it), so this runs before anything that acts for the current project. A caller only ever gets a read that
   * started after it called: while one runs, the callers share the next. True when Caido answered, false when the read
   * failed or took longer than PROJECT_READ_MS. Never rejects.
   */
  sync(): Promise<boolean> {
    if (this.reading === undefined) {
      const read: Promise<boolean> = this.readCurrent().finally(() => {
        if (this.reading === read) this.reading = undefined;
      });
      this.reading = read;
      return read;
    }
    // The read under way may have started before the user opened another project.
    this.nextRead ??= this.reading.then(() => {
      this.nextRead = undefined;
      return this.sync();
    });
    return this.nextRead;
  }

  private async readCurrent(): Promise<boolean> {
    // eslint-disable-next-line @typescript-eslint/no-restricted-types -- Caido gives null while no project is open
    let project: Project | null;
    try {
      project = await this.readProject();
    } catch (e) {
      this.logOnce(PROJECT_FAILED, `${PROJECT_FAILED}: ${describe(e)}`);
      return false;
    }
    if (project?.getId() !== this.current?.id) {
      await this.projectChanged(project);
    } else {
      // A change the event started is done before the caller goes on.
      await this.changes;
    }
    return true;
  }

  /** sdk.projects.getCurrent(), which rejects when Caido gives no answer within PROJECT_READ_MS. */
  // eslint-disable-next-line @typescript-eslint/no-restricted-types -- Caido gives null while no project is open
  private async readProject(): Promise<Project | null> {
    const timer = new AbortController();
    try {
      // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
      return await Promise.race([
        this.sdk.projects.getCurrent().then((p) => p ?? null),
        this.clock.sleep(PROJECT_READ_MS, timer.signal).then(() => {
          throw new Error(`no answer in ${String(PROJECT_READ_MS / 1000)} s`);
        }),
      ]);
    } finally {
      timer.abort();
    }
  }

  /** Waits for the start and for Caido's current project: see sync. */
  async synced(): Promise<void> {
    await this.started;
    await this.sync();
  }

  /**
   * Whether the stamped project is the open one, by a read of Caido made after the call, and no project change was seen
   * since the stamp; false when Caido gave no answer. For the traffic hook's notes and batches, which must never land
   * in, or go out as, a project that is no longer open, or that was left and opened again since.
   */
  async isCurrent(stamp: ProjectStamp): Promise<boolean> {
    return (
      (await this.sync()) &&
      this.generation === stamp.generation &&
      this.current?.id === stamp.projectId
    );
  }

  /** The current project, loaded; rejects without one, or when Caido did not say which one is open. */
  async here(): Promise<ProjectData> {
    await this.started;
    if (!(await this.sync())) throw new Error(PROJECT_UNREAD);
    const c = this.current;
    if (c === undefined) throw new Error(NO_PROJECT);
    return this.projects.get(c.id);
  }

  /** The current project, which may send; a Private one rejects with the server line's words, as Burp said them. */
  async sending(): Promise<ProjectData> {
    const pd = await this.here();
    if (this.switch.isPrivate(pd.id)) throw new Error(OFF_FOR_PROJECT.text);
    return pd;
  }

  private async loadSwitch(projectId: string): Promise<void> {
    try {
      await this.switch.load(projectId);
      this.switchLoadFailed.delete(projectId);
    } catch (e) {
      // Not known: it counts as Private, so nothing is sent for the project.
      this.switchLoadFailed.add(projectId);
      this.log(SWITCH_FAILED, e);
    }
  }

  /** Loads a project's switch, scope and saved results; the store is the project's for the session. */
  private async open(projectId: string): Promise<ProjectData> {
    await this.loadSwitch(projectId);
    let scopeId: string | undefined;
    try {
      scopeId = (await this.repo.projectState(projectId)).scopeId;
    } catch (e) {
      this.log(STATE_FAILED, e);
    }
    const { store, loadFailed } = await this.repo.loadProject(projectId);
    const pd = new ProjectData(projectId, store, loadFailed, {
      saveRows: (id, rows, removed) => {
        this.saves.rowsChanged(id, rows, removed);
      },
      saveDomain: (id, domain, card, history) => {
        this.repo.saveDomain(id, domain, card, history).catch((e: unknown) => {
          this.log(DOMAIN_SAVE_FAILED, e);
        });
      },
      rowsChanged: (id, hosts) => {
        if (id === this.current?.id) this.rows.changed(id, hosts);
      },
      domainsChanged: (id, domains) => {
        if (id === this.current?.id) this.domains.changed(id, domains);
      },
    });
    pd.scopeId = scopeId;
    store.addCheckListener((row) => {
      this.auto.offer(projectId, row, false);
    });
    store.addLoginListener((row) => {
      this.auto.offer(projectId, row, true);
    });
    pd.scopeFindings = new ScopeFindings({
      rows: () => store.all(),
      options: () => this.findingOptions(projectId),
      inScope: (url) => {
        const host = /^https:\/\/([^/]+)\//.exec(url)?.[1];
        return host !== undefined && this.view.scopeOf(pd, host) === true;
      },
      report: async (rows) => {
        const n = await scopeReport(
          this.findings,
          projectId,
          () => this.findingOptions(projectId),
          () => this.gate.last()?.notes,
        )(rows);
        await this.view.refreshPending();
        return n;
      },
      log: this.log,
      clock: this.clock,
    });
    void pd.scopeFindings.seed();
    return pd;
  }

  /**
   * The project is open: loaded (and loaded again when an earlier load failed), shown, and its waiting findings made.
   */
  private async ready(projectId: string, reopened: boolean): Promise<void> {
    const pd = await this.projects.get(projectId);
    if (reopened && this.switchLoadFailed.has(projectId)) {
      await this.loadSwitch(projectId);
    }
    if (reopened && pd.loadFailed) await this.reload(pd);
    if (this.current?.id !== projectId) return;
    this.view.emitProject();
    this.view.send("radar:jobs", this.view.jobsDto());
    this.status.watch();
    this.hook.loaded(projectId);
    await this.drain(projectId);
  }

  /** Makes what waited for the project, when it may (see PendingFindings), and tells the page what still waits. */
  private async drain(projectId: string): Promise<void> {
    try {
      await this.pending.drain(projectId);
    } catch (e) {
      this.log(DRAIN_FAILED, e);
    }
    await this.view.refreshPending();
  }

  /**
   * A load that works after a failed one is merged into the same store (see ProjectData.adopt). What was queued before
   * is written first, so a failed reload drops none of it; what changes while the load runs waits for its outcome.
   */
  private async reload(pd: ProjectData): Promise<void> {
    pd.holdSaves();
    let adopted = false;
    try {
      await this.saves.flush(pd.id);
      const { store, loadFailed } = await this.repo.loadProject(pd.id);
      if (loadFailed) return;
      pd.adopt(store);
      adopted = true;
    } finally {
      if (!adopted) pd.releaseSaves();
    }
    void pd.scopeFindings?.seed();
  }

  /** Caido's onProjectChange: what was pending of the old project is written, the new one is loaded and shown. */
  // eslint-disable-next-line @typescript-eslint/no-restricted-types -- Caido gives null while no project is open
  private projectChanged(project: Project | null): Promise<void> {
    const before = this.current?.id;
    this.changeHeard = true;
    this.setCurrent(project);
    const next = this.current?.id;
    const run = this.changes.then(async () => {
      await this.started;
      if (before !== undefined && before !== next) {
        await this.saves.flush(before);
      }
      if (next !== undefined && this.current?.id === next) {
        await this.ready(next, true);
      } else {
        this.view.emitProject();
        this.view.send("radar:jobs", this.view.jobsDto());
      }
    });
    this.changes = run.catch((e: unknown) => {
      this.log(CHANGE_FAILED, e);
    });
    return this.changes;
  }

  /** Every change of any project's Private switch, from the page or a load. */
  private privateChanged(projectId: string, value: boolean): void {
    if (projectId === this.current?.id) {
      this.view.emitProject();
      this.status.watch();
    }
    if (value) return;
    // Unticked: what waited for the project may be made, and its Traffic column looked up.
    if (this.projects.loaded(projectId) !== undefined) {
      this.hook.loaded(projectId);
    }
    void this.drain(projectId);
  }

  // ----- the radar server and the jobs -----

  /** Every request goes through the guard of its way (design 6.2): Private, the Server URL and the headers. */
  private radarTransport(): Transport {
    const warn = repeatedFailureLog((s) => {
      this.sdk.console.error(s);
    });
    const guard = (inner: () => LeafTransport) =>
      guardedTransport({
        inner,
        serverUrl: () => this.settings.options().serverUrl,
        isPrivate: (projectId) =>
          // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
          Promise.resolve(this.switch.isPrivate(projectId)),
        warn,
      });
    const send = sendTransport(this.sdk, this.clock);
    const fetch = fetchTransport(this.clock);
    return radarRouter({
      send: guard(() => send),
      fetch: guard(() => fetch),
      direct: () => this.settings.options().directTls,
    });
  }

  private radar(serverUrl: string, projectId: string): Radar {
    return radarClient({
      serverUrl,
      transport: this.transport,
      version: this.version,
      projectId,
    });
  }

  /** The server line's settings for a project; nothing is sent without an open project or for a Private one. */
  statusOptions(projectId: string | undefined): StatusOptions {
    const o = this.settings.options();
    return {
      serverUrl: o.serverUrl,
      directTls: o.directTls,
      offForProject:
        projectId === undefined || this.switch.isPrivate(projectId),
    };
  }

  findingOptions(projectId: string): FindingOptions {
    return findingOptions(
      this.settings.options(),
      this.switch.isPrivate(projectId),
    );
  }

  /** A finished job: its project's rows are written now and the server line asks for the hosts left. */
  private jobChanged(job: Job): void {
    const was = this.jobStates.get(job);
    this.jobStates.set(job, job.state);
    if (
      jobStateFinished(job.state) &&
      (was === undefined || !jobStateFinished(was))
    ) {
      void this.saves.flush(job.projectId);
      this.status.jobFinished();
    }
    this.view.send("radar:jobs", this.view.jobsDto());
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /**
   * Stops what the plugin started: the timers, the traffic hook, the gathered findings and the jobs, whose server jobs
   * are deleted. Caido's backend has no unload event, so only tests call it.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.schedule.close();
    this.hook.close();
    this.auto.close();
    void this.queue.shutdown();
    void this.saves.flush();
  }
}
