import {
  DOMAIN_HISTORY_EMPTY,
  type DomainCard,
  type DomainHistory,
  historyIsEmpty,
  type HostResult,
  type ResultStore,
} from "core";

import type { ScopeFindings } from "./scope-findings";

/** Where the changes of a project's results go. */
interface ProjectDataDeps {
  /** Rows to save and hosts to delete; see SaveScheduler.rowsChanged. */
  saveRows(
    projectId: string,
    rows: readonly HostResult[],
    removed: readonly string[],
  ): void;
  /** A domain's card or history to save; a part left undefined keeps what was saved. */
  saveDomain(
    projectId: string,
    domain: string,
    card: DomainCard | undefined,
    history: DomainHistory | undefined,
  ): void;
  /** Hosts whose row the page should get again. */
  rowsChanged(projectId: string, hosts: readonly string[]): void;
  /** Domains whose card or history the page should get again. */
  domainsChanged(projectId: string, domains: readonly string[]): void;
}

/**
 * One Caido project's results for the session: its store, loaded once and kept, and what was last saved of it, so each
 * change of the store saves and sends only the rows, cards and histories it touched. Also holds what Caido told about
 * the project's hosts: the scope answers, other reporters' finding counts and the requests of noted login pages.
 */
export class ProjectData {
  /** The Caido scope the plugin uses in this project; undefined for "Unset Scope". */
  scopeId: string | undefined;
  /** Scope answers by host, for `scopeId`; cleared when the scope changes. */
  readonly scope = new Map<string, boolean>();
  /** The request that showed each host's login page, from the traffic. */
  readonly loginRequests = new Map<string, string>();
  /** Findings of other reporters by host. */
  readonly others = new Map<string, number>();
  /** The Traffic column as last sent, by host. */
  readonly trafficSent = new Map<string, boolean | undefined>();
  /** Findings for rows that came into scope; set by the wiring once the project is open. */
  scopeFindings: ScopeFindings | undefined;

  private rows = new Map<string, HostResult>();
  private hostsOf = new Map<string, Set<string>>();
  private cards = new Map<string, DomainCard>();
  private histories = new Map<string, DomainHistory>();
  /** Set while saved rows are put under the session's: nothing is queued for saving. */
  private quiet = false;

  constructor(
    readonly id: string,
    readonly store: ResultStore,
    /** The saved results could not be loaded: the store holds only what came since. */
    public loadFailed: boolean,
    private readonly deps: ProjectDataDeps,
  ) {
    this.snapshot();
    store.addDomainListener((domains) => {
      this.changed(domains);
    });
  }

  /** Notes the store as it is, as saved. */
  private snapshot(): void {
    this.rows = new Map(this.store.all().map((r) => [r.host, r]));
    this.hostsOf = new Map();
    for (const r of this.rows.values()) {
      let hosts = this.hostsOf.get(r.domain);
      if (hosts === undefined) {
        hosts = new Set();
        this.hostsOf.set(r.domain, hosts);
      }
      hosts.add(r.host);
    }
    this.cards = new Map(this.store.cards());
    this.histories = new Map(this.store.histories());
  }

  /** The rows, cards and histories of the domains a change touched that differ from what was saved. */
  private changed(domains: ReadonlySet<string>): void {
    const rows: HostResult[] = [];
    const removed: string[] = [];
    for (const d of domains) {
      const now = this.store.domain(d);
      const hosts = new Set(now.map((r) => r.host));
      for (const r of now) {
        if (this.rows.get(r.host) !== r) {
          this.rows.set(r.host, r);
          rows.push(r);
        }
      }
      for (const h of this.hostsOf.get(d) ?? []) {
        if (hosts.has(h)) continue;
        const moved = this.store.peek(h);
        if (moved === undefined) {
          if (this.rows.delete(h)) removed.push(h);
        } else if (this.rows.get(h) !== moved) {
          this.rows.set(h, moved);
          rows.push(moved);
        }
      }
      if (hosts.size === 0) this.hostsOf.delete(d);
      else this.hostsOf.set(d, hosts);
      this.domainChanged(d, hosts.size > 0);
    }
    if (!this.quiet) this.deps.saveRows(this.id, rows, removed);
    const hosts = [...rows.map((r) => r.host), ...removed];
    if (hosts.length > 0) this.deps.rowsChanged(this.id, hosts);
    this.deps.domainsChanged(this.id, [...domains]);
  }

  /** Saves the domain's card or history when it is new; a domain without hosts lost both with its last row. */
  private domainChanged(d: string, hasRows: boolean): void {
    const card = this.store.card(d);
    const history = this.store.history(d);
    const newCard = card !== undefined && card !== this.cards.get(d);
    const newHistory =
      !historyIsEmpty(history) &&
      history !== (this.histories.get(d) ?? DOMAIN_HISTORY_EMPTY);
    if (card === undefined) this.cards.delete(d);
    else this.cards.set(d, card);
    if (historyIsEmpty(history)) this.histories.delete(d);
    else this.histories.set(d, history);
    if (this.quiet || !hasRows || (!newCard && !newHistory)) return;
    this.deps.saveDomain(
      this.id,
      d,
      newCard ? card : undefined,
      newHistory ? history : undefined,
    );
  }

  /**
   * A load that worked after a failed one: the saved rows, cards and histories go under what the session made since,
   * which the failed load kept from being written. Those are queued again, as their earlier saves were dropped.
   */
  adopt(loaded: ResultStore): void {
    this.quiet = true;
    try {
      this.store.restore(loaded.all());
      this.store.restoreCards(loaded.cards());
      this.store.restoreHistories(loaded.histories());
    } finally {
      this.quiet = false;
    }
    this.snapshot();
    this.loadFailed = false;
    const again = this.store.all().filter((r) => loaded.peek(r.host) !== r);
    if (again.length > 0) this.deps.saveRows(this.id, again, []);
    const saved = loaded.histories();
    for (const d of this.store.domains()) {
      const card = this.store.card(d);
      const history = this.store.history(d);
      const newCard = card !== undefined && card !== loaded.card(d);
      const newHistory = !historyIsEmpty(history) && history !== saved.get(d);
      if (newCard || newHistory) {
        this.deps.saveDomain(
          this.id,
          d,
          newCard ? card : undefined,
          newHistory ? history : undefined,
        );
      }
    }
    this.deps.rowsChanged(
      this.id,
      this.store.all().map((r) => r.host),
    );
    this.deps.domainsChanged(this.id, this.store.domains());
  }
}

/**
 * The projects of the session, each loaded when first needed and kept until the plugin is unloaded; one JobQueue serves
 * all of them, so a job writes into its own project's store whichever project is open.
 */
export class Projects {
  private readonly loading = new Map<string, Promise<ProjectData>>();
  private readonly ready = new Map<string, ProjectData>();

  constructor(private readonly open: (id: string) => Promise<ProjectData>) {}

  /** The project, loaded on first use; a load that threw is tried again on the next call. */
  get(id: string): Promise<ProjectData> {
    let p = this.loading.get(id);
    if (p === undefined) {
      p = this.open(id).then(
        (pd) => {
          this.ready.set(id, pd);
          return pd;
        },
        (e: unknown) => {
          this.loading.delete(id);
          throw e;
        },
      );
      this.loading.set(id, p);
    }
    return p;
  }

  /** The project when it is loaded; cheap, for the proxy's path. */
  loaded(id: string | undefined): ProjectData | undefined {
    return id === undefined ? undefined : this.ready.get(id);
  }
}
