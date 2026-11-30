import { describe, expect, it } from "vitest";

import {
  ALL_DOMAINS,
  domainCard,
  DomainsOverview,
  OVERVIEW_COLUMNS,
  ResultStore,
} from "../../src/index";
import { checked as checkHost, leak } from "../support/view-samples";

const T1 = Date.parse("2026-11-17T10:00:00Z");
const T2 = Date.parse("2026-11-18T11:30:00Z");

function checked(
  store: ResultStore,
  domain: string,
  host: string,
  stealer: number,
  at: number,
  severity: string | undefined,
): void {
  store.apply(
    domain,
    {
      type: "check",
      root: false,
      domain: host,
      hcCorpFound: 0,
      hcOriginFound: 0,
      dbEmailCount: 0,
      dbUrlCount: 0,
      stealerCount: stealer,
      hcChecked: true,
      findings: severity === undefined ? [] : [leak(severity)],
      breachSources: [],
      scannedAt: undefined,
      replayed: undefined,
    },
    at,
  );
}

function setup(): { store: ResultStore; model: DomainsOverview } {
  const store = new ResultStore();
  return { store, model: new DomainsOverview(store) };
}

describe("domains overview", () => {
  it("columnsAreTheSpecOnes", () => {
    expect(OVERVIEW_COLUMNS).toEqual([
      "Domain",
      "Hosts",
      "With leaks",
      "High",
      "Infostealer",
      "Not checked",
      "Last check",
      "Domain risk",
    ]);
  });

  it("aDomainRowCountsItsHosts", () => {
    const { store, model } = setup();
    checked(store, "example.com", "a.example.com", 5, T1, "high");
    checked(store, "example.com", "b.example.com", 7, T2, "medium");
    checked(store, "example.com", "c.example.com", 0, T1, undefined);
    store.found("example.com", ["d.example.com"]);
    store.apply(
      "example.com",
      {
        type: "check",
        root: false,
        domain: "e.example.com",
        hcCorpFound: 0,
        hcOriginFound: 0,
        dbEmailCount: 0,
        dbUrlCount: 0,
        stealerCount: 0,
        hcChecked: false,
        findings: [],
        breachSources: [],
        scannedAt: undefined,
        replayed: undefined,
      },
      T1,
    );
    store.setCard(
      "example.com",
      domainCard({ emails: 10, urls: 5, risk: "high", found: 6, checked: 4 }),
    );
    model.refresh();
    expect(model.rows).toHaveLength(1);
    const r = model.rows[0]!;
    expect(r.domain).toBe("example.com");
    expect(r.hosts).toBe(5);
    expect(r.leaks).toBe(2);
    expect(r.high).toBe(1);
    expect(r.stealer).toBe(12);
    // Found and failed hosts are not checked.
    expect(r.unchecked).toBe(2);
    expect(model.cell(0, "Last check")).toBe("2026-11-18 11:30");
    expect(model.cell(0, "Domain risk")).toBe("High");
    expect(model.cell(0, "Domain")).toBe("example.com");
    expect(model.cell(0, "Hosts")).toBe(5);
  });

  it("aDomainWithoutACheckOrACardHasBlanks", () => {
    const { store, model } = setup();
    store.found("example.net", ["a.example.net"]);
    model.refresh();
    expect(model.cell(0, "Last check")).toBe("");
    expect(model.cell(0, "Domain risk")).toBe("");
    expect(model.cell(0, "Infostealer")).toBe(0);
  });

  it("domainsAreOrderedByHighThenLeaksThenName", () => {
    const { store, model } = setup();
    checked(store, "b.example.org", "x.b.example.org", 1, T1, "high");
    checked(store, "a.example.org", "x.a.example.org", 1, T1, "high");
    checked(store, "c.example.org", "x.c.example.org", 1, T1, "high");
    checked(store, "c.example.org", "y.c.example.org", 1, T1, "high");
    checked(store, "d.example.org", "x.d.example.org", 1, T1, "medium");
    checked(store, "d.example.org", "y.d.example.org", 1, T1, "medium");
    checked(store, "e.example.org", "x.e.example.org", 0, T1, undefined);
    model.refresh();
    expect(model.rows.map((r) => r.domain)).toEqual([
      "c.example.org",
      "a.example.org",
      "b.example.org",
      "d.example.org",
      "e.example.org",
    ]);
    expect(model.domainAt(0)).toBe("c.example.org");
  });

  it("theSyntheticEntryIsNotInTheStore", () => {
    const { store, model } = setup();
    checked(store, "example.com", "a.example.com", 1, T1, "high");
    model.refresh();
    expect(store.domains()).not.toContain(ALL_DOMAINS);
    expect(ALL_DOMAINS).toBe("All domains");
    expect(store.domains()).toEqual(["example.com"]);
  });

  it("theSummaryJoinsTheDomainSummariesInTheOrderOfTheTable", () => {
    const { store, model } = setup();
    checked(store, "a.example.org", "x.a.example.org", 1, T1, "medium");
    checked(store, "b.example.org", "x.b.example.org", 1, T1, "high");
    model.refresh();
    const text = model.summary(undefined, T2);
    expect(
      text.startsWith(
        "# Hirdman Radar: all domains\n\n## Hirdman Radar: b.example.org",
      ),
    ).toBe(true);
    expect(text.indexOf("## Hirdman Radar: b.example.org")).toBeLessThan(
      text.indexOf("## Hirdman Radar: a.example.org"),
    );
    expect(text.split("# Hirdman Radar: all domains")).toHaveLength(2);
    const empty = new DomainsOverview(new ResultStore());
    expect(empty.summary(undefined, T2)).toBe("");
  });

  it("refreshingTellsTheTableOnlyWhenARowChanged", () => {
    const { store, model } = setup();
    checked(store, "example.com", "a.example.com", 1, T1, "high");
    expect(model.refresh()).toBe(true);
    expect(model.refresh()).toBe(false);
    checked(store, "example.com", "b.example.com", 1, T1, "high");
    expect(model.refresh()).toBe(true);
  });

  it("theHelperBuildsRowsLikeTheStoreDoes", () => {
    const { store } = setup();
    expect(checkHost(store, "a.example.com", 1, 0, 0, 0, 0).host).toBe(
      "a.example.com",
    );
  });
});
