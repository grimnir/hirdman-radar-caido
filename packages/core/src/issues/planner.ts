import { type Finding, onePerKind } from "../api/events";
import type { Notes } from "../api/meta";
import { oneLine } from "../api/text";
import { normalize } from "../model/host-names";
import type { HostResult } from "../model/host-result";
import type { LoginPage } from "../model/login-page";
import { compareRisk, type Risk } from "../model/risk";

import { escapeMarkdown, findingDescription, plainText } from "./finding-text";

/**
 * Finding settings: create automatically, include hosts outside the scope, lowest severity reported, and the radar site
 * (scheme://host[:port]) named in finding texts.
 */
export interface FindingOptions {
  readonly auto: boolean;
  readonly includeOutOfScope: boolean;
  readonly lowest: Risk;
  readonly site?: string | undefined;
}

/** One Caido finding to create; `dedupeKey` is what the caller compares to the findings it already made. */
export interface PlannedFinding {
  readonly host: string;
  readonly kind: string;
  readonly dedupeKey: string;
  readonly title: string;
  readonly description: string;
  readonly severity: Risk;
  readonly loginPage: boolean;
  /**
   * The login page finding only: the page as the traffic noted it. The caller finds the stored request that still shows
   * this same page (kind, label and path), as Burp's LoginLookup did.
   */
  readonly login?: LoginPage | undefined;
}

/** Finding kinds of the server contract, with the plugin's own name and severity; other kinds get no finding. */
interface Kind {
  readonly name: string;
  readonly risk: Risk;
}

const KINDS: ReadonlyMap<string, Kind> = new Map([
  ["stealer_logs", { name: "Host found in infostealer logs", risk: "HIGH" }],
  [
    "work_accounts",
    { name: "Work email addresses found in breaches", risk: "HIGH" },
  ],
  [
    "personal_accounts",
    { name: "Credentials for host found in breaches", risk: "MEDIUM" },
  ],
  [
    "breached_db_records",
    { name: "Host found in breached databases", risk: "LOW" },
  ],
]);

/** What ConnectionSettings produces; anything else gets no link, so nothing odd reaches a finding. */
const SITE = /^https?:\/\/[a-z0-9.\-[\]:]+$/;
const SITE_HOST = /^https?:\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/i;

/** Titles say where the finding came from, in Caido's Findings page and in its reports. */
const PREFIX = "Hirdman Radar: ";
const LOGIN = "Login page on a host with leaked records";
export const LOGIN_KIND = "login_page";
const LOGIN_REMEDIATION =
  "Check that this login asks for a second factor and is open only to those who need it.";

/** The key of a host's finding of one kind: the caller makes one finding per key. */
function dedupeKey(host: string, kind: string): string {
  return `hirdman-radar:${host}:${kind}`;
}

function inPlan(r: HostResult, inScope: boolean, o: FindingOptions): boolean {
  return r.status === "CHECKED" && (inScope || o.includeOutOfScope);
}

/**
 * Findings for a checked host, one per server finding of a known kind (matched by `kind`, never by name), minus those
 * below the lowest severity, and the host's login page finding. The auto option is the caller's: manual creation uses the
 * same plan. `notes` are the server's /meta notes, which every description may end with.
 */
export function planFindings(
  row: HostResult,
  inScope: boolean,
  o: FindingOptions,
  notes?: Notes,
): PlannedFinding[] {
  if (!inPlan(row, inScope, o)) return [];
  const server = siteHost(o.site);
  const seen = new Set<string>();
  const out: PlannedFinding[] = [];
  let common: string[] | undefined;
  for (const f of onePerKind(row.findings)) {
    const id = f.kind;
    const kind = id === undefined ? undefined : KINDS.get(id);
    if (id === undefined || kind === undefined) continue;
    if (compareRisk(kind.risk, o.lowest) < 0 || seen.has(id)) continue;
    seen.add(id);
    common ??= [sourcesLine(row), checkedLine(row, o.site)];
    out.push({
      host: row.host,
      kind: id,
      dedupeKey: dedupeKey(row.host, id),
      title: PREFIX + (oneLine(f.name ?? "") || kind.name),
      description: findingDescription(kind.risk, f.detail, notes, {
        lines: [...common, reviewLine(row, f, o.site)],
        remediationHtml: f.remediation,
        backgroundHtml: f.background,
        serverHost: server,
      }),
      severity: kind.risk,
      loginPage: false,
    });
  }
  const login = loginFinding(row, o, notes);
  if (login !== undefined) out.push(login);
  return out;
}

/** Only the login page finding of `planFindings`: a login page noted in traffic changes nothing else about the host. */
export function planLoginFinding(
  row: HostResult,
  inScope: boolean,
  o: FindingOptions,
  notes?: Notes,
): PlannedFinding[] {
  if (!inPlan(row, inScope, o)) return [];
  const login = loginFinding(row, o, notes);
  return login === undefined ? [] : [login];
}

function loginFinding(
  r: HostResult,
  o: FindingOptions,
  notes: Notes | undefined,
): PlannedFinding | undefined {
  const login = r.login;
  if (login === undefined || compareRisk("LOW", o.lowest) < 0) return undefined;
  return {
    host: r.host,
    kind: LOGIN_KIND,
    dedupeKey: dedupeKey(r.host, LOGIN_KIND),
    title: PREFIX + LOGIN,
    description: findingDescription("LOW", undefined, notes, {
      intro: loginDetail(r, login),
      lines: [sourcesLine(r), checkedLine(r, o.site)],
      remediationHtml: LOGIN_REMEDIATION,
    }),
    severity: "LOW",
    loginPage: true,
    login,
  };
}

/** Cautious on purpose: the page only looks like a login, and nobody checked whether a leaked password works. */
function loginDetail(r: HostResult, login: LoginPage): string {
  // Records, not accounts: one account can appear in several records.
  const parts: string[] = [];
  if (r.stealer > 0) parts.push(`${String(r.stealer)} in infostealer logs`);
  if (r.work > 0) {
    parts.push(
      r.work === 1
        ? "1 with a work email address"
        : `${String(r.work)} with work email addresses`,
    );
  }
  if (r.personal > 0) {
    parts.push(`${String(r.personal)} with credentials for the host`);
  }
  if (r.dbRecords > 0)
    parts.push(`${String(r.dbRecords)} in breached databases`);
  const first =
    `Caido traffic shows what looks like a login page on this host: ${escapeMarkdown(login.label)} at ${escapeMarkdown(login.path)}.` +
    (login.kind === "FEDERATED"
      ? " This sign-in is federated: the page hands the user over to a shared company login, so leaked work accounts may open more than this host."
      : "") +
    (parts.length === 0
      ? ""
      : ` The leak archive has records for this host: ${parts.join(", ")}.`);
  return `${first}\n\nLeaked passwords are often tried on login pages like this one. Hirdman Radar counts records only and did not check whether any password works here.`;
}

/** The domain's page on the radar site: the site shows the latest scan from its cache, or runs one. */
export function siteUrl(
  domain: string | undefined,
  site: string | undefined,
): string | undefined {
  const d = normalize(domain);
  if (site === undefined || !SITE.test(site) || d === undefined) {
    return undefined;
  }
  return `${site}/?domain=${d}`;
}

/** The host of a site that passes `siteUrl`, or undefined. */
export function siteHost(site: string | undefined): string | undefined {
  if (site === undefined || !SITE.test(site)) return undefined;
  return SITE_HOST.exec(site)?.[1];
}

/** The breaches the host's records come from, as text; empty without sources. */
function sourcesLine(r: HostResult): string {
  const named = r.sources.flatMap((s) =>
    s.name === undefined
      ? []
      : [
          `${plainText(s.name)}: ${String(s.count)}${s.date === undefined ? "" : ` (${escapeMarkdown(s.date)})`}`,
        ],
  );
  return named.length === 0
    ? ""
    : `Breach sources for this host: ${named.join("; ")}.`;
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The plugin's line after the server detail: when the host was checked and the domain's page on the site. */
function checkedLine(r: HostResult, site: string | undefined): string {
  const parts: string[] = [];
  if (r.checkedAt !== undefined && Number.isFinite(r.checkedAt)) {
    parts.push(`Checked by Hirdman Radar on ${day(r.checkedAt)} (UTC).`);
  }
  const url = siteUrl(r.domain, site);
  if (url !== undefined) {
    parts.push(
      `Latest scan of ${escapeMarkdown(normalize(r.domain) ?? "")} and its subdomains: ${escapeMarkdown(url)}. Its counts can differ from this finding.`,
    );
  }
  return parts.join(" ");
}

/** The server's one line on a full review, after the link to the scan; nothing without the link or the line. */
function reviewLine(
  r: HostResult,
  f: Finding,
  site: string | undefined,
): string {
  if (f.review === undefined || f.review === "") return "";
  return siteUrl(r.domain, site) === undefined ? "" : plainText(f.review);
}
