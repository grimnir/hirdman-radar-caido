import { describe, expect, it } from "vitest";

import { baseDomain, parentDomains } from "../../src/index";

describe("parent domains", () => {
  it("parentsNearestFirst", () => {
    expect(parentDomains("vpn.b.example.co.uk")).toEqual([
      "b.example.co.uk",
      "example.co.uk",
    ]);
    expect(parentDomains("a.b.example.com")).toEqual([
      "b.example.com",
      "example.com",
    ]);
    expect(parentDomains("vpn.example.com")).toEqual(["example.com"]);
  });

  it("apexOffersItself", () => {
    expect(parentDomains("example.com")).toEqual(["example.com"]);
    expect(parentDomains("example.co.uk")).toEqual(["example.co.uk"]);
  });

  it("bareZoneOffersNothing", () => {
    expect(parentDomains("co.uk")).toEqual([]);
    expect(parentDomains("com")).toEqual([]);
  });

  it("baseIsRegistrable", () => {
    expect(baseDomain("a.b.example.com")).toBe("example.com");
    expect(baseDomain("lk.example.com.ru")).toBe("example.com.ru");
    expect(baseDomain("example.com")).toBe("example.com");
    expect(baseDomain("co.uk")).toBe("co.uk");
  });
});
