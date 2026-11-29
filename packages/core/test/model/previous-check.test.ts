import { describe, expect, it } from "vitest";

import {
  changeText,
  check,
  newSinceLastCheck,
  previous,
  PREVIOUS_FIRST,
  previousIsFirst,
  ResultStore,
  withPrevious,
} from "../../src/index";
import {
  counts,
  failed,
  finding,
  T1,
  T2,
  T3,
  VPN,
} from "../support/store-samples";

describe("previous check", () => {
  it("aFirstCheckHasAnEmptyPreviousAndCountsAsNew", () => {
    const s = new ResultStore();
    const r = s.apply("example.com", counts("a.example.com", 3, 0, 0, 0), T1)!;
    expect(r.previous).toEqual(PREVIOUS_FIRST);
    expect(previousIsFirst(r.previous!)).toBe(true);
    expect(changeText(r)).toBe("new");
    expect(newSinceLastCheck(r)).toBe(true);
    const clean = s.apply(
      "example.com",
      counts("b.example.com", 0, 0, 0, 0),
      T1,
    )!;
    expect(
      changeText(clean),
      "a first check with nothing found is nothing new",
    ).toBe("");
    expect(newSinceLastCheck(clean)).toBe(false);
  });

  it("aFoundHostCheckedLaterIsAFirstCheckToo", () => {
    const s = new ResultStore();
    s.found("example.com", ["a.example.com"]);
    expect(s.host("a.example.com")!.previous).toBeUndefined();
    expect(
      s.apply("example.com", counts("a.example.com", 1, 0, 0, 0), T1)!.previous,
    ).toEqual(PREVIOUS_FIRST);
  });

  it("checkAgainKeepsTheCountsOneStepBack", () => {
    const s = new ResultStore();
    s.apply("example.com", counts("a.example.com", 3, 2, 5, 10), T1);
    const r = s.apply(
      "example.com",
      counts("a.example.com", 15, 2, 4, 10),
      T2,
    )!;
    expect(r.previous).toEqual(previous(3, 2, 5, 10, T1));
    expect(changeText(r)).toBe("Infostealer +12, Host logins -1");
    expect(newSinceLastCheck(r)).toBe(true);
    const same = s.apply(
      "example.com",
      counts("a.example.com", 15, 2, 4, 10),
      T3,
    )!;
    expect(same.previous, "only one step back is kept").toEqual(
      previous(15, 2, 4, 10, T2),
    );
    expect(changeText(same)).toBe("");
    expect(newSinceLastCheck(same)).toBe(false);
  });

  it("onlyARiseIsNew", () => {
    const s = new ResultStore();
    s.apply("example.com", counts("a.example.com", 3, 2, 5, 10), T1);
    const down = s.apply(
      "example.com",
      counts("a.example.com", 1, 2, 5, 9),
      T2,
    )!;
    expect(changeText(down)).toBe("Infostealer -2, DB records -1");
    expect(newSinceLastCheck(down)).toBe(false);
  });

  it("aFailedCheckKeepsTheLastCountsForTheNextOne", () => {
    const s = new ResultStore();
    s.apply("example.com", counts("a.example.com", 3, 0, 0, 0), T1);
    const broken = s.apply("example.com", failed("a.example.com"), T2)!;
    expect(broken.previous).toEqual(previous(3, 0, 0, 0, T1));
    expect(changeText(broken), "a failed check has no counts to compare").toBe(
      "",
    );
    expect(newSinceLastCheck(broken)).toBe(false);
    const back = s.apply(
      "example.com",
      counts("a.example.com", 5, 0, 0, 0),
      T3,
    )!;
    expect(back.previous).toEqual(previous(3, 0, 0, 0, T1));
    expect(changeText(back)).toBe("Infostealer +2");
  });

  it("aReplayOfTheSameCheckKeepsItsPrevious", () => {
    const s = new ResultStore();
    s.apply("example.com", counts("a.example.com", 3, 0, 0, 0), T1);
    s.apply("example.com", counts("a.example.com", 7, 0, 0, 0), T2);
    const replay = check({
      root: false,
      domain: "a.example.com",
      stealerCount: 7,
      hcChecked: true,
      findings: [finding("stealer_logs", "high")],
      scannedAt: new Date(T2).toISOString(),
      replayed: true,
    });
    const r = s.apply("example.com", replay, T3)!;
    expect(r.previous).toEqual(previous(3, 0, 0, 0, T1));
    expect(changeText(r)).toBe("Infostealer +4");
  });

  it("theLoginPageAndThePreviousSurviveEachOther", () => {
    const s = new ResultStore();
    s.apply("example.com", counts("a.example.com", 3, 0, 0, 0), T1);
    s.apply("example.com", counts("a.example.com", 4, 0, 0, 0), T2);
    s.noteLogin("a.example.com", VPN);
    const r = s.host("a.example.com")!;
    expect(r.previous).toEqual(previous(3, 0, 0, 0, T1));
    expect(withPrevious(r, undefined).login).toEqual(VPN);
  });

  it("aFirstPreviousHasNoCounts", () => {
    expect(previous(5, 5, 5, 5, undefined)).toEqual(PREVIOUS_FIRST);
    expect(previous(-1, -2, -3, -4, T1)).toEqual(previous(0, 0, 0, 0, T1));
  });

  // not ported: savedPreviousCountsLoadAndOldRowsLoadWithout and forgedPreviousCountsAreCheckedOnLoad: they read and
  // write the project block (ResultsJson), Task 7.
});
