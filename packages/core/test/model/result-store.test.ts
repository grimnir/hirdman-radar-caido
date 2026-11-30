import { describe, expect, it } from "vitest";

import {
  type BreachSource,
  breachSource,
  check,
  DOMAIN_HISTORY_EMPTY,
  hasLeaks,
  historyEntry,
  type HistoryEntry,
  historyIsEmpty,
  historyWith,
  hostChecked,
  hostResult,
  type HostResult,
  hostRisk,
  hostStatusLabel,
  latestBreach,
  previous,
  PREVIOUS_FIRST,
  ResultStore,
  riskLabel,
  riskOf,
  withPrevious,
} from "../../src/index";
import {
  finding,
  FORM,
  check as hostCheck,
  T1,
  T2,
  VPN,
} from "../support/store-samples";

function src(
  name: string | undefined,
  date: string | undefined,
  count: number,
): BreachSource {
  return breachSource(name, date, count);
}

function hostsOf(rows: readonly HostResult[]): string[] {
  return rows.map((r) => r.host);
}

describe("result store", () => {
  it("theServersCheckTimeAndReplayAreKept", () => {
    const s = new ResultStore();
    const replayed = check({
      root: false,
      domain: "vpn.example.com",
      hcChecked: true,
      scannedAt: "2026-11-17T08:30:00Z",
      replayed: true,
    });
    const r = s.apply("example.com", replayed, T2)!;
    expect(r.checkedAt).toBe(Date.parse("2026-11-17T08:30:00Z"));
    expect(r.replayed).toBe(true);
    s.noteLogin("vpn.example.com", FORM);
    expect(s.host("vpn.example.com")!.replayed).toBe(true);
    const fresh = s.apply(
      "example.com",
      hostCheck("vpn.example.com", true, 0),
      T2,
    )!;
    expect(fresh.checkedAt).toBe(T2);
    expect(fresh.replayed).toBe(false);
  });

  it("aLoginPageIsNotedOnKnownHostsAndOnlyImproves", () => {
    const s = new ResultStore();
    let changes = 0;
    const noted: HostResult[] = [];
    s.addListener(() => changes++);
    s.addLoginListener((r) => noted.push(r));
    expect(s.noteLogin("vpn.example.com", FORM)).toBe(false);
    s.found("example.com", ["vpn.example.com"]);
    expect(s.noteLogin("VPN.example.com", FORM)).toBe(true);
    expect(s.noteLogin("vpn.example.com", FORM)).toBe(false);
    expect(s.noteLogin("vpn.example.com", VPN)).toBe(true);
    expect(s.noteLogin("vpn.example.com", FORM)).toBe(false);
    expect(s.host("vpn.example.com")!.login).toEqual(VPN);
    expect(noted.map((r) => r.login)).toEqual([FORM, VPN]);
    expect(changes).toBe(3);
    s.apply(
      "example.com",
      hostCheck("vpn.example.com", true, 1, finding("stealer", "high")),
      T1,
    );
    expect(
      s.host("vpn.example.com")!.login,
      "a new check keeps the login page",
    ).toEqual(VPN);
  });

  it("negativeCountsBecomeZeroAndHugeSumsStopAtTheTop", () => {
    const s = new ResultStore();
    const neg = s.apply(
      "example.com",
      check({
        root: false,
        domain: "a.example.com",
        hcCorpFound: -3,
        hcOriginFound: -4,
        dbEmailCount: -5,
        dbUrlCount: -6,
        stealerCount: -7,
        hcChecked: true,
        findings: [finding("stealer", "high")],
      }),
      T1,
    )!;
    expect([neg.stealer, neg.work, neg.personal]).toEqual([0, 0, 0]);
    expect(neg.dbRecords).toBe(0);
    // Java stops at Long.MAX_VALUE; JS numbers stop at the largest safe integer.
    const huge = s.apply(
      "example.com",
      check({
        root: false,
        domain: "b.example.com",
        hcCorpFound: 1,
        hcOriginFound: 1,
        dbEmailCount: Number.MAX_SAFE_INTEGER,
        dbUrlCount: Number.MAX_SAFE_INTEGER,
        stealerCount: 1,
        hcChecked: true,
        findings: [finding("stealer", "high")],
      }),
      T1,
    )!;
    expect(huge.dbRecords).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("domainListenersHearWhichDomainsChanged", () => {
    const s = new ResultStore();
    const heard: ReadonlySet<string>[] = [];
    s.addDomainListener((d) => heard.push(d));
    s.found("example.com", ["a.example.com"]);
    s.apply("example.org", hostCheck("x.example.org", true, 0), T1);
    s.noteLogin("a.example.com", FORM);
    s.remove(["a.example.com", "x.example.org"]);
    s.remove(["gone.example.com"]);
    expect(heard).toEqual([
      new Set(["example.com"]),
      new Set(["example.org"]),
      new Set(["example.com"]),
      new Set(["example.com", "example.org"]),
    ]);
  });

  // not ported: the lock half of peekReadsARowWithoutTheLock (a second thread reads while the store is locked); JS has
  // one thread and no lock.
  it("peekReadsARowByItsLowerCasedName", () => {
    const s = new ResultStore();
    s.found("example.com", ["vpn.example.com"]);
    expect(s.peek("VPN.Example.COM")!.host).toBe("vpn.example.com");
    expect(s.peek("vpn.example.com.")).toBeDefined();
    expect(s.peek("other.example.com")).toBeUndefined();
    expect(s.peek(undefined)).toBeUndefined();
    s.remove(["vpn.example.com"]);
    expect(s.peek("vpn.example.com")).toBeUndefined();
  });

  it("checkedHostKeepsCountsAndFindings", () => {
    const s = new ResultStore();
    const r = s.apply(
      "example.com",
      hostCheck("vpn.example.com", true, 12, finding("stealer_logs", "high")),
      T1,
    )!;
    expect(r).toEqual(
      withPrevious(
        hostResult({
          host: "vpn.example.com",
          domain: "example.com",
          status: "CHECKED",
          stealer: 12,
          work: 3,
          personal: 40,
          dbRecords: 7,
          findings: [finding("stealer_logs", "high")],
          checkedAt: T1,
        }),
        PREVIOUS_FIRST,
      ),
    );
    expect(hostRisk(r)).toBe("HIGH");
    expect(hasLeaks(r)).toBe(true);
    expect(s.domain("example.com")).toEqual([r]);
    expect(s.host("VPN.example.com")).toEqual(r);
  });

  it("checkListenersGetTheNewRow", () => {
    const s = new ResultStore();
    const rows: HostResult[] = [];
    s.addCheckListener((r) => rows.push(r));
    const r = s.apply(
      "example.com",
      hostCheck("vpn.example.com", true, 1, finding("stealer_logs", "high")),
      T1,
    )!;
    s.apply("example.com", hostCheck("_bad.example.com", true, 1), T1);
    expect(rows).toEqual([r]);
  });

  it("foundListenersGetOnlyNewHosts", () => {
    const s = new ResultStore();
    const found: string[][] = [];
    s.addFoundListener((h) => found.push([...h]));
    s.apply("example.com", hostCheck("a.example.com", true, 0), T1);
    s.found("example.com", ["a.example.com", "B.example.com", "10.0.0.1"]);
    s.found("example.com", ["b.example.com"]);
    expect(found).toEqual([["b.example.com"]]);
  });

  it("notCheckedNeverClean", () => {
    const s = new ResultStore();
    const r = s.apply(
      "example.com",
      hostCheck(
        "a.example.com",
        undefined,
        9,
        finding("breached_db_records", "low"),
      ),
      T1,
    )!;
    expect(r.status).toBe("NOT_CHECKED");
    expect(r.findings).toEqual([]);
    expect(hasLeaks(r)).toBe(false);
    expect(r.stealer).toBe(0);
    expect(r.dbRecords).toBe(0);
    expect(hostRisk(r)).toBe("NONE");
    expect(hostStatusLabel(r.status)).toBe("Check failed");
  });

  it("checkedWithoutFindingsIsClean", () => {
    const s = new ResultStore();
    const r = s.apply("example.com", hostCheck("a.example.com", true, 0), T1)!;
    expect(r.status).toBe("CLEAN");
    expect(hostStatusLabel(r.status)).toBe("Checked (nothing found)");
    expect(hasLeaks(r)).toBe(false);
    expect(hostChecked(r)).toBe(true);
  });

  it("riskIsHighestSeverity", () => {
    expect(
      riskOf([
        finding("personal_accounts", "medium"),
        finding("breached_db_records", "low"),
      ]),
    ).toBe("MEDIUM");
    expect(riskLabel("MEDIUM")).toBe("Medium");
    expect(riskOf([finding("x", "low"), finding("y", "HIGH")])).toBe("HIGH");
    expect(riskOf([finding("x", "info")])).toBe("NONE");
    expect(riskLabel("NONE")).toBe("");
  });

  it("recheckUpdatesRowInPlace", () => {
    const s = new ResultStore();
    s.apply(
      "example.com",
      hostCheck("vpn.example.com", true, 12, finding("stealer_logs", "high")),
      T1,
    );
    s.apply("example.org", hostCheck("vpn.example.com", true, 0), T2);
    expect(s.domains()).toEqual(["example.com"]);
    const rows = s.domain("example.com");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("CLEAN");
    expect(rows[0]!.checkedAt).toBe(T2);
    expect(s.domain("example.org")).toEqual([]);
  });

  it("foundDoesNotDowngradeChecked", () => {
    const s = new ResultStore();
    s.apply(
      "example.com",
      hostCheck("vpn.example.com", true, 12, finding("stealer_logs", "high")),
      T1,
    );
    s.found("example.com", ["vpn.example.com", "Blog.Example.com"]);
    expect(s.host("vpn.example.com")!.status).toBe("CHECKED");
    const blog = s.host("blog.example.com")!;
    expect(blog.status).toBe("FOUND");
    expect(hostStatusLabel(blog.status)).toBe("Not checked yet");
    expect(blog.checkedAt).toBeUndefined();
    expect(hostsOf(s.domain("example.com"))).toEqual([
      "vpn.example.com",
      "blog.example.com",
    ]);
  });

  it("badHostNeverEntersStore", () => {
    const s = new ResultStore();
    expect(
      s.apply("example.com", hostCheck("<x>.example.com", true, 1), T1),
    ).toBeUndefined();
    s.found("example.com", ["a b.example.com", "10.0.0.1"]);
    s.found("<b>", ["ok.example.com"]);
    expect(s.all()).toEqual([]);
    expect(s.domains()).toEqual([]);
  });

  it("removeDropsRows", () => {
    const s = new ResultStore();
    s.found("example.com", ["a.example.com", "b.example.com"]);
    s.remove(["A.example.com"]);
    expect(hostsOf(s.all())).toEqual(["b.example.com"]);
    s.remove(["b.example.com"]);
    expect(s.domains()).toEqual([]);
  });

  it("listenersHearEveryChange", () => {
    const s = new ResultStore();
    let calls = 0;
    s.addListener(() => calls++);
    s.found("example.com", ["a.example.com"]);
    s.apply("example.com", hostCheck("a.example.com", true, 0), T1);
    s.remove(["a.example.com"]);
    expect(calls).toBe(3);
    s.found("example.com", ["bad host"]);
    expect(calls).toBe(3);
  });

  it("aListenerCanBeRemovedAgain", () => {
    const s = new ResultStore();
    let calls = 0;
    const off = s.addListener(() => calls++);
    s.found("example.com", ["a.example.com"]);
    off();
    s.found("example.com", ["b.example.com"]);
    expect(calls).toBe(1);
  });

  it("checkKeepsBreachSourcesAndTheLatestBreach", () => {
    const s = new ResultStore();
    const c = check({
      root: false,
      domain: "vpn.example.com",
      hcCorpFound: 3,
      hcOriginFound: 40,
      dbEmailCount: 5,
      dbUrlCount: 2,
      stealerCount: 12,
      hcChecked: true,
      findings: [finding("stealer_logs", "high")],
      breachSources: [
        src("A", "2012", 3),
        src("B", "2024-03-15", 9),
        src("C", undefined, 1),
        src("D", "2021-06", 2),
      ],
    });
    const r = s.apply("example.com", c, T1)!;
    expect(r.sources).toHaveLength(4);
    expect(latestBreach(r)).toBe("2024-03-15");
    expect(
      latestBreach(
        s.apply("example.com", hostCheck("a.example.com", true, 0), T1)!,
      ),
    ).toBeUndefined();
  });

  it("sourcesWithoutANameAreDroppedAndTenAreKept", () => {
    const many: (BreachSource | undefined)[] = [
      undefined,
      src(undefined, "2020", 1),
      src("", "2020", 1),
    ];
    for (let i = 0; i < 15; i++) many.push(src(`S${i}`, undefined, i));
    const r = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CHECKED",
      checkedAt: T1,
      sources: many,
    });
    expect(r.sources).toHaveLength(10);
    expect(r.sources[0]!.name).toBe("S0");
  });

  it("lastCheckedIsTheTimeOfASuccessfulCheckOnly", () => {
    const s = new ResultStore();
    s.apply("example.com", hostCheck("a.example.com", true, 0), T1);
    s.apply("example.com", hostCheck("b.example.com", undefined, 0), T1);
    s.found("example.com", ["c.example.com"]);
    expect(s.lastChecked("A.example.com")).toBe(T1);
    expect(s.lastChecked("b.example.com")).toBeUndefined();
    expect(s.lastChecked("c.example.com")).toBeUndefined();
    expect(s.lastChecked("d.example.com")).toBeUndefined();
  });

  it("domainListsItsRowsInStoreOrderWhateverWasAddedOrRemoved", () => {
    const s = new ResultStore();
    // The same generator as Java's Random(7) is not needed: any fixed sequence checks the invariant.
    let seed = 7;
    const next = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor(seed / 65_536) % n;
    };
    const domains = ["a.example.org", "b.example.org", "c.example.org"];
    for (let step = 0; step < 2000; step++) {
      const d = domains[next(3)]!;
      const h = `h${next(40)}.${d}`;
      switch (next(4)) {
        case 0:
          s.found(d, [h, `x${next(5)}.${d}`]);
          break;
        case 1:
          s.apply(d, hostCheck(h, true, next(3)), T1);
          break;
        case 2:
          s.remove([h, `X${next(5)}.${d}`]);
          break;
        default:
          s.apply(domains[next(3)], hostCheck(h, true, 0), T2);
      }
      for (const x of domains) {
        expect(s.domain(x), `step ${step}`).toEqual(
          s.all().filter((r) => r.domain === x),
        );
      }
    }
    expect(s.domain("none.example")).toEqual([]);
    expect(s.domain(undefined)).toEqual([]);
  });

  // The Java test loads a project file twice listing a host; the rows reach the store through put in the same order.
  it("aSavedHostListedTwiceKeepsItsLastDomain", () => {
    const s = new ResultStore();
    for (const [host, domain] of [
      ["a.example.com", "example.com"],
      ["b.example.com", "example.com"],
      ["x.a.example.com", "a.example.com"],
      ["a.example.com", "a.example.com"],
    ] as const) {
      s.put(hostResult({ host, domain, status: "CLEAN" }));
    }
    expect(hostsOf(s.domain("example.com"))).toEqual(["b.example.com"]);
    expect(hostsOf(s.domain("a.example.com"))).toEqual([
      "x.a.example.com",
      "a.example.com",
    ]);
    expect(s.domain("a.example.com")).toEqual(
      s.all().filter((r) => r.domain === "a.example.com"),
    );
  });

  it("restoredRowsGoUnderTheRowsAlreadyThere", () => {
    const saved = new ResultStore();
    saved.apply("example.com", hostCheck("a.example.com", true, 1), T1);
    saved.found("example.com", ["b.example.com"]);
    saved.found("example.org", ["moved.example.org"]);
    const s = new ResultStore();
    s.apply("example.com", hostCheck("a.example.com", true, 7), T2);
    s.found("example.com", ["moved.example.org"]);
    let changes = 0;
    const domains: ReadonlySet<string>[] = [];
    let checks = 0;
    s.addListener(() => changes++);
    s.addDomainListener((d) => domains.push(d));
    s.addCheckListener(() => checks++);
    s.addFoundListener(() => checks++);
    s.restore(saved.all());
    expect(s.host("a.example.com")!.stealer, "the row in memory is newer").toBe(
      7,
    );
    expect(s.host("b.example.com")).toBeDefined();
    expect(s.host("moved.example.org")!.domain).toBe("example.com");
    expect(changes, "the table hears once").toBe(1);
    expect(checks, "nothing was checked or found").toBe(0);
    // example.org's saved block still holds the host the store now keeps under example.com: it is saved again.
    expect(domains).toEqual([new Set(["example.org"])]);
  });

  it("restoreStopsAtTheRowLimit", () => {
    const saved = new ResultStore();
    saved.found("example.com", [
      "a.example.com",
      "b.example.com",
      "c.example.com",
    ]);
    const s = new ResultStore();
    s.found("example.org", ["x.example.org"]);
    s.restore(saved.all(), 3);
    expect(s.all()).toHaveLength(3);
  });

  it("restoringNothingIsSilent", () => {
    const s = new ResultStore();
    let changes = 0;
    s.addListener(() => changes++);
    s.restore([]);
    expect(changes).toBe(0);
  });

  it("domainsAreFoundWithoutTheLockAndRowsSeenInResponsesAreMarked", () => {
    const s = new ResultStore();
    expect(s.hasDomain("example.com")).toBe(false);
    expect(s.hasDomains()).toBe(false);
    s.found("example.com", ["a.example.com"]);
    expect(s.hasDomain("example.com")).toBe(true);
    expect(s.hasDomains()).toBe(true);
    expect(s.seenInResponses("a.example.com")).toBe(false);
    const added = s.foundSeen("example.com", [
      "A.example.com",
      "sso.example.com",
      "SSO.example.com",
    ]);
    expect(added, "an existing row is left alone and unmarked").toEqual([
      "sso.example.com",
    ]);
    expect(s.seenInResponses("sso.example.com")).toBe(true);
    expect(s.seenInResponses("a.example.com")).toBe(false);
    expect(s.host("sso.example.com")!.status).toBe("FOUND");
    s.remove(["sso.example.com"]);
    expect(s.seenInResponses("sso.example.com")).toBe(false);
    s.remove(["a.example.com"]);
    expect(s.hasDomain("example.com"), "a domain without rows is gone").toBe(
      false,
    );
  });

  it("aMarkedRowTellsTheFoundListenersLikeAnyOther", () => {
    const s = new ResultStore();
    const heard: string[][] = [];
    let changes = 0;
    s.addFoundListener((h) => heard.push([...h]));
    s.addListener(() => changes++);
    s.foundSeen("example.com", ["sso.example.com", "not a host"]);
    expect(heard).toEqual([["sso.example.com"]]);
    expect(changes).toBe(1);
    expect(s.foundSeen("example.com", ["sso.example.com"])).toEqual([]);
    expect(changes).toBe(1);
  });

  it("aCheckedRowKeepsNoMarkAndAMarkedRowThatIsCheckedLosesIt", () => {
    const s = new ResultStore();
    s.foundSeen("example.com", ["sso.example.com"]);
    s.apply("example.com", hostCheck("sso.example.com", true, 0), T1);
    expect(
      s.seenInResponses("sso.example.com"),
      "the mark is for rows not checked yet",
    ).toBe(false);
  });

  it("aRecordedCheckKeepsTheTotalsAndEqualTotalsOnlyMoveTheDate", () => {
    const s = new ResultStore();
    let changes = 0;
    s.addListener(() => changes++);
    s.apply(
      "example.com",
      hostCheck("vpn.example.com", true, 4, finding("stealer", "high")),
      T1,
    );
    const before = changes;
    s.recordCheck("example.com", T1);
    expect(changes).toBe(before + 1);
    s.recordCheck("example.com", T2);
    const e = s.history("example.com").entries;
    expect(e).toHaveLength(1);
    expect(e[0]!.at).toBe(T2);
    expect(e[0]!.stealer).toBe(4);
    expect(e[0]!.high).toBe(1);
    s.apply(
      "example.com",
      hostCheck("vpn.example.com", true, 9, finding("stealer", "high")),
      T2,
    );
    s.recordCheck("example.com", T2);
    expect(s.history("example.com").entries).toHaveLength(2);
  });

  it("aDomainWithoutACheckedRowGetsNoHistoryAndAGoneDomainLosesIt", () => {
    const s = new ResultStore();
    s.found("example.com", ["a.example.com"]);
    s.recordCheck("example.com", T1);
    expect(historyIsEmpty(s.history("example.com"))).toBe(true);
    s.apply("example.com", hostCheck("a.example.com", true, 1), T1);
    s.recordCheck("example.com", T1);
    expect(historyIsEmpty(s.history("example.com"))).toBe(false);
    s.remove(["a.example.com"]);
    expect(historyIsEmpty(s.history("example.com"))).toBe(true);
  });

  it("savedHistoryComesBeforeTheChecksMadeWhileLoading", () => {
    const s = new ResultStore();
    s.apply("example.com", hostCheck("a.example.com", true, 5), T2);
    s.recordCheck("example.com", T2);
    const savedEntry: HistoryEntry = historyEntry(T1, 1, 1, 0, 1, 0, 0, 0);
    const saved = historyWith(DOMAIN_HISTORY_EMPTY, savedEntry);
    s.restoreHistories(new Map([["example.com", saved]]));
    const e = s.history("example.com").entries;
    expect(e).toHaveLength(2);
    expect(e[0]!.at).toBe(T1);
    expect(e[1]!.at).toBe(T2);
  });

  it("previous of a first check is shared", () => {
    expect(previous(0, 0, 0, 0, undefined)).toEqual(PREVIOUS_FIRST);
  });
});

describe("a throwing listener", () => {
  function wired(options?: ConstructorParameters<typeof ResultStore>[0]) {
    const s = new ResultStore(options);
    const ran: string[] = [];
    s.addListener(() => {
      ran.push("change1");
      throw new Error("boom");
    });
    s.addListener(() => ran.push("change2"));
    s.addDomainListener(() => ran.push("domain"));
    s.addCheckListener(() => ran.push("check"));
    return { s, ran };
  }

  it("doesNotStopTheOtherListenersAndTheHandlerGetsTheError", () => {
    const errors: unknown[] = [];
    const { s, ran } = wired({ onListenerError: (e) => errors.push(e) });
    const r = s.apply("example.com", hostCheck("a.example.com", true, 0), T1);
    expect(r).toBeDefined();
    expect(ran).toEqual(["change1", "change2", "domain", "check"]);
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe("boom");
    expect(s.host("a.example.com")).toEqual(r);
  });

  it("withoutAHandlerTheCallThrowsAfterEveryListenerRanAndTheRowIsStored", () => {
    const { s, ran } = wired();
    expect(() =>
      s.apply("example.com", hostCheck("a.example.com", true, 0), T1),
    ).toThrow("boom");
    expect(ran).toEqual(["change1", "change2", "domain", "check"]);
    expect(s.host("a.example.com")).toBeDefined();
  });

  it("isIsolatedInTheOtherListenerKindsToo", () => {
    const errors: unknown[] = [];
    const s = new ResultStore({ onListenerError: (e) => errors.push(e) });
    const ran: string[] = [];
    s.addFoundListener(() => {
      throw new Error("f");
    });
    s.addFoundListener(() => ran.push("found2"));
    s.addLoginListener(() => {
      throw new Error("l");
    });
    s.addTriageListener(() => {
      throw new Error("t");
    });
    s.addTriageListener(() => ran.push("triage2"));
    s.found("example.com", ["a.example.com"]);
    s.noteLogin("a.example.com", FORM);
    s.triage(["a.example.com"], (t) => ({ ...t, status: "DONE" }));
    expect(ran).toEqual(["found2", "triage2"]);
    expect(errors.map((e) => (e as Error).message)).toEqual(["f", "l", "t"]);
  });

  it("getsACopyOfTheTriagedDomains", () => {
    const s = new ResultStore();
    s.found("example.com", ["a.example.com"]);
    const seen: ReadonlySet<string>[] = [];
    s.addTriageListener((d) => seen.push(d));
    s.addDomainListener((d) => seen.push(d));
    s.triage(["a.example.com"], (t) => ({ ...t, status: "DONE" }));
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toBe(seen[1]);
  });
});
