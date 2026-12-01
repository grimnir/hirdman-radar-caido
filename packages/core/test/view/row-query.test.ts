import { describe, expect, it } from "vitest";

import {
  breachSource,
  hostResult,
  type HostResult,
  type HostStatus,
  parseQuery,
  withLogin,
  withPriority,
} from "../../src/index";

function row(
  host: string,
  status: HostStatus,
  stealer: number,
  work: number,
  ...breachDates: string[]
): HostResult {
  return hostResult({
    host,
    domain: "example.com",
    status,
    stealer,
    work,
    checkedAt: 0,
    sources: breachDates.map((d) => breachSource("S", d, 1)),
  });
}

function checked(
  host: string,
  stealer: number,
  work: number,
  ...breachDates: string[]
): HostResult {
  return row(host, "CHECKED", stealer, work, ...breachDates);
}

function match(query: string, r: HostResult, inScope = true): boolean {
  const q = parseQuery(query);
  expect(q.error, query).toBeUndefined();
  return q.matches(r, inScope);
}

const vpn = checked("vpn.example.com", 12, 3, "2024-03", "2025-06-01");
const mail = checked("mail.example.org", 0, 10, "2019");
const dev = checked("dev-vpn.example.com", 0, 0);
const FORM = {
  kind: "PASSWORD_FORM",
  label: "Password form",
  path: "/",
} as const;

describe("row query", () => {
  it("anEmptyOrBlankQueryKeepsEveryRow", () => {
    for (const text of [undefined, "", "   ", "\t", " ", "\u3000 "]) {
      const q = parseQuery(text);
      expect(q.isEmpty, String(text)).toBe(true);
      expect(q.error).toBeUndefined();
      expect(q.matches(vpn, true)).toBe(true);
    }
  });

  it("plainTextIsASubstringOfTheHostName", () => {
    expect(match("vpn", vpn)).toBe(true);
    expect(match("vpn", dev)).toBe(true);
    expect(match("vpn", mail)).toBe(false);
    expect(match("example.org", mail)).toBe(true);
    expect(match("n.exa", vpn)).toBe(true);
  });

  it("hostTokenIsTheSameAsPlainText", () => {
    expect(match("host:vpn", vpn)).toBe(true);
    expect(match("host:vpn", dev)).toBe(true);
    expect(match("host:vpn", mail)).toBe(false);
    expect(match("host:mail", vpn)).toBe(false);
  });

  it("stealerComparesTheInfostealerCount", () => {
    expect(match("stealer>0", vpn)).toBe(true);
    expect(match("stealer>0", mail)).toBe(false);
    expect(match("stealer>=12", vpn)).toBe(true);
    expect(match("stealer>12", vpn)).toBe(false);
    expect(match("stealer<13", vpn)).toBe(true);
    expect(match("stealer<12", vpn)).toBe(false);
    expect(match("stealer<=12", vpn)).toBe(true);
    expect(match("stealer=12", vpn)).toBe(true);
    expect(match("stealer=11", vpn)).toBe(false);
    expect(match("stealer=0", mail)).toBe(true);
  });

  it("workComparesTheWorkCount", () => {
    expect(match("work>=10", mail)).toBe(true);
    expect(match("work>=10", vpn)).toBe(false);
    expect(match("work>2", vpn)).toBe(true);
    expect(match("work<=3", vpn)).toBe(true);
    expect(match("work<4", vpn)).toBe(true);
    expect(match("work=3", vpn)).toBe(true);
    expect(match("work=10", vpn)).toBe(false);
  });

  it("aHostThatWasNotCheckedHasNoCountsToCompare", () => {
    for (const s of ["FOUND", "NOT_CHECKED"] as const) {
      const r = row("new.example.com", s, 0, 0);
      expect(match("stealer=0", r), s).toBe(false);
      expect(match("stealer<5", r), s).toBe(false);
      expect(match("work<=0", r), s).toBe(false);
    }
    expect(match("stealer=0", row("clean.example.com", "CLEAN", 0, 0))).toBe(
      true,
    );
  });

  it("scopeIsInOrOut", () => {
    expect(match("scope:in", vpn, true)).toBe(true);
    expect(match("scope:in", vpn, false)).toBe(false);
    expect(match("scope:out", vpn, false)).toBe(true);
    expect(match("scope:out", vpn, true)).toBe(false);
  });

  it("loginAnyKeepsHostsWithALoginPageSeen", () => {
    expect(match("login:any", vpn)).toBe(false);
    expect(match("login:any", withLogin(vpn, FORM))).toBe(true);
  });

  it("statusFailedKeepsHostsWhoseCheckFailed", () => {
    expect(
      match("status:failed", row("x.example.com", "NOT_CHECKED", 0, 0)),
    ).toBe(true);
    expect(match("status:failed", vpn)).toBe(false);
    expect(match("status:failed", row("x.example.com", "FOUND", 0, 0))).toBe(
      false,
    );
  });

  it("typeRemoteKeepsTheServersTopPriority", () => {
    expect(match("type:remote", withPriority(vpn, 3))).toBe(true);
    expect(match("type:remote", withPriority(vpn, 2))).toBe(false);
    expect(match("type:remote", vpn)).toBe(false);
  });

  it("breachComparesTheYearOfTheLatestBreach", () => {
    expect(match("breach>=2025", vpn)).toBe(true);
    expect(match("breach>2024", vpn)).toBe(true);
    expect(match("breach>2025", vpn)).toBe(false);
    expect(match("breach=2025", vpn)).toBe(true);
    expect(match("breach<=2025", vpn)).toBe(true);
    expect(match("breach<2026", vpn)).toBe(true);
    expect(match("breach<2025", vpn)).toBe(false);
    expect(match("breach<2020", mail)).toBe(true);
    expect(match("breach>=2025", mail)).toBe(false);
  });

  it("aHostWithoutADatedBreachMatchesNoBreachComparison", () => {
    expect(match("breach>=1990", dev)).toBe(false);
    expect(match("breach<2100", dev)).toBe(false);
    // breachSource drops a date that is not YYYY, YYYY-MM or YYYY-MM-DD, so the source is left without one.
    expect(
      match("breach=2024", checked("x.example.com", 1, 0, "not a date")),
    ).toBe(false);
    expect(
      match("breach>=2024", checked("x.example.com", 1, 0, "bad", "2024-02")),
    ).toBe(true);
  });

  it("tokensAreAnded", () => {
    expect(match("vpn stealer>0 work>=3 scope:in breach>=2025", vpn)).toBe(
      true,
    );
    expect(match("vpn stealer>0 work>=4", vpn)).toBe(false);
    expect(match("vpn stealer>0 scope:out", vpn, true)).toBe(false);
    expect(match("host:vpn host:example", vpn)).toBe(true);
    expect(match("host:vpn host:org", vpn)).toBe(false);
    expect(match("stealer>=5 stealer<=20", vpn)).toBe(true);
    expect(match("stealer>=13 stealer<=20", vpn)).toBe(false);
  });

  it("caseDoesNotMatter", () => {
    expect(match("VPN", vpn)).toBe(true);
    expect(match("Host:VPN", vpn)).toBe(true);
    expect(match("HOST:Example.COM", vpn)).toBe(true);
    expect(
      match(
        "Stealer>0 WORK>=3 Scope:IN LOGIN:ANY",
        withLogin(vpn, {
          kind: "HTTP_AUTH",
          label: "HTTP Basic sign-in",
          path: "/",
        }),
      ),
    ).toBe(true);
    expect(
      match("STATUS:Failed", row("x.example.com", "NOT_CHECKED", 0, 0)),
    ).toBe(true);
    expect(match("Type:Remote", withPriority(vpn, 3))).toBe(true);
    expect(match("BREACH>=2025", vpn)).toBe(true);
    // The Turkish dotless i must not change the match.
    expect(match("VPN", checked("vpn.example.com", 1, 1))).toBe(true);
  });

  it("anyRunOfWhitespaceSeparatesTokens", () => {
    expect(match("  vpn   stealer>0\t\twork>=3  ", vpn)).toBe(true);
    expect(match("vpn stealer>0", vpn)).toBe(true);
    expect(match("vpn\u3000stealer>0 work>=3", vpn)).toBe(true);
    expect(match("vpn\nstealer>0", vpn)).toBe(true);
    expect(match("vpn   mail", vpn)).toBe(false);
  });

  it("unicodeTextIsJustText", () => {
    const idn = checked("bücher.example.com", 1, 0);
    expect(match("bücher", idn)).toBe(true);
    expect(match("BÜCHER", idn)).toBe(true);
    expect(match("host:bü", idn)).toBe(true);
    expect(match("\u{1f600}", idn)).toBe(false);
    expect(match("例え", idn)).toBe(false);
    // A full-width colon is not a colon: the word is plain text and matches no host.
    const wide = parseQuery("host：vpn");
    expect(wide.error).toBeUndefined();
    expect(wide.matches(vpn, true)).toBe(false);
  });

  it("badInputIsAnErrorThatKeepsEveryRowAndNeverThrows", () => {
    const bad = [
      "stealer>",
      ">5",
      "stealer>abc",
      "stealer>1.5",
      "stealer>-1",
      "stealer>99999999999",
      "stealer>=>5",
      "stealer=>5",
      "stealer==5",
      "stealer!=5",
      "foo:bar",
      "foo>3",
      "host:",
      ":vpn",
      "scope:",
      "scope:maybe",
      "scope:in:out",
      "login:none",
      "login:",
      "status:ok",
      "status:found",
      "type:mail",
      "type:",
      "breach>=25",
      "breach>=20255",
      "breach>=abcd",
      "breach>=",
      "breach:2025",
      "stealer:5",
      "personal>0",
      "vpn foo:bar",
      "stealer>１",
      "work>=١٢",
      "scope:in scope:",
      "=5",
      "<",
      "a>b",
    ];
    for (const text of bad) {
      const q = parseQuery(text);
      expect(q.error, text).toBeDefined();
      expect(q.error, text).not.toBe("");
      expect(q.matches(vpn, true), text).toBe(true);
      expect(q.matches(mail, false), text).toBe(true);
      expect(q.isEmpty, text).toBe(true);
    }
  });

  it("theErrorNamesTheTokenThatIsWrong", () => {
    expect(parseQuery("vpn foo:bar").error).toBe(
      'Unknown search term "foo:bar".',
    );
    expect(parseQuery("stealer>abc").error).toBe(
      'Not a number: "stealer>abc".',
    );
    expect(parseQuery("login:none").error).toBe(
      'Unknown search term "login:none".',
    );
  });

  it("aVeryLongQueryIsRefusedNotParsed", () => {
    expect(parseQuery("vpn ".repeat(200)).error).toBeDefined();
    expect(parseQuery("vpn ".repeat(10)).error).toBeUndefined();
  });

  it("parsingNeverThrowsOnOddCharacters", () => {
    for (const text of [
      "\0",
      "\ud800",
      "\udc00x",
      "stealer>\0",
      "host:\ud83d",
      "%s%d",
      "(",
      "[a-z]+",
      ".*",
      "\\",
      "stealer>0\u0000work>1",
    ]) {
      expect(() => parseQuery(text).matches(vpn, true), text).not.toThrow();
    }
  });
});
