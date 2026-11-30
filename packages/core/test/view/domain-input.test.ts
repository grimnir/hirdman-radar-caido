import { describe, expect, it } from "vitest";

import {
  domainAsk,
  internalName,
  NOT_A_DOMAIN,
  PRIVATE_HINT,
} from "../../src/index";

// Ports the input parts of Java RadarTabTest; the hint line under the field is the page's (Task 22).

describe("domain field input", () => {
  it("anAddressOrJunkInTheDomainFieldQueuesNothingAndSaysWhyUnderIt", () => {
    for (const bad of [
      "10.0.0.1",
      "https://10.0.0.1/x",
      "<b>x</b>",
      "localhost",
      "http://",
    ]) {
      expect(domainAsk(bad, false), bad).toEqual({
        kind: "problem",
        text: NOT_A_DOMAIN,
      });
    }
    expect(domainAsk("example.com", false)).toEqual({
      kind: "domain",
      domain: "example.com",
    });
  });

  it("aPrivateProjectQueuesNothingFromTheFieldAndSaysWhyUnderIt", () => {
    expect(domainAsk("example.com", true)).toEqual({
      kind: "problem",
      text: PRIVATE_HINT,
    });
    expect(domainAsk("*.example.com", false)).toEqual({
      kind: "domain",
      domain: "example.com",
    });
  });

  it("anInternalNameQueuesNothingAndSaysWhy", () => {
    for (const name of [
      "corp.local",
      "jira.internal",
      "nas.home.arpa",
      "srv01.corp",
    ]) {
      expect(domainAsk(name, false), name).toEqual({
        kind: "problem",
        text: `${name} is an internal name; the server cannot check it.`,
      });
    }
    // Before the Private hint, as Burp checked it.
    expect(domainAsk("corp.local", true)).toEqual({
      kind: "problem",
      text: internalName("corp.local"),
    });
  });

  it("an empty field says nothing and a pasted URL gives its host", () => {
    expect(domainAsk("   ", false)).toEqual({ kind: "problem", text: "" });
    expect(
      domainAsk(" https://user@WWW.Example.com:8443/login?next=1#top ", false),
    ).toEqual({ kind: "domain", domain: "www.example.com" });
  });
});
