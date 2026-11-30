import { describe, expect, it } from "vitest";

import {
  changeText,
  detectLoginPage,
  hostWithoutCounts,
  type LoginPage,
  ResultStore,
} from "../../src/index";
import { counts, T1, T2, T3 } from "../support/store-samples";

const VPN: LoginPage = {
  kind: "KNOWN_PATH",
  label: "FortiGate SSL VPN",
  path: "/remote/login",
};

describe("store edges", () => {
  it("aHostSkippedAtTheHourlyLimitIsAddedAsFoundOnce", () => {
    const s = new ResultStore();
    const changed: string[] = [];
    const found: string[][] = [];
    s.addDomainListener((d) => changed.push(...d));
    s.addFoundListener((h) => found.push([...h]));
    const row = s.skipped("example.com", "Late.Example.com")!;
    expect(row.host).toBe("late.example.com");
    expect(row.domain).toBe("example.com");
    expect(row.status).toBe("FOUND");
    expect(s.host("late.example.com")).toEqual(row);
    expect(changed).toEqual(["example.com"]);
    expect(found).toEqual([["late.example.com"]]);
    expect(s.skipped("example.com", "late.example.com")).toEqual(row);
    expect(found, "an existing row raises nothing").toHaveLength(1);
    expect(changed).toHaveLength(1);
  });

  it("aSkippedHostWithoutADomainTakesItsBaseDomainAndABadNameIsIgnored", () => {
    const s = new ResultStore();
    expect(s.skipped(undefined, "a.b.example.com")!.domain).toBe("example.com");
    expect(s.skipped("example.com", "bad host!")).toBeUndefined();
    expect(s.all()).toHaveLength(1);
  });

  it("aLoginIsNotedOnlyForAKnownHostAndOnlyWhenItSaysMore", () => {
    const s = new ResultStore();
    expect(s.noteLogin("bad host!", VPN)).toBe(false);
    expect(
      s.noteLogin("a.example.com", VPN),
      "no row, nothing to note on",
    ).toBe(false);
    s.found("example.com", ["a.example.com"]);
    expect(s.noteLogin("a.example.com", VPN)).toBe(true);
    expect(
      s.noteLogin("a.example.com", VPN),
      "the same page says nothing more",
    ).toBe(false);
    expect(s.host("a.example.com")!.login).toEqual(VPN);
  });

  it("removingOneHostKeepsItsDomainUntilTheLastIsGone", () => {
    const s = new ResultStore();
    s.found("example.com", ["a.example.com", "b.example.com"]);
    s.remove(["a.example.com"]);
    expect(s.domains()).toEqual(["example.com"]);
    expect(s.domain("example.com").map((r) => r.host)).toEqual([
      "b.example.com",
    ]);
    s.remove(["b.example.com"]);
    expect(s.domains()).toEqual([]);
    s.found("example.com", ["c.example.com"]);
    expect(s.domains()).toEqual(["example.com"]);
  });

  it("aRowThatMovesToAnotherDomainLeavesTheOldOne", () => {
    const s = new ResultStore();
    s.found("example.com", ["a.example.com"]);
    s.put(
      hostWithoutCounts("a.example.com", "example.org", "FOUND", undefined),
    );
    expect(s.domains()).toEqual(["example.org"]);
  });

  it("aChangeInOneCountIsNamed", () => {
    const s = new ResultStore();
    s.apply("example.com", counts("a.example.com", 1, 1, 1, 10), T1);
    const r = s.apply("example.com", counts("a.example.com", 1, 1, 1, 15), T2)!;
    expect(changeText(r)).toBe("DB records +5");
    const w = s.apply("example.com", counts("a.example.com", 1, 4, 1, 15), T3)!;
    expect(changeText(w)).toBe("Work +3");
  });

  it("aSignInPageNeedsAStatusBelowFourHundredOr401", () => {
    const detect = (status: number): LoginPage | undefined =>
      detectLoginPage(
        "/remote/login",
        status,
        () => undefined,
        () => false,
      );
    expect(detect(399)).toBeDefined();
    expect(detect(400)).toBeUndefined();
    expect(detect(401)).toBeDefined();
  });
});
