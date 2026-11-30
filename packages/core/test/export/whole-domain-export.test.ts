/* eslint-disable @typescript-eslint/no-explicit-any -- the exported JSON is edited and read as an untyped tree, as the Java tests did with Gson */
import { describe, expect, it } from "vitest";

import {
  type DomainCard,
  domainCard,
  exportJson,
  type HostResult,
  hostResult,
  importJson,
  ImportRefused,
  finding as makeFinding,
  markdownSummary,
  previous,
  WHOLE_DOMAIN_NOTE,
  withPrevious,
} from "../../src/index";

// Ported from WholeDomainExportTest: the root of a domain scan counts DB records for the whole domain, and the reports and
// the export say so.

const NOW = Date.parse("2026-11-17T21:30:00Z");
const F = makeFinding({
  kind: "breached_db_records",
  severity: "low",
  confidence: "tentative",
  name: "N",
  detail: "",
  background: "",
  remediation: "",
});

const root = hostResult({
  host: "example.com",
  domain: "example.com",
  status: "CHECKED",
  dbRecords: 11850,
  findings: [F],
  checkedAt: NOW,
  previous: previous(0, 0, 0, 150, NOW - 60_000, false),
  wholeDomain: true,
});
const host = hostResult({
  host: "vpn.example.com",
  domain: "example.com",
  status: "CHECKED",
  dbRecords: 7,
  findings: [F],
  checkedAt: NOW,
});

function json(rows: readonly HostResult[], card?: DomainCard): string {
  return exportJson(rows, {
    domain: "example.com",
    inScope: () => true,
    site: undefined,
    version: "0.3.0",
    nowMs: NOW,
    card,
  });
}

function hostsOf(text: string): Record<string, any>[] {
  return (JSON.parse(text) as { hosts: Record<string, any>[] }).hosts;
}

describe("whole domain export", () => {
  it("theMarkdownMarksTheRootAndExplainsIt", () => {
    const md = markdownSummary("example.com", [root, host], undefined, NOW);
    expect(md).toContain(
      "| example.com | Low | 0 | 0 | 0 | 11850 (whole domain) |  |\n",
    );
    expect(md).toContain("| vpn.example.com | Low | 0 | 0 | 0 | 7 |  |\n");
    expect(md).toContain(WHOLE_DOMAIN_NOTE);
  });

  it("theMarkdownKeepsItsTextWithoutAWholeDomainRow", () => {
    expect(
      markdownSummary("example.com", [host], undefined, NOW),
    ).not.toContain("whole domain");
  });

  it("aWholeDomainRootGivesNoDbRecordsChangeInTheReport", () => {
    const md = markdownSummary("example.com", [root, host], undefined, NOW);
    expect(md).not.toContain("DB records -");
    expect(md).toContain("Since the previous check: no changes in the counts.");
  });

  it("theExportCarriesTheMarkOnlyWhereItIsSet", () => {
    const [r, h] = hostsOf(json([root, host]));
    expect(r?.db_whole_domain).toBe(true);
    expect(h).not.toHaveProperty("db_whole_domain");
    expect(r?.previous).not.toHaveProperty("db_whole_domain");
  });

  it("theMarkComesBackThroughAnImport", () => {
    const wholePrevious = withPrevious(
      root,
      previous(0, 0, 0, 150, NOW - 60_000, true),
    );
    const imported = importJson(json([wholePrevious, host]), NOW);
    expect(imported.notes).toEqual([]);
    expect(imported.rows[0]?.wholeDomain).toBe(true);
    expect(imported.rows[0]?.previous?.wholeDomain).toBe(true);
    expect(imported.rows[1]?.wholeDomain).toBe(false);
  });

  it("aFileFromBefore030StillImportsAsHostCounts", () => {
    expect(importJson(json([host]), NOW).rows[0]?.wholeDomain).toBe(false);
  });

  it("aMarkThatIsNotTrueOrFalseIsRefused", () => {
    const text = json([root]).replace(
      '"db_whole_domain": true',
      '"db_whole_domain": "yes"',
    );
    expect(() => importJson(text, NOW)).toThrow(ImportRefused);
  });

  it("theExportCarriesTheDomainCardWithOnlyThePartsThatExist", () => {
    const full = JSON.parse(
      json(
        [host],
        domainCard({
          emails: 120,
          urls: 45,
          risk: "high",
          found: 612,
          checked: 400,
        }),
      ),
    ) as Record<string, any>;
    const c = full.domain_card;
    expect(c.emails).toBe(120);
    expect(c.urls).toBe(45);
    expect(c.risk).toBe("high");
    expect(c.subdomains_found).toBe(612);
    expect(c.subdomains_checked).toBe(400);
    const part = JSON.parse(
      json([host], domainCard({ found: 12, checked: 12 })),
    ) as Record<string, any>;
    expect(Object.keys(part.domain_card).sort()).toEqual([
      "subdomains_checked",
      "subdomains_found",
    ]);
    expect(JSON.parse(json([host]))).not.toHaveProperty("domain_card");
  });

  it("anImportOfAnExportWithACardStillWorks", () => {
    const text = json(
      [host],
      domainCard({
        emails: 120,
        urls: 45,
        risk: "high",
        found: 612,
        checked: 400,
      }),
    );
    const imported = importJson(text, NOW);
    expect(imported.notes).toEqual([]);
    expect(imported.rows).toHaveLength(1);
  });
});
