import { describe, expect, it } from "vitest";

import {
  type Check,
  check,
  importantCount,
  type Limits,
  NONE_LEFT,
  restHosts,
  ResultStore,
} from "../../src/index";

// Ports the parts of Java RestCheckTest that the backend needs for "Check the N most important": the order of the hosts
// not checked yet and how many the hour allows. The line, the question and the text of the button are the page's
// The text parts of onlyForADomainThatWasCheckedAndHasFoundSubdomains, theQuestionSaysHowLongTheHourlyLimitMakesIt and
// theTextNamesTheCount are left to it.

function limits(
  maxHosts: number,
  hostsPerHour: number,
  hostsLeft?: number,
): Limits {
  return { maxHosts, hostsPerSec: 1.5, hostsPerHour, hostsLeft };
}

function checkOf(host: string): Check {
  return check({
    root: false,
    domain: host,
    hcCorpFound: 0,
    hcOriginFound: 0,
    dbEmailCount: 0,
    dbUrlCount: 0,
    stealerCount: 0,
    hcChecked: true,
  });
}

describe("rest check", () => {
  it("theMostImportantComeFirstThenHostsInScopeThenByName", () => {
    const store = new ResultStore();
    store.apply("example.com", checkOf("example.com"), 0);
    store.found(
      "example.com",
      [
        "blog.example.com",
        "a.example.com",
        "vpn.example.com",
        "dev.example.com",
        "mail.example.com",
        "z.example.com",
        "none.example.com",
      ],
      new Map([
        ["blog.example.com", 0],
        ["a.example.com", 0],
        ["vpn.example.com", 3],
        ["dev.example.com", 1],
        ["mail.example.com", 3],
        ["z.example.com", 0],
      ]),
    );
    const hosts = restHosts(
      store.domain("example.com"),
      (h) => h.startsWith("z.") || h.startsWith("mail."),
    );
    expect(hosts).toEqual([
      "mail.example.com",
      "vpn.example.com",
      "dev.example.com",
      "z.example.com",
      "a.example.com",
      "blog.example.com",
      "none.example.com",
    ]);
  });

  it("orderedKeepsOnlyHostsNotCheckedYet", () => {
    const store = new ResultStore();
    store.found(
      "example.com",
      ["a.example.com", "b.example.com"],
      new Map([["b.example.com", 3]]),
    );
    store.apply("example.com", checkOf("a.example.com"), 0);
    expect(restHosts(store.domain("example.com"), () => false)).toEqual([
      "b.example.com",
    ]);
  });

  it("theCountIsWhatTheHourAllowsAtMostMaxHosts", () => {
    expect(importantCount(limits(50, 300, 120), 612)).toBe(50);
    expect(importantCount(limits(50, 300, 40), 612)).toBe(40);
    expect(importantCount(limits(50, 300, 120), 7)).toBe(7);
    expect(importantCount(limits(50, 300, 0), 612)).toBe(0);
    // A key: no hourly limit and no hosts_left, so max_hosts rules.
    expect(importantCount(limits(400, 0), 612)).toBe(400);
    expect(importantCount(limits(50, 300), 612)).toBe(50);
    expect(importantCount(undefined, 612)).toBe(50);
    expect(importantCount(undefined, 3)).toBe(3);
    expect(NONE_LEFT).toBe(
      "Your address has no hosts left to check this hour. Try again later.",
    );
  });
});
