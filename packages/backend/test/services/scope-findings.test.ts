/* eslint-disable compat/compat -- tests run in Node */
import {
  type Clock,
  finding,
  type FindingOptions,
  hostResult,
  type HostResult,
  type HostStatus,
} from "core";
import { describe, expect, it } from "vitest";

import { TestClock } from "../../../core/test/fakes/test-clock";
import { CaidoFindings } from "../../src/caido/findings";
import {
  GATHER_MS,
  ScopeFindings,
  scopeReport,
} from "../../src/services/scope-findings";
import { FakeFindingsSdk } from "../fakes/fake-findings-sdk";
import { P1, P2, setup } from "../storage/samples";

// Ports Java ScopeIssuesTest. Burp told the extension of every scope change on its own thread and the pass ran on an
// executor; here the wiring calls scopeChanged when the project's scope changes, and the gathering wait is the clock's.
//
// not ported: theSeedRunsOnTheExecutor (Burp executor plumbing: seed is async here, the caller does not wait on Caido)
// not ported: aRefusedPassDoesNotBlockLaterOnes (an executor that refuses work at unload; Caido has no unload event)

/** Java's row(host, status): one infostealer record, no findings, checked at the epoch. */
function row(host: string, status: HostStatus): HostResult {
  return hostResult({
    host,
    domain: "example.com",
    status,
    stealer: 1,
    checkedAt: 0,
  });
}

class Harness {
  readonly a = row("a.example.com", "CHECKED");
  readonly b = row("b.example.com", "CHECKED");
  readonly clean = row("c.example.com", "CLEAN");
  rows: HostResult[] = [this.a, this.b, this.clean];
  readonly reported: HostResult[][] = [];
  readonly errors: string[] = [];
  readonly causes: unknown[] = [];
  /** Base URLs in scope now. */
  readonly scope = new Set<string>();
  readonly asked: string[] = [];
  rowReads = 0;
  auto = true;
  includeOutOfScope = false;
  failure: Error | undefined;
  readonly delays: number[] = [];
  /** Runs the gathered pass at once, noting the wait, as Java's `later` did. */
  readonly now: Clock = {
    now: () => 0,
    sleep: (ms) => {
      this.delays.push(ms);
      return Promise.resolve();
    },
  };

  /** A clock that waits for the test to move it, noting each wait. */
  waiting(test: TestClock): Clock {
    return {
      now: () => test.now(),
      sleep: (ms, signal) => {
        this.delays.push(ms);
        return test.sleep(ms, signal);
      },
    };
  }

  make(
    clock: Clock = this.now,
    inScope: (url: string) => boolean = (url) => {
      this.asked.push(url);
      return this.scope.has(url);
    },
  ): ScopeFindings {
    return new ScopeFindings({
      rows: () => {
        this.rowReads++;
        return this.rows;
      },
      options: (): FindingOptions => ({
        auto: this.auto,
        includeOutOfScope: this.includeOutOfScope,
        lowest: "LOW",
      }),
      inScope,
      report: (all) => {
        if (this.failure !== undefined) return Promise.reject(this.failure);
        this.reported.push([...all]);
        return Promise.resolve(all.length);
      },
      log: (m, cause) => {
        this.errors.push(m);
        this.causes.push(cause);
      },
      clock,
    });
  }

  /** Seeded with a in scope and b out. */
  async seeded(): Promise<ScopeFindings> {
    this.scope.add("https://a.example.com/");
    const s = this.make();
    await s.seed();
    return s;
  }
}

describe("ScopeFindings", () => {
  it("aScopeChangeOffersOnlyRowsThatCameIntoScope", async () => {
    // Rows in scope before got their findings at their check; offering them again would bring back deleted ones.
    const h = new Harness();
    const s = await h.seeded();
    h.scope.add("https://b.example.com/");
    await s.scopeChanged();
    expect(h.reported).toEqual([[h.b]]);
    // Nothing came in: no findings are asked for.
    await s.scopeChanged();
    expect(h.reported).toHaveLength(1);
    // Out and in again counts as coming in.
    h.scope.delete("https://b.example.com/");
    await s.scopeChanged();
    h.scope.add("https://b.example.com/");
    await s.scopeChanged();
    expect(h.reported).toEqual([[h.b], [h.b]]);
  });

  it("onlyCheckedRowsAreAskedAboutScope", async () => {
    const h = new Harness();
    await (await h.seeded()).scopeChanged();
    expect(h.asked).toEqual([
      "https://a.example.com/",
      "https://b.example.com/",
      "https://a.example.com/",
      "https://b.example.com/",
    ]);
  });

  it("aRowCheckedAfterTheSeedCountsAsOutUntilSeenInScope", async () => {
    const h = new Harness();
    const s = await h.seeded();
    const d = row("d.example.com", "CHECKED");
    h.rows = [h.a, h.b, d];
    h.scope.add("https://d.example.com/");
    await s.scopeChanged();
    expect(h.reported).toEqual([[d]]);
  });

  it("withOutOfScopeHostsIncludedThereIsNoPassAtAll", async () => {
    // The default: every finding was created at the check, whatever the scope.
    const h = new Harness();
    const s = await h.seeded();
    h.rowReads = 0;
    h.asked.length = 0;
    h.includeOutOfScope = true;
    h.scope.add("https://b.example.com/");
    await s.scopeChanged();
    expect(h.delays).toEqual([]);
    expect(h.reported).toEqual([]);
    expect(h.rowReads).toBe(0);
    expect(h.asked).toEqual([]);
  });

  it("nothingWhenIssuesAreNotCreatedAutomatically", async () => {
    const h = new Harness();
    const s = await h.seeded();
    h.asked.length = 0;
    h.auto = false;
    h.scope.add("https://b.example.com/");
    await s.scopeChanged();
    expect(h.delays).toEqual([]);
    expect(h.reported).toEqual([]);
    expect(h.asked).toEqual([]);
  });

  it("aHostThatComesIntoScopeAfterOutOfScopeHostsAreExcludedGetsItsIssue", async () => {
    // The setting was on when the project opened, and turned off later.
    const h = new Harness();
    h.includeOutOfScope = true;
    const s = await h.seeded();
    h.includeOutOfScope = false;
    h.scope.add("https://b.example.com/");
    await s.scopeChanged();
    expect(h.reported).toEqual([[h.b]]);
  });

  it("aHostThatComesIntoScopeAfterAutomaticIssuesAreTurnedOnGetsItsIssue", async () => {
    const h = new Harness();
    h.auto = false;
    const s = await h.seeded();
    h.auto = true;
    h.scope.add("https://b.example.com/");
    await s.scopeChanged();
    expect(h.reported).toEqual([[h.b]]);
  });

  it("withoutASeedTheFirstPassOnlyNotesTheScope", async () => {
    // The setting was on when the project opened, so nothing was seeded: findings deleted in Caido stay deleted.
    const h = new Harness();
    const s = h.make();
    h.scope.add("https://a.example.com/");
    await s.scopeChanged();
    expect(h.reported).toEqual([]);
    h.scope.add("https://b.example.com/");
    await s.scopeChanged();
    expect(h.reported).toEqual([[h.b]]);
  });

  it("aBurstOfChangesWaitsASecondAndMakesOnePass", async () => {
    const h = new Harness();
    const test = new TestClock(0);
    h.scope.add("https://a.example.com/");
    const s = h.make(h.waiting(test));
    await s.seed();
    h.scope.add("https://b.example.com/");
    for (let i = 0; i < 20; i++) void s.scopeChanged();
    expect(h.delays).toEqual([GATHER_MS]);
    expect(GATHER_MS).toBe(1000);
    await test.advance(GATHER_MS - 1);
    expect(h.reported).toEqual([]);
    await test.advance(1);
    expect(h.reported).toEqual([[h.b]]);
    void s.scopeChanged();
    expect(h.delays).toHaveLength(2);
  });

  it("changesWhileAPassWaitsMakeOnePass", async () => {
    const h = new Harness();
    const test = new TestClock(0);
    h.scope.add("https://a.example.com/");
    const s = h.make(h.waiting(test));
    await s.seed();
    h.scope.add("https://b.example.com/");
    void s.scopeChanged();
    void s.scopeChanged();
    void s.scopeChanged();
    expect(h.delays).toHaveLength(1);
    await test.advance(GATHER_MS);
    expect(h.reported).toHaveLength(1);
    void s.scopeChanged();
    expect(h.delays).toHaveLength(2);
  });

  it("aFailedPassIsLoggedAndTheNextChangeRunsAgain", async () => {
    const h = new Harness();
    const failure = new Error("Caido busy");
    h.failure = failure;
    const s = await h.seeded();
    h.scope.add("https://b.example.com/");
    await s.scopeChanged();
    expect(h.errors).toEqual([
      "Hirdman Radar: findings after a scope change could not be created",
    ]);
    expect(h.causes[0]).toBe(failure);
    h.failure = undefined;
    await s.scopeChanged();
    // Rows of a failed pass are offered again.
    expect(h.reported).toEqual([[h.b]]);
  });

  it("aScopeErrorCountsAsOutOfScope", async () => {
    const h = new Harness();
    const s = h.make(h.now, () => {
      throw new Error("scope broke");
    });
    await s.seed();
    await s.scopeChanged();
    expect(h.reported).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  it("the rows that came into scope get their findings in the project", async () => {
    const s = await setup();
    const caido = new FakeFindingsSdk(P1);
    const findings = new CaidoFindings(
      caido.sdk,
      s.repo,
      { currentId: () => Promise.resolve(caido.current) },
      (m) => s.logs.push(m),
    );
    const report = scopeReport(findings, P1, () => ({
      auto: true,
      includeOutOfScope: false,
      lowest: "LOW",
    }));
    const r = hostResult({
      host: "b.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 3,
      findings: [
        finding({
          kind: "stealer_logs",
          severity: "high",
          confidence: "tentative",
          name: "Host found in infostealer logs",
          detail: "<p>d</p>",
          background: "<p>b</p>",
          remediation: "<p>r</p>",
        }),
      ],
      checkedAt: 0,
    });
    // In scope now, so planned as in scope although out-of-scope hosts are excluded.
    expect(await report([r])).toBe(1);
    expect(caido.titles()).toEqual([
      "Hirdman Radar: Host found in infostealer logs",
    ]);
    // Another project is open: the finding waits for this one and counts as asked for.
    caido.current = P2;
    expect(await report([{ ...r, host: "d.example.com" }])).toBe(1);
    expect(await s.repo.findings.pending(P1)).toHaveLength(1);
  });
});
