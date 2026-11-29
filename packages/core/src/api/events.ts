import { MalformedAnswer, MalformedEvent } from "./errors";
import { arr, type JsonObject, obj, optBool, optInt, optStr } from "./json";
import { oneLine } from "./text";

/** The longest risk word kept: the server uses one short word. */
const MAX_RISK = 20;
/** Finding texts are cut to this length anyway; longer ones are cut before they are kept. */
const MAX_FINDING_TEXT = 10_000;
/** The server's detail is about 300 characters; it is the one text that differs per host. */
const MAX_DETAIL = 2000;
const MAX_NAME = 300;

/** The service name of the warning that says the rest of the hosts went unchecked. */
export const HOURLY_LIMIT = "hourly_limit";

/** One event of a server job, as a poll returns it. */
export interface JobEvent {
  readonly seq: number;
  readonly event: string;
  readonly data: unknown;
}

/** One finding of a check; `review` is one plain line from newer servers. */
export interface Finding {
  readonly kind: string | undefined;
  readonly severity: string | undefined;
  readonly confidence: string | undefined;
  readonly name: string | undefined;
  readonly detail: string | undefined;
  readonly background: string | undefined;
  readonly remediation: string | undefined;
  readonly review: string | undefined;
}

/** One breach the host's records come from; the date is YYYY, YYYY-MM or YYYY-MM-DD, otherwise undefined. */
export interface BreachSource {
  readonly name: string | undefined;
  readonly date: string | undefined;
  readonly count: number;
}

/**
 * One checked host; `root` marks the scanned domain itself. `scannedAt` and `replayed` come from newer servers
 * only: when the host was checked, and whether the result is a saved one rather than a check just now.
 */
export interface Check {
  readonly type: "check";
  readonly root: boolean;
  readonly domain: string;
  readonly hcCorpFound: number;
  readonly hcOriginFound: number;
  readonly dbEmailCount: number;
  readonly dbUrlCount: number;
  readonly stealerCount: number;
  readonly hcChecked: boolean | undefined;
  readonly findings: readonly Finding[];
  readonly breachSources: readonly BreachSource[];
  readonly scannedAt: string | undefined;
  readonly replayed: boolean | undefined;
}

/** `cached` is true when the server replays a saved scan instead of running one. */
export interface ScanStarted {
  readonly type: "scan_started";
  readonly hosts: number | undefined;
  readonly cached: boolean;
}

export interface Queued {
  readonly type: "queued";
  readonly position: number;
  readonly etaSec: number;
}

export interface Progress {
  readonly type: "progress";
  readonly checked: number;
  readonly total: number;
}

export interface ErrorEvent {
  readonly type: "error";
  readonly message: string;
}

export interface Done {
  readonly type: "done";
  readonly totalSubdomains: number;
  readonly uncheckedHosts: number;
}

/** A source or limit the server notes once per scan; "hourly_limit" means the rest of the hosts went unchecked. */
export interface ServiceWarning {
  readonly type: "service_warning";
  readonly service: string;
  readonly message: string;
}

/** What the breach databases hold for the whole domain; every part is optional. */
export interface DbStats {
  readonly type: "db_stats";
  readonly domain: string | undefined;
  readonly emailCount: number | undefined;
  readonly urlCount: number | undefined;
  readonly total: number | undefined;
  readonly risk: string | undefined;
}

/** The scan checked only the most important subdomains. */
export interface SubdomainLimit {
  readonly type: "subdomain_limit";
  readonly count: number;
  readonly discovered: number;
}

export type ServerEvent =
  | ScanStarted
  | Queued
  | Progress
  | ErrorEvent
  | Done
  | ServiceWarning
  | DbStats
  | SubdomainLimit
  | Check;

export function isHourlyLimit(w: ServiceWarning): boolean {
  return w.service === HOURLY_LIMIT;
}

function cut(s: string | undefined, max: number): string | undefined {
  return s !== undefined && s.length > max ? s.slice(0, max) : s;
}

export interface FindingInput {
  readonly kind?: string | undefined;
  readonly severity?: string | undefined;
  readonly confidence?: string | undefined;
  readonly name?: string | undefined;
  readonly detail?: string | undefined;
  readonly background?: string | undefined;
  readonly remediation?: string | undefined;
  readonly review?: string | undefined;
}

/** A finding with its texts cut to the lengths the plugin keeps. */
export function finding(f: FindingInput): Finding {
  return {
    kind: f.kind,
    severity: f.severity,
    confidence: f.confidence,
    name: cut(f.name, MAX_NAME),
    detail: cut(f.detail, MAX_DETAIL),
    background: cut(f.background, MAX_FINDING_TEXT),
    remediation: cut(f.remediation, MAX_FINDING_TEXT),
    review: f.review === undefined ? undefined : oneLine(f.review),
  };
}

const DATE = /^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?/;

/** A breach source with a one-line name, a plain date and a count of at least 0. */
export function breachSource(
  name: string | undefined,
  date: string | undefined,
  count: number,
): BreachSource {
  return {
    name: name === undefined ? undefined : oneLine(name),
    date: date === undefined ? undefined : DATE.exec(date)?.[0],
    count: Math.max(0, count),
  };
}

export interface CheckInput {
  readonly root: boolean;
  readonly domain: string;
  readonly hcCorpFound?: number;
  readonly hcOriginFound?: number;
  readonly dbEmailCount?: number;
  readonly dbUrlCount?: number;
  readonly stealerCount?: number;
  readonly hcChecked?: boolean | undefined;
  readonly findings?: readonly Finding[];
  readonly breachSources?: readonly BreachSource[];
  readonly scannedAt?: string | undefined;
  readonly replayed?: boolean | undefined;
}

export function check(c: CheckInput): Check {
  return {
    type: "check",
    root: c.root,
    domain: c.domain,
    hcCorpFound: c.hcCorpFound ?? 0,
    hcOriginFound: c.hcOriginFound ?? 0,
    dbEmailCount: c.dbEmailCount ?? 0,
    dbUrlCount: c.dbUrlCount ?? 0,
    stealerCount: c.stealerCount ?? 0,
    hcChecked: c.hcChecked,
    findings: c.findings ?? [],
    breachSources: c.breachSources ?? [],
    scannedAt: c.scannedAt,
    replayed: c.replayed,
  };
}

const OFFSET_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}(?::\d{2})?)$/i;

/** Milliseconds of an ISO date-time with an offset, or undefined when it is not one. */
export function parseOffsetDateTime(s: string): number | undefined {
  if (!OFFSET_DATE_TIME.test(s)) return undefined;
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : t;
}

/** When the server checked the host; `nowMs` when it does not say, says something odd, or a time ahead of now. */
export function checkedAt(c: Check, nowMs: number): number {
  if (c.scannedAt === undefined) return nowMs;
  const t = parseOffsetDateTime(c.scannedAt);
  if (t === undefined) return nowMs;
  return t > nowMs ? nowMs : t;
}

export function wasReplayed(c: Check): boolean {
  return c.replayed === true;
}

/** False when the account check did not run: the counts are unknown, not zero. */
export function isChecked(c: Check): boolean {
  return c.hcChecked === true;
}

function findingKey(f: Finding): string {
  return JSON.stringify([
    f.kind,
    f.severity,
    f.confidence,
    f.name,
    f.detail,
    f.background,
    f.remediation,
    f.review,
  ]);
}

/**
 * One finding per kind, the first one of each; a repeated kind is dropped. Findings without a kind (written by
 * 0.1.0) are all kept, except a copy identical to an earlier one. Missing entries are dropped too.
 */
export function onePerKind(
  findings: readonly (Finding | undefined)[] | undefined,
): Finding[] {
  if (findings === undefined) return [];
  const kinds = new Set<string>();
  const kindless = new Set<string>();
  const out: Finding[] = [];
  for (const f of findings) {
    if (f === undefined) continue;
    const seen = f.kind !== undefined ? kinds : kindless;
    const key = f.kind ?? findingKey(f);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(f);
    }
  }
  return out;
}

function length(s: string | undefined): number {
  return s === undefined ? 0 : s.length;
}

function findingChars(f: Finding): number {
  return (
    length(f.kind) +
    length(f.severity) +
    length(f.confidence) +
    length(f.name) +
    length(f.detail) +
    length(f.background) +
    length(f.remediation) +
    length(f.review)
  );
}

/** Characters of the texts this check will keep: the findings that survive one per kind. */
export function checkTextChars(c: Check): number {
  return onePerKind(c.findings).reduce((n, f) => n + findingChars(f), 0);
}

/** A check of a stored scan: always a replay, at its own time or else `scanFinished`. */
export function savedCheck(
  c: Check,
  isRoot: boolean,
  scanFinished: string | undefined,
): Check {
  return {
    ...c,
    root: isRoot,
    scannedAt: c.scannedAt ?? scanFinished,
    replayed: true,
  };
}

function parseFinding(v: unknown): Finding {
  const o = obj(v, "finding");
  return finding({
    kind: optStr(o, "kind"),
    severity: optStr(o, "severity"),
    confidence: optStr(o, "confidence"),
    name: optStr(o, "name"),
    detail: optStr(o, "detail"),
    background: optStr(o, "background"),
    remediation: optStr(o, "remediation"),
    review: optStr(o, "review"),
  });
}

function parseBreachSource(v: unknown): BreachSource {
  const o = obj(v, "breach source");
  return breachSource(
    optStr(o, "name"),
    optStr(o, "date"),
    optInt(o, "count") ?? 0,
  );
}

/** A check from its JSON object; `root` is decided by the caller. */
export function parseCheck(o: JsonObject, root: boolean): Check {
  return check({
    root,
    domain: optStr(o, "domain") ?? "",
    hcCorpFound: optInt(o, "hc_corp_found"),
    hcOriginFound: optInt(o, "hc_origin_found"),
    dbEmailCount: optInt(o, "db_email_count"),
    dbUrlCount: optInt(o, "db_url_count"),
    stealerCount: optInt(o, "stealer_count"),
    hcChecked: optBool(o, "hc_checked"),
    findings: arr(o, "findings").map(parseFinding),
    breachSources: arr(o, "breach_sources").map(parseBreachSource),
    scannedAt: optStr(o, "scanned_at"),
    replayed: optBool(o, "replayed"),
  });
}

/** The server sometimes sends the flag as the text "true". */
function cachedFlag(o: JsonObject): boolean {
  const v = o["cached"];
  if (v === undefined || v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return v.toLowerCase() === "true";
  throw new MalformedAnswer("field cached is not a boolean");
}

/** DbStats from its JSON object; every part is optional. */
export function parseDbStats(o: JsonObject): DbStats {
  const r = oneLine(optStr(o, "risk") ?? "");
  return {
    type: "db_stats",
    domain: optStr(o, "domain"),
    emailCount: optInt(o, "email_count"),
    urlCount: optInt(o, "url_count"),
    total: optInt(o, "total"),
    risk: r === "" ? undefined : r.slice(0, MAX_RISK),
  };
}

export function parseSubdomainLimit(o: JsonObject): SubdomainLimit {
  return {
    type: "subdomain_limit",
    count: optInt(o, "count") ?? 0,
    discovered: optInt(o, "discovered") ?? 0,
  };
}

export function parseDone(o: JsonObject): Done {
  return {
    type: "done",
    totalSubdomains: optInt(o, "total_subdomains") ?? 0,
    uncheckedHosts: optInt(o, "unchecked_hosts") ?? 0,
  };
}

function parseData(name: string, o: JsonObject): ServerEvent | undefined {
  switch (name) {
    case "scan_started":
      return {
        type: "scan_started",
        hosts: optInt(o, "hosts"),
        cached: cachedFlag(o),
      };
    case "queued":
      return {
        type: "queued",
        position: optInt(o, "position") ?? 0,
        etaSec: optInt(o, "eta_sec") ?? 0,
      };
    case "progress":
      return {
        type: "progress",
        checked: optInt(o, "checked") ?? 0,
        total: optInt(o, "total") ?? 0,
      };
    case "error":
      return { type: "error", message: oneLine(optStr(o, "message") ?? "") };
    case "done":
      return parseDone(o);
    case "service_warning":
      return {
        type: "service_warning",
        service: optStr(o, "service") ?? "",
        message: oneLine(optStr(o, "message") ?? ""),
      };
    case "subdomain_limit":
      return parseSubdomainLimit(o);
    case "db_stats":
      return parseDbStats(o);
    case "domain_check":
      return parseCheck(o, true);
    case "subdomain_check":
      return parseCheck(o, false);
    default:
      return undefined;
  }
}

const KNOWN = new Set([
  "scan_started",
  "queued",
  "progress",
  "error",
  "done",
  "service_warning",
  "subdomain_limit",
  "db_stats",
  "domain_check",
  "subdomain_check",
]);

/** Undefined for events the plugin does not use; throws MalformedEvent for a known event with unreadable data. */
export function parseEvent(e: JobEvent): ServerEvent | undefined {
  if (!KNOWN.has(e.event)) return undefined;
  const data = e.data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new MalformedEvent(e.event, e.seq, "data is not an object");
  }
  try {
    return parseData(e.event, data as JsonObject);
  } catch (ex) {
    if (ex instanceof MalformedAnswer) {
      throw new MalformedEvent(e.event, e.seq, ex.message);
    }
    throw ex;
  }
}
