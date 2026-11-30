import { oneLine } from "../api/text";
import { siteUrl } from "../issues/planner";
import {
  attackBand,
  attackPoints,
  breachDay,
  cutoffDay,
  isRecentBreach,
  RECENT_MONTHS,
} from "../model/attack-order";
import { type DomainCard, domainCardIsEmpty } from "../model/domain-card";
import {
  changeText,
  hostChecked,
  type HostResult,
  hostRisk,
  latestBreach,
  type Previous,
} from "../model/host-result";
import { hostStatusCode, hostStatusLabel } from "../model/host-status";
import { loginPageCode } from "../model/login-page";
import { riskCode, riskLabel } from "../model/risk";
import { triageStatusCode } from "../model/triage";

import { COUNTS_ONLY } from "./report-block";

/** Rows of the plugin page as a JSON or CSV file: counts and finding names, as the table shows them. */
export const EXPORT_NOTE =
  "Counts only: no accounts, passwords, raw records or dumps.";
/** The JSON layout: 2 writes codes for status, risk and login page; a file without it is from 0.2, which wrote labels. */
export const EXPORT_SCHEMA = 2;
/** Written next to the tool name, so a reader can tell the Caido plugin's file from the Burp extension's. */
export const EXPORT_APP = "caido";
export const CSV_HEADER =
  "host,domain,status,risk,scope,stealer,work_accounts,personal_accounts,db_records,latest_breach," +
  "checked_at,breach_sources,findings,login_page,change," +
  "type,triage,start_here,login_kind";

/** What the CSV needs besides the rows: the scope, and now (a breach is recent within 12 months of it, by UTC day). */
export interface CsvContext {
  readonly inScope: (host: string) => boolean;
  readonly nowMs: number;
}

export interface JsonLinesContext extends CsvContext {
  readonly version: string;
}

export interface JsonContext extends JsonLinesContext {
  readonly domain: string | undefined;
  /** The radar site (scheme://host[:port]) for report_url, or undefined. */
  readonly site: string | undefined;
  /** The domain's card from its last scan: written as "domain_card", and left out when there is none or it is empty. */
  readonly card?: DomainCard | undefined;
}

/** A time as Java's Instant.toString wrote it: seconds, and milliseconds only when there are some. */
function instant(ms: number): string {
  const s = new Date(ms).toISOString();
  return s.endsWith(".000Z") ? `${s.slice(0, -5)}Z` : s;
}

function orNull(v: unknown): unknown {
  return v === undefined ? null : v;
}

function line(s: string | undefined): unknown {
  return s === undefined ? null : oneLine(s);
}

/** What Gson writes that JSON.stringify does not: the line and paragraph separators as escapes. */
function written(text: string): string {
  return text.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** The counts of the check before, named as the host's own; null when not known. */
function previousJson(p: Previous | undefined): unknown {
  if (p === undefined) return null;
  const o: Record<string, unknown> = {
    stealer: p.stealer,
    work_accounts: p.work,
    personal_accounts: p.personal,
    db_records: p.dbRecords,
  };
  if (p.wholeDomain) o.db_whole_domain = true;
  o.checked_at = p.checkedAt === undefined ? null : instant(p.checkedAt);
  return o;
}

function cardJson(card: DomainCard): Record<string, unknown> {
  const c: Record<string, unknown> = {};
  // Parts the server did not send are left out, not written as null.
  if (card.emails !== undefined) c.emails = card.emails;
  if (card.urls !== undefined) c.urls = card.urls;
  if (card.risk !== undefined) c.risk = card.risk;
  if (card.found !== undefined) c.subdomains_found = card.found;
  if (card.checked !== undefined) c.subdomains_checked = card.checked;
  return c;
}

function hostJson(r: HostResult, inScope: boolean): Record<string, unknown> {
  const counted = hostChecked(r);
  const risk = hostRisk(r);
  const h: Record<string, unknown> = {};
  h.host = r.host;
  h.domain = r.domain;
  h.status = hostStatusCode(r.status);
  if (r.priority !== undefined) {
    // The server's word on the subdomain: 3 mail and remote access, 2 business systems, 1 API and dev, 0 the rest.
    h.priority = r.priority;
  }
  h.risk = risk === "NONE" ? null : riskCode(risk);
  h.in_scope = inScope;
  h.stealer = counted ? r.stealer : null;
  h.work_accounts = counted ? r.work : null;
  h.personal_accounts = counted ? r.personal : null;
  h.db_records = counted ? r.dbRecords : null;
  if (counted && r.wholeDomain) {
    // Only the root of a domain scan: its DB records count the domain and all its subdomains.
    h.db_whole_domain = true;
  }
  h.latest_breach = orNull(latestBreach(r));
  h.login_page =
    r.login === undefined
      ? null
      : { type: loginPageCode(r.login), path: r.login.path };
  h.breach_sources = counted
    ? r.sources.map((s) => ({
        name: orNull(s.name),
        date: orNull(s.date),
        count: s.count,
      }))
    : null;
  h.checked_at = r.checkedAt === undefined ? null : instant(r.checkedAt);
  h.findings = r.findings.map((f) => ({
    name: line(f.name),
    severity: line(f.severity),
    confidence: line(f.confidence),
    // Lets an import of this file make the same findings.
    kind: line(f.kind),
  }));
  h.previous = previousJson(r.previous);
  // The reviewer's own status and note; they stay in the project and this file, never go to the server.
  h.triage = triageStatusCode(r.triage.status);
  h.note = r.triage.note === "" ? null : r.triage.note;
  return h;
}

/**
 * The JSON file: Burp 0.3.0's schema, layout and field order, with "app": "caido" after the tool name. Counts a check did
 * not produce are null, never 0.
 */
export function exportJson(
  rows: readonly HostResult[],
  ctx: JsonContext,
): string {
  const root: Record<string, unknown> = {};
  root.tool = "Hirdman Radar";
  root.app = EXPORT_APP;
  root.schema = EXPORT_SCHEMA;
  root.version = ctx.version;
  root.exported_at = instant(ctx.nowMs);
  root.domain = orNull(ctx.domain);
  root.report_url = orNull(siteUrl(ctx.domain, ctx.site));
  root.note = EXPORT_NOTE;
  if (ctx.card !== undefined && !domainCardIsEmpty(ctx.card)) {
    root.domain_card = cardJson(ctx.card);
  }
  root.hosts = rows.map((r) => hostJson(r, ctx.inScope(r.host)));
  return `${written(JSON.stringify(root, null, 2))}\n`;
}

/**
 * One flat JSON object per line, a host each, for a log store: the table's columns and nothing more. A count a check did not
 * produce is null. The reviewer's triage never goes in.
 */
export function exportJsonLines(
  rows: readonly HostResult[],
  ctx: JsonLinesContext,
): string {
  let b = "";
  for (const r of rows) {
    const counted = hostChecked(r);
    const risk = hostRisk(r);
    const o: Record<string, unknown> = {
      "host.name": r.host,
      domain: r.domain,
      "event.created": instant(ctx.nowMs),
      "radar.risk": risk === "NONE" ? null : riskCode(risk),
      "radar.stealer": counted ? r.stealer : null,
      "radar.work": counted ? r.work : null,
      "radar.host_logins": counted ? r.personal : null,
      "radar.db_records": counted ? r.dbRecords : null,
      "radar.latest_breach": orNull(latestBreach(r)),
      "radar.checked_at":
        r.checkedAt === undefined ? null : instant(r.checkedAt),
      "radar.in_scope": ctx.inScope(r.host),
      "tool.version": ctx.version,
      "radar.notice": COUNTS_ONLY,
    };
    b += `${written(JSON.stringify(o))}\n`;
  }
  return b;
}

const NEEDS_QUOTES = /[,"\r\n]/;

/** RFC 4180 quoting; a leading = + - @ gets a quote mark so spreadsheets do not run it as a formula. */
export function csvCell(v: string | undefined): string {
  if (v === undefined || v === "") return "";
  const s = "=+-@\t\r".includes(v.charAt(0)) ? `'${v}` : v;
  return NEEDS_QUOTES.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** "name: count (date); ..." */
function sourcesText(r: HostResult): string {
  return r.sources
    .map(
      (s) =>
        `${s.name ?? ""}: ${s.count}${s.date === undefined ? "" : ` (${s.date})`}`,
    )
    .join("; ");
}

/**
 * The columns of 0.2.0 first, then type (the server's priority 0 to 3), triage (the status code), start_here (P1 to P4,
 * worked out as in the table, a breach is recent within RECENT_MONTHS months of `nowMs`, by UTC day) and login_kind (the
 * login page's code); an absent value is an empty cell.
 */
export function exportCsv(
  rows: readonly HostResult[],
  ctx: CsvContext,
): string {
  const cutoff = cutoffDay(ctx.nowMs, RECENT_MONTHS);
  let b = `${CSV_HEADER}\n`;
  for (const r of rows) {
    const counted = hostChecked(r);
    const findings = r.findings
      .map((f) => `${oneLine(f.name ?? "")} (${oneLine(f.severity ?? "")})`)
      .join("; ");
    const recent = isRecentBreach(breachDay(latestBreach(r)), cutoff);
    const cells = [
      r.host,
      r.domain,
      hostStatusLabel(r.status),
      riskLabel(hostRisk(r)),
      ctx.inScope(r.host) ? "in" : "out",
      counted ? String(r.stealer) : "",
      counted ? String(r.work) : "",
      counted ? String(r.personal) : "",
      counted ? String(r.dbRecords) : "",
      latestBreach(r) ?? "",
      r.checkedAt === undefined ? "" : instant(r.checkedAt),
      sourcesText(r),
      findings,
      r.login === undefined ? "" : `${r.login.label} at ${r.login.path}`,
      changeText(r),
      r.priority === undefined ? "" : String(r.priority),
      triageStatusCode(r.triage.status),
      attackBand(attackPoints(r, recent)),
      r.login === undefined ? "" : loginPageCode(r.login),
    ];
    b += `${cells.map(csvCell).join(",")}\n`;
  }
  return b;
}

/** The file name of an export: Burp's pattern. */
export function exportFileName(
  domain: string | undefined,
  ext: string,
): string {
  return `hirdman-radar-${domain ?? "results"}.${ext}`;
}
