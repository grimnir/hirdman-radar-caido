import { expect, it } from "vitest";

import {
  isDefaultTriage,
  parseTriageStatus,
  triage,
  TRIAGE_NONE,
  TRIAGE_STATUSES,
  triageStatusCode,
  triageStatusLabel,
} from "../../src/index";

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

// not ported: aCheckKeepsTheTriageOfTheRow, aLoginPageAndAPriorityKeepTheTriage,
// settingTheTriageTellsTheListenersAndSkipsUnknownHostsAndNoChange, removingTheRowDropsTheTriage,
// aNewerImportedCheckKeepsTheTriageOfTheProject, aSavedTriageSurvivesACheckThatLandedWhileTheProjectLoaded:
// they exercise ResultStore, which a later task ports.
