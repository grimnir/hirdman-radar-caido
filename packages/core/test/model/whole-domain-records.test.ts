import { describe, expect, it } from "vitest";

import {
  changeText,
  check,
  newSinceLastCheck,
  previous,
  ResultStore,
} from "../../src/index";
import {
  finding,
  check as hostCheck,
  T1,
  T2,
  T3,
} from "../support/store-samples";

function root(db: number) {
  return check({
    root: true,
    domain: "example.com",
    dbEmailCount: db,
    hcChecked: true,
    findings: [finding("breached_db_records", "low")],
  });
}

function hostOnly(db: number) {
  return check({
    root: false,
    domain: "example.com",
    dbEmailCount: db,
    hcChecked: true,
    findings: [finding("breached_db_records", "low")],
  });
}

describe("whole domain records", () => {
  it("theRootOfADomainScanIsMarkedAndAHostCheckIsNot", () => {
    const s = new ResultStore();
    expect(s.apply("example.com", root(12000), T1)!.wholeDomain).toBe(true);
    s.apply(
      "example.com",
      check({
        root: false,
        domain: "a.example.com",
        dbEmailCount: 5,
        hcChecked: true,
      }),
      T1,
    );
    expect(s.host("a.example.com")!.wholeDomain).toBe(false);
    expect(s.apply("example.com", hostOnly(150), T2)!.wholeDomain).toBe(false);
  });

  it("differentCountingMethodsGiveNoDbRecordsChange", () => {
    const s = new ResultStore();
    s.apply("example.com", root(12000), T1);
    const again = s.apply("example.com", hostOnly(150), T2)!;
    expect(changeText(again)).toBe("");
    expect(newSinceLastCheck(again)).toBe(false);
    const back = s.apply("example.com", root(13000), T3)!;
    expect(
      changeText(back),
      "host alone before, domain now: not comparable either",
    ).toBe("");
    expect(newSinceLastCheck(back)).toBe(false);
  });

  it("sameMethodStillShowsTheChange", () => {
    const s = new ResultStore();
    s.apply("example.com", root(12000), T1);
    const again = s.apply("example.com", root(11000), T2)!;
    expect(changeText(again)).toBe("DB records -1000");
    s.apply("example.com", hostOnly(10), T1 + 1000);
    const up = s.apply("example.com", hostOnly(30), T2 + 1000)!;
    expect(changeText(up)).toBe("DB records +20");
    expect(newSinceLastCheck(up)).toBe(true);
  });

  it("otherCountsStillCompareAcrossMethods", () => {
    const s = new ResultStore();
    s.apply(
      "example.com",
      check({
        root: true,
        domain: "example.com",
        dbEmailCount: 12000,
        stealerCount: 3,
        hcChecked: true,
        findings: [finding("stealer_logs", "high")],
      }),
      T1,
    );
    const again = s.apply(
      "example.com",
      check({
        root: false,
        domain: "example.com",
        dbEmailCount: 150,
        stealerCount: 7,
        hcChecked: true,
        findings: [finding("stealer_logs", "high")],
      }),
      T2,
    )!;
    expect(changeText(again)).toBe("Infostealer +4");
  });

  // not ported: theMarkSurvivesTheProjectBlockAndIsWrittenOnlyWhenSet, rowsSavedWithoutTheFieldLoadAsHostCounts and
  // aWholeDomainFlagOfAnotherShapeLoadsAsFalseAndKeepsTheRow: they read and write the project block (ResultsJson), Task 7.

  it("aPreviousWithoutTheMethodIsHostCounts", () => {
    expect(previous(1, 2, 3, 4, T1).wholeDomain).toBe(false);
    expect(hostCheck("a.example.com", true, 0).root).toBe(false);
  });
});
