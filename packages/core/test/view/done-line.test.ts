import { describe, expect, it } from "vitest";

import {
  breachSource,
  DoneLine,
  doneLineText,
  type HostResult,
  hostResult,
  importantText,
  type Job,
  type JobKind,
  type JobState,
  type LoginPage,
  ResultStore,
} from "../../src/index";
import { testJob } from "../fakes/test-jobs";
import { checked, D, leak } from "../support/view-samples";

const PASSWORD: LoginPage = {
  kind: "PASSWORD_FORM",
  label: "Password form",
  path: "/login",
};

function job(
  kind: JobKind,
  state: JobState,
  status: string,
  domain: string | undefined = "example.com",
): Job {
  return testJob(kind, domain, [], state, status);
}

function host(
  name: string,
  status: HostResult["status"],
  leaks: boolean,
  login: boolean,
): HostResult {
  return hostResult({
    host: name,
    domain: "example.com",
    status,
    findings: leaks ? [leak("high")] : [],
    checkedAt: status === "FOUND" ? undefined : 0,
    login: login ? PASSWORD : undefined,
  });
}

const all = (n: number): number => n;

describe("done line", () => {
  const store = new ResultStore();
  const rowsOf = (d: string): HostResult[] => store.domain(d);

  function fresh(): DoneLine {
    return new DoneLine();
  }

  it("aFinishedDomainCheckStaysUntilClosed", () => {
    const s = new ResultStore();
    checked(s, "a.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    checked(s, "b.example.com", 0, 0, 0, 0, 0);
    checked(s, "c.example.com", 0, 0, 0, 0, 0);
    const line = fresh();
    const running = job("FIND_AND_CHECK", "RUNNING", "Checking");
    line.show([running], (d) => s.domain(d));
    expect(line.visible).toBe(false);
    running.update("DONE", "Done");
    line.show([running], (d) => s.domain(d));
    expect(line.visible).toBe(true);
    expect(line.text).toBe("Done: example.com, 1 of 3 hosts with leaks.");
    // The job leaving the strip does not take the line with it.
    line.show([], (d) => s.domain(d));
    expect(line.visible).toBe(true);
    line.close();
    expect(line.visible).toBe(false);
    line.show([running], (d) => s.domain(d));
    expect(line.visible).toBe(false);
  });

  it("otherJobsAndFailuresShowNothing", () => {
    const line = fresh();
    line.show(
      [
        job("FIND_SUBDOMAINS", "DONE", "Done"),
        testJob("CHECK_HOSTS", undefined, ["a.example.com"], "DONE", "Done"),
        job("FIND_AND_CHECK", "FAILED", "Failed"),
      ],
      rowsOf,
    );
    expect(line.visible).toBe(false);
    expect(doneLineText("example.com", 0, 1)).toBe(
      "Done: example.com, 0 of 1 host with leaks.",
    );
  });

  it("aSavedScanShowsItsLineAndAFreshCheckButton", () => {
    const line = fresh();
    const status =
      "Saved scan from 2026-11-18, nothing was checked now. 3 hosts, 1 with leaks.";
    const saved = job("SAVED_SCAN", "DONE", status);
    expect(line.fresh).toBeUndefined();
    line.show([saved], rowsOf);
    expect(line.visible).toBe(true);
    expect(line.text).toBe(status);
    expect(line.fresh?.label).toBe("Fresh check");
    expect(line.fresh?.action).toBe("fresh-check");
    expect(line.fresh?.domain).toBe("example.com");
    expect(line.fresh?.tip).toContain(
      "Hosts checked in the last 24 h are not sent again",
    );
    expect(line.fresh?.tip).not.toContain("\u2014");
  });

  it("noSavedScanOffersTheNormalCheck", () => {
    const line = fresh();
    const none = job(
      "SAVED_SCAN",
      "DONE",
      "No saved scan of example.com in the last 7 days. Nothing was checked.",
    );
    line.show([none], rowsOf);
    expect(line.text).toBe(
      "No saved scan of example.com in the last 7 days. Nothing was checked.",
    );
    expect(line.fresh?.label).toBe("Find and check");
  });

  it("aDomainCheckAfterASavedScanTakesTheFreshButtonAway", () => {
    const line = fresh();
    const saved = job(
      "SAVED_SCAN",
      "DONE",
      "Saved scan, nothing was checked now.",
    );
    line.show([saved], rowsOf);
    expect(line.fresh).toBeDefined();
    const check = job("FIND_AND_CHECK", "DONE", "Done");
    line.show([saved, check], rowsOf);
    expect(line.fresh).toBeUndefined();
  });

  it("aFailedSavedScanShowsNothing", () => {
    const line = fresh();
    line.show([job("SAVED_SCAN", "FAILED", "Failed")], rowsOf);
    expect(line.visible).toBe(false);
  });

  const labels = (line: DoneLine): string[] => line.links.map((l) => l.label);

  it("aFinishedCheckOffersUpToThreeActionsWhereTheDataCallsForThem", () => {
    const line = fresh();
    const rows = [
      host("a.example.com", "CHECKED", true, true),
      host("b.example.com", "CHECKED", true, true),
      host("c.example.com", "CLEAN", false, true),
      host("d.example.com", "FOUND", false, false),
      host("e.example.com", "FOUND", false, false),
      host("f.example.com", "FOUND", false, false),
    ];
    const j = job("FIND_AND_CHECK", "DONE", "Done");
    j.silentSources = 1;
    line.show([j], () => rows, all);
    expect(labels(line)).toEqual([
      "2 with login pages: show",
      "3 not checked: check the 3 most important",
      "1 source didn't answer: find again with Rescan",
    ]);
    expect(line.links.map((l) => [l.action, l.domain, l.count])).toEqual([
      ["show-login-leaks", "example.com", undefined],
      ["check-top", "example.com", 3],
      ["rescan-domain", "example.com", undefined],
    ]);
  });

  it("anActionThatHasNothingToDoIsNotOffered", () => {
    const line = fresh();
    line.show(
      [job("FIND_AND_CHECK", "DONE", "Done")],
      () => [host("a.example.com", "CHECKED", true, false)],
      all,
    );
    expect(labels(line)).toEqual([]);
    expect(line.hasLinks).toBe(false);
  });

  it("theCheckActionIsOnlyOfferedWhenAllTheHostsFitWhatIsLeft", () => {
    const line = fresh();
    const rows = [
      host("d.example.com", "FOUND", false, false),
      host("e.example.com", "FOUND", false, false),
    ];
    line.show(
      [job("FIND_AND_CHECK", "DONE", "Done")],
      () => rows,
      () => 0,
    );
    expect(labels(line)).toEqual([]);
    line.show(
      [job("FIND_AND_CHECK", "DONE", "Done")],
      () => rows,
      () => 1,
    );
    expect(labels(line)).toEqual([]);
    line.show([job("FIND_AND_CHECK", "DONE", "Done")], () => rows, all);
    expect(labels(line)).toEqual(["2 not checked: check the 2 most important"]);
  });

  it("singularWordsAndANewJobReplaceTheActions", () => {
    const line = fresh();
    const one = job("FIND_AND_CHECK", "DONE", "Done");
    one.silentSources = 2;
    line.show(
      [one],
      () => [
        host("a.example.com", "CHECKED", true, true),
        host("d.example.com", "FOUND", false, false),
      ],
      all,
    );
    expect(labels(line)).toEqual([
      "1 with a login page: show",
      "1 not checked: check the most important",
      "2 sources didn't answer: find again with Rescan",
    ]);
    line.show(
      [one, job("FIND_AND_CHECK", "DONE", "Done")],
      () => [host("a.example.com", "CLEAN", false, false)],
      all,
    );
    expect(labels(line)).toEqual([]);
  });

  it("theSendingLinkGoesOnlyWhenTheTabSaysItQueuedAJob", () => {
    const line = fresh();
    line.show(
      [job("FIND_AND_CHECK", "DONE", "Done")],
      () => [host("d.example.com", "FOUND", false, false)],
      all,
    );
    expect(line.links).toHaveLength(1);
    // A refused send leaves the link: nothing here removes it but importantQueued.
    expect(line.links).toHaveLength(1);
    line.importantQueued();
    expect(line.links).toEqual([]);
  });

  it("theFindAgainLinkStaysAfterAnImportantQueued", () => {
    const line = fresh();
    const j = job("FIND_AND_CHECK", "DONE", "Done");
    j.silentSources = 1;
    line.show([j], () => [], all);
    line.importantQueued();
    expect(line.links).toHaveLength(1);
  });

  it("aClickedActionGoesAndAClosedLineKeepsNone", () => {
    const line = fresh();
    line.show(
      [job("FIND_AND_CHECK", "DONE", "Done")],
      () => [host("a.example.com", "CHECKED", true, true)],
      all,
    );
    line.close();
    expect(line.visible).toBe(false);
    line.show([job("SAVED_SCAN", "DONE", "Saved scan.")], () => [], all);
    expect(labels(line)).toEqual([]);
  });

  it("theImportantTextNamesTheCount", () => {
    expect(importantText(0)).toBe("Check the most important");
    expect(importantText(1)).toBe("Check the most important");
    expect(importantText(7)).toBe("Check the 7 most important");
  });

  it("usesTheRowsOfTheStoreForTheCounts", () => {
    const s = new ResultStore();
    checked(
      s,
      "a.example.com",
      1,
      0,
      0,
      0,
      0,
      [leak("high")],
      [breachSource("S", undefined, 1)],
    );
    const line = fresh();
    line.show([job("FIND_AND_CHECK", "DONE", "Done")], (d) => s.domain(d));
    expect(line.text).toBe(`Done: ${D}, 1 of 1 host with leaks.`);
  });
});
