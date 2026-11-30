import {
  breachSource,
  DOMAIN_HISTORY_EMPTY,
  type DomainCard,
  domainCard,
  type DomainHistory,
  exportCsv,
  exportJson,
  type Finding,
  historyEntry,
  historyWith,
  hostResult,
  type HostResult,
  finding as makeFinding,
  previous,
  PREVIOUS_FIRST,
  rowsToJson,
  triage,
  withPriority,
  withTriage,
} from "../../src/index";

/**
 * The one synthetic sample every golden file is made from: every status, a login page, a domain root, previous counts,
 * findings that share texts and breach sources. Only example.com hosts. Time is pinned here, so the output is the same on
 * every run.
 */
export const DOMAIN = "example.com";
const CHECKED = Date.parse("2026-11-18T09:30:00Z");
const EARLIER = Date.parse("2026-11-10T08:00:00Z");

const BACKGROUND = "<p>Infostealer logs hold sign-ins of this host.</p>";
const REMEDIATION = "<p>Reset the passwords and end the sessions.</p>";

function finding(
  kind: string,
  name: string,
  severity: string,
  detail: string,
): Finding {
  return makeFinding({
    kind,
    severity,
    confidence: "firm",
    name,
    detail,
    background: BACKGROUND,
    remediation: REMEDIATION,
    review: "Review the sign-ins first.",
  });
}

export function sampleRows(): HostResult[] {
  const leaks = withTriage(
    withPriority(
      hostResult({
        host: "vpn.example.com",
        domain: DOMAIN,
        status: "CHECKED",
        stealer: 12,
        work: 3,
        personal: 1,
        dbRecords: 40,
        findings: [
          finding(
            "stealer",
            "Infostealer records linked to host",
            "high",
            "<p>Found <b>12</b> records.</p>",
          ),
          finding(
            "work",
            "Work accounts found in breaches",
            "high",
            "<p>Found <b>3</b> accounts.</p>",
          ),
        ],
        checkedAt: CHECKED,
        sources: [
          breachSource("Stealer Logs", "2024-03", 12),
          breachSource("Collection One", undefined, 3),
          breachSource("Forum Dump", "2019", 1),
        ],
        login: {
          kind: "KNOWN_PATH",
          label: "FortiGate SSL VPN",
          path: "/remote/login",
        },
        replayed: true,
        previous: previous(10, 3, 2, 35, EARLIER),
      }),
      3,
    ),
    triage("IN_PROGRESS", "Asked the client for the VPN logs.\nSecond line."),
  );
  const clean = withPriority(
    hostResult({
      host: "www.example.com",
      domain: DOMAIN,
      status: "CLEAN",
      checkedAt: CHECKED,
      login: { kind: "PASSWORD_FORM", label: "Password form", path: "/login" },
      previous: previous(0, 0, 0, 0, EARLIER),
    }),
    0,
  );
  const first = withTriage(
    withPriority(
      hostResult({
        host: "mail.example.com",
        domain: DOMAIN,
        status: "CHECKED",
        personal: 4,
        dbRecords: 9,
        findings: [
          finding(
            "host",
            "Credentials for host found in breaches",
            "medium",
            "<p>Found <b>4</b> logins.</p>",
          ),
        ],
        checkedAt: CHECKED,
        sources: [breachSource("Stealer Logs", "2023-11-02", 4)],
        login: {
          kind: "FEDERATED",
          label: "Okta sign-in",
          path: "/portal/",
        },
        previous: PREVIOUS_FIRST,
      }),
      3,
    ),
    triage("IGNORED", ""),
  );
  const failed = hostResult({
    host: "old.example.com",
    domain: DOMAIN,
    status: "NOT_CHECKED",
    checkedAt: CHECKED,
    previous: previous(1, 0, 0, 2, EARLIER),
  });
  const found = withPriority(
    hostResult({
      host: "new.example.com",
      domain: DOMAIN,
      status: "FOUND",
    }),
    2,
  );
  // The root of a domain scan: its DB records count the domain and all its subdomains.
  const root = hostResult({
    host: DOMAIN,
    domain: DOMAIN,
    status: "CHECKED",
    dbRecords: 11850,
    findings: [
      finding(
        "breached_db_records",
        "Breached database records mention host",
        "low",
        "<p>Found <b>11850</b> records.</p>",
      ),
    ],
    checkedAt: CHECKED,
    previous: previous(0, 0, 0, 11000, EARLIER, true),
    wholeDomain: true,
  });
  return [leaks, clean, first, failed, found, root];
}

/** The rows 0.2 could hold: what project-0.2.json has, without what only 0.3 saves. */
export function sampleRowsOf02(): HostResult[] {
  return sampleRows()
    .filter((r) => r.host !== DOMAIN)
    .map((r) => withTriage(withPriority(r, undefined), triage("NEW", "")))
    .map((r) =>
      // A federated sign-in is new in 0.3; the 0.2 file knows no such row.
      r.login?.kind === "FEDERATED"
        ? hostResult({ ...r, login: undefined })
        : r,
    );
}

/** What a domain scan said about the domain as a whole. */
export const CARD: DomainCard = domainCard({
  emails: 120,
  urls: 45,
  risk: "high",
  found: 612,
  checked: 400,
});

/** The totals after three finished checks of the domain. */
export const HISTORY: DomainHistory = [
  historyEntry(Date.parse("2026-08-04T09:00:00Z"), 4, 1, 0, 4, 0, 1, 20),
  historyEntry(Date.parse("2026-09-15T09:00:00Z"), 5, 2, 1, 9, 2, 1, 30),
  historyEntry(CHECKED, 5, 3, 2, 12, 3, 5, 11850),
].reduce(historyWith, DOMAIN_HISTORY_EMPTY);

/** The project block of the sample, with the line end the golden file ends with. */
export function sampleProject(): string {
  return (
    rowsToJson(
      sampleRows(),
      new Map([[DOMAIN, CARD]]),
      new Map([[DOMAIN, HISTORY]]),
    ) + "\n"
  );
}

/** The sample rows sorted by host, to compare without caring for the order of the store. */
export function sorted(rows: readonly HostResult[]): HostResult[] {
  return [...rows].sort((a, b) =>
    a.host < b.host ? -1 : a.host > b.host ? 1 : 0,
  );
}

const VERSION = "0.0.0-golden";
const SITE = "https://scan.example.com";
/** The moment of the sample exports. */
export const NOW = Date.parse("2026-11-20T12:00:00Z");

function inScope(host: string): boolean {
  return host.startsWith("vpn.") || host.startsWith("www.");
}

/** The JSON export of the sample rows, as the plugin writes it. */
export function sampleJson(): string {
  return exportJson(sampleRows(), {
    domain: DOMAIN,
    inScope,
    site: SITE,
    version: VERSION,
    nowMs: NOW,
    card: CARD,
  });
}

/** The CSV export of the sample rows. */
export function sampleCsv(): string {
  return exportCsv(sampleRows(), { inScope, nowMs: NOW });
}
