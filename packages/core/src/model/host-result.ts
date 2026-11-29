import { type BreachSource, type Finding, onePerKind } from "../api/events";

import type { HostStatus } from "./host-status";
import type { LoginPage } from "./login-page";
import { compareRisk, type Risk, riskOf, riskOfSeverity } from "./risk";
import { type Triage, TRIAGE_NONE } from "./triage";

/** The server sends the top 10; a project file is held to the same. */
const MAX_SOURCES = 10;
/** The contract has four kinds; more kinds would flood the findings and the project file. */
const MAX_FINDINGS = 10;
/** The server's highest priority: mail, remote access, identity. */
export const MAX_PRIORITY = 3;
/** Longest review line shown. */
export const MAX_REVIEW = 200;
/** A successful check this recent is not sent again unless asked. */
export const FRESH_FOR_MS = 24 * 60 * 60 * 1000;
/** A successful check older than this is stale: the numbers may have moved. */
export const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Counts of an earlier check. An undefined `checkedAt` means there was none: every count is then 0. */
export interface Previous {
  readonly stealer: number;
  readonly work: number;
  readonly personal: number;
  readonly dbRecords: number;
  readonly checkedAt: number | undefined;
  readonly wholeDomain: boolean;
}

export function previous(
  stealer: number,
  work: number,
  personal: number,
  dbRecords: number,
  checkedAt: number | undefined,
  wholeDomain = false,
): Previous {
  const known = checkedAt !== undefined;
  return {
    stealer: known ? Math.max(0, stealer) : 0,
    work: known ? Math.max(0, work) : 0,
    personal: known ? Math.max(0, personal) : 0,
    dbRecords: known ? Math.max(0, dbRecords) : 0,
    checkedAt,
    wholeDomain,
  };
}

/** The host had no counted check before. */
export const PREVIOUS_FIRST: Previous = previous(0, 0, 0, 0, undefined);

export function previousIsFirst(p: Previous): boolean {
  return p.checkedAt === undefined;
}

/**
 * One host row. Counts: stealer = stealer_count, work = hc_corp_found, personal = hc_origin_found,
 * dbRecords = db_email_count + db_url_count. `checkedAt` (epoch milliseconds) is undefined until the host is checked;
 * `sources` are the breach_sources of the last check; `login` is a login page seen in traffic, or undefined;
 * `replayed`: the server gave a saved result, checked at `checkedAt`, not a check just then;
 * `previous`: the counts of the counted check before, or undefined when not known (rows saved by older versions);
 * `wholeDomain`: dbRecords count the domain and all its subdomains (the root of a domain scan), not the host alone;
 * `priority`: how important the server finds the subdomain, 3 (mail, remote access) to 0 (the rest), or undefined when it
 * did not say; `triage`: the reviewer's status and note, kept across checks and never sent anywhere.
 */
export interface HostResult {
  readonly host: string;
  readonly domain: string;
  readonly status: HostStatus;
  readonly stealer: number;
  readonly work: number;
  readonly personal: number;
  readonly dbRecords: number;
  readonly findings: readonly Finding[];
  readonly checkedAt: number | undefined;
  readonly sources: readonly BreachSource[];
  readonly login: LoginPage | undefined;
  readonly replayed: boolean;
  readonly previous: Previous | undefined;
  readonly wholeDomain: boolean;
  readonly priority: number | undefined;
  readonly triage: Triage;
}

export interface HostResultInput {
  readonly host: string;
  readonly domain: string;
  readonly status: HostStatus;
  readonly stealer?: number;
  readonly work?: number;
  readonly personal?: number;
  readonly dbRecords?: number;
  readonly findings?: readonly (Finding | undefined)[];
  readonly checkedAt?: number | undefined;
  readonly sources?: readonly (BreachSource | undefined)[] | undefined;
  readonly login?: LoginPage | undefined;
  readonly replayed?: boolean;
  readonly previous?: Previous | undefined;
  readonly wholeDomain?: boolean;
  readonly priority?: number | undefined;
  readonly triage?: Triage | undefined;
}

/** A row with the limits of the model applied: a valid priority, one finding per kind, at most 10 findings and sources. */
export function hostResult(i: HostResultInput): HostResult {
  const p = i.priority;
  return {
    host: i.host,
    domain: i.domain,
    status: i.status,
    stealer: i.stealer ?? 0,
    work: i.work ?? 0,
    personal: i.personal ?? 0,
    dbRecords: i.dbRecords ?? 0,
    findings: onePerKind(i.findings).slice(0, MAX_FINDINGS),
    checkedAt: i.checkedAt,
    sources: (i.sources ?? [])
      .filter(
        (s): s is BreachSource =>
          s !== undefined && s.name !== undefined && s.name !== "",
      )
      .slice(0, MAX_SOURCES),
    login: i.login,
    replayed: i.replayed ?? false,
    previous: i.previous,
    wholeDomain: i.wholeDomain ?? false,
    priority:
      p !== undefined && Number.isInteger(p) && p >= 0 && p <= MAX_PRIORITY
        ? p
        : undefined,
    triage: i.triage ?? TRIAGE_NONE,
  };
}

/** A row without a successful check: no counts, no findings. */
export function hostWithoutCounts(
  host: string,
  domain: string,
  status: HostStatus,
  checkedAt: number | undefined,
): HostResult {
  return hostResult({ host, domain, status, checkedAt });
}

/** The counts of a row as the previous check of its next one. */
export function previousOf(r: HostResult): Previous {
  return previous(
    r.stealer,
    r.work,
    r.personal,
    r.dbRecords,
    r.checkedAt,
    r.wholeDomain,
  );
}

export function withLogin(
  r: HostResult,
  login: LoginPage | undefined,
): HostResult {
  return hostResult({ ...r, login });
}

export function withPrevious(
  r: HostResult,
  p: Previous | undefined,
): HostResult {
  return hostResult({ ...r, previous: p });
}

export function withPriority(
  r: HostResult,
  priority: number | undefined,
): HostResult {
  return hostResult({ ...r, priority });
}

export function withTriage(r: HostResult, t: Triage): HostResult {
  return hostResult({ ...r, triage: t });
}

/** What the Type column says: "Remote access", "Business systems", "API/dev" or "Other"; empty when the server sent no priority. */
export function typeLabel(r: HostResult): string {
  switch (r.priority) {
    case undefined:
      return "";
    case 3:
      return "Remote access";
    case 2:
      return "Business systems";
    case 1:
      return "API/dev";
    default:
      return "Other";
  }
}

/** The newest breach date among the sources (YYYY, YYYY-MM or YYYY-MM-DD), or undefined. */
export function latestBreach(r: HostResult): string | undefined {
  let max: string | undefined;
  for (const s of r.sources) {
    if (s.date !== undefined && (max === undefined || s.date > max)) {
      max = s.date;
    }
  }
  return max;
}

function isHighSurrogate(c: string): boolean {
  const code = c.charCodeAt(0);
  return code >= 0xd800 && code <= 0xdbff;
}

function cut(s: string): string {
  if (s.length <= MAX_REVIEW) return s;
  const end = isHighSurrogate(s.charAt(MAX_REVIEW - 1))
    ? MAX_REVIEW - 1
    : MAX_REVIEW;
  return s.slice(0, end).trimEnd();
}

/**
 * The server's one line on a full review for the most severe finding that has one, at most MAX_REVIEW characters, or
 * undefined. The first finding wins a tie.
 */
export function review(r: HostResult): string | undefined {
  let best: { risk: Risk; line: string } | undefined;
  for (const f of r.findings) {
    if (f.review === undefined || f.review === "") continue;
    const risk = riskOfSeverity(f.severity);
    if (best === undefined || compareRisk(risk, best.risk) > 0) {
      best = { risk, line: f.review };
    }
  }
  return best === undefined ? undefined : cut(best.line);
}

export function hostRisk(r: HostResult): Risk {
  return riskOf(r.findings);
}

export function hasLeaks(r: HostResult): boolean {
  return r.findings.length > 0;
}

/** The last check went through, with or without leaks. */
export function hostChecked(r: HostResult): boolean {
  return r.status === "CHECKED" || r.status === "CLEAN";
}

/** DB records of a domain scan's root (whole domain) and of a host check (host alone) are not compared with each other. */
function comparableDb(r: HostResult): boolean {
  const p = r.previous;
  return (
    p !== undefined && (previousIsFirst(p) || p.wholeDomain === r.wholeDomain)
  );
}

/** A counted check with a count above the previous one; on a first check, any count above zero. */
export function newSinceLastCheck(r: HostResult): boolean {
  const p = r.previous;
  return (
    hostChecked(r) &&
    p !== undefined &&
    (r.stealer > p.stealer ||
      r.work > p.work ||
      r.personal > p.personal ||
      (comparableDb(r) && r.dbRecords > p.dbRecords))
  );
}

function delta(parts: string[], name: string, d: number): void {
  if (d !== 0) parts.push(`${name} ${d > 0 ? "+" : ""}${d}`);
}

/** "Infostealer +12, Host logins -1" against the previous check, "new" for a first check that counted leaks; "" otherwise. */
export function changeText(r: HostResult): string {
  const p = r.previous;
  if (!hostChecked(r) || p === undefined) return "";
  if (previousIsFirst(p)) return newSinceLastCheck(r) ? "new" : "";
  const parts: string[] = [];
  delta(parts, "Infostealer", r.stealer - p.stealer);
  delta(parts, "Work", r.work - p.work);
  delta(parts, "Host logins", r.personal - p.personal);
  if (comparableDb(r)) delta(parts, "DB records", r.dbRecords - p.dbRecords);
  return parts.join(", ");
}

/** Checked successfully, and before `cutoffMs` (now minus STALE_AFTER_MS); a failed check is never stale. */
export function checkedBefore(r: HostResult, cutoffMs: number): boolean {
  return hostChecked(r) && r.checkedAt !== undefined && r.checkedAt < cutoffMs;
}

/** Checked successfully within FRESH_FOR_MS; a failed or never-run check is never fresh. */
export function freshAt(r: HostResult, nowMs: number): boolean {
  return (
    hostChecked(r) &&
    r.checkedAt !== undefined &&
    r.checkedAt > nowMs - FRESH_FOR_MS
  );
}
