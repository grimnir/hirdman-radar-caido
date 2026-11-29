import { type Check, checkedAt, isChecked, wasReplayed } from "../api/events";
import { baseDomain } from "../view/parent-domains";

import {
  type DomainCard,
  domainCardIsEmpty,
  domainCardsEqual,
} from "./domain-card";
import {
  DOMAIN_HISTORY_EMPTY,
  type DomainHistory,
  historyEntryOf,
  historyThen,
  historyWith,
} from "./domain-history";
import { normalize } from "./host-names";
import {
  hostChecked,
  hostResult,
  type HostResult,
  hostWithoutCounts,
  type Previous,
  PREVIOUS_FIRST,
  previousOf,
  withLogin,
  withPriority,
  withTriage,
} from "./host-result";
import { type LoginPage, loginPageBetterThan } from "./login-page";
import type { Triage } from "./triage";
import { isDefaultTriage } from "./triage";

/** The most rows a project holds; hosts beyond it are left out of an import or a load. */
export const MAX_ROWS = 100_000;

/**
 * An import: `added` hosts the project did not have, `updated` rows replaced by a newer check, `kept` rows whose check
 * in the project is as new or newer, `full` hosts left out at the project's row limit.
 */
export interface Merged {
  readonly added: number;
  readonly updated: number;
  readonly kept: number;
  readonly full: number;
}

export interface ResultStoreOptions {
  /** Gets the error of each listener that threw; without it the first error is rethrown after the call's listeners ran. */
  readonly onListenerError?: (error: unknown) => void;
}

/** Removes a listener again. */
export type Unsubscribe = () => void;

/** The counts a check is compared with: the old row's when it was counted, else what that row compared with. */
function previousFor(
  old: HostResult | undefined,
  at: number,
): Previous | undefined {
  if (old === undefined || old.status === "FOUND") return PREVIOUS_FIRST;
  // A replay of the check already shown keeps its comparison; a host never checked before is a first check.
  if (hostChecked(old) && at !== old.checkedAt) return previousOf(old);
  return old.previous;
}

/** Server counts are never negative here, and a sum too big for a safe integer stops at the top. */
function sum(a: number, b: number): number {
  return Math.min(Math.max(0, a) + Math.max(0, b), Number.MAX_SAFE_INTEGER);
}

function rowOf(
  host: string,
  domain: string,
  e: Check,
  nowMs: number,
): HostResult {
  const at = checkedAt(e, nowMs);
  if (!isChecked(e)) return hostWithoutCounts(host, domain, "NOT_CHECKED", at);
  return hostResult({
    host,
    domain,
    status: e.findings.length === 0 ? "CLEAN" : "CHECKED",
    stealer: Math.max(0, e.stealerCount),
    work: Math.max(0, e.hcCorpFound),
    personal: Math.max(0, e.hcOriginFound),
    dbRecords: sum(e.dbEmailCount, e.dbUrlCount),
    findings: e.findings,
    checkedAt: at,
    sources: e.breachSources,
    replayed: wasReplayed(e),
    wholeDomain: e.root,
  });
}

function newer(row: HostResult, old: HostResult): boolean {
  return (
    row.checkedAt !== undefined &&
    (old.checkedAt === undefined || row.checkedAt > old.checkedAt)
  );
}

/**
 * All host rows of the project, keyed by host. There is one store per project; it knows nothing of projects. JS runs one
 * thread, so there are no locks: a listener runs on the call that made the change, after the change.
 *
 * A listener that throws never stops the others: every listener runs in its own try/catch. The errors go to
 * `onListenerError`, one call each. Without a handler, the first error is rethrown once every listener of the call has
 * run, so misuse still surfaces; the change itself is always kept.
 */
export class ResultStore {
  private readonly onListenerError: ((error: unknown) => void) | undefined;
  /** Errors of listeners in the call that is running; settled when it ends. */
  private pending: unknown[] = [];

  constructor(options?: ResultStoreOptions) {
    this.onListenerError = options?.onListenerError;
  }

  private readonly rows = new Map<string, HostResult>();
  /** Hosts of each domain in store order, so a domain's rows are found without walking all of them. */
  private readonly byDomain = new Map<string, Set<string>>();
  /** Hosts added from responses; in memory only, and only meaningful while the row is Found. */
  private readonly seen = new Set<string>();
  /** What the last domain scan said about each domain as a whole. */
  private readonly cardOf = new Map<string, DomainCard>();
  /** The totals after each finished check of each domain. */
  private readonly historyOf = new Map<string, DomainHistory>();
  private readonly listeners: (() => void)[] = [];
  private readonly checkListeners: ((r: HostResult) => void)[] = [];
  private readonly foundListeners: ((hosts: readonly string[]) => void)[] = [];
  private readonly loginListeners: ((r: HostResult) => void)[] = [];
  private readonly domainListeners: ((d: ReadonlySet<string>) => void)[] = [];
  private readonly triageListeners: ((d: ReadonlySet<string>) => void)[] = [];

  private static add<T>(list: T[], l: T): Unsubscribe {
    list.push(l);
    return () => {
      const i = list.indexOf(l);
      if (i >= 0) list.splice(i, 1);
    };
  }

  /** Hears every change. */
  addListener(onChange: () => void): Unsubscribe {
    return ResultStore.add(this.listeners, onChange);
  }

  /** Gets the domains whose rows a change touched, on every change `addListener` hears. */
  addDomainListener(
    onChange: (domains: ReadonlySet<string>) => void,
  ): Unsubscribe {
    return ResultStore.add(this.domainListeners, onChange);
  }

  /** Gets every row a check writes. */
  addCheckListener(onChecked: (row: HostResult) => void): Unsubscribe {
    return ResultStore.add(this.checkListeners, onChecked);
  }

  /** Gets the hosts a search adds; hosts already in the store are left out. */
  addFoundListener(onFound: (hosts: readonly string[]) => void): Unsubscribe {
    return ResultStore.add(this.foundListeners, onFound);
  }

  /** Gets the domains of the rows a triage change touched, after the change listeners. */
  addTriageListener(
    onTriage: (domains: ReadonlySet<string>) => void,
  ): Unsubscribe {
    return ResultStore.add(this.triageListeners, onTriage);
  }

  /** Gets a row whose login page was just noted. */
  addLoginListener(onLogin: (row: HostResult) => void): Unsubscribe {
    return ResultStore.add(this.loginListeners, onLogin);
  }

  /** The card of the domain's last scan, if the server sent one. */
  card(domain: string): DomainCard | undefined {
    return this.cardOf.get(domain);
  }

  /** Keeps the card of a domain scan; a card that says nothing leaves the old one. */
  setCard(domain: string, card: DomainCard): void {
    const d = normalize(domain);
    if (d === undefined || domainCardIsEmpty(card)) return;
    const old = this.cardOf.get(d);
    this.cardOf.set(d, card);
    if (old !== undefined && domainCardsEqual(old, card)) return;
    this.fire(new Set([d]));
    this.settle();
  }

  /** Every card, by domain. */
  cards(): ReadonlyMap<string, DomainCard> {
    return new Map(this.cardOf);
  }

  /** Puts cards loaded from the project under the ones already here, without a change event: nothing was scanned. */
  restoreCards(loaded: ReadonlyMap<string, DomainCard>): void {
    for (const [d, c] of loaded) {
      if (!this.cardOf.has(d)) this.cardOf.set(d, c);
    }
  }

  /** The totals after the domain's last finished checks; empty when there is none. */
  history(domain: string): DomainHistory {
    return this.historyOf.get(domain) ?? DOMAIN_HISTORY_EMPTY;
  }

  /** Adds the totals of the domain's rows as of `atMs`: a finished domain check. Equal numbers only move the date. */
  recordCheck(domain: string, atMs: number): void {
    const d = normalize(domain);
    if (d === undefined) return;
    const now = this.domain(d);
    if (!now.some(hostChecked)) return;
    const entry = historyEntryOf(now, atMs);
    this.historyOf.set(d, historyWith(this.history(d), entry));
    this.fire(new Set([d]));
    this.settle();
  }

  /** Every history, by domain. */
  histories(): ReadonlyMap<string, DomainHistory> {
    return new Map(this.historyOf);
  }

  /** Puts histories loaded from the project before the checks made here meanwhile, without a change event. */
  restoreHistories(loaded: ReadonlyMap<string, DomainHistory>): void {
    for (const [d, saved] of loaded) {
      const mine = this.historyOf.get(d);
      this.historyOf.set(
        d,
        mine === undefined ? saved : historyThen(saved, mine),
      );
    }
  }

  /** Notes a login page on a host that has a row, when it says more than the one already noted. */
  noteLogin(host: string, page: LoginPage): boolean {
    const h = normalize(host);
    if (h === undefined) return false;
    const old = this.rows.get(h);
    if (old === undefined || !loginPageBetterThan(page, old.login))
      return false;
    const row = withLogin(old, page);
    this.store(row);
    this.fire(new Set([row.domain]));
    this.each(this.loginListeners, (l) => l(row));
    this.settle();
    return true;
  }

  /**
   * Adds discovered hosts as Found with the server's priority for each (`priorities` by normalized host, 0 to 3). A row
   * that exists keeps everything but its priority, which the server's newer word replaces.
   */
  found(
    domain: string,
    hosts: Iterable<string>,
    priorities: ReadonlyMap<string, number> = new Map(),
  ): void {
    const d = normalize(domain);
    if (d === undefined) return;
    const added: string[] = [];
    let changed = false;
    for (const raw of hosts) {
      const h = normalize(raw);
      if (h === undefined) continue;
      const priority = priorities.get(h);
      const old = this.rows.get(h);
      if (old === undefined) {
        this.store(
          withPriority(hostWithoutCounts(h, d, "FOUND", undefined), priority),
        );
        added.push(h);
      } else if (
        priority !== undefined &&
        priority !== old.priority &&
        old.domain === d
      ) {
        this.store(withPriority(old, priority));
        changed = true;
      }
    }
    if (added.length > 0 || changed) this.fire(new Set([d]));
    if (added.length > 0) this.announce(added);
    this.settle();
  }

  /**
   * Adds hosts seen in responses as Found rows of `domain`, marked "seen in responses"; a host that already has a row is
   * left alone. Returns the hosts added, normalized. Nothing is sent anywhere.
   */
  foundSeen(domain: string, hosts: Iterable<string>): string[] {
    const d = normalize(domain);
    if (d === undefined) return [];
    const added: string[] = [];
    for (const raw of hosts) {
      const h = normalize(raw);
      if (h !== undefined && !this.rows.has(h)) {
        this.store(hostWithoutCounts(h, d, "FOUND", undefined));
        this.seen.add(h);
        added.push(h);
      }
    }
    if (added.length > 0) {
      this.fire(new Set([d]));
      this.announce(added);
      this.settle();
    }
    return added;
  }

  /** Whether the domain has any row. The name must be normalized. */
  hasDomain(domain: string): boolean {
    return this.byDomain.has(domain);
  }

  /** Whether the table has any domain at all. */
  hasDomains(): boolean {
    return this.byDomain.size > 0;
  }

  /** Whether the row was added from responses and is still not checked. */
  seenInResponses(host: string): boolean {
    return this.seen.has(host) && this.rows.get(host)?.status === "FOUND";
  }

  /** A host the server skipped at the hourly limit: a new one is added as Found, an existing row is left as it is. */
  skipped(domain: string | undefined, host: string): HostResult | undefined {
    const h = normalize(host);
    if (h === undefined) return undefined;
    const old = this.rows.get(h);
    if (old !== undefined) return old;
    const row = hostWithoutCounts(
      h,
      normalize(domain) ?? baseDomain(h),
      "FOUND",
      undefined,
    );
    this.store(row);
    this.fire(new Set([row.domain]));
    this.announce([row.host]);
    this.settle();
    return row;
  }

  /** Records a check. A host already in the store keeps its domain and login page; an invalid host is ignored. */
  apply(
    domain: string | undefined,
    e: Check,
    nowMs: number,
  ): HostResult | undefined {
    const h = normalize(e.domain);
    if (h === undefined) return undefined;
    const old = this.rows.get(h);
    const d = old?.domain ?? normalize(domain) ?? baseDomain(h);
    const at = checkedAt(e, nowMs);
    const fresh = rowOf(h, d, e, nowMs);
    const row = hostResult({
      ...fresh,
      previous: previousFor(old, at),
      // The server's priority comes with the subdomain list, not with a check: the row keeps what it had.
      priority: old?.priority,
      login: old?.login,
      // The reviewer's status and note outlive a check.
      triage: old?.triage,
    });
    this.store(row);
    this.fire(new Set([row.domain]));
    this.each(this.checkListeners, (l) => l(row));
    this.settle();
    return row;
  }

  /**
   * Adds imported rows, already checked by the caller: per host the newer check wins, a tie keeps the project's row, and
   * the project's login page stays when it says more. Change listeners hear once; check listeners do not, as nothing was
   * checked.
   */
  merge(imported: Iterable<HostResult>, maxRows: number = MAX_ROWS): Merged {
    let added = 0;
    let updated = 0;
    let kept = 0;
    let full = 0;
    const domains = new Set<string>();
    for (let row of imported) {
      const old = this.rows.get(row.host);
      if (old === undefined) {
        if (this.rows.size >= maxRows) {
          full++;
          continue;
        }
        added++;
      } else {
        if (!newer(row, old)) {
          kept++;
          continue;
        }
        if (
          old.login !== undefined &&
          loginPageBetterThan(old.login, row.login)
        ) {
          row = withLogin(row, old.login);
        }
        row = withTriage(row, old.triage);
        updated++;
        domains.add(old.domain);
      }
      this.store(row);
      domains.add(row.domain);
    }
    if (domains.size > 0) this.fire(domains);
    this.settle();
    return { added, updated, kept, full };
  }

  /**
   * Puts rows loaded from the project under the rows already here: a host the store has keeps its row, which came later.
   * Change listeners hear once; domain listeners hear only the domains whose saved rows lost a host to another domain, as
   * their saved block no longer matches; check and found listeners do not hear, as nothing was checked.
   */
  restore(loaded: Iterable<HostResult>, maxRows: number = MAX_ROWS): void {
    let changed = false;
    const stale = new Set<string>();
    for (const row of loaded) {
      const here = this.rows.get(row.host);
      if (here !== undefined) {
        if (here.domain !== row.domain) {
          stale.add(row.domain);
        } else if (
          isDefaultTriage(here.triage) &&
          !isDefaultTriage(row.triage)
        ) {
          // A check landed during the load: the saved triage still belongs to the host.
          this.store(withTriage(here, row.triage));
          stale.add(row.domain);
          changed = true;
        }
      } else if (this.rows.size < maxRows) {
        this.store(row);
        changed = true;
      }
    }
    if (changed || stale.size > 0) this.fire(stale);
    this.settle();
  }

  /**
   * Changes the triage of the hosts that have a row, each from its own: `change` gets the row's triage and returns the
   * new one. Returns how many rows changed; change listeners hear once, and only when some did.
   */
  triage(hosts: Iterable<string>, change: (t: Triage) => Triage): number {
    let changed = 0;
    const domains = new Set<string>();
    for (const raw of hosts) {
      const h = normalize(raw);
      const row = h === undefined ? undefined : this.rows.get(h);
      if (row === undefined) continue;
      const now = change(row.triage);
      if (now.status !== row.triage.status || now.note !== row.triage.note) {
        this.store(withTriage(row, now));
        domains.add(row.domain);
        changed++;
      }
    }
    if (changed > 0) {
      this.fire(domains);
      const copy = new Set(domains);
      this.each(this.triageListeners, (l) => l(copy));
      this.settle();
    }
    return changed;
  }

  remove(hosts: Iterable<string>): void {
    const domains = new Set<string>();
    for (const raw of hosts) {
      const h = normalize(raw);
      const gone = h === undefined ? undefined : this.drop(h);
      if (gone !== undefined) domains.add(gone.domain);
    }
    if (domains.size > 0) this.fire(domains);
    this.settle();
  }

  host(host: string): HostResult | undefined {
    const h = normalize(host);
    return h === undefined ? undefined : this.rows.get(h);
  }

  /**
   * A cheap lookup for hot paths: no normalisation. The name is only lower-cased and stripped of a trailing dot, so
   * anything odd simply finds no row.
   */
  peek(host: string | undefined): HostResult | undefined {
    if (host === undefined) return undefined;
    const r = this.rows.get(host);
    if (r !== undefined) return r;
    const h = host.toLowerCase();
    return this.rows.get(h.endsWith(".") ? h.slice(0, -1) : h);
  }

  /** When the host was last checked successfully; undefined for found hosts and failed checks. */
  lastChecked(host: string): number | undefined {
    const r = this.host(host);
    return r !== undefined && hostChecked(r) ? r.checkedAt : undefined;
  }

  domain(domain: string | undefined): HostResult[] {
    const hosts = domain === undefined ? undefined : this.byDomain.get(domain);
    if (hosts === undefined) return [];
    return [...hosts].map((h) => this.rows.get(h)!);
  }

  /** Domains in the order their first host arrived. */
  domains(): string[] {
    const out = new Set<string>();
    for (const r of this.rows.values()) out.add(r.domain);
    return [...out];
  }

  all(): HostResult[] {
    return [...this.rows.values()];
  }

  /** Puts a fully formed row, as loaded from the project; the caller has validated it. */
  put(row: HostResult): void {
    this.store(row);
  }

  // not ported: lastLabels(), the distinct last labels of all domains as bytes. Burp used it for an allocation-free precheck on
  // its traffic threads; Caido's hooks have no such need and use hasDomain.

  /** Puts a row; a row that moves to another domain goes to the end, in both maps alike. */
  private store(row: HostResult): void {
    const old = this.rows.get(row.host);
    if (old !== undefined && old.domain !== row.domain) this.drop(row.host);
    this.rows.set(row.host, row);
    let hosts = this.byDomain.get(row.domain);
    if (hosts === undefined) {
      hosts = new Set();
      this.byDomain.set(row.domain, hosts);
    }
    hosts.add(row.host);
  }

  /** Takes a host out of both maps; returns its row, or undefined when it was not there. */
  private drop(host: string): HostResult | undefined {
    const gone = this.rows.get(host);
    if (gone === undefined) return undefined;
    this.rows.delete(host);
    this.seen.delete(host);
    const hosts = this.byDomain.get(gone.domain);
    if (hosts !== undefined && hosts.delete(host) && hosts.size === 0) {
      this.byDomain.delete(gone.domain);
      this.cardOf.delete(gone.domain);
      this.historyOf.delete(gone.domain);
    }
    return gone;
  }

  private announce(added: readonly string[]): void {
    const found = [...added];
    this.each(this.foundListeners, (l) => l(found));
  }

  private fire(domains: ReadonlySet<string>): void {
    this.each(this.listeners, (l) => l());
    const copy = new Set(domains);
    this.each(this.domainListeners, (l) => l(copy));
  }

  private each<T>(list: readonly T[], call: (l: T) => void): void {
    for (const l of [...list]) {
      try {
        call(l);
      } catch (e) {
        this.pending.push(e);
      }
    }
  }

  /** Ends a call: hands the errors of its listeners to the handler, or rethrows the first one. */
  private settle(): void {
    const errors = this.pending;
    this.pending = [];
    if (errors.length === 0) return;
    if (this.onListenerError === undefined) throw errors[0];
    for (const e of errors) {
      try {
        this.onListenerError(e);
      } catch {
        // A failing handler must not undo the change either.
      }
    }
  }
}
