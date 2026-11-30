import { describe, expect, it } from "vitest";

import {
  breachSource,
  COLUMNS,
  dbText,
  leaksOutOfScope,
  check as makeCheck,
  previousText,
  type ResultStore,
  type RowView,
  rowView,
  SHOW_FILTERS,
  showFilterLabel,
  statusText,
  ResultStore as Store,
  triage,
  triageText,
} from "../../src/index";
import {
  checked as checkHost,
  D,
  hostsOf,
  leak,
  type MarksOf,
  notChecked,
  shown,
  views,
} from "../support/view-samples";

const OWA = {
  kind: "KNOWN_PATH",
  label: "Outlook on the web",
  path: "/owa/",
} as const;
const FORTI = {
  kind: "KNOWN_PATH",
  label: "FortiGate SSL VPN",
  path: "/remote/login",
} as const;

function byHost(rows: readonly RowView[], host: string): RowView {
  return rows.find((v) => v.host === host)!;
}

function viewOf(store: ResultStore, marks?: MarksOf): RowView[] {
  return views(store.domain(D), marks);
}

describe("columns", () => {
  it("aRowSeenInResponsesSaysSoInItsStatusUntilItIsChecked", () => {
    const store = new Store();
    store.foundSeen(D, ["sso.example.com"]);
    const marks: MarksOf = (h) => ({ seen: store.seenInResponses(h) });
    expect(byHost(viewOf(store, marks), "sso.example.com").cells.Status).toBe(
      "Not checked yet (seen in responses)",
    );
    checkHost(store, "sso.example.com", 1, 0, 0, 0, 0);
    expect(byHost(viewOf(store, marks), "sso.example.com").cells.Status).toBe(
      "Checked (nothing found)",
    );
  });

  // not ported: theCardLineAddsTheTrendAndTheTopSourcesOnTheirOwnLines and aDomainWithNoCardHistoryOrSourcesHasNoCardLine
  // test the model's card text from the store; the card, history and source texts have their own tests.

  it("columnsAreTheSpecOnes", () => {
    expect([...COLUMNS]).toEqual([
      "Start",
      "Host",
      "Type",
      "Risk",
      "Scope",
      "Infostealer",
      "Work",
      "Host logins",
      "DB",
      "Change",
      "Latest breach",
      "Login page",
      "Findings",
      "Traffic",
      "Triage",
      "Status",
    ]);
    const v = viewOf(new Store());
    expect(v).toEqual([]);
    const store = new Store();
    checkHost(store, "a.example.com", 0, 0, 0, 0, 0);
    const [row] = viewOf(store);
    expect(Object.keys(row!.cells)).toEqual([...COLUMNS]);
    expect(Object.keys(row!.sort)).toEqual([...COLUMNS]);
  });

  it("sortsByRiskThenHost", () => {
    const store = new Store();
    checkHost(store, "c.example.com", 0, 0, 0, 0, 0);
    checkHost(store, "d.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    checkHost(store, "a.example.com", 0, 0, 2, 0, 0, [leak("medium")]);
    checkHost(store, "b.example.com", 4, 0, 0, 0, 0, [leak("high")]);
    const rows = shown(store);
    expect(hostsOf(rows)).toEqual([
      "b.example.com",
      "d.example.com",
      "a.example.com",
      "c.example.com",
    ]);
    expect(rows[0]!.risk).toBe("HIGH");
    expect(rows[0]!.cells.Risk).toBe("High");
    expect(rows[3]!.risk).toBe("NONE");
    expect(rows[3]!.cells.Risk).toBe("");
    expect(rows[0]!.sort.Risk).toBeGreaterThan(rows[2]!.sort.Risk as number);
  });

  it("notCheckedShowsBlankCounts", () => {
    const store = new Store();
    notChecked(store, "old.example.com");
    store.found(D, ["new.example.com"]);
    checkHost(store, "vpn.example.com", 12, 3, 40, 5, 2, [leak("high")]);
    const rows = shown(store);
    expect(hostsOf(rows)).toEqual([
      "vpn.example.com",
      "new.example.com",
      "old.example.com",
    ]);
    for (const col of ["Infostealer", "Work", "Host logins", "DB"] as const) {
      expect(rows[1]!.cells[col]).toBe("");
      expect(rows[2]!.cells[col]).toBe("");
      expect(rows[1]!.sort[col]).toBe(-1);
    }
    expect(rows[1]!.cells.Status).toBe("Not checked yet");
    expect(rows[2]!.cells.Status).toBe("Check failed");
    expect(rows[0]!.cells.Infostealer).toBe("12");
    expect(rows[0]!.cells.Work).toBe("3");
    expect(rows[0]!.cells["Host logins"]).toBe("40");
    expect(rows[0]!.cells.DB).toBe("7");
    expect(rows[0]!.sort.Infostealer).toBe(12);
    expect(rows[0]!.sort.DB).toBe(7);
    expect(rows[0]!.cells.Status).toBe("Checked (leaks found)");
  });

  it("filtersWork", () => {
    const store = new Store();
    checkHost(store, "a.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    checkHost(store, "b.example.com", 0, 0, 0, 0, 0);
    notChecked(store, "c.example.com");
    const marks: MarksOf = (h) => ({
      inScope: h === "a.example.com" || h === "c.example.com",
    });
    const hosts = (f: Parameters<typeof shown>[1]): string[] =>
      hostsOf(shown(store, f, "", { marks, scopeSet: true }));
    const all = shown(store, "ALL", "", { marks, scopeSet: true });
    expect(all).toHaveLength(3);
    expect(all[0]!.cells.Scope).toBe("in");
    // Hosts out of scope come after those in scope.
    expect(all[2]!.cells.Scope).toBe("out");
    expect(hosts("WITH_LEAKS")).toEqual(["a.example.com"]);
    expect(hosts("FAILED")).toEqual(["c.example.com"]);
    expect(hosts("NOT_CHECKED_YET")).toEqual([]);
    store.found(D, ["d.example.com"]);
    expect(hosts("NOT_CHECKED_YET")).toEqual(["d.example.com"]);
    expect(hosts("IN_SCOPE")).toEqual(["a.example.com", "c.example.com"]);
    expect(hosts("ALL")).toHaveLength(4);
  });

  it("loginPageWithLeaksKeepsHostsWorthAuthTesting", () => {
    const store = new Store();
    checkHost(store, "a.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    checkHost(store, "b.example.com", 0, 0, 0, 0, 0);
    checkHost(store, "c.example.com", 0, 0, 3, 0, 0, [leak("medium")]);
    store.found(D, ["d.example.com"]);
    store.noteLogin("a.example.com", OWA);
    store.noteLogin("b.example.com", OWA);
    store.noteLogin("d.example.com", OWA);
    expect(hostsOf(shown(store, "LOGIN_WITH_LEAKS"))).toEqual([
      "a.example.com",
    ]);
  });

  it("filterLabelsAreTheSpecOnes", () => {
    expect(SHOW_FILTERS.map(showFilterLabel)).toEqual([
      "All",
      "With leaks",
      "Login page + leaks",
      "New since last check",
      "Not checked yet",
      "Check failed",
      "In scope",
      "Leaks + Caido findings",
      "Leaks, no traffic yet",
      "Breach in last 6 months",
      "Breach in last 12 months",
      "Breach in last 24 months",
      "Checked more than 7 days ago",
      "Not triaged",
    ]);
  });

  // not ported: summaryCountsLeaksAndUnchecked and summaryOmitsZeroNotCheckedAndSaysOneHost test the summary line,
  // which is StatusText.summary (see status-text.test.ts).

  it("theStatusTipSaysWhenTheHostWasChecked", () => {
    const store = new Store();
    const at = Date.parse("2026-11-18T11:05:00Z");
    checkHost(store, "a.example.com", 1, 0, 0, 0, 0, [leak("high")], [], at);
    checkHost(store, "b.example.com", 0, 0, 0, 0, 0, [], [], at);
    notChecked(store, "c.example.com", at);
    store.found(D, ["d.example.com"]);
    const rows = viewOf(store);
    const tip = (h: string): string | undefined =>
      byHost(rows, h).tooltip.Status;
    expect(tip("a.example.com")).toBe("Checked 2026-11-18 11:05 UTC");
    expect(tip("b.example.com")).toBe("Checked 2026-11-18 11:05 UTC");
    expect(tip("c.example.com")).toBe("Last tried 2026-11-18 11:05 UTC");
    expect(tip("d.example.com")).toBeUndefined();
    expect(statusText(store.host("d.example.com")!)).toBeUndefined();
  });

  // not ported: showsOnlyTheChosenDomainAndFollowsTheStore, scopeIsAskedOncePerHostUntilItIsForgotten and
  // aFailedReAskAfterAScopeChangeAsksEveryHostAgain test the model reading the store and asking Burp's scope; the
  // backend fills marks.inScope from the scope selected in Caido.
  // not ported: rowsGiveHostsCsvAndNotChecked, csvQuotesCellsAndDefusesFormulas and theCopiedCsvHasTheOriginalColumnsOnly
  // test the Swing table's clipboard CSV; the CSV export is Task 11.

  it("aRowsLoginPageIsItsLabel", () => {
    const store = new Store();
    checkHost(store, "vpn.example.com", 12, 3, 40, 5, 2, [leak("high")]);
    notChecked(store, "old.example.com");
    store.noteLogin("vpn.example.com", FORTI);
    const rows = viewOf(store);
    expect(byHost(rows, "vpn.example.com").cells["Login page"]).toBe(
      "FortiGate SSL VPN",
    );
    expect(byHost(rows, "old.example.com").cells["Login page"]).toBe("");
    expect(byHost(rows, "vpn.example.com").cells.Change).toBe("new");
  });

  it("theTriageColumnShowsTheStatusAndTheNoteIsItsTooltip", () => {
    const store = new Store();
    checkHost(store, "a.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    checkHost(store, "b.example.com", 0, 0, 0, 0, 0);
    store.triage(["a.example.com"], () =>
      triage("IN_PROGRESS", "Call the owner.\nTwice."),
    );
    const rows = viewOf(store);
    const a = byHost(rows, "a.example.com");
    const b = byHost(rows, "b.example.com");
    expect(a.cells.Triage).toBe("In progress");
    expect(b.cells.Triage).toBe("New");
    expect(a.tooltip.Triage).toBe("Note: Call the owner.\nTwice.");
    expect(b.tooltip.Triage).toBeUndefined();
    expect(COLUMNS.indexOf("Triage") + 1).toBe(COLUMNS.indexOf("Status"));
    expect(COLUMNS.at(-1)).toBe("Status");
  });

  it("aNoteThatLooksLikeHtmlIsNeverATooltipStart", () => {
    const store = new Store();
    checkHost(store, "a.example.com", 0, 0, 0, 0, 0);
    store.triage(["a.example.com"], () => triage("DONE", "<html><b>x</b>"));
    expect(triageText(store.host("a.example.com")!)!.startsWith("<html>")).toBe(
      false,
    );
  });

  it("theNotTriagedFilterKeepsTheHostsThatAreStillNew", () => {
    const store = new Store();
    for (const h of ["a", "b", "c"]) {
      checkHost(store, `${h}.example.com`, 0, 0, 0, 0, 0);
    }
    store.triage(["a.example.com"], () => triage("IGNORED", ""));
    store.triage(["b.example.com"], () => triage("NEW", "only a note"));
    expect(hostsOf(shown(store, "NOT_TRIAGED"))).toEqual([
      "b.example.com",
      "c.example.com",
    ]);
    store.triage(["c.example.com"], () => triage("DONE", ""));
    expect(hostsOf(shown(store, "NOT_TRIAGED"))).toEqual(["b.example.com"]);
  });

  // not ported: cellsAreReadOnly checks Swing's isCellEditable; a RowView has no editing.

  it("latestBreachAndItsSourcesAreShown", () => {
    const store = new Store();
    store.apply(
      D,
      makeCheck({
        root: false,
        domain: "vpn.example.com",
        hcCorpFound: 3,
        stealerCount: 1,
        hcChecked: true,
        findings: [leak("high")],
        breachSources: [
          breachSource("Stealer Logs", "2024-03", 12),
          breachSource("<html><img src=x>", "2012", 3),
          breachSource("No date", undefined, 1),
        ],
      }),
      0,
    );
    checkHost(store, "clean.example.com", 0, 0, 0, 0, 0);
    notChecked(store, "old.example.com");
    const rows = shown(store);
    expect(hostsOf(rows)).toEqual([
      "vpn.example.com",
      "clean.example.com",
      "old.example.com",
    ]);
    expect(rows[0]!.cells["Latest breach"]).toBe("2024-03");
    expect(rows[1]!.cells["Latest breach"]).toBe("");
    expect(rows[2]!.cells["Latest breach"]).toBe("");
    expect(rows[0]!.sort["Latest breach"]).toBe("2024-03");
    expect(rows[0]!.tooltip["Latest breach"]).toContain(
      "Breach sources: Stealer Logs 12 (2024-03); <html><img src=x> 3 (2012); No date 1 (no date). Newer leaks may exist: not every record is dated.",
    );
  });

  it("countsHostsWithLeaksOutOfScopeOverTheWholeDomain", () => {
    const store = new Store();
    checkHost(store, "a.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    checkHost(store, "b.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    checkHost(store, "c.example.com", 0, 0, 0, 0, 0);
    notChecked(store, "d.example.com");
    const marks: MarksOf = (h) => ({ inScope: h === "a.example.com" });
    const rows = viewOf(store, marks);
    expect(leaksOutOfScope(rows)).toBe(1);
    expect(leaksOutOfScope(viewOf(store))).toBe(0);
  });

  // not ported: anUnchangedRefreshFiresNothing counts Swing TableModelEvents.

  it("theChangeColumnComparesWithThePreviousCheck", () => {
    const store = new Store();
    checkHost(store, "a.example.com", 3, 0, 1, 0, 0, [leak("high")]);
    checkHost(store, "b.example.com", 0, 0, 0, 0, 0);
    notChecked(store, "c.example.com");
    checkHost(
      store,
      "a.example.com",
      15,
      0,
      1,
      0,
      0,
      [leak("high")],
      [],
      60_000,
    );
    const rows = shown(store);
    expect(hostsOf(rows)).toEqual([
      "a.example.com",
      "b.example.com",
      "c.example.com",
    ]);
    expect(rows[0]!.cells.Change).toBe("Infostealer +12");
    expect(rows[1]!.cells.Change).toBe("");
    expect(rows[2]!.cells.Change).toBe("");
    expect(rows[0]!.tooltip.Change).toBe(
      "Previous check 1970-01-01 00:00 UTC: Infostealer 3, Work 0, Host logins 1, DB records 0.",
    );
    expect(rows[1]!.tooltip.Change).toBe("First check of this host.");
    expect(rows[2]!.tooltip.Change).toBeUndefined();
  });

  it("newSinceLastCheckShowsRisesAndFirstChecksWithLeaks", () => {
    const store = new Store();
    for (const h of ["up", "down", "same"]) {
      checkHost(store, `${h}.example.com`, 3, 0, 0, 0, 0, [leak("high")]);
    }
    checkHost(store, "clean.example.com", 0, 0, 0, 0, 0);
    const later = 60_000;
    checkHost(
      store,
      "up.example.com",
      4,
      0,
      0,
      0,
      0,
      [leak("high")],
      [],
      later,
    );
    checkHost(
      store,
      "down.example.com",
      1,
      0,
      0,
      0,
      0,
      [leak("high")],
      [],
      later,
    );
    checkHost(
      store,
      "same.example.com",
      3,
      0,
      0,
      0,
      0,
      [leak("high")],
      [],
      later,
    );
    checkHost(store, "clean.example.com", 0, 0, 0, 0, 0, [], [], later);
    checkHost(store, "first.example.com", 2, 0, 0, 0, 0, [leak("high")]);
    expect(hostsOf(shown(store, "NEW_SINCE_LAST_CHECK"))).toEqual([
      "first.example.com",
      "up.example.com",
    ]);
  });

  it("theDbCellOfADomainScanRootSaysItCountsTheWholeDomain", () => {
    const store = new Store();
    store.apply(
      D,
      makeCheck({
        root: true,
        domain: D,
        dbEmailCount: 100,
        dbUrlCount: 20,
        hcChecked: true,
        findings: [leak("low")],
      }),
      0,
    );
    checkHost(store, `a.${D}`, 0, 0, 0, 5, 0, [leak("low")]);
    const rows = viewOf(store);
    expect(byHost(rows, D).tooltip.DB).toBe(
      "DB records for the domain and all its subdomains.",
    );
    expect(byHost(rows, `a.${D}`).tooltip.DB).toBeUndefined();
    expect(dbText(store.host(`a.${D}`)!)).toBeUndefined();
  });

  it("thePreviousTooltipSaysWhenDbRecordsAreNotCompared", () => {
    const store = new Store();
    store.apply(
      D,
      makeCheck({
        root: true,
        domain: D,
        dbEmailCount: 100,
        dbUrlCount: 20,
        hcChecked: true,
        findings: [leak("low")],
      }),
      0,
    );
    checkHost(store, D, 0, 0, 0, 5, 0, [leak("low")], [], 60_000);
    const tip = previousText(store.host(D)!)!;
    expect(tip).toContain(
      "DB records are not compared: they were counted for the whole domain then and for the host alone now.",
    );
    expect(byHost(viewOf(store), D).tooltip.Change).toBe(tip);
  });

  it("theTypeColumnNamesTheServersPriorityAndIsEmptyWithoutOne", () => {
    const store = new Store();
    store.found(
      D,
      [`vpn.${D}`, `dev.${D}`, `crm.${D}`, `blog.${D}`, `x.${D}`],
      new Map([
        [`vpn.${D}`, 3],
        [`crm.${D}`, 2],
        [`dev.${D}`, 1],
        [`blog.${D}`, 0],
      ]),
    );
    const types = Object.fromEntries(
      viewOf(store).map((v) => [v.host, v.cells.Type]),
    );
    expect(types).toEqual({
      [`vpn.${D}`]: "Remote access",
      [`crm.${D}`]: "Business systems",
      [`dev.${D}`]: "API/dev",
      [`blog.${D}`]: "Other",
      [`x.${D}`]: "",
    });
    expect(COLUMNS[2]).toBe("Type");
  });

  it("findingsAndTrafficShowWhenKnownAndStayBlankOtherwise", () => {
    const store = new Store();
    for (const h of ["a", "b", "c"]) {
      checkHost(store, `${h}.example.com`, 1, 0, 0, 0, 0, [leak("high")]);
    }
    const marks: MarksOf = (h) =>
      h === "a.example.com"
        ? { findings: 3, traffic: true }
        : h === "b.example.com"
          ? { findings: 0, traffic: false }
          : {};
    const rows = shown(store, "ALL", "", { marks });
    expect(rows.map((r) => r.cells.Findings)).toEqual(["3", "0", ""]);
    expect(rows.map((r) => r.cells.Traffic)).toEqual(["yes", "no", ""]);
    expect(rows.map((r) => r.sort.Findings)).toEqual([3, 0, -1]);
    expect(rows.map((r) => r.sort.Traffic)).toEqual([1, 0, -1]);
  });

  it("theLeaksAndCaidoFindingsFilterNeedsBothAndTheLeaksNoTrafficFilterNeedsKnownNoTraffic", () => {
    const store = new Store();
    for (const h of ["a", "b", "c"]) {
      checkHost(store, `${h}.example.com`, 1, 0, 0, 0, 0, [leak("high")]);
    }
    checkHost(store, "d.example.com", 0, 0, 0, 0, 0);
    const traffic = new Map<string, boolean>([
      ["a.example.com", true],
      ["b.example.com", false],
      ["d.example.com", false],
    ]);
    const findings = new Map<string, number>([
      ["a.example.com", 2],
      ["b.example.com", 0],
      ["d.example.com", 5],
    ]);
    const marks: MarksOf = (h) => ({
      findings: findings.get(h),
      traffic: traffic.get(h),
    });
    const hosts = (f: Parameters<typeof shown>[1]): string[] =>
      hostsOf(shown(store, f, "", { marks }));
    expect(hosts("CAIDO_FINDINGS")).toEqual(["a.example.com"]);
    expect(hosts("NO_TRAFFIC")).toEqual(["b.example.com"]);
    traffic.set("b.example.com", true);
    expect(hosts("NO_TRAFFIC")).toEqual([]);
  });

  it("withoutMarksNothingIsKnown", () => {
    const store = new Store();
    checkHost(store, "a.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    const [v] = viewOf(store);
    expect(v!.cells.Findings).toBe("");
    expect(v!.cells.Traffic).toBe("");
    expect(v!.cells.Scope).toBe("");
    expect(hostsOf(shown(store, "NO_TRAFFIC"))).toEqual([]);
    expect(hostsOf(shown(store, "CAIDO_FINDINGS"))).toEqual([]);
    expect(
      rowView(store.host("a.example.com")!, {}, 0).tooltip.Start,
    ).toBeDefined();
  });

  // not ported: theMarksAreToldWhichDomainIsShownAndWhenItGrows tests HostMarks.shown, the model's callback to Burp;
  // the backend reads Caido's facts on its own schedule.
  // not ported: all of ResultsTableScopeTest (theEventThreadNeverAsksBurpsScope, theOldAnswerStaysUntilTheNewOneArrives,
  // theOutOfScopeCountFollowsTheNewMap, aNewHostAsksOnlyForItself, anOldAnswerAfterForgetScopeLeadsToANewAsk,
  // aTaskDroppedOnCloseLeavesTheOldValues, aRowsScopeAfterADomainSwitchIsThatDomains): they test the Swing model asking
  // Burp's scope on a background executor and swapping the answer in on the event thread. Here the scope arrives as
  // marks.inScope; the Scope cell and the order are tested above and in start-here.test.ts.
});
