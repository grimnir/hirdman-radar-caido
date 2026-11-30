import { describe, expect, it } from "vitest";

import {
  SCOPE_HOSTS_LEFT_OUT,
  SCOPE_MAX_HOSTS,
  SCOPE_MAX_REQUESTS,
  type ScopeCheckPlan,
  scopeCheckPlan,
  scopeLeftOutText,
} from "../../src/index";

// Ports the plan of Java ScopeCheckTest: which in-scope hosts "Check in-scope hosts" sends, which it skips as checked in
// the last day and how many internal names it never sends. The question and the "nothing to check" line are the
// page's (Task 26): the text parts of internalNamesAreCountedAndNotSent, theQuestionGivesTheCountsAndWhatTheHourAllows
// and nothingToCheckSaysWhy are left to it.

const NOW = Date.parse("2026-11-17T12:00:00Z");
const HOUR = 3_600_000;

function plan(
  hosts: readonly string[],
  checked: ReadonlyMap<string, number>,
): ScopeCheckPlan {
  return scopeCheckPlan(hosts, "radar.example.com", (h) => checked.get(h), NOW);
}

describe("scope check", () => {
  it("skipsIpsBadNamesTheServerAndHostsCheckedInTheLastDay", () => {
    const c = plan(
      [
        "a.example.com",
        "A.example.com",
        "10.0.0.1",
        "radar.example.com",
        "old.example.com",
        "new.example.com",
        "bad_host!",
      ],
      new Map([
        ["old.example.com", NOW - 25 * HOUR],
        ["new.example.com", NOW - 2 * HOUR],
      ]),
    );
    expect(c.hosts).toEqual(["a.example.com", "old.example.com"]);
    expect(c.recent).toBe(1);
    expect(c.internal).toBe(0);
  });

  it("internalNamesAreCountedAndNotSent", () => {
    const c = plan(
      [
        "a.example.com",
        "srv01.corp.local",
        "SRV01.corp.local",
        "jira.internal",
        "10.0.0.1",
      ],
      new Map(),
    );
    expect(c.hosts).toEqual(["a.example.com"]);
    expect(c.internal).toBe(2);
  });

  it("aPlanWithoutHostsIsEmpty", () => {
    expect(plan([], new Map()).hosts).toEqual([]);
    expect(
      scopeCheckPlan(["a.example.com"], undefined, () => undefined, NOW).hosts,
    ).toEqual(["a.example.com"]);
  });
});

describe("scope check caps", () => {
  it("says what a capped check left out, and that checked hosts let the next one go on", () => {
    expect(scopeLeftOutText(["hosts"])).toBe(SCOPE_HOSTS_LEFT_OUT);
    expect(SCOPE_HOSTS_LEFT_OUT).toBe(
      "Only the first 10,000 hosts are listed. Hosts checked in the last 24 h are skipped, so the next check of in-scope hosts goes on with the rest.",
    );
    expect(scopeLeftOutText(["requests"])).toBe(
      "Only the first 50,000 requests of HTTP History were read; hosts seen only in later requests are not listed.",
    );
    expect(scopeLeftOutText(["requests", "hosts"])).toBe(
      `${scopeLeftOutText(["requests"])} ${SCOPE_HOSTS_LEFT_OUT}`,
    );
    expect(SCOPE_MAX_HOSTS).toBe(10_000);
    expect(SCOPE_MAX_REQUESTS).toBe(50_000);
  });
});
