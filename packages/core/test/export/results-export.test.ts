/* eslint-disable @typescript-eslint/no-explicit-any -- the exported JSON is edited and read as an untyped tree, as the Java tests did with Gson */
import { describe, expect, it } from "vitest";

import {
  breachSource,
  csvCell,
  exportCsv,
  exportFileName,
  exportJson,
  exportJsonLines,
  type HostResult,
  hostResult,
  finding as makeFinding,
  previous,
  PREVIOUS_FIRST,
  triage,
  withLogin,
  withPrevious,
  withPriority,
  withTriage,
} from "../../src/index";

// Ported from ResultsExportTest. Dates are epoch milliseconds, the scan site is an example host.

const AT = Date.parse("2026-11-17T20:00:00Z");
const SITE = "https://scan.example.org";

function f(name: string, severity: string) {
  return makeFinding({
    kind: `kind-${name}`,
    severity,
    confidence: "firm",
    name,
    detail: "<p>Found <b>3</b> records.</p>",
    background: "<p>Why.</p>",
    remediation: "<p>Fix.</p>",
  });
}

const leaky = hostResult({
  host: "vpn.example.com",
  domain: "example.com",
  status: "CHECKED",
  stealer: 12,
  work: 3,
  personal: 1,
  dbRecords: 40,
  findings: [
    f("Infostealer records linked to host", "high"),
    f("Work accounts found in breaches", "high"),
  ],
  checkedAt: AT,
  sources: [
    breachSource("Stealer Logs", "2024-03", 12),
    breachSource("Collection #1", undefined, 3),
  ],
});
const unknown = hostResult({
  host: "old.example.com",
  domain: "example.com",
  status: "NOT_CHECKED",
  checkedAt: AT,
});
const found = hostResult({
  host: "new.example.com",
  domain: "example.com",
  status: "FOUND",
});
const rows: readonly HostResult[] = [leaky, unknown, found];

const ALL = () => true;
const NONE = () => false;

function json(
  list: readonly HostResult[],
  o: {
    inScope?: (h: string) => boolean;
    site?: string | undefined;
    version?: string;
    nowMs?: number;
  } = {},
): string {
  return exportJson(list, {
    domain: "example.com",
    inScope: o.inScope ?? ALL,
    site: o.site,
    version: o.version ?? "0.1.0",
    nowMs: o.nowMs ?? AT,
  });
}

function parsed(text: string): Record<string, any> {
  return JSON.parse(text) as Record<string, any>;
}

describe("results export", () => {
  it("jsonCarriesTheTriageStatusAndNoteAndTheCsvDoesNot", () => {
    const marked = withTriage(
      leaky,
      triage("REPORTED", "Sent in the weekly report."),
    );
    const hosts = parsed(
      exportJson([marked, unknown], {
        domain: "example.com",
        inScope: ALL,
        site: undefined,
        version: "0.3.0",
        nowMs: AT,
      }),
    ).hosts as Record<string, unknown>[];
    expect(hosts[0]?.triage).toBe("reported");
    expect(hosts[0]?.note).toBe("Sent in the weekly report.");
    expect(hosts[1]?.triage).toBe("new");
    expect(hosts[1]?.note).toBeNull();
    const csv = (list: readonly HostResult[]): string =>
      exportCsv(list, { inScope: ALL, nowMs: AT });
    expect(csv([marked])).not.toContain("Sent in the weekly report.");
    expect(csv([leaky]).split("\n")[0]).toBe(csv([marked]).split("\n")[0]);
  });

  it("jsonHasCountsAndFindingNamesOnly", () => {
    const root = parsed(
      json(rows, {
        inScope: (h) => h.startsWith("vpn."),
        site: SITE,
        nowMs: Date.parse("2026-11-17T21:00:00Z"),
      }),
    );
    expect(root.tool).toBe("Hirdman Radar");
    expect(root.schema).toBe(2);
    expect(root.version).toBe("0.1.0");
    expect(root.exported_at).toBe("2026-11-17T21:00:00Z");
    expect(root.domain).toBe("example.com");
    expect(root.report_url).toBe(`${SITE}/?domain=example.com`);
    expect(root.note).toBe(
      "Counts only: no accounts, passwords, raw records or dumps.",
    );
    expect(root.hosts).toHaveLength(3);

    const h = root.hosts[0];
    expect(h.host).toBe("vpn.example.com");
    expect(h.status).toBe("leaks");
    expect(h.risk).toBe("high");
    expect(h.in_scope).toBe(true);
    expect(h.stealer).toBe(12);
    expect(h.work_accounts).toBe(3);
    expect(h.personal_accounts).toBe(1);
    expect(h.db_records).toBe(40);
    expect(h.checked_at).toBe("2026-11-17T20:00:00Z");
    const fin = h.findings[0];
    expect(fin.name).toBe("Infostealer records linked to host");
    expect(fin.severity).toBe("high");
    expect(fin.confidence).toBe("firm");
    expect(fin.kind).toBe("kind-Infostealer records linked to host");
    expect(Object.keys(fin), "server texts stay out").toHaveLength(4);
    expect(h.latest_breach).toBe("2024-03");
    const source = h.breach_sources[1];
    expect(source.name).toBe("Collection #1");
    expect(source.date).toBeNull();
    expect(source.count).toBe(3);

    const n = root.hosts[1];
    expect(n.status).toBe("failed");
    expect(n.in_scope).toBe(false);
    expect(n.stealer, "unknown counts are null, never 0").toBeNull();
    expect(n.latest_breach).toBeNull();
    expect(n.breach_sources).toBeNull();
    expect(root.hosts[2].checked_at).toBeNull();
  });

  it("theLoginPageSeenInTrafficIsExported", () => {
    const r = withLogin(rows[0]!, {
      kind: "KNOWN_PATH",
      label: "FortiGate SSL VPN",
      path: "/remote/login",
    });
    const hosts = parsed(json([r, rows[1]!])).hosts;
    expect(hosts[0].login_page.type).toBe("fortigate_vpn");
    expect(hosts[0].login_page.path).toBe("/remote/login");
    expect(hosts[1].login_page).toBeNull();
    const csv = exportCsv([r], { inScope: ALL, nowMs: AT });
    expect(
      csv
        .trim()
        .endsWith(",FortiGate SSL VPN at /remote/login,,,new,P1,fortigate_vpn"),
      csv,
    ).toBe(true);
  });

  it("jsonWithoutASiteHasNoReportUrl", () => {
    const root = parsed(json([], { inScope: NONE }));
    expect(root.report_url).toBeNull();
  });

  it("csvHasOneLinePerHost", () => {
    expect(
      exportCsv(rows, { inScope: (h) => h.startsWith("vpn."), nowMs: AT }),
    ).toBe(
      "host,domain,status,risk,scope,stealer,work_accounts,personal_accounts,db_records,latest_breach,checked_at,breach_sources," +
        "findings,login_page,change,type,triage,start_here,login_kind\n" +
        "vpn.example.com,example.com,Checked (leaks found),High,in,12,3,1,40,2024-03,2026-11-17T20:00:00Z,Stealer Logs: 12 (2024-03); " +
        "Collection #1: 3,Infostealer records linked to host (high); Work accounts found in breaches (high),,,,new,P2,\n" +
        "old.example.com,example.com,Check failed,,out,,,,,,2026-11-17T20:00:00Z,,,,,,new,P4,\n" +
        "new.example.com,example.com,Not checked yet,,out,,,,,,,,,,,,new,P4,\n",
    );
  });

  it("csvEndsWithTypeTriageStartHereAndLoginKind", () => {
    const remote = withPriority(
      withTriage(
        withLogin(leaky, {
          kind: "KNOWN_PATH",
          label: "FortiGate SSL VPN",
          path: "/remote/login",
        }),
        triage("REPORTED", "=note"),
      ),
      3,
    );
    const csv = exportCsv([remote], { inScope: NONE, nowMs: AT }).split("\n");
    const head = csv[0]!.split(",");
    expect(head.slice(head.length - 4)).toEqual([
      "type",
      "triage",
      "start_here",
      "login_kind",
    ]);
    const line = csv[1]!;
    expect(line.endsWith(",3,reported,P1,fortigate_vpn"), line).toBe(true);
    expect(line).not.toContain("=note");
    // A breach inside the last 12 months before the export makes 3 (Infostealer) + 1 = 4 points, P2.
    const recent = hostResult({
      host: "b.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      checkedAt: AT,
      sources: [breachSource("Stealer Logs", "2026-05", 1)],
    });
    expect(
      exportCsv([recent], { inScope: NONE, nowMs: AT })
        .trim()
        .endsWith(",,,new,P2,"),
    ).toBe(true);
  });

  it("csvQuotesCellsAndDefusesFormulas", () => {
    const odd = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      findings: [f('=HYPERLINK("http://x","y")', "low")],
      checkedAt: AT,
    });
    const line = exportCsv([odd], { inScope: NONE, nowMs: AT }).split("\n")[1]!;
    expect(
      line.endsWith(',"\'=HYPERLINK(""http://x"",""y"") (low)",,,,new,P3,'),
      line,
    ).toBe(true);
    expect(csvCell("")).toBe("");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@a")).toBe("'@a");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell("a\rb")).toBe('"a\rb"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });

  it("fileNameNamesTheDomain", () => {
    // Burp's pattern wins over the plan's hirdman-radar-<domain>-<date>.json: ResultsExport.fileName.
    expect(exportFileName("example.com", "json")).toBe(
      "hirdman-radar-example.com.json",
    );
    expect(exportFileName(undefined, "csv")).toBe("hirdman-radar-results.csv");
  });

  it("theChangeSinceThePreviousCheckIsExported", () => {
    const again = withPrevious(leaky, previous(2, 3, 1, 41, AT - 3_600_000));
    const first = withPrevious(leaky, PREVIOUS_FIRST);
    const csv = exportCsv([again, first, unknown], {
      inScope: ALL,
      nowMs: AT,
    }).split("\n");
    expect(csv[1], csv[1]).toContain(',"Infostealer +10, DB records -1",');
    expect(csv[2], csv[2]).toContain(",new,,new,");
    expect(csv[3], csv[3]).toContain(",,,,,new,P4,");

    const hosts = parsed(json([again, first, unknown])).hosts;
    const p = hosts[0].previous;
    expect(p.stealer).toBe(2);
    expect(p.work_accounts).toBe(3);
    expect(p.personal_accounts).toBe(1);
    expect(p.db_records).toBe(41);
    expect(p.checked_at).toBe("2026-11-17T19:00:00Z");
    expect(hosts[1].previous.checked_at).toBeNull();
    expect(hosts[2].previous).toBeNull();
  });

  it("jsonLinesHasOneFlatObjectPerHostWithTheTableFieldsOnly", () => {
    const now = Date.parse("2026-11-20T12:00:00Z");
    const marked = withTriage(leaky, triage("REPORTED", "Secret remark"));
    const text = exportJsonLines([marked, unknown], {
      inScope: (h) => h.startsWith("vpn."),
      version: "0.3.0",
      nowMs: now,
    });
    const lines = text.split("\n").filter((l) => l !== "");
    expect(lines).toHaveLength(2);
    expect(text.endsWith("}\n"), text).toBe(true);
    expect(text).not.toContain("Secret");
    expect(text).not.toContain("triage");
    const vpn = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(new Set(Object.keys(vpn))).toEqual(
      new Set([
        "host.name",
        "domain",
        "event.created",
        "radar.risk",
        "radar.stealer",
        "radar.work",
        "radar.host_logins",
        "radar.db_records",
        "radar.latest_breach",
        "radar.checked_at",
        "radar.in_scope",
        "tool.version",
        "radar.notice",
      ]),
    );
    expect(vpn["host.name"]).toBe("vpn.example.com");
    expect(vpn.domain).toBe("example.com");
    expect(vpn["event.created"]).toBe("2026-11-20T12:00:00Z");
    expect(vpn["radar.risk"]).toBe("high");
    expect(vpn["radar.stealer"]).toBe(12);
    expect(vpn["radar.work"]).toBe(3);
    expect(vpn["radar.host_logins"]).toBe(1);
    expect(vpn["radar.db_records"]).toBe(40);
    expect(vpn["radar.latest_breach"]).toBe("2024-03");
    expect(vpn["radar.checked_at"]).toBe("2026-11-17T20:00:00Z");
    expect(vpn["radar.in_scope"]).toBe(true);
    expect(vpn["tool.version"]).toBe("0.3.0");
    expect(vpn["radar.notice"]).toBe("Counts only, records not verified");
    const old = JSON.parse(lines[1]!) as Record<string, unknown>;
    expect(old["radar.stealer"]).toBeNull();
    expect(old["radar.risk"]).toBeNull();
    expect(old["radar.in_scope"]).toBe(false);
  });

  it("noRowsGiveNoJsonLines", () => {
    expect(
      exportJsonLines([], { inScope: ALL, version: "0.3.0", nowMs: AT }),
    ).toBe("");
  });

  // Added for Caido.
  it("export is Burp 0.3.0's format with tool 'Hirdman Radar' and no extra field", () => {
    const root = parsed(json(rows));
    expect(root.tool).toBe("Hirdman Radar");
    expect(Object.keys(root)).toEqual([
      "tool",
      "schema",
      "version",
      "exported_at",
      "domain",
      "report_url",
      "note",
      "hosts",
    ]);
  });

  it("a time with milliseconds is written as Java's Instant writes it", () => {
    const r = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CLEAN",
      checkedAt: Date.parse("2026-11-17T20:00:00.120Z"),
    });
    expect(parsed(json([r])).hosts[0].checked_at).toBe(
      "2026-11-17T20:00:00.120Z",
    );
  });

  it("the line and paragraph separators are written as escapes, as Gson writes them", () => {
    const r = withTriage(leaky, triage("DONE", "a\u2028b\u2029c"));
    const text = json([r]);
    expect(text).toContain("a\\u2028b\\u2029c");
    expect(text).not.toContain("\u2028");
  });
});
