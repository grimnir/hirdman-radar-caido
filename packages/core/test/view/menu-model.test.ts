import { describe, expect, it } from "vitest";

import { menuModel, ROW_MENU } from "../../src/index";

describe("menu model", () => {
  it("oneHostOffersParentsAndCheck", () => {
    const m = menuModel(["VPN.b.example.com."]);
    expect(m.findDomains).toEqual(["b.example.com", "example.com"]);
    expect(m.checkHosts).toEqual(["vpn.b.example.com"]);
    expect(m.checkLabel).toBe("Check vpn.b.example.com for leaks");
  });

  it("severalHostsMergeParents", () => {
    const m = menuModel(["a.example.com", "b.example.com", "x.example.org"]);
    expect(m.findDomains).toEqual(["example.com", "example.org"]);
    expect(m.checkHosts).toEqual([
      "a.example.com",
      "b.example.com",
      "x.example.org",
    ]);
    expect(m.checkLabel).toBe("Check 3 selected hosts for leaks");
  });

  it("ipsAreDropped", () => {
    const m = menuModel(["10.0.0.1", "::1", "[::1]"]);
    expect(m.findDomains).toEqual([]);
    expect(m.checkHosts).toEqual([]);
    expect(m.checkLabel).toBeUndefined();
  });

  it("invalidHostsAreDropped", () => {
    const m = menuModel([
      "_dmarc.example.com",
      "a b.example.com",
      undefined,
      "",
    ]);
    expect(m.findDomains).toEqual([]);
    expect(m.checkLabel).toBeUndefined();
  });

  it("duplicatesCollapse", () => {
    const m = menuModel(["a.example.com", "A.EXAMPLE.COM"]);
    expect(m.checkHosts).toEqual(["a.example.com"]);
    expect(m.findDomains).toEqual(["example.com"]);
    expect(m.checkLabel).toBe("Check a.example.com for leaks");
  });

  it("apexHostOffersItself", () => {
    expect(menuModel(["example.co.uk"]).findDomains).toEqual(["example.co.uk"]);
  });

  it("atMostEightDomains", () => {
    const hosts = Array.from({ length: 10 }, (_, i) => `www.d${i}.com`);
    const m = menuModel(hosts);
    expect(m.findDomains).toEqual(
      Array.from({ length: 8 }, (_, i) => `d${i}.com`),
    );
    expect(m.checkHosts).toHaveLength(10);
    expect(m.checkLabel).toBe("Check 10 selected hosts for leaks");
  });

  it("theRowMenuFollowsJavasLabelsAndOrder", () => {
    // Java's RadarTab row menu with the replacements (Repeater is Replay, issues are findings), without the items
    // the design leaves out.
    expect(ROW_MENU.map((i) => i.label)).toEqual([
      "Check selected hosts",
      "Check the most important",
      "Check again",
      "Re-check failed",
      "Send login page to Replay",
      "Create findings for selected hosts",
      "Copy hosts",
      "Copy as CSV",
      "Copy for report",
      "Copy as URLs",
      "Triage and note...",
      "Set triage status",
      "Remove from results",
    ]);
    expect(new Set(ROW_MENU.map((i) => i.id)).size).toBe(ROW_MENU.length);
    // Java's separators: check items, Replay and Create, copy items, triage items, Remove.
    expect(ROW_MENU.map((i) => i.group)).toEqual([
      0, 0, 0, 0, 1, 1, 2, 2, 2, 2, 3, 3, 4,
    ]);
  });
});
