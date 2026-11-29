import { expect, it } from "vitest";

import {
  hostResult,
  isDefaultTriage,
  parseTriageStatus,
  ResultStore,
  triage,
  TRIAGE_NONE,
  TRIAGE_STATUSES,
  triageStatusCode,
  triageStatusLabel,
  withTriage,
} from "../../src/index";
import { check, FORM, T1, T2 } from "../support/store-samples";

it("theStatusesAreThoseOfOrganizerWithoutPostponed", () => {
  expect(TRIAGE_STATUSES.map(triageStatusLabel)).toEqual([
    "New",
    "In progress",
    "Done",
    "Ignored",
    "Reported",
  ]);
  expect(TRIAGE_NONE.status).toBe("NEW");
  expect(TRIAGE_NONE.note).toBe("");
  expect(isDefaultTriage(TRIAGE_NONE)).toBe(true);
});

it("aNoteIsCutAtFiveHundredCharactersAndTidied", () => {
  expect(triage("DONE", "x".repeat(900)).note).toHaveLength(500);
  // A pair of surrogates is never cut in half.
  const pairs = `a${"😀".repeat(300)}`;
  expect(triage("NEW", pairs).note).toHaveLength(499);
  expect(triage("NEW", "a\r\nb\tc\u0007\u0000").note).toBe("a\nb\tc");
  expect(triage("NEW", "  kept \n").note).toBe("kept");
  expect(triage("NEW", "  \n ")).toEqual(TRIAGE_NONE);
  expect(isDefaultTriage(triage("NEW", "n"))).toBe(false);
  expect(isDefaultTriage(triage("IGNORED", ""))).toBe(false);
});

it("aStatusIsFoundByItsCodeAndAnUnknownOneIsNew", () => {
  expect(parseTriageStatus("IN_PROGRESS")).toBe("IN_PROGRESS");
  expect(parseTriageStatus("LATER")).toBe("NEW");
  expect(parseTriageStatus(undefined)).toBe("NEW");
  expect(triageStatusCode("IN_PROGRESS")).toBe("in_progress");
});

it("aCheckKeepsTheTriageOfTheRow", () => {
  const s = new ResultStore();
  s.apply("example.com", check("a.example.com", true, 1), T1);
  s.triage(["a.example.com"], () => triage("REPORTED", "sent to the client"));
  const again = s.apply("example.com", check("a.example.com", true, 5), T2)!;
  expect(again.triage).toEqual(triage("REPORTED", "sent to the client"));
  expect(s.host("a.example.com")).toEqual(again);
});

it("aLoginPageAndAPriorityKeepTheTriage", () => {
  const s = new ResultStore();
  s.found("example.com", ["a.example.com"]);
  s.triage(["a.example.com"], () => triage("DONE", "n"));
  s.noteLogin("a.example.com", FORM);
  s.found("example.com", ["a.example.com"], new Map([["a.example.com", 3]]));
  expect(s.host("a.example.com")!.triage).toEqual(triage("DONE", "n"));
});

it("settingTheTriageTellsTheListenersAndSkipsUnknownHostsAndNoChange", () => {
  const s = new ResultStore();
  s.found("example.com", ["a.example.com", "b.example.com"]);
  const heard: ReadonlySet<string>[] = [];
  const triaged: ReadonlySet<string>[] = [];
  s.addDomainListener((d) => heard.push(d));
  s.addTriageListener((d) => triaged.push(d));
  expect(
    s.triage(["a.example.com", "gone.example.com"], (t) =>
      triage("IGNORED", t.note),
    ),
  ).toBe(1);
  expect(heard).toHaveLength(1);
  expect(triaged).toEqual([new Set(["example.com"])]);
  expect(s.host("a.example.com")!.triage.status).toBe("IGNORED");
  expect(s.host("b.example.com")!.triage.status).toBe("NEW");
  expect(s.triage(["a.example.com"], () => triage("IGNORED", ""))).toBe(0);
  expect(heard, "nothing changed, nothing heard").toHaveLength(1);
});

it("removingTheRowDropsTheTriage", () => {
  const s = new ResultStore();
  s.found("example.com", ["a.example.com"]);
  s.triage(["a.example.com"], () => triage("DONE", "n"));
  s.remove(["a.example.com"]);
  s.found("example.com", ["a.example.com"]);
  expect(s.host("a.example.com")!.triage).toEqual(TRIAGE_NONE);
});

it("aNewerImportedCheckKeepsTheTriageOfTheProject", () => {
  const s = new ResultStore();
  s.apply("example.com", check("a.example.com", true, 1), T1);
  s.triage(["a.example.com"], () => triage("IN_PROGRESS", "call them"));
  const newer = hostResult({
    host: "a.example.com",
    domain: "example.com",
    status: "CLEAN",
    checkedAt: T2,
  });
  expect(s.merge([newer]).updated).toBe(1);
  expect(s.host("a.example.com")!.triage).toEqual(
    triage("IN_PROGRESS", "call them"),
  );
  expect(newer.login).toBeUndefined();
});

it("aSavedTriageSurvivesACheckThatLandedWhileTheProjectLoaded", () => {
  const s = new ResultStore();
  s.apply("example.com", check("a.example.com", true, 1), T2);
  s.apply("example.com", check("b.example.com", true, 1), T2);
  s.triage(["b.example.com"], () => triage("IGNORED", "set during the load"));
  const a = withTriage(
    hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CLEAN",
      checkedAt: T1,
    }),
    triage("DONE", "saved"),
  );
  const b = withTriage(
    hostResult({
      host: "b.example.com",
      domain: "example.com",
      status: "CLEAN",
      checkedAt: T1,
    }),
    triage("REPORTED", "saved too"),
  );
  const heard: ReadonlySet<string>[] = [];
  s.addDomainListener((d) => heard.push(d));
  s.restore([a, b]);
  const live = s.host("a.example.com")!;
  expect(live.triage).toEqual(triage("DONE", "saved"));
  expect(live.checkedAt, "the newer live check stays").toBe(T2);
  expect(s.host("b.example.com")!.triage).toEqual(
    triage("IGNORED", "set during the load"),
  );
  expect(heard).toHaveLength(1);
});
