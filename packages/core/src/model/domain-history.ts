import {
  hasLeaks,
  hostChecked,
  type HostResult,
  hostRisk,
} from "./host-result";

/** The most checks kept. */
export const MAX_HISTORY = 20;
/** The trend names this many of the latest checks. */
const SHOWN = 6;
const ARROW = " → ";

/** One check: when, hosts checked, hosts with leaks, hosts at High risk, and the sums of the counts. */
export interface HistoryEntry {
  readonly at: number;
  readonly hosts: number;
  readonly leaks: number;
  readonly high: number;
  readonly stealer: number;
  readonly work: number;
  readonly personal: number;
  readonly dbRecords: number;
}

/** An entry with every number at 0 or more. */
export function historyEntry(
  at: number,
  hosts: number,
  leaks: number,
  high: number,
  stealer: number,
  work: number,
  personal: number,
  dbRecords: number,
): HistoryEntry {
  return {
    at,
    hosts: Math.max(0, hosts),
    leaks: Math.max(0, leaks),
    high: Math.max(0, high),
    stealer: Math.max(0, stealer),
    work: Math.max(0, work),
    personal: Math.max(0, personal),
    dbRecords: Math.max(0, dbRecords),
  };
}

function sameNumbers(a: HistoryEntry, b: HistoryEntry): boolean {
  return (
    a.hosts === b.hosts &&
    a.leaks === b.leaks &&
    a.high === b.high &&
    a.stealer === b.stealer &&
    a.work === b.work &&
    a.personal === b.personal &&
    a.dbRecords === b.dbRecords
  );
}

/**
 * The totals of a domain after each of its finished checks, the last MAX_HISTORY of them: numbers and dates only. It
 * lets a report say "Infostealer 4 → 9 → 12" instead of the last change alone.
 */
export interface DomainHistory {
  readonly entries: readonly HistoryEntry[];
}

export function domainHistory(entries: readonly HistoryEntry[]): DomainHistory {
  return {
    entries:
      entries.length > MAX_HISTORY ? entries.slice(-MAX_HISTORY) : [...entries],
  };
}

export const DOMAIN_HISTORY_EMPTY: DomainHistory = domainHistory([]);

function sum(
  rows: readonly HostResult[],
  f: (r: HostResult) => number,
): number {
  return rows.reduce((s, r) => s + f(r), 0);
}

/**
 * The totals of the checked rows. The DB records are those of a checked whole-domain row (the root of a domain scan),
 * which already count every subdomain; without one, the sum over the hosts.
 */
export function historyEntryOf(
  rows: readonly HostResult[],
  at: number,
): HistoryEntry {
  const checked = rows.filter(hostChecked);
  const whole = checked.filter((r) => r.wholeDomain);
  return historyEntry(
    at,
    checked.length,
    checked.filter(hasLeaks).length,
    checked.filter((r) => hostRisk(r) === "HIGH").length,
    sum(checked, (r) => r.stealer),
    sum(checked, (r) => r.work),
    sum(checked, (r) => r.personal),
    whole.length > 0
      ? Math.max(...whole.map((r) => r.dbRecords))
      : sum(checked, (r) => r.dbRecords),
  );
}

/** With the entry added; numbers equal to the last entry's only move its date. */
export function historyWith(h: DomainHistory, e: HistoryEntry): DomainHistory {
  const next = [...h.entries];
  const last = next[next.length - 1];
  if (last !== undefined && sameNumbers(last, e)) {
    next[next.length - 1] = e;
  } else {
    next.push(e);
  }
  return domainHistory(next);
}

/** `older` with `newer` after it. */
export function historyThen(
  older: DomainHistory,
  newer: DomainHistory,
): DomainHistory {
  return newer.entries.reduce(historyWith, older);
}

export function historyIsEmpty(h: DomainHistory): boolean {
  return h.entries.length === 0;
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function series(
  name: string,
  shown: readonly HistoryEntry[],
  f: (e: HistoryEntry) => number,
): string {
  return `${name} ${shown.map((e) => String(f(e))).join(ARROW)}`;
}

/**
 * "Trend over 3 checks, 2026-08-01 to 2026-11-01 (UTC): Infostealer 4 → 9 → 12, Work ...", or "" before a second check.
 */
export function historyTrend(h: DomainHistory): string {
  const all = h.entries;
  if (all.length < 2) return "";
  const shown = all.slice(Math.max(0, all.length - SHOWN));
  const span = `${day(shown[0]!.at)} to ${day(shown[shown.length - 1]!.at)}`;
  const over =
    shown.length < all.length
      ? `the last ${shown.length} of ${all.length}`
      : String(shown.length);
  return `Trend over ${over} checks, ${span} (UTC): ${[
    series("Infostealer", shown, (e) => e.stealer),
    series("Work", shown, (e) => e.work),
    series("Host logins", shown, (e) => e.personal),
    series("DB records", shown, (e) => e.dbRecords),
  ].join(", ")}.`;
}
