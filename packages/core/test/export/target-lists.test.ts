import { describe, expect, it } from "vitest";

import { hostResult, targetLists } from "../../src/index";

// Ported from TargetListsTest.

const AT = Date.parse("2026-11-18T09:30:00Z");

const vpn = hostResult({
  host: "vpn.example.com",
  domain: "example.com",
  status: "CHECKED",
  stealer: 1,
  checkedAt: AT,
  login: {
    kind: "KNOWN_PATH",
    label: "FortiGate SSL VPN",
    path: "/remote/login",
  },
});
const www = hostResult({
  host: "www.example.com",
  domain: "example.com",
  status: "CLEAN",
  checkedAt: AT,
});
const found = hostResult({
  host: "new.example.com",
  domain: "example.com",
  status: "FOUND",
});
const rows = [vpn, www, found];

describe("target lists", () => {
  it("hostsAreOnePerLineInTheOrderShown", () => {
    expect(targetLists(rows).hosts).toBe(
      "vpn.example.com\nwww.example.com\nnew.example.com\n",
    );
  });

  it("urlsAreHttpsRoots", () => {
    expect(targetLists(rows).urls).toBe(
      "https://vpn.example.com/\nhttps://www.example.com/\nhttps://new.example.com/\n",
    );
  });

  it("loginPagesAreTheHostWithThePathOfTheLoginPageSeen", () => {
    expect(targetLists(rows).loginPages).toBe(
      "https://vpn.example.com/remote/login\n",
    );
    const odd = {
      ...vpn,
      login: { kind: "PASSWORD_FORM", label: "Password form", path: "login" },
    } as const;
    expect(targetLists([odd]).loginPages).toBe(
      "https://vpn.example.com/login\n",
    );
  });

  it("noRowsGiveEmptyFiles", () => {
    expect(targetLists([])).toEqual({ hosts: "", urls: "", loginPages: "" });
    expect(targetLists([www]).loginPages).toBe("");
  });
});
