import { describe, expect, it } from "vitest";

import {
  DOMAIN_HISTORY_EMPTY,
  type DomainHistory,
  finding,
  type HistoryEntry,
  historyEntry,
  historyEntryOf,
  historyIsEmpty,
  historyThen,
  historyTrend,
  historyWith,
  hostResult,
} from "../../src/index";

const T = Date.parse("2026-11-01T10:00:00Z");
const DAY = 86_400_000;

function entry(day: number, stealer: number): HistoryEntry {
  return historyEntry(T + day * DAY, 10, 3, 1, stealer, 2, 1, 40);
}

function row(
  host: string,
  stealer: number,
  work: number,
  personal: number,
  db: number,
  severity: string | undefined,
) {
  return hostResult({
    host,
    domain: "example.com",
    status: "CHECKED",
    stealer,
    work,
    personal,
    dbRecords: db,
    findings:
      severity === undefined
        ? []
        : [
            finding({
              kind: "stealer",
              severity,
              confidence: "firm",
              name: "Infostealer records linked to host",
            }),
          ],
    checkedAt: T,
  });
}

function build(...entries: HistoryEntry[]): DomainHistory {
  return entries.reduce(historyWith, DOMAIN_HISTORY_EMPTY);
}

describe("domain history", () => {
  it("anEntryCountsTheCheckedRows", () => {
    const rows = [
      row("a.example.com", 4, 1, 2, 10, "high"),
      row("b.example.com", 0, 0, 3, 5, "medium"),
      row("c.example.com", 0, 0, 0, 0, undefined),
      hostResult({
        host: "d.example.com",
        domain: "example.com",
        status: "FOUND",
      }),
    ];
    expect(historyEntryOf(rows, T)).toEqual(
      historyEntry(T, 3, 2, 1, 4, 1, 5, 15),
    );
  });

  it("aCheckedWholeDomainRowGivesTheDomainsRealDbTotal", () => {
    const root = hostResult({
      host: "example.com",
      domain: "example.com",
      status: "CHECKED",
      dbRecords: 11850,
      checkedAt: T,
      wholeDomain: true,
    });
    const a = row("a.example.com", 1, 0, 0, 7, undefined);
    expect(historyEntryOf([root, a], T).dbRecords).toBe(11850);
    const notChecked = hostResult({
      host: "example.com",
      domain: "example.com",
      status: "NOT_CHECKED",
      checkedAt: T,
      wholeDomain: true,
    });
    expect(historyEntryOf([notChecked, a], T).dbRecords).toBe(7);
  });

  it("anEntryWithNewNumbersIsAppended", () => {
    const h = build(entry(0, 4), entry(1, 9));
    expect(h.entries).toEqual([entry(0, 4), entry(1, 9)]);
  });

  it("sameNumbersOnlyMoveTheLastDate", () => {
    const h = build(entry(0, 4), entry(1, 9), entry(5, 9));
    expect(h.entries).toEqual([entry(0, 4), entry(5, 9)]);
  });

  it("onlyTheLastTwentyAreKept", () => {
    let h = DOMAIN_HISTORY_EMPTY;
    for (let i = 0; i < 30; i++) h = historyWith(h, entry(i, i));
    expect(h.entries).toHaveLength(20);
    expect(h.entries[0]).toEqual(entry(10, 10));
    expect(h.entries[19]).toEqual(entry(29, 29));
  });

  it("theTrendNamesTheValuesWithArrows", () => {
    const t = historyTrend(build(entry(0, 4), entry(40, 9), entry(80, 12)));
    expect(t).toContain("Infostealer 4 → 9 → 12");
    expect(
      t.startsWith("Trend over 3 checks, 2026-11-01 to 2027-01-20 (UTC): "),
    ).toBe(true);
    expect(t).toContain("Work 2 → 2 → 2");
  });

  it("oneCheckHasNoTrend", () => {
    expect(historyTrend(DOMAIN_HISTORY_EMPTY)).toBe("");
    expect(historyTrend(build(entry(0, 4)))).toBe("");
    expect(historyIsEmpty(DOMAIN_HISTORY_EMPTY)).toBe(true);
  });

  it("theTrendShowsAtMostTheLastSixChecks", () => {
    let h = DOMAIN_HISTORY_EMPTY;
    for (let i = 0; i < 10; i++) h = historyWith(h, entry(i, i));
    const t = historyTrend(h);
    expect(t).toContain("Infostealer 4 → 5 → 6 → 7 → 8 → 9");
    expect(t.startsWith("Trend over the last 6 of 10 checks")).toBe(true);
  });

  it("anOlderHistoryComesBeforeTheNewerOne", () => {
    const older = build(entry(0, 1), entry(1, 2));
    const newer = build(entry(2, 3));
    expect(historyThen(older, newer).entries).toEqual([
      entry(0, 1),
      entry(1, 2),
      entry(2, 3),
    ]);
  });

  it("an entry holds its numbers at zero or more", () => {
    const e = historyEntry(T, -1, -2, -3, -4, -5, -6, -7);
    expect([e.hosts, e.leaks, e.high, e.stealer, e.work, e.personal]).toEqual([
      0, 0, 0, 0, 0, 0,
    ]);
    expect(e.dbRecords).toBe(0);
  });
});
