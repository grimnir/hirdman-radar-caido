import type { BreachSource } from "../api/events";
import {
  attackBand,
  attackPoints,
  attackRank,
  attackReasons,
  breachDay,
  cutoffDay,
  isRecentBreach,
  RECENT_MONTHS,
} from "../model/attack-order";
import {
  changeText,
  checkedBefore,
  hostChecked,
  type HostResult,
  hostRisk,
  latestBreach,
  STALE_AFTER_MS,
  typeLabel,
} from "../model/host-result";
import { hostStatusLabel } from "../model/host-status";
import { type Risk, riskLabel, RISKS } from "../model/risk";
import { TRIAGE_STATUSES, triageStatusLabel } from "../model/triage";

import { type ShowFilter, showFilterMonths } from "./results-filter";

export const COLUMNS = [
  "Start",
  "Host",
  "Type",
  "Risk",
  "Scope",
  "Infostealer",
  "Work",
  "Host logins",
  "DB",
  "Change",
  "Latest breach",
  "Login page",
  "Findings",
  "Traffic",
  "Triage",
  "Status",
] as const;

export type ColumnId = (typeof COLUMNS)[number];

/** What Caido knows about a host, filled by the backend and never saved or exported. Undefined: not known. */
export interface RowMarks {
  /** In the scope selected at the top of Caido; undefined while no scope is selected. */
  inScope?: boolean;
  /** Findings of other reporters on the host. */
  findings?: number;
  /** Whether Caido has traffic for the host. */
  traffic?: boolean;
  /** The host was added from responses and is still not checked. */
  seen?: boolean;
}

/** A host's row as the table draws it: every text and sort key is worked out once, here. */
export interface RowView {
  readonly host: string;
  readonly cells: Record<ColumnId, string>;
  readonly sort: Record<ColumnId, number | string>;
  readonly tooltip: Partial<Record<ColumnId, string>>;
  readonly risk: Risk;
  readonly result: HostResult;
  /** Undefined while no scope is selected. */
  readonly inScope: boolean | undefined;
  readonly findings: number | undefined;
  readonly traffic: boolean | undefined;
  /** The start here score. */
  readonly points: number;
  /** The epoch day of the latest breach, or BREACH_UNKNOWN. */
  readonly breachDay: number;
  /** The latest breach is within RECENT_MONTHS. */
  readonly recent: boolean;
  /** Checked successfully, and more than 7 days ago. */
  readonly stale: boolean;
  readonly nowMs: number;
}

/** Java sorts the Type column by importance, not by letters. */
const TYPE_IMPORTANCE = [
  "",
  "Other",
  "API/dev",
  "Business systems",
  "Remote access",
];

const NO_DATE_NOTE =
  "Infostealer records and some sources carry no date, so an empty date does not mean an old leak.";

/** "2026-11-18 11:05" of a UTC time. */
export function utcMinute(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
}

/** "P1: login page seen: FortiGate SSL VPN, 12 infostealer records" for the Start cell's tooltip. */
function startText(v: RowView): string {
  const reasons = attackReasons(v.result, v.recent);
  return `${attackBand(v.points)}: ${
    reasons === "" ? "nothing in the results points here yet" : reasons
  }${v.inScope === false ? ". Out of Caido's scope, so listed after the hosts in scope." : ""}`;
}

/** "Breach sources: name count (date or no date); ..." and a note that newer leaks may exist, or undefined without sources. */
export function sourcesText(r: HostResult): string | undefined {
  if (r.sources.length === 0) return undefined;
  const parts = r.sources.map(
    (s: BreachSource) => `${s.name ?? ""} ${s.count} (${s.date ?? "no date"})`,
  );
  return `Breach sources: ${parts.join("; ")}. Newer leaks may exist: not every record is dated.`;
}

/** The Latest breach cell's tooltip: the sources, if any, and why an empty date is no sign of an old leak. */
export function latestText(r: HostResult): string {
  const s = sourcesText(r);
  return s === undefined ? NO_DATE_NOTE : `${s} ${NO_DATE_NOTE}`;
}

/** "Checked 2026-11-18 11:05 UTC" ("Last tried" after a failed check) for the Status cell's tooltip; undefined if never checked. */
export function statusText(r: HostResult): string | undefined {
  if (r.checkedAt === undefined || r.status === "FOUND") return undefined;
  return `${r.status === "NOT_CHECKED" ? "Last tried " : "Checked "}${utcMinute(r.checkedAt)} UTC`;
}

/** The previous check's counts for the Change cell's tooltip; undefined when there is nothing to compare. */
export function previousText(r: HostResult): string | undefined {
  const p = r.previous;
  if (!hostChecked(r) || p === undefined) return undefined;
  if (p.checkedAt === undefined) return "First check of this host.";
  const scope = (whole: boolean): string =>
    whole ? "the whole domain" : "the host alone";
  return `Previous check ${utcMinute(p.checkedAt)} UTC: Infostealer ${p.stealer}, Work ${p.work}, Host logins ${p.personal}, DB records ${p.dbRecords}.${
    p.wholeDomain === r.wholeDomain
      ? ""
      : ` DB records are not compared: they were counted for ${scope(p.wholeDomain)} then and for ${scope(r.wholeDomain)} now.`
  }`;
}

/** What the DB records of a domain scan's root count, for the DB cell's tooltip; undefined for any other row. */
export function dbText(r: HostResult): string | undefined {
  return hostChecked(r) && r.wholeDomain
    ? "DB records for the domain and all its subdomains."
    : undefined;
}

/** The Triage cell's tooltip: the row's note, or undefined without one. */
export function triageText(r: HostResult): string | undefined {
  return r.triage.note === "" ? undefined : `Note: ${r.triage.note}`;
}

function count(r: HostResult, n: number): string {
  return hostChecked(r) ? String(n) : "";
}

function yesNo(v: boolean | undefined): string {
  return v === undefined ? "" : v ? "yes" : "no";
}

function flag(v: boolean | undefined): number {
  return v === undefined ? -1 : v ? 1 : 0;
}

/**
 * One host's row. `nowMs` tells which breaches are recent and which checks are old. Counts are text once the host is
 * checked and blank before: unknown is not zero. The Scope cell is blank while no scope is selected.
 */
export function rowView(
  r: HostResult,
  marks: RowMarks,
  nowMs: number,
  scopeSet = true,
): RowView {
  // Without a selected scope the marks' scope is ignored: the cell is empty and the row counts as in scope everywhere.
  const inScope = scopeSet ? marks.inScope : undefined;
  const latest = latestBreach(r) ?? "";
  const day = breachDay(latest === "" ? undefined : latest);
  const recent = isRecentBreach(day, cutoffDay(nowMs, RECENT_MONTHS));
  const points = attackPoints(r, recent);
  const counted = hostChecked(r);
  const risk = hostRisk(r);
  const change = changeText(r);
  const status =
    marks.seen === true
      ? `${hostStatusLabel(r.status)} (seen in responses)`
      : hostStatusLabel(r.status);
  const login = r.login?.label ?? "";
  const type = typeLabel(r);
  const triageLabel = triageStatusLabel(r.triage.status);
  const n = (v: number): number => (counted ? v : -1);
  const cells: Record<ColumnId, string> = {
    Start: attackBand(points),
    Host: r.host,
    Type: type,
    Risk: riskLabel(risk),
    Scope: inScope === undefined ? "" : inScope ? "in" : "out",
    Infostealer: count(r, r.stealer),
    Work: count(r, r.work),
    "Host logins": count(r, r.personal),
    DB: count(r, r.dbRecords),
    Change: change,
    "Latest breach": latest,
    "Login page": login,
    Findings: marks.findings === undefined ? "" : String(marks.findings),
    Traffic: yesNo(marks.traffic),
    Triage: triageLabel,
    Status: status,
  };
  const sort: Record<ColumnId, number | string> = {
    Start: attackRank(points),
    Host: r.host,
    Type: TYPE_IMPORTANCE.indexOf(type),
    Risk: RISKS.indexOf(risk),
    // Java sorts the "in" and "out" texts by code point, a blank first.
    Scope: inScope === undefined ? -1 : inScope ? 0 : 1,
    Infostealer: n(r.stealer),
    Work: n(r.work),
    "Host logins": n(r.personal),
    DB: n(r.dbRecords),
    Change: change,
    "Latest breach": latest,
    "Login page": login,
    Findings: marks.findings ?? -1,
    Traffic: flag(marks.traffic),
    Triage: TRIAGE_STATUSES.indexOf(r.triage.status),
    Status: status,
  };
  const view: RowView = {
    host: r.host,
    cells,
    sort,
    tooltip: {},
    risk,
    result: r,
    inScope,
    findings: marks.findings,
    traffic: marks.traffic,
    points,
    breachDay: day,
    recent,
    stale: checkedBefore(r, nowMs - STALE_AFTER_MS),
    nowMs,
  };
  const tips: [ColumnId, string | undefined][] = [
    ["Start", startText(view)],
    ["DB", dbText(r)],
    ["Change", previousText(r)],
    ["Latest breach", latestText(r)],
    ["Triage", triageText(r)],
    ["Status", statusText(r)],
  ];
  for (const [column, tip] of tips) {
    if (tip !== undefined) view.tooltip[column] = tip;
  }
  return view;
}

/** The row's latest breach is within the period the breach filter chose, 12 months without that filter: it gets the accent. */
export function freshBreach(v: RowView, show: ShowFilter): boolean {
  const months = showFilterMonths(show);
  return isRecentBreach(
    v.breachDay,
    cutoffDay(v.nowMs, months > 0 ? months : RECENT_MONTHS),
  );
}

/** Hosts of the rows whose check failed (Retry takes them), whatever the filter. */
export function failedHosts(rows: readonly RowView[]): string[] {
  return rows
    .filter((v) => v.result.status === "NOT_CHECKED")
    .map((v) => v.host);
}

/** Hosts with leaks that Caido's scope leaves out, whatever the filter. */
export function leaksOutOfScope(rows: readonly RowView[]): number {
  return rows.filter((v) => v.inScope === false && v.result.findings.length > 0)
    .length;
}

function compareHost(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Hosts in scope first (only when a scope is selected), then the start here band (P1 first), the highest risk and the host
 * name. A host whose scope is not known counts as in scope.
 */
export function startHereOrder(
  rows: readonly RowView[],
  scopeSet: boolean,
): RowView[] {
  return [...rows].sort((a, b) => {
    if (scopeSet) {
      const c = Number(b.inScope !== false) - Number(a.inScope !== false);
      if (c !== 0) return c;
    }
    return (
      attackRank(a.points) - attackRank(b.points) ||
      RISKS.indexOf(b.risk) - RISKS.indexOf(a.risk) ||
      compareHost(a.result.host, b.result.host)
    );
  });
}
