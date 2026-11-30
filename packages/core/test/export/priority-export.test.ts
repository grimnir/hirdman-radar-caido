import { describe, expect, it } from "vitest";

import {
  domainCard,
  exportJson,
  type HostResult,
  hostResult,
  importJson,
  ImportRefused,
  withPriority,
} from "../../src/index";

// Ported from PriorityExportTest: the server's priority of a subdomain is in the JSON export, and an import brings it back.

const NOW = Date.parse("2026-11-17T21:30:00Z");

const found = withPriority(
  hostResult({
    host: "vpn.example.com",
    domain: "example.com",
    status: "FOUND",
  }),
  3,
);
const checked = withPriority(
  hostResult({
    host: "blog.example.com",
    domain: "example.com",
    status: "CLEAN",
    checkedAt: NOW,
  }),
  0,
);
const none = hostResult({
  host: "x.example.com",
  domain: "example.com",
  status: "CLEAN",
  checkedAt: NOW,
});

function json(rows: readonly HostResult[] = [found, checked, none]): string {
  return exportJson(rows, {
    domain: "example.com",
    inScope: () => true,
    site: undefined,
    version: "0.3.0",
    nowMs: NOW,
  });
}

describe("priority export", () => {
  it("theExportCarriesThePriorityWhereTheServerGaveOne", () => {
    const o = JSON.parse(json()) as { hosts: Record<string, unknown>[] };
    expect(o.hosts[0]?.priority).toBe(3);
    expect(o.hosts[1]?.priority).toBe(0);
    expect(o.hosts[2]).not.toHaveProperty("priority");
  });

  it("theImportBringsItBack", () => {
    const rows = importJson(json(), NOW).rows;
    expect(rows[0]?.priority).toBe(3);
    expect(rows[1]?.priority).toBe(0);
    expect(rows[2]?.priority).toBeUndefined();
  });

  it("aPriorityThatIsNotAScoreIsRefused", () => {
    for (const bad of [
      '"priority": 7',
      '"priority": "high"',
      '"priority": -1',
      '"priority": 1.5',
    ]) {
      const edited = json().replace('"priority": 3', bad);
      expect(() => importJson(edited, NOW), bad).toThrow(ImportRefused);
    }
  });

  it("aNewerFileWithAPriorityThisVersionDoesNotKnowKeepsTheRow", () => {
    const newer = json()
      .replace('"schema": 2', '"schema": 3')
      .replace('"priority": 3', '"priority": 7');
    const imported = importJson(newer, NOW);
    expect(imported.rows).toHaveLength(3);
    expect(imported.rows[0]?.priority).toBeUndefined();
    expect(imported.skipped).toBe(1);
    expect(imported.rows[1]?.priority).toBe(0);
    // The same value in a file of schema 2 is still refused.
    const same = json().replace('"priority": 3', '"priority": 7');
    expect(() => importJson(same, NOW)).toThrow(ImportRefused);
  });

  it("theImportReadsTheDomainCard", () => {
    const card = domainCard({
      emails: 120,
      urls: 45,
      risk: "high",
      found: 612,
      checked: 400,
    });
    const withCard = exportJson([found], {
      domain: "example.com",
      inScope: () => true,
      site: undefined,
      version: "0.3.0",
      nowMs: NOW,
      card,
    });
    const imported = importJson(withCard, NOW);
    expect(imported.card).toEqual(card);
    expect(imported.domain).toBe("example.com");
    const odd = withCard.replace('"emails": 120', '"emails": "many"');
    expect(importJson(odd, NOW).card).toEqual(
      domainCard({ urls: 45, risk: "high", found: 612, checked: 400 }),
    );
    expect(importJson(json(), NOW).card).toBeUndefined();
  });
});
