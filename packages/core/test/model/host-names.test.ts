import { expect, it } from "vitest";

import { domainInput, isPublic, normalize, within } from "../../src/index";

it("normalizesHosts", () => {
  expect(normalize("  VPN.Example.com. ")).toBe("vpn.example.com");
  expect(normalize("xn--80ak6aa92e.com")).toBe("xn--80ak6aa92e.com");
  expect(normalize("a-1.b2.example.org")).toBe("a-1.b2.example.org");
});

it("rejectsBadHosts", () => {
  const longHost = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(58)}.com`;
  expect(longHost.length).toBe(254);
  const bad = [
    "10.0.0.1",
    "::1",
    "[::1]",
    "_dmarc.example.com",
    "a b.example.com",
    "<x>.example.com",
    "com",
    "-a.example.com",
    "a-.example.com",
    "a..example.com",
    ".example.com",
    "example.com/x",
    "user@example.com",
    "example.com:443",
    "пример.рф",
    "",
    "   ",
    longHost,
    undefined,
  ];
  for (const b of bad) {
    expect(normalize(b), String(b)).toBeUndefined();
  }
});

it("longestValidNameIsAccepted", () => {
  const host = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.com`;
  expect(host.length).toBe(253);
  expect(normalize(host)).toBe(host);
});

it("labelEdgesFollowTheServerRules", () => {
  const label63 = `${"a".repeat(62)}b`;
  expect(normalize(`${label63}.com`)).toBe(`${label63}.com`);
  expect(normalize("a.b")).toBe("a.b");
  // a last label with a hyphen is not an IP
  expect(normalize("a.1-2")).toBe("a.1-2");
  expect(normalize("1.2a")).toBe("1.2a");
  expect(normalize("a--b.example.com")).toBe("a--b.example.com");
  expect(normalize("\tX.EXAMPLE.COM\n")).toBe("x.example.com");
  // Lower-casing turns the Kelvin sign into an ASCII k.
  expect(normalize("K.example.com")).toBe("k.example.com");
  const bad = [
    `${"a".repeat(64)}.com`,
    ".",
    "..",
    "a.",
    "a..",
    "a.com..",
    "1.2",
    "a.123",
    "a.-",
    "-.com",
    "a.b-",
    "\u00a0a.com",
    "a.com\u00a0",
    "a\u0000.com",
    "a_b.com",
    "a.b.c/",
    "İ.com",
    "a.é",
  ];
  for (const b of bad) {
    expect(normalize(b), b).toBeUndefined();
  }
});

it("internalZonesAndIpsAreNotPublic", () => {
  const internal = [
    "srv01.corp.local",
    "jira.internal",
    "nas.home.arpa",
    "x.lan",
    "app.corp",
    "router.home",
    "db.localhost",
    "a.test",
    "b.invalid",
    "c.example",
    "hidden.onion",
    "wiki.intranet",
    "box.localdomain",
    "1.0.0.10.in-addr.arpa",
    "JIRA.Internal.",
    "10.0.0.1",
    "::1",
    "_x.example.com",
    undefined,
  ];
  for (const h of internal) {
    expect(isPublic(h), String(h)).toBe(false);
  }
  for (const h of [
    "a.example.com",
    "local.example.com",
    "corp.example.org",
    "test.example.net",
    "VPN.Example.com.",
  ]) {
    expect(isPublic(h), h).toBe(true);
  }
});

it("domainInputTakesTheNameOutOfWhatWasPasted", () => {
  expect(domainInput(" https://User:pw@Example.com:8443/login?x=1#y ")).toBe(
    "example.com",
  );
  expect(domainInput("*.example.com")).toBe("example.com");
  expect(domainInput("example.com.")).toBe("example.com");
  expect(domainInput("example.com:443")).toBe("example.com");
  expect(domainInput("example.com/path")).toBe("example.com");
  expect(domainInput("ftp://a.example.com")).toBe("a.example.com");
  expect(domainInput("example.com/login?next=https://example.org/")).toBe(
    "example.com",
  );
  // Browsers read a backslash as a slash, so the name before it is the host, not the one after "@".
  expect(
    domainInput("https://target.example.com\\@attacker.example.org/"),
  ).toBe("target.example.com");
  expect(domainInput("example.com\\path")).toBe("example.com");
  // Protocol-relative links from HTML source, and names in national scripts as DNS has them.
  expect(domainInput("//cdn.example.com/x.js")).toBe("cdn.example.com");
  expect(domainInput("пример.рф")).toBe("xn--e1afmkfd.xn--p1ai");
  expect(domainInput("https://Пример.РФ/путь")).toBe("xn--e1afmkfd.xn--p1ai");
  for (const bad of [
    "10.0.0.1",
    "http://10.0.0.1:80/",
    "[::1]",
    "http://[::1]/",
    "http://",
    "*.",
    "localhost",
    "a b.example.com",
    "",
    undefined,
  ]) {
    expect(domainInput(bad), String(bad)).toBeUndefined();
  }
});

it("within accepts the domain itself and names under it", () => {
  expect(within("example.com", "example.com")).toBe(true);
  expect(within("a.example.com", "example.com")).toBe(true);
  expect(within("badexample.com", "example.com")).toBe(false);
});

// Expected values come from node's url.domainToASCII (UTS #46 non-transitional, like browsers), not from Burp's IDNA2003.
it("domainInput encodes national names as browsers do", () => {
  expect(domainInput("bücher.de")).toBe("xn--bcher-kva.de");
  expect(domainInput("日本語.jp")).toBe("xn--wgv71a119e.jp");
  expect(domainInput("😀.com")).toBe("xn--e28h.com");
  expect(domainInput("mañana.example.com")).toBe("xn--maana-pta.example.com");
  // fullwidth letters and full stop are mapped; an ideographic full stop separates labels
  expect(domainInput("ｅｘａｍｐｌｅ．ｃｏｍ")).toBe("example.com");
  expect(domainInput("例え。jp")).toBe("xn--r8jz45g.jp");
  // non-transitional: sharp s and final sigma stay (IDNA2003 would give strasse.de)
  expect(domainInput("straße.de")).toBe("xn--strae-oqa.de");
  expect(domainInput("ςa.com")).toBe("xn--a-xmb.com");
  // mixed ASCII and non-ASCII label
  expect(domainInput(`${"a".repeat(40)}é.com`)).toBe(
    `xn--${"a".repeat(40)}-ftd.com`,
  );
  expect(domainInput(`${"é".repeat(40)}.com`)).toBe(
    `xn--9c${"a".repeat(40)}.com`,
  );
});

it("domainInput drops ignored characters and rejects joiners and bad xn-- labels", () => {
  expect(domainInput("a\u00ADb.com")).toBe("ab.com");
  expect(domainInput("a\u200Bb.com")).toBe("ab.com");
  expect(domainInput("a\uFE0Fb.com")).toBe("ab.com");
  expect(domainInput("ab\u200Dc.de")).toBeUndefined();
  expect(domainInput("ab\u200Cc.de")).toBeUndefined();
  expect(domainInput("xn--é.com")).toBeUndefined();
  // the encoded label is held to 63 characters
  expect(domainInput(`${"a".repeat(55)}é.com`)).toHaveLength(63 + 4);
  expect(domainInput(`${"a".repeat(56)}é.com`)).toBeUndefined();
});
