import {
  DOMAIN_HISTORY_EMPTY,
  type DomainCard,
  type DomainHistory,
  historyIsEmpty,
  type HostResult,
  isDefaultTriage,
  loginPageBetterThan,
  ResultStore,
  withLogin,
  withTriage,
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
  /** Set while a reload runs: changes are noted, not saved, and the reload decides what is saved. */
  private held: { hosts: Set<string>; domains: Set<string> } | undefined;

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
    const hosts = [...rows.map((r) => r.host), ...removed];
    if (this.held !== undefined) {
      for (const h of hosts) this.held.hosts.add(h);
    } else if (!this.quiet) {
      this.deps.saveRows(this.id, rows, removed);
    }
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
    if (this.held !== undefined) {
      this.held.domains.add(d);
      return;
    }
    this.deps.saveDomain(
      this.id,
      d,
      newCard ? card : undefined,
      newHistory ? history : undefined,
    );
  }

  /**
   * A reload starts: from now on changes are not queued for saving, as a batch queued after a working load would
   * overwrite saved rows. They are noted for `release` or `adopt`, which ends the hold.
   */
  holdSaves(): void {
    this.held ??= { hosts: new Set(), domains: new Set() };
  }

  /** The reload failed: what changed while it ran is queued as it would have been. */
  releaseSaves(): void {
    const held = this.held;
    this.held = undefined;
    if (held === undefined) return;
    const rows: HostResult[] = [];
    const removed: string[] = [];
    for (const h of held.hosts) {
      const r = this.store.peek(h);
      if (r === undefined) removed.push(h);
      else rows.push(r);
    }
    if (rows.length > 0 || removed.length > 0) {
      this.deps.saveRows(this.id, rows, removed);
    }
    for (const d of held.domains) {
      if (this.store.domain(d).length === 0) continue;
      const history = this.store.history(d);
      this.deps.saveDomain(
        this.id,
        d,
        this.store.card(d),
        historyIsEmpty(history) ? undefined : history,
      );
    }
  }

  /**
   * A load that worked after a failed one. The saved rows and the session's are merged as an import is: per host the
   * newer check wins and a tie keeps the saved row, so a host found since never replaces its saved check. What the user
   * did in the session outlives the merge: a triage set then wins, and a login page noted then wins when it says more
   * (ResultStore.noteLogin's rule). The rows that differ from the saved ones, which the failed load kept from being
   * written, are queued again; cards and histories go under the session's. Ends a hold of the saves.
   */
  adopt(loaded: ResultStore): void {
    this.held = undefined;
    const merged = new ResultStore();
    merged.restore(loaded.all());
    merged.merge(this.store.all());
    for (const mine of this.store.all()) {
      let r = merged.peek(mine.host);
      if (r === undefined) continue;
      const start = r;
      if (!isDefaultTriage(mine.triage) && r.triage !== mine.triage) {
        r = withTriage(r, mine.triage);
      }
      if (
        mine.login !== undefined &&
        mine.login !== r.login &&
        loginPageBetterThan(mine.login, r.login)
      ) {
        r = withLogin(r, mine.login);
      }
      if (r !== start) merged.put(r);
    }
    this.quiet = true;
    try {
      // Put in place without events: this object listens to the store, and it tells what changed below.
      for (const r of merged.all()) {
        if (this.store.peek(r.host) !== r) this.store.put(r);
      }
      this.store.restoreCards(loaded.cards());
      this.store.restoreHistories(loaded.histories());
    } finally {
      this.quiet = false;
    }
    this.snapshot();
    this.loadFailed = false;
    const again = merged.all().filter((r) => loaded.peek(r.host) !== r);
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
