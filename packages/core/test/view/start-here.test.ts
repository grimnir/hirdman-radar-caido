import { describe, expect, it } from "vitest";

import {
  type BreachSource,
  copyCsv,
  type Finding,
  ResultStore,
} from "../../src/index";
import {
  checked as checkHost,
  D,
  hostsOf,
  leak,
  type MarksOf,
  NOW,
  shown,
  sources,
  views,
} from "../support/view-samples";

const FORTI = {
  kind: "KNOWN_PATH",
  label: "FortiGate SSL VPN",
  path: "/remote/login",
} as const;

function setup(): {
  store: ResultStore;
  checked: (
    host: string,
    stealer: number,
    work: number,
    personal: number,
    breach: string | undefined,
    ...findings: Finding[]
  ) => void;
} {
  const store = new ResultStore();
  return {
    store,
    checked: (host, stealer, work, personal, breach, ...findings) => {
      const s: readonly BreachSource[] =
        breach === undefined ? [] : sources(breach);
      checkHost(store, host, stealer, work, personal, 0, 0, findings, s, NOW);
    },
  };
}

function startOf(store: ResultStore, host: string, marks?: MarksOf): string {
  return views(store.domain(D), marks).find((v) => v.host === host)!.cells
    .Start;
}

describe("start here", () => {
  // The column is now named "Start" and comes first (owner decision), so the Java column name and index are not asserted.
  it("theColumnIsNamedStartHereAndSitsBesideHost", () => {
    const { store, checked } = setup();
    checked("a.example.com", 0, 0, 0, undefined);
    const [v] = views(store.domain(D));
    expect(Object.keys(v!.cells)[0]).toBe("Start");
    expect(typeof v!.sort.Start).toBe("number");
  });

  it("rowsAreOrderedByBandThenRiskThenHost", () => {
    const { store, checked } = setup();
    checked("clean.example.com", 0, 0, 0, undefined);
    checked("p3-medium.example.com", 0, 0, 2, undefined, leak("medium"));
    checked("p3-high.example.com", 0, 0, 1, undefined, leak("high"));
    checked("vpn.example.com", 12, 1, 0, undefined, leak("high"));
    checked("a-p3-high.example.com", 0, 1, 0, undefined, leak("high"));
    store.noteLogin("vpn.example.com", FORTI);
    const rows = shown(store);
    expect(hostsOf(rows)).toEqual([
      "vpn.example.com",
      "a-p3-high.example.com",
      "p3-high.example.com",
      "p3-medium.example.com",
      "clean.example.com",
    ]);
    const start = (h: string): string =>
      rows.find((r) => r.host === h)!.cells.Start;
    expect(start("vpn.example.com")).toBe("P1");
    expect(start("a-p3-high.example.com")).toBe("P3");
    expect(start("clean.example.com")).toBe("P4");
  });

  it("aStrongHostOutOfScopeSortsAfterTheHostsInScopeAndKeepsItsBand", () => {
    const { store, checked } = setup();
    checked("vpn.example.com", 12, 5, 0, undefined, leak("high"));
    store.noteLogin("vpn.example.com", FORTI);
    checked("quiet.example.com", 0, 0, 0, undefined);
    const marks: MarksOf = (h) => ({ inScope: !h.startsWith("vpn") });
    const rows = shown(store, "ALL", "", { marks, scopeSet: true });
    expect(hostsOf(rows)).toEqual(["quiet.example.com", "vpn.example.com"]);
    expect(rows[1]!.cells.Start).toBe("P1");
    expect(rows[1]!.cells.Scope).toBe("out");
  });

  it("withoutAScopeTheOrderIsByStartHereAndTheScopeCellIsEmpty", () => {
    const { store, checked } = setup();
    checked("vpn.example.com", 12, 5, 0, undefined, leak("high"));
    checked("quiet.example.com", 0, 0, 0, undefined);
    checked("mail.example.com", 0, 0, 0, undefined);
    // The marks still carry a scope (a stale cache), but none is selected: scopeSet decides.
    const marks: MarksOf = (h) => ({ inScope: !h.startsWith("vpn") });
    const rows = shown(store, "ALL", "", { marks, scopeSet: false });
    expect(hostsOf(rows)).toEqual([
      "vpn.example.com",
      "mail.example.com",
      "quiet.example.com",
    ]);
    expect(rows.map((r) => r.cells.Scope)).toEqual(["", "", ""]);
    expect(new Set(rows.map((r) => r.sort.Scope)).size).toBe(1);
    expect(rows[0]!.tooltip.Start).not.toContain("Out of Caido's scope");
    expect(
      hostsOf(shown(store, "IN_SCOPE", "", { marks, scopeSet: false })),
    ).toHaveLength(3);
    expect(
      hostsOf(shown(store, "ALL", "scope:out", { marks, scopeSet: false })),
    ).toHaveLength(0);
    // With a scope the same marks decide.
    const scoped = shown(store, "ALL", "", { marks, scopeSet: true });
    expect(hostsOf(scoped)).toEqual([
      "mail.example.com",
      "quiet.example.com",
      "vpn.example.com",
    ]);
    expect(scoped.map((r) => r.cells.Scope)).toEqual(["in", "in", "out"]);
  });

  it("serverPriorityThreeAddsTwoPoints", () => {
    const { store, checked } = setup();
    store.found(
      D,
      ["remote.example.com", "blog.example.com"],
      new Map([
        ["remote.example.com", 3],
        ["blog.example.com", 2],
      ]),
    );
    checked("remote.example.com", 0, 1, 0, undefined, leak("high"));
    checked("blog.example.com", 0, 1, 0, undefined, leak("high"));
    // Work 2 + priority 2 = P2, Work 2 alone = P3.
    expect(startOf(store, "remote.example.com")).toBe("P2");
    expect(startOf(store, "blog.example.com")).toBe("P3");
  });

  it("aBreachWithinTwelveMonthsAddsAPointByTheClock", () => {
    const { store, checked } = setup();
    checked("fresh.example.com", 0, 0, 1, "2026-01", leak("medium"));
    checked("old.example.com", 0, 0, 1, "2020-01", leak("medium"));
    const tip = (nowMs: number, host: string): string =>
      views(store.domain(D), undefined, nowMs).find((v) => v.host === host)!
        .tooltip.Start!;
    // Host logins 1 + recent 1 = 2 points: still P3, so look at the reasons.
    expect(tip(NOW, "fresh.example.com")).toContain(
      "breach in the last 12 months",
    );
    expect(tip(NOW, "old.example.com")).not.toContain("breach in the last");
    const later = Date.parse("2028-06-01T00:00:00Z");
    expect(tip(later, "fresh.example.com")).not.toContain("breach in the last");
  });

  it("theTooltipListsTheReasonsAndNamesAnOutOfScopeHost", () => {
    const { store, checked } = setup();
    checked("vpn.example.com", 12, 1, 0, undefined, leak("high"));
    store.noteLogin("vpn.example.com", FORTI);
    expect(
      views(store.domain(D), () => ({ inScope: true }))[0]!.tooltip.Start,
    ).toBe(
      "P1: login page seen: FortiGate SSL VPN, 12 infostealer records, 1 work email record",
    );
    expect(
      views(store.domain(D), () => ({ inScope: false }))[0]!.tooltip.Start,
    ).toBe(
      "P1: login page seen: FortiGate SSL VPN, 12 infostealer records, 1 work email record. Out of Caido's scope, so listed after the" +
        " hosts in scope.",
    );
  });

  it("aHostWithNothingToGoOnSaysSo", () => {
    const { store, checked } = setup();
    checked("quiet.example.com", 0, 0, 0, undefined);
    expect(views(store.domain(D))[0]!.tooltip.Start).toBe(
      "P4: nothing in the results points here yet",
    );
  });

  it("theCopiedCsvStaysAsItWas", () => {
    const { store, checked } = setup();
    checked("a.example.com", 1, 0, 0, undefined, leak("high"));
    expect(
      copyCsv(views(store.domain(D))).startsWith(
        "Host,Risk,Scope,Type,Infostealer,Work,Host logins,DB records,Change,Latest breach,Login page,Status\n",
      ),
    ).toBe(true);
  });
});
