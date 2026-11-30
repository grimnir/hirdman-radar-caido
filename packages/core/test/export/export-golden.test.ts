import { describe, expect, it } from "vitest";

import {
  type Finding,
  hostResult,
  type HostResult,
  importJson,
  finding as makeFinding,
  previous,
  PREVIOUS_FIRST,
  TRIAGE_NONE,
} from "../../src/index";
import {
  NOW,
  sampleCsv,
  sampleJson,
  sampleRows,
  sorted,
} from "../support/format-sample";
import { readGolden } from "../support/goldens";

// The export-* cases of FormatGoldenTest (the project-* cases are in test/format). The golden files are Burp 0.3's and are
// never regenerated here. A Caido export differs from export-0.3.json by one line only: "app": "caido" after the tool.

const CSV_HEADER_020 =
  "host,domain,status,risk,scope,stealer,work_accounts,personal_accounts,db_records," +
  "latest_breach,checked_at,breach_sources,findings,login_page,change";
const WRITTEN_CHECKED = Date.parse("2026-11-18T09:30:00Z");
const WRITTEN_EARLIER = Date.parse("2026-11-10T08:00:00Z");

/** The golden with the one line a Caido export adds, "app", after "tool". */
function withApp(golden: string): string {
  const tool = '  "tool": "Hirdman Radar",\n';
  expect(golden.startsWith(`{\n${tool}`)).toBe(true);
  return golden.replace(tool, `${tool}  "app": "caido",\n`);
}

function written(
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
    background: "<p>Infostealer logs hold sign-ins of this host.</p>",
    remediation: "<p>Reset the passwords and end the sessions.</p>",
  });
}

/** The rows of the check that v0.1.0 and v0.2.0 exported: `of020` adds what 0.2.0 kept (earlier checks, a saved result). */
function writtenRows(of020: boolean): HostResult[] {
  return [
    hostResult({
      host: "vpn.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 12,
      work: 3,
      personal: 1,
      dbRecords: 40,
      findings: [
        written(
          "stealer",
          "Infostealer records linked to host",
          "high",
          "<p>Found <b>12</b> records.</p>",
        ),
        written(
          "work",
          "Work accounts found in breaches",
          "high",
          "<p>Found <b>3</b> accounts.</p>",
        ),
      ],
      checkedAt: WRITTEN_CHECKED,
      sources: [
        { name: "Stealer Logs", date: "2024-03", count: 12 },
        { name: "Collection One", date: undefined, count: 3 },
        { name: "Forum Dump", date: "2019", count: 1 },
      ],
      login: {
        kind: "KNOWN_PATH",
        label: "FortiGate SSL VPN",
        path: "/remote/login",
      },
      replayed: of020,
      previous: of020 ? previous(10, 3, 2, 35, WRITTEN_EARLIER) : undefined,
    }),
    hostResult({
      host: "www.example.com",
      domain: "example.com",
      status: "CLEAN",
      checkedAt: WRITTEN_CHECKED,
      login: { kind: "PASSWORD_FORM", label: "Password form", path: "/login" },
      previous: of020 ? previous(0, 0, 0, 0, WRITTEN_EARLIER) : undefined,
    }),
    hostResult({
      host: "mail.example.com",
      domain: "example.com",
      status: "CHECKED",
      personal: 4,
      dbRecords: 9,
      findings: [
        written(
          "host",
          "Credentials for host found in breaches",
          "medium",
          "<p>Found <b>4</b> logins.</p>",
        ),
      ],
      checkedAt: WRITTEN_CHECKED,
      sources: [{ name: "Stealer Logs", date: "2023-11-02", count: 4 }],
      previous: of020 ? PREVIOUS_FIRST : undefined,
    }),
    hostResult({
      host: "old.example.com",
      domain: "example.com",
      status: "NOT_CHECKED",
      checkedAt: WRITTEN_CHECKED,
      previous: of020 ? previous(1, 0, 0, 2, WRITTEN_EARLIER) : undefined,
    }),
    hostResult({
      host: "new.example.com",
      domain: "example.com",
      status: "FOUND",
    }),
  ];
}

/** What an export carries of a row: counts and finding names, not the texts of the findings or a replay. */
function asExported(r: HostResult, withKind: boolean): HostResult {
  return hostResult({
    ...r,
    findings: r.findings.map((f) =>
      makeFinding({
        kind: withKind ? f.kind : undefined,
        severity: f.severity,
        confidence: f.confidence,
        name: f.name,
      }),
    ),
    replayed: false,
    triage: TRIAGE_NONE,
  });
}

describe("export golden files", () => {
  it("jsonExportWrittenBy010ImportsWithEveryRow", () => {
    const text = readGolden("export-0.1.0.json");
    expect(text, text).toContain('"version": "0.1.0"');
    const imported = importJson(text, NOW);
    expect(imported.notes).toEqual([]);
    expect(imported.skipped).toBe(0);
    expect(sorted(imported.rows)).toEqual(
      sorted(writtenRows(false).map((r) => asExported(r, false))),
    );
    // 0.1.0 wrote no kind: every finding of every host arrives, not only the first.
    for (const row of imported.rows) {
      const was = writtenRows(false).find((r) => r.host === row.host)!;
      expect(
        row.findings.map((f) => f.name),
        row.host,
      ).toEqual(was.findings.map((f) => f.name));
    }
  });

  it("jsonExportWrittenBy020ImportsWithEveryRow", () => {
    const text = readGolden("export-0.2.0.json");
    expect(text, text).toContain('"version": "0.2.0"');
    const imported = importJson(text, NOW);
    expect(imported.notes).toEqual([]);
    expect(imported.skipped).toBe(0);
    expect(sorted(imported.rows)).toEqual(
      sorted(writtenRows(true).map((r) => asExported(r, true))),
    );
  });

  it("jsonExportIsWrittenAsTheGolden", () => {
    // Compared with the golden with "app" inserted: that is the only difference from Burp 0.3's file.
    expect(sampleJson()).toBe(withApp(readGolden("export-0.3.json")));
  });

  it("jsonExportGoldenImportsIntoTheSampleRows", () => {
    for (const golden of [readGolden("export-0.3.json"), sampleJson()]) {
      const imported = importJson(golden, NOW);
      expect(imported.notes).toEqual([]);
      expect(imported.skipped).toBe(0);
      // The export carries counts and finding names, not the texts of the findings or whether a result was replayed. It
      // writes the triage, but an import does not take it in: the project's own triage is the reviewer's.
      expect(imported.rows).toEqual(
        sampleRows().map((r) => asExported(r, true)),
      );
    }
  });

  it("csvExportIsWrittenAsTheGolden", () => {
    expect(sampleCsv()).toBe(readGolden("export-0.3.csv"));
  });

  it("csvGoldenKeepsTheHeaderOf020", () => {
    const header = readGolden("export-0.3.csv").split("\n")[0] ?? "";
    expect(header.startsWith(CSV_HEADER_020), header).toBe(true);
  });
});
