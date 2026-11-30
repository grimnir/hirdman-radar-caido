import { describe, expect, it } from "vitest";

import {
  freshBreach,
  ResultStore,
  type ShowFilter,
  showFilterLabel,
} from "../../src/index";
import {
  checked as checkHost,
  D,
  hostsOf,
  leak,
  notChecked,
  NOW,
  shown,
  sources,
  views,
} from "../support/view-samples";

const DAY = 86_400_000;

function setup(): {
  store: ResultStore;
  checked: (host: string, breach: string | undefined, at: number) => void;
  hosts: (f: ShowFilter, nowMs?: number) => string[];
} {
  const store = new ResultStore();
  return {
    store,
    checked: (host, breach, at) => {
      checkHost(
        store,
        host,
        0,
        0,
        1,
        0,
        0,
        [leak("medium")],
        breach === undefined ? [] : sources(breach),
        at,
      );
    },
    hosts: (f, nowMs = NOW) => hostsOf(shown(store, f, "", { nowMs })),
  };
}

describe("age filters", () => {
  it("theBreachFiltersKeepHostsWhoseLatestBreachIsWithinThePeriod", () => {
    const { checked, hosts } = setup();
    checked("a-nov25.example.com", "2025-11-29", NOW);
    checked("b-oct25.example.com", "2025-10", NOW);
    checked("c-2024.example.com", "2024-06-01", NOW);
    checked("d-2022.example.com", "2022", NOW);
    checked("e-none.example.com", undefined, NOW);
    expect(hosts("BREACH_12")).toEqual(["a-nov25.example.com"]);
    expect(hosts("BREACH_6")).toEqual([]);
    // 24 months back from 2026-11-28 is 2024-11-28: a year date and a month date may fall inside it.
    expect(hosts("BREACH_24")).toEqual([
      "a-nov25.example.com",
      "b-oct25.example.com",
    ]);
  });

  it("theSixMonthFilterIsNarrowerThanTheTwelveMonthOne", () => {
    const { checked, hosts } = setup();
    checked("a.example.com", "2026-06-15", NOW);
    checked("b.example.com", "2026-05-27", NOW);
    expect(hosts("BREACH_6")).toEqual(["a.example.com"]);
    expect(hosts("BREACH_12")).toEqual(["a.example.com", "b.example.com"]);
  });

  it("theClockMovesThePeriod", () => {
    const { checked, hosts } = setup();
    checked("a.example.com", "2026-01-10", NOW);
    expect(hosts("BREACH_12")).toHaveLength(1);
    expect(hosts("BREACH_12", NOW + 400 * DAY)).toHaveLength(0);
  });

  it("theAccentFollowsTheChosenPeriodAndTwelveMonthsOtherwise", () => {
    const { store, checked } = setup();
    checked("a.example.com", "2026-06-15", NOW);
    checked("b.example.com", "2025-12-01", NOW);
    checked("c.example.com", "2024-12-01", NOW);
    checked("d.example.com", undefined, NOW);
    const accents = (f: ShowFilter): boolean[] =>
      shown(store, f).map((v) => freshBreach(v, f));
    expect(accents("ALL")).toEqual([true, true, false, false]);
    expect(accents("BREACH_6")).toEqual([true]);
    expect(accents("BREACH_24")).toEqual([true, true, true]);
    expect(accents("ALL")).toEqual([true, true, false, false]);
  });

  it("theBreachCellTipSaysThatAnEmptyDateIsNotAnOldLeak", () => {
    const { store, checked } = setup();
    checked("a.example.com", "2026-06-15", NOW);
    checked("b.example.com", undefined, NOW);
    const [a, b] = views(store.domain(D));
    expect(a!.tooltip["Latest breach"]).toBe(
      "Breach sources: S 1 (2026-06-15). Newer leaks may exist: not every record is dated. Infostealer records and" +
        " some sources carry no date, so an empty date does not mean an old leak.",
    );
    expect(b!.tooltip["Latest breach"]).toBe(
      "Infostealer records and some sources carry no date, so an empty date does not mean an old leak.",
    );
  });

  it("theStaleFilterKeepsCheckedHostsLastCheckedMoreThanSevenDaysAgo", () => {
    const { store, checked, hosts } = setup();
    checked("fresh.example.com", undefined, NOW - 7 * DAY + 1000);
    checked("stale.example.com", undefined, NOW - 7 * DAY - 1000);
    checked("old.example.com", undefined, NOW - 60 * DAY);
    store.found(D, ["found.example.com"]);
    expect(hosts("STALE").sort()).toEqual([
      "old.example.com",
      "stale.example.com",
    ]);
  });

  it("aFailedCheckIsNotStaleAndTheListFollowsTheClock", () => {
    const { store, checked, hosts } = setup();
    notChecked(store, "failed.example.com", NOW - 30 * DAY);
    expect(hosts("STALE")).toEqual([]);
    checked("a.example.com", undefined, NOW - 6 * DAY);
    expect(hosts("STALE")).toEqual([]);
    expect(hosts("STALE", NOW + 2 * DAY)).toHaveLength(1);
  });

  it("theFilterNamesAreTheOnesTheUserReads", () => {
    expect(showFilterLabel("BREACH_6")).toBe("Breach in last 6 months");
    expect(showFilterLabel("BREACH_12")).toBe("Breach in last 12 months");
    expect(showFilterLabel("BREACH_24")).toBe("Breach in last 24 months");
    expect(showFilterLabel("STALE")).toBe("Checked more than 7 days ago");
  });

  // not ported: theAccentIsRedrawnWhenOnlyItsPeriodChanges counts Swing TableModelEvents.
  // theAccentIsRedrawnWhenTheDayMovesItsCutoff: only the value part is ported (no events).
  it("theAccentIsRedrawnWhenTheDayMovesItsCutoff", () => {
    const { store, checked } = setup();
    checked("a.example.com", "2025-11-30", NOW);
    const [now] = views(store.domain(D), undefined, NOW);
    expect(freshBreach(now!, "ALL")).toBe(true);
    const [later] = views(store.domain(D), undefined, NOW + 5 * DAY);
    expect(freshBreach(later!, "ALL")).toBe(false);
  });
});
