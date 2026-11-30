import { markdownSummary } from "../export/summary";
import {
  hasLeaks,
  hostChecked,
  type HostResult,
  hostRisk,
} from "../model/host-result";
import type { ResultStore } from "../model/result-store";

import { utcMinute } from "./columns";

/** The synthetic first entry of the domain list; it is never a domain of the store and never saved. */
export const ALL_DOMAINS = "All domains";

export const OVERVIEW_COLUMNS = [
  "Domain",
  "Hosts",
  "With leaks",
  "High",
  "Infostealer",
  "Not checked",
  "Last check",
  "Domain risk",
] as const;

export type OverviewColumn = (typeof OVERVIEW_COLUMNS)[number];

/** One domain of the project. `last` is the latest check of its checked hosts, undefined when there is none. */
export interface OverviewRow {
  readonly domain: string;
  readonly hosts: number;
  readonly leaks: number;
  readonly high: number;
  readonly stealer: number;
  readonly unchecked: number;
  readonly last: number | undefined;
  readonly risk: string;
}

function capital(word: string): string {
  return word.slice(0, 1).toUpperCase() + word.slice(1);
}

function rowOf(
  domain: string,
  rows: readonly HostResult[],
  risk: string | undefined,
): OverviewRow {
  const done = rows.filter(hostChecked);
  const times = done
    .map((r) => r.checkedAt)
    .filter((t): t is number => t !== undefined);
  return {
    domain,
    hosts: rows.length,
    leaks: rows.filter(hasLeaks).length,
    high: rows.filter((r) => hostRisk(r) === "HIGH").length,
    stealer: done.reduce((n, r) => n + r.stealer, 0),
    unchecked: rows.filter((r) => !hostChecked(r)).length,
    last: times.length === 0 ? undefined : Math.max(...times),
    risk: risk === undefined ? "" : capital(risk),
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The most hosts with a high risk first, then the most with leaks, then the name. */
function order(a: OverviewRow, b: OverviewRow): number {
  return (
    b.high - a.high || b.leaks - a.leaks || compareText(a.domain, b.domain)
  );
}

function same(a: OverviewRow, b: OverviewRow): boolean {
  return (
    a.domain === b.domain &&
    a.hosts === b.hosts &&
    a.leaks === b.leaks &&
    a.high === b.high &&
    a.stealer === b.stealer &&
    a.unchecked === b.unchecked &&
    a.last === b.last &&
    a.risk === b.risk
  );
}

/** One row per domain of the project, for the "All domains" entry of the domain list. Reads the store in `refresh`. */
export class DomainsOverview {
  private current: readonly OverviewRow[] = [];

  constructor(private readonly store: ResultStore) {}

  get rows(): readonly OverviewRow[] {
    return this.current;
  }

  /** Reads the store again; true only when a row changed, so the table redraws only then. */
  refresh(): boolean {
    const next = this.store
      .domains()
      .map((d) => rowOf(d, this.store.domain(d), this.store.card(d)?.risk))
      .sort(order);
    const unchanged =
      next.length === this.current.length &&
      next.every((r, i) => same(r, this.current[i]!));
    if (unchanged) return false;
    this.current = next;
    return true;
  }

  domainAt(row: number): string {
    return this.current[row]!.domain;
  }

  /** The text of a cell: counts are numbers, the last check is "2026-11-18 11:30" in UTC. */
  cell(row: number, column: OverviewColumn): number | string {
    const r = this.current[row]!;
    switch (column) {
      case "Domain":
        return r.domain;
      case "Hosts":
        return r.hosts;
      case "With leaks":
        return r.leaks;
      case "High":
        return r.high;
      case "Infostealer":
        return r.stealer;
      case "Not checked":
        return r.unchecked;
      case "Last check":
        return r.last === undefined ? "" : utcMinute(r.last);
      case "Domain risk":
        return r.risk;
    }
  }

  /** The per-domain Markdown summaries, in the order of the table, under one title; empty without domains. */
  summary(site: string | undefined, nowMs: number): string {
    if (this.current.length === 0) return "";
    return `# Hirdman Radar: all domains\n\n${this.current
      .map((r) =>
        markdownSummary(
          r.domain,
          this.store.domain(r.domain),
          site,
          nowMs,
          this.store.history(r.domain),
        ),
      )
      .join("\n")}`;
  }
}
