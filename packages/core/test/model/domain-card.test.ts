import { describe, expect, it } from "vitest";

import {
  type DbStats,
  domainCard,
  type DomainCard,
  domainCardIsEmpty,
  domainCardLine,
  domainCardOf,
  type Done,
  ResultStore,
  type SubdomainLimit,
} from "../../src/index";
import { check } from "../support/store-samples";

function db(
  emailCount: number | undefined,
  urlCount: number | undefined,
  risk: string | undefined,
  domain: string | undefined = undefined,
  total: number | undefined = undefined,
): DbStats {
  return { type: "db_stats", domain, emailCount, urlCount, total, risk };
}

function done(totalSubdomains: number, uncheckedHosts: number): Done {
  return { type: "done", totalSubdomains, uncheckedHosts };
}

function limit(count: number, discovered: number): SubdomainLimit {
  return { type: "subdomain_limit", count, discovered };
}

const DB = db(120, 45, "high", "example.com", 165);

function line(c: DomainCard): string {
  return domainCardLine(c, "example.com");
}

describe("domain card", () => {
  it("theLineIsTheCardInOneSentenceEach", () => {
    const c = domainCardOf(DB, done(400, 0), limit(400, 612));
    expect(line(c)).toBe(
      "example.com: 120 emails and 45 URLs in breached databases, risk High. 612 subdomains found, 400 checked.",
    );
  });

  it("withoutALimitFoundIsTheCheckedCount", () => {
    expect(line(domainCardOf(DB, done(12, 0), undefined))).toBe(
      "example.com: 120 emails and 45 URLs in breached databases, risk High. 12 subdomains found, 12 checked.",
    );
  });

  it("partsTheServerDidNotSendAreLeftOut", () => {
    expect(line(domainCardOf(undefined, done(12, 0), undefined))).toBe(
      "example.com: 12 subdomains found, 12 checked.",
    );
    expect(line(domainCardOf(DB, undefined, undefined))).toBe(
      "example.com: 120 emails and 45 URLs in breached databases, risk High.",
    );
    expect(
      line(domainCardOf(db(1, undefined, undefined), undefined, undefined)),
    ).toBe("example.com: 1 email in breached databases.");
    expect(
      line(domainCardOf(db(undefined, 1, "low"), undefined, undefined)),
    ).toBe("example.com: 1 URL in breached databases, risk Low.");
    expect(
      line(
        domainCardOf(db(undefined, undefined, "high"), undefined, undefined),
      ),
    ).toBe("example.com: Breached databases: risk High.");
    expect(line(domainCardOf(undefined, done(1, 0), undefined))).toBe(
      "example.com: 1 subdomain found, 1 checked.",
    );
    expect(line(domainCard({ checked: 400 }))).toBe(
      "example.com: 400 subdomains checked.",
    );
    expect(line(domainCard({ found: 612 }))).toBe(
      "example.com: 612 subdomains found.",
    );
  });

  it("nothingSentMakesAnEmptyCard", () => {
    const c = domainCardOf(
      db(undefined, undefined, undefined),
      done(0, 0),
      undefined,
    );
    expect(domainCardIsEmpty(c)).toBe(true);
    expect(line(c)).toBe("");
  });

  it("oddNumbersAreHeldToSenseAndTheRiskWordIsShort", () => {
    const c = domainCard({
      emails: -5,
      urls: -1,
      risk: "x".repeat(99),
      found: -3,
      checked: 7,
    });
    expect(c.emails).toBe(0);
    expect(c.urls).toBe(0);
    expect(c.risk).toHaveLength(20);
    expect(c.found).toBe(7);
    expect(domainCardIsEmpty(c)).toBe(false);
  });

  it("theStoreKeepsOneCardPerDomainAndTellsListenersOnlyOfAChange", () => {
    const s = new ResultStore();
    s.apply("example.com", check("example.com", true, 0), 0);
    let changes = 0;
    s.addListener(() => changes++);
    const c = domainCardOf(DB, done(400, 0), limit(400, 612));
    s.setCard("example.com", c);
    s.setCard("EXAMPLE.com", c);
    expect(changes).toBe(1);
    expect(s.card("example.com")).toEqual(c);
    s.setCard("example.com", domainCard({}));
    expect(
      s.card("example.com"),
      "a card that says nothing keeps the old one",
    ).toEqual(c);
    s.remove(["example.com"]);
    expect(s.card("example.com"), "no rows left: no card").toBeUndefined();
  });

  // not ported: theCardIsSavedWithItsDomainInTheHeaderAndLoadsBack, aCardWithOddSavedValuesLoadsWhatItCanAndTheRowsLoadAnyway,
  // aHeaderWithoutADomainOrOfAnotherShapeGivesNoCard: they read and write the project block (ResultsJson), Task 7.

  it("hostsTheAccountCheckCouldNotReachAreNotCounted", () => {
    const c = domainCardOf(undefined, done(400, 150), limit(400, 612));
    expect(line(c)).toBe("example.com: 612 subdomains found, 250 checked.");
    expect(line(domainCardOf(undefined, done(12, 99), undefined))).toBe(
      "example.com: 12 subdomains found, 0 checked.",
    );
    expect(line(domainCardOf(undefined, done(12, 3), undefined))).toBe(
      "example.com: 12 subdomains found, 9 checked.",
    );
  });
});
