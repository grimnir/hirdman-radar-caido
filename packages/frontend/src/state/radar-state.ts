import {
  DEFAULT_OPTIONS,
  type Limits,
  normalize,
  type Options,
  PRIVATE_HINT,
  type RowView,
  rowView,
  type ShowFilter,
  type Triage,
} from "core";
import type {
  DomainDto,
  JobsDto,
  MetaDto,
  PendingDto,
  ProjectDto,
  RowDto,
  RowsDelta,
  Snapshot,
} from "shared";
import { reactive, shallowReactive } from "vue";

import { messageOf } from "./errors";

import { NO_PROJECT_HINT } from "@/texts";
import type { FrontendSDK } from "@/types";

/** The plugin page's path; the sidebar item and "Open settings" go there. */
export const PAGE_PATH = "/hirdman-radar";

const NO_PROJECT: ProjectDto = {
  private: false,
  loadFailed: false,
  savingFails: false,
  privateSaveFailed: false,
  switchLoadFailed: false,
};

/** What the page shows: the results table or the settings ("Hirdman Radar > Settings"). */
type PageView = "results" | "settings";

/** Everything the page shows of the current project, fed by the snapshot and the backend's events. */
interface RadarState {
  /** The table's rows by host. The map is reactive, its RowViews are not: a changed row is a new RowView. */
  readonly rows: Map<string, RowView>;
  readonly domains: Map<string, DomainDto>;
  jobs: JobsDto;
  meta: MetaDto;
  options: Options;
  /** The current project's Private switch. */
  private: boolean;
  pending: PendingDto;
  /** The current project and the state of its saved results; the page's place for project problems. */
  project: ProjectDto;
  pluginVersion: string;
  /** The saved settings could not be read at start: the settings shown are the defaults. */
  settingsLoadFailed: boolean;
  /** The current project's snapshot has arrived. */
  loaded: boolean;
  /** "Got it" was pressed on the first-run notice; true until the backend said otherwise. */
  noticeSeen: boolean;
  /**
   * Another project opened while Caido's scope was unset, and no scope change has been reported since. Caido may then
   * not report a scope picked later until its page is reloaded, so the page says so.
   */
  scopeNote: boolean;
  view: PageView;
  /** The domain whose hosts the table shows; undefined is "All domains", the overview of every domain. */
  domain: string | undefined;
  /** The results table's Show chooser and search text; a link of the done line sets them. */
  show: ShowFilter;
  search: string;
  /**
   * The hosts selected in the results table. The page writes it as the user selects; "Show in Hirdman Radar" writes it
   * to select hosts from outside, and the page follows. The shortcuts and commands act on it.
   */
  selected: string[];
  /** The Rescan box of the toolbar; the done line's "find again with Rescan" ticks it. */
  rescan: boolean;
  /**
   * The question asked before more than a few hosts are sent, or before a removal, until it is answered. `yes` is the
   * label of the button that goes ahead; Send when it is missing.
   */
  ask: { question: string; run: () => void; yes?: string } | undefined;
  /** The triage dialog: the hosts it is for and the triage of the first one, until it is closed. */
  triage: { hosts: readonly string[]; current: Triage } | undefined;
}

/** The page's state and what the page asks the backend to change. */
export interface Radar {
  readonly state: RadarState;
  readonly sdk: FrontendSDK;
  /** The page's clock: the time that dates rows, estimates and the 24 h rule. Tests pin it. */
  readonly now: () => number;
  /** Asks the backend for the whole state of the current project again. */
  reload(): Promise<void>;
  /** Ticks or unticks Private for the current project; a refusal is told in a toast. */
  setPrivate(on: boolean): Promise<void>;
  /** Saves the given settings; the page then shows them as the backend kept them. */
  setOptions(o: Partial<Options>): Promise<void>;
  /** Asks the radar server again, as the server line's Try again; a refusal is told in a toast. */
  checkServer(): Promise<void>;
  /** "Got it" on the first-run notice: hidden at once, and for good once the backend saved it. */
  dismissNotice(): Promise<void>;
  /** Runs a backend call the user asked for; a refusal is told in a toast, and false is answered then. */
  attempt(what: string, call: () => Promise<unknown>): Promise<boolean>;
  /**
   * Asks before more than a few hosts are sent; `run` goes ahead only on the `yes` button (Send by default). Cancel is
   * the default. The question closes by itself when Private is ticked or another project opens.
   */
  confirm(question: string, run: () => void, yes?: string): void;
  /** Send (true) or Cancel (false) on the question shown. */
  answer(yes: boolean): void;
  /**
   * The server's limits asked afresh, as Burp's limitsNow: the last /meta may be old. A server that does not answer
   * leaves the last known limits; undefined while none are known.
   */
  limitsNow(): Promise<Limits | undefined>;
  /** Opens the triage dialog for `hosts`, starting from the triage of the first one. */
  askTriage(hosts: readonly string[], current: Triage): void;
  /** Closes the triage dialog without saving. */
  closeTriage(): void;
  /** Shows the settings on the plugin page, from anywhere in Caido. */
  openSettings(): void;
  /** Goes to the plugin page; what it shows stays as it was. */
  open(): void;
  /**
   * "Show in Hirdman Radar": goes to the results and selects the hosts that have a row there, in the domain of the first
   * of them. Hosts without a row are ignored; the page opens anyway.
   */
  reveal(hosts: readonly string[]): void;
  /** Stops listening to the backend and to Caido. */
  stop(): void;
}

/** The project's snapshot has arrived and Caido has no project open: nothing can be saved, queued or sent. */
export function withoutProject(s: {
  readonly loaded: boolean;
  readonly project: ProjectDto;
}): boolean {
  return s.loaded && s.project.projectId === undefined;
}

/**
 * Why the actions that send host names or change the project's results are off right now, or undefined when they are
 * on: no project open, or a Private project.
 */
export function blockedReason(s: {
  readonly loaded: boolean;
  readonly private: boolean;
  readonly project: ProjectDto;
}): string | undefined {
  if (withoutProject(s)) return NO_PROJECT_HINT;
  return s.private ? PRIVATE_HINT : undefined;
}

/**
 * The page's state for the current Caido project. It asks for the snapshot at start, on every "radar:project" and when
 * Caido opens another project, and follows the backend's events in between. Caido's project change comes twice, first
 * without an id: only the one with an id counts. `now` dates the rows' views.
 */
export function useRadarState(
  sdk: FrontendSDK,
  now: () => number = () => Date.now(),
): Radar {
  const state: RadarState = reactive({
    rows: shallowReactive(new Map<string, RowView>()),
    domains: shallowReactive(new Map<string, DomainDto>()),
    jobs: { jobs: [], otherProjectJobs: 0 },
    meta: { line: { text: "", tryAgain: false, links: [] }, footer: "" },
    options: DEFAULT_OPTIONS,
    private: false,
    pending: { projects: [] },
    project: NO_PROJECT,
    pluginVersion: "",
    settingsLoadFailed: false,
    loaded: false,
    noticeSeen: true,
    scopeNote: false,
    view: "results",
    domain: undefined,
    show: "ALL",
    search: "",
    selected: [],
    rescan: false,
    ask: undefined,
    triage: undefined,
  });
  // Only the newest snapshot is shown; an older one that answers late is dropped.
  let asked = 0;

  const viewOf = (r: RowDto): RowView =>
    rowView(r.result, r.marks, now(), state.project.scopeId !== undefined);

  /**
   * Another project: its rows are not this one's, so nothing is shown until its snapshot arrives. The page expects
   * that project from now on, so late deltas of the old one are dropped.
   */
  const switchTo = (projectId: string | undefined): void => {
    if (projectId === state.project.projectId) return;
    state.rows.clear();
    state.domains.clear();
    state.project = { ...NO_PROJECT, projectId };
    state.private = false;
    state.loaded = false;
    // The shown domain, filter and search belong to the project they were chosen in.
    state.domain = undefined;
    state.show = "ALL";
    state.search = "";
    state.selected = [];
    state.rescan = false;
    state.ask = undefined;
    state.triage = undefined;
  };

  // Answers and events come in the order the backend sent them, so a snapshot is never older than an
  // event that arrived before it.
  const apply = (s: Snapshot): void => {
    state.project = s.project;
    state.private = s.project.private;
    // A question about a send is moot once the project sends nothing.
    if (state.private) state.ask = undefined;
    state.rows.clear();
    for (const r of s.rows) state.rows.set(r.result.host, viewOf(r));
    state.domains.clear();
    for (const d of s.domains) state.domains.set(d.domain, d);
    state.jobs = s.jobs;
    state.meta = s.meta;
    state.options = s.options;
    state.pending = s.pending;
    state.pluginVersion = s.pluginVersion;
    state.settingsLoadFailed = s.settingsLoadFailed;
    state.noticeSeen = s.noticeSeen;
    state.loaded = true;
  };

  const reload = async (): Promise<void> => {
    const mine = ++asked;
    try {
      const s = await sdk.backend.snapshot();
      if (mine === asked) apply(s);
    } catch (e) {
      if (mine === asked) {
        sdk.window.showToast(
          `Hirdman Radar could not load the page: ${messageOf(e)}`,
          { variant: "error" },
        );
      }
    }
  };

  const applyRows = (d: RowsDelta): void => {
    if (d.projectId !== state.project.projectId) return;
    for (const host of d.removed) state.rows.delete(host);
    for (const r of d.rows) state.rows.set(r.result.host, viewOf(r));
  };

  const handles = [
    sdk.backend.onEvent("radar:rows", applyRows),
    sdk.backend.onEvent("radar:domains", (d) => {
      if (d.projectId !== state.project.projectId) return;
      for (const x of d.domains) state.domains.set(x.domain, x);
    }),
    sdk.backend.onEvent("radar:jobs", (j) => {
      state.jobs = j;
    }),
    sdk.backend.onEvent("radar:meta", (m) => {
      state.meta = m;
    }),
    sdk.backend.onEvent("radar:pending", (p) => {
      state.pending = p;
    }),
    sdk.backend.onEvent("radar:project", (p) => {
      switchTo(p.projectId);
      state.project = p;
      state.private = p.private;
      if (state.private) state.ask = undefined;
      void reload();
    }),
    sdk.projects.onCurrentProjectChange((e) => {
      // Caido tells first that the old project closed, without an id, then which one opened.
      if (e.projectId === undefined) return;
      switchTo(e.projectId);
      void reload();
    }),
  ];

  void reload();

  return {
    state,
    sdk,
    now,
    reload,
    async setPrivate(on: boolean): Promise<void> {
      state.private = on;
      // Nothing is sent in a Private project, so a question about sending has no answer to wait for.
      if (on) state.ask = undefined;
      try {
        await sdk.backend.setPrivate(on);
      } catch (e) {
        sdk.window.showToast(
          `The Private project switch could not be saved: ${messageOf(e)}`,
          { variant: "error" },
        );
        // A refusal before the backend changed anything sends no "radar:project": the box shows what counts.
        await reload();
      }
    },
    async setOptions(o: Partial<Options>): Promise<void> {
      try {
        state.options = await sdk.backend.setOptions(o);
      } catch (e) {
        sdk.window.showToast(
          `The settings could not be saved: ${messageOf(e)}`,
          { variant: "error" },
        );
        // The backend may use the new value even if its save failed: the page shows what it uses.
        try {
          state.options = await sdk.backend.getOptions();
        } catch {
          // The toast above already told the save failed; the next snapshot brings the settings.
        }
      }
    },
    async checkServer(): Promise<void> {
      try {
        await sdk.backend.checkServer();
      } catch (e) {
        sdk.window.showToast(
          `Hirdman Radar could not ask the server again: ${messageOf(e)}`,
          { variant: "error" },
        );
      }
    },
    async dismissNotice(): Promise<void> {
      state.noticeSeen = true;
      try {
        await sdk.backend.dismissNotice();
      } catch (e) {
        sdk.window.showToast(
          `The notice could not be dismissed for good: ${messageOf(e)}`,
          { variant: "error" },
        );
      }
    },
    async attempt(
      what: string,
      call: () => Promise<unknown>,
    ): Promise<boolean> {
      try {
        await call();
        return true;
      } catch (e) {
        sdk.window.showToast(`${what}: ${messageOf(e)}`, { variant: "error" });
        return false;
      }
    },
    confirm(question: string, run: () => void, yes?: string): void {
      state.ask =
        yes === undefined ? { question, run } : { question, run, yes };
    },
    async limitsNow(): Promise<Limits | undefined> {
      try {
        // The answer reaches the page as "radar:meta" before this call returns (events and answers keep their order).
        await sdk.backend.checkServer();
      } catch {
        // The server line tells what failed; the last known limits stand.
      }
      return state.meta.meta?.limits;
    },
    askTriage(hosts: readonly string[], current: Triage): void {
      state.triage = { hosts, current };
    },
    closeTriage(): void {
      state.triage = undefined;
    },
    answer(yes: boolean): void {
      const a = state.ask;
      state.ask = undefined;
      if (yes) a?.run();
    },
    openSettings(): void {
      state.view = "settings";
      sdk.navigation.goTo(PAGE_PATH);
    },
    open(): void {
      sdk.navigation.goTo(PAGE_PATH);
    },
    reveal(hosts: readonly string[]): void {
      const found: RowView[] = [];
      for (const raw of hosts) {
        const host = normalize(raw);
        const v = host === undefined ? undefined : state.rows.get(host);
        if (v !== undefined && !found.includes(v)) found.push(v);
      }
      const first = found[0];
      if (first !== undefined) {
        const domain = first.result.domain;
        state.view = "results";
        state.domain = domain;
        state.show = "ALL";
        state.search = "";
        state.selected = found
          .filter((v) => v.result.domain === domain)
          .map((v) => v.host);
      }
      sdk.navigation.goTo(PAGE_PATH);
    },
    stop(): void {
      for (const h of handles) h.stop();
    },
  };
}
