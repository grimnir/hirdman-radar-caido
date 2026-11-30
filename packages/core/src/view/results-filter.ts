import { cutoffDay, isRecentBreach } from "../model/attack-order";
import { hasLeaks, newSinceLastCheck } from "../model/host-result";

import type { RowView } from "./columns";
import type { RowQuery } from "./row-query";

/** The "Show" chooser above the results table. */
export const SHOW_FILTERS = [
  "ALL",
  "WITH_LEAKS",
  "LOGIN_WITH_LEAKS",
  "NEW_SINCE_LAST_CHECK",
  "NOT_CHECKED_YET",
  "FAILED",
  "IN_SCOPE",
  "CAIDO_FINDINGS",
  "NO_TRAFFIC",
  "BREACH_6",
  "BREACH_12",
  "BREACH_24",
  "STALE",
  "NOT_TRIAGED",
] as const;

export type ShowFilter = (typeof SHOW_FILTERS)[number];

const LABELS: Record<ShowFilter, string> = {
  ALL: "All",
  WITH_LEAKS: "With leaks",
  LOGIN_WITH_LEAKS: "Login page + leaks",
  NEW_SINCE_LAST_CHECK: "New since last check",
  NOT_CHECKED_YET: "Not checked yet",
  FAILED: "Check failed",
  IN_SCOPE: "In scope",
  CAIDO_FINDINGS: "Leaks + Caido findings",
  NO_TRAFFIC: "Leaks, no traffic yet",
  BREACH_6: "Breach in last 6 months",
  BREACH_12: "Breach in last 12 months",
  BREACH_24: "Breach in last 24 months",
  STALE: "Checked more than 7 days ago",
  NOT_TRIAGED: "Not triaged",
};

export function showFilterLabel(f: ShowFilter): string {
  return LABELS[f];
}

/** How far back a breach may be for this filter, in months; 0 for the filters that do not look at breaches. */
export function showFilterMonths(f: ShowFilter): number {
  switch (f) {
    case "BREACH_6":
      return 6;
    case "BREACH_12":
      return 12;
    case "BREACH_24":
      return 24;
    default:
      return 0;
  }
}

/**
 * Whether the filter keeps the row. A host whose scope, finding count or traffic is not known is kept only by the filters
 * that do not need it; an unknown scope counts as in scope.
 */
function keeps(f: ShowFilter, v: RowView): boolean {
  const r = v.result;
  switch (f) {
    case "ALL":
      return true;
    case "WITH_LEAKS":
      return hasLeaks(r);
    case "LOGIN_WITH_LEAKS":
      return r.login !== undefined && hasLeaks(r);
    case "NEW_SINCE_LAST_CHECK":
      return newSinceLastCheck(r);
    case "NOT_CHECKED_YET":
      return r.status === "FOUND";
    case "FAILED":
      return r.status === "NOT_CHECKED";
    case "IN_SCOPE":
      return v.inScope !== false;
    case "CAIDO_FINDINGS":
      return hasLeaks(r) && v.findings !== undefined && v.findings > 0;
    case "NO_TRAFFIC":
      return hasLeaks(r) && v.traffic === false;
    case "BREACH_6":
    case "BREACH_12":
    case "BREACH_24":
      return isRecentBreach(
        v.breachDay,
        cutoffDay(v.nowMs, showFilterMonths(f)),
      );
    case "STALE":
      return v.stale;
    case "NOT_TRIAGED":
      return r.triage.status === "NEW";
  }
}

/** The rows the filter and the search keep, in the order they came. An unknown scope, or none selected (`scopeSet` false), counts as in scope. */
export function filterRows(
  rows: readonly RowView[],
  show: ShowFilter,
  q: RowQuery,
  scopeSet = true,
): RowView[] {
  return rows.filter((v) => {
    // Without a selected scope every row is in scope, whatever the row says.
    const inScope = !scopeSet || v.inScope !== false;
    return (
      keeps(show, scopeSet ? v : { ...v, inScope: undefined }) &&
      q.matches(v.result, inScope)
    );
  });
}
