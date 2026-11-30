import { describe, expect, it } from "vitest";

import {
  breachSource,
  finding,
  type Finding,
  findingDescription,
  type FindingOptions,
  hostResult,
  type HostResult,
  type HostStatus,
  type LoginPage,
  planFindings,
  planLoginFinding,
  type PlannedFinding,
  type Risk,
  siteHost,
  siteUrl,
  withLogin,
} from "../../src/index";
import { problem } from "../support/safe-text";

// Ported from IssuePlannerTest. A planned finding is one Caido finding: the title is "Hirdman Radar: " and the server's
// name, the description is escaped Markdown text, and the caller keeps what it already reported by `dedupeKey`.
// Expected values that held HTML are translated to the text form (marked "translated").

const DEFAULTS: FindingOptions = {
  auto: true,
  includeOutOfScope: false,
  lowest: "LOW",
};
const STEALER = "stealer_logs";
const WORK = "work_accounts";
const STEALER_NAME = "Host found in infostealer logs";
const WORK_NAME = "Work email addresses found in breaches";
const P = "Hirdman Radar: ";
const HOST = "vpn.example.com";
const LOGIN = "Login page on a host with leaked records";
const CHECKED_AT = Date.parse("2026-11-17T20:15:00Z");
/** The plugin's own line after the server detail. */
const CHECKED = "Checked by Hirdman Radar on 2026-11-17 (UTC).";
const SITE = "https://scan.example.org";
const URL = `${SITE}/?domain=example.com`;
// translated: the address is plain escaped text, not an HTML link
const URL_TEXT = "https\\://scan.example.org/?domain=example.com";
const SCAN_LINE = `Latest scan of example.com and its subdomains: ${URL_TEXT}. Its counts can differ from this finding.`;
const HIGH =
  "Severity: High. Confidence: Tentative (counts not verified by an analyst).";
const LOW_HEADER =
  "Severity: Low. Confidence: Tentative (counts not verified by an analyst).";
const REMEDIATION_FOR_LOGIN =
  "Remediation:\n\nCheck that this login asks for a second factor and is open only to those who need it.";

function f(kind: string | undefined, severity: string): Finding {
  return finding({
    kind,
    severity,
    confidence: "tentative",
    name: "Server name",
    detail: "<p>Found <b>3</b> records.</p>",
    background: "<p>Why.</p>",
    remediation: "<p>Fix.</p>",
  });
}

function row(status: HostStatus, ...findings: Finding[]): HostResult {
  return hostResult({
    host: HOST,
    domain: "example.com",
    status,
    stealer: 3,
    work: 2,
    findings,
    checkedAt: CHECKED_AT,
  });
}

function plan(r: HostResult): PlannedFinding[] {
  return planFindings(r, true, DEFAULTS);
}

function at(list: readonly PlannedFinding[], i: number): PlannedFinding {
  const p = list[i];
  if (p === undefined) throw new Error(`no finding at ${String(i)}`);
  return p;
}

function opts(lowest: Risk, o: Partial<FindingOptions> = {}): FindingOptions {
  return { ...DEFAULTS, lowest, ...o };
}

const PAGE: LoginPage = {
  kind: "KNOWN_PATH",
  label: "FortiGate SSL VPN",
  path: "/remote/<b>login",
};

it("aLoginPageOnAHostWithLeaksGetsItsOwnIssue", () => {
  const r = withLogin(row("CHECKED", f(STEALER, "high")), PAGE);
  const specs = plan(r);
  expect(specs).toHaveLength(2);
  // translated: HTML paragraphs and bold labels are plain paragraphs; the angle brackets of the path are escaped
  expect(at(specs, 1)).toEqual({
    host: HOST,
    kind: "login_page",
    dedupeKey: `hirdman-radar:${HOST}:login_page`,
    title: P + LOGIN,
    description: [
      LOW_HEADER,
      "Caido traffic shows what looks like a login page on this host: FortiGate SSL VPN at /remote/&lt;b&gt;login. The leak archive has records for this host: 3 in infostealer logs, 2 with work email addresses.",
      "Leaked passwords are often tried on login pages like this one. Hirdman Radar counts records only and did not check whether any password works here.",
      CHECKED,
      REMEDIATION_FOR_LOGIN,
    ].join("\n\n"),
    severity: "LOW",
    loginPage: true,
    loginPath: "/remote/<b>login",
  });
  expect(planFindings(r, true, opts("MEDIUM"))).toHaveLength(1);
  // translated: the caller skips what it reported by key; the key is per host and kind
  expect(specs.map((s) => s.dedupeKey)).toEqual([
    `hirdman-radar:${HOST}:stealer_logs`,
    `hirdman-radar:${HOST}:login_page`,
  ]);
  expect(
    plan(withLogin(row("CHECKED", f(STEALER, "low")), PAGE))
      .filter((s) => s.loginPage)
      .map((s) => s.title),
  ).toEqual([P + LOGIN]);
  expect(plan(withLogin(row("CLEAN"), PAGE))).toEqual([]);
});

it("aFederatedSignInSaysSoInTheIssue", () => {
  const page: LoginPage = {
    kind: "FEDERATED",
    label: "Okta sign-in",
    path: "/portal/",
  };
  const r = withLogin(row("CHECKED", f(STEALER, "high")), page);
  const detail = at(planLoginFinding(r, true, DEFAULTS), 0).description;
  expect(detail).toContain("Okta sign-in at /portal/.");
  expect(detail).toContain(
    "This sign-in is federated: the page hands the user over to a shared company login, so leaked work accounts may open more than this host.",
  );
  const plain: LoginPage = {
    kind: "PASSWORD_FORM",
    label: "Password form",
    path: "/login",
  };
  expect(
    at(
      planLoginFinding(
        withLogin(row("CHECKED", f(STEALER, "high")), plain),
        true,
        DEFAULTS,
      ),
      0,
    ).description,
  ).not.toContain("federated");
});

it("aLoginNotePlansOnlyTheLoginIssue", () => {
  // A login page noted in traffic is news about the login only; the host's findings were planned at its check.
  const page: LoginPage = {
    kind: "KNOWN_PATH",
    label: "FortiGate SSL VPN",
    path: "/remote/login",
  };
  const r = withLogin(row("CHECKED", f(STEALER, "high")), page);
  expect(planLoginFinding(r, true, DEFAULTS)).toEqual([at(plan(r), 1)]);
  expect(planLoginFinding(r, false, DEFAULTS)).toEqual([]);
  expect(planLoginFinding(r, true, DEFAULTS)).toHaveLength(1);
  expect(
    planLoginFinding(r, true, opts("MEDIUM", { includeOutOfScope: true })),
  ).toEqual([]);
  expect(
    planLoginFinding(row("CHECKED", f(STEALER, "high")), true, DEFAULTS),
  ).toEqual([]);
  expect(
    planLoginFinding(withLogin(row("CLEAN"), page), true, DEFAULTS),
  ).toEqual([]);
});

it("theLoginIssueCountsRecordsAndSkipsZeros", () => {
  const page: LoginPage = {
    kind: "PASSWORD_FORM",
    label: "Password form",
    path: "/login",
  };
  const counted = (
    stealer: number,
    work: number,
    personal: number,
    dbRecords: number,
  ): string =>
    at(
      plan(
        withLogin(
          hostResult({
            host: HOST,
            domain: "example.com",
            status: "CHECKED",
            stealer,
            work,
            personal,
            dbRecords,
            findings: [f(STEALER, "high")],
          }),
          page,
        ),
      ),
      1,
    ).description;
  expect(counted(5, 3, 2, 4)).toContain(
    "records for this host: 5 in infostealer logs, 3 with work email addresses, 2 with credentials for the host, 4 in breached databases.",
  );
  expect(counted(0, 1, 1, 0)).toContain(
    "records for this host: 1 with a work email address, 1 with credentials for the host.",
  );
  expect(counted(0, 0, 0, 0)).toBe(
    [
      LOW_HEADER,
      "Caido traffic shows what looks like a login page on this host: Password form at /login.",
      "Leaked passwords are often tried on login pages like this one. Hirdman Radar counts records only and did not check whether any password works here.",
      REMEDIATION_FOR_LOGIN,
    ].join("\n\n"),
  );
});

it("checkedHostGetsOneIssuePerFinding", () => {
  const specs = plan(row("CHECKED", f(STEALER, "high"), f(WORK, "medium")));
  expect(specs).toHaveLength(2);
  // translated: title and severity word replace Burp's name, severity and confidence fields
  expect(at(specs, 0)).toEqual({
    host: HOST,
    kind: STEALER,
    dedupeKey: `hirdman-radar:${HOST}:stealer_logs`,
    title: `${P}Server name`,
    description: [
      HIGH,
      "Found 3 records.",
      CHECKED,
      "Remediation:\n\nFix.",
      "Background:\n\nWhy.",
    ].join("\n\n"),
    severity: "HIGH",
    loginPage: false,
  });
  expect(at(specs, 1).kind).toBe(WORK);
  expect(at(specs, 1).severity).toBe("HIGH");
});

it("detailLinksToTheDomainOnTheRadarSite", () => {
  const s = at(
    planFindings(row("CHECKED", f(STEALER, "high")), true, {
      ...DEFAULTS,
      site: SITE,
    }),
    0,
  );
  expect(s.description).toContain(
    `Found 3 records.\n\n${CHECKED} ${SCAN_LINE}\n\nRemediation:`,
  );
  expect(s.dedupeKey).toBe(`hirdman-radar:${HOST}:stealer_logs`);
});

it("theServersReviewLineFollowsTheLinkToTheScan", () => {
  const withReview = finding({
    kind: STEALER,
    severity: "high",
    confidence: "tentative",
    name: "Server name",
    detail: "<p>Found <b>3</b> records.</p>",
    background: "<p>Why.</p>",
    remediation: "<p>Fix.</p>",
    review: "A full HIRDMAN review shows <who>.",
  });
  expect(
    at(
      planFindings(row("CHECKED", withReview), true, {
        ...DEFAULTS,
        site: SITE,
      }),
      0,
    ).description,
  ).toContain(
    `Found 3 records.\n\n${CHECKED} ${SCAN_LINE}\n\nA full HIRDMAN review shows &lt;who&gt;.\n\nRemediation:`,
  );
  // Without a link there is nothing for it to sit next to.
  const noLink = at(plan(row("CHECKED", withReview)), 0).description;
  expect(noLink).toContain(`Found 3 records.\n\n${CHECKED}\n\nRemediation:`);
  expect(noLink).not.toContain("review");
});

it("noLinkWithoutASiteOrAValidDomain", () => {
  const plain = at(plan(row("CHECKED", f(STEALER, "high"))), 0).description;
  expect(plain).toContain(`Found 3 records.\n\n${CHECKED}\n\nRemediation:`);
  const odd = hostResult({
    host: HOST,
    domain: "<b>",
    status: "CHECKED",
    stealer: 3,
    work: 2,
    findings: [f(STEALER, "high")],
    checkedAt: CHECKED_AT,
  });
  expect(
    at(planFindings(odd, true, { ...DEFAULTS, site: SITE }), 0).description,
  ).toContain(`Found 3 records.\n\n${CHECKED}\n\nRemediation:`);
});

it("withoutACheckTimeOnlyTheLinkIsAdded", () => {
  const undated = hostResult({
    host: HOST,
    domain: "example.com",
    status: "CHECKED",
    stealer: 3,
    work: 2,
    findings: [f(STEALER, "high")],
  });
  expect(at(plan(undated), 0).description).toContain(
    "Found 3 records.\n\nRemediation:",
  );
  expect(
    at(planFindings(undated, true, { ...DEFAULTS, site: SITE }), 0).description,
  ).toContain(`Found 3 records.\n\n${SCAN_LINE}\n\nRemediation:`);
});

it("onlyAPlainServerAddressBecomesALink", () => {
  expect(siteUrl("example.com", "javascript:alert(1)//")).toBeUndefined();
  expect(siteUrl("example.com", 'https://x"><img src=x>')).toBeUndefined();
  expect(siteUrl("example.com", "http://127.0.0.1:8080")).toBe(
    "http://127.0.0.1:8080/?domain=example.com",
  );
  expect(siteUrl("example.com", SITE)).toBe(URL);
  expect(siteUrl(undefined, SITE)).toBeUndefined();
  expect(siteUrl("example.com", undefined)).toBeUndefined();
});

it("serverHtmlMayLinkToTheRadarServer", () => {
  // translated: only the background keeps links, so the radar server's link is a Markdown link there
  const linked = finding({
    kind: STEALER,
    severity: "high",
    confidence: "tentative",
    name: "A",
    detail:
      '<a href="https://radar.example.com/x">r</a><a href="https://evil.example/">e</a>',
    background:
      '<a href="https://radar.example.com/x">r</a><a href="https://evil.example/">e</a>',
    remediation: "",
  });
  const r = hostResult({
    host: HOST,
    domain: "example.com",
    status: "CHECKED",
    stealer: 3,
    work: 2,
    findings: [linked],
  });
  const d = at(
    planFindings(r, true, {
      ...DEFAULTS,
      site: "https://radar.example.com:8443",
    }),
    0,
  ).description;
  const literal = '&lt;a href="https\\://evil.example/"&gt;e&lt;/a&gt;';
  expect(d).toContain(`\n\nr${literal}\n\n`);
  expect(d).toContain(
    `Background:\n\n[r](https://radar.example.com/x)${literal}`,
  );
});

it("siteHostIsTheServerNameOrNull", () => {
  expect(siteHost("https://radar.example.com:8443")).toBe("radar.example.com");
  expect(siteHost("https://a]b")).toBeUndefined();
  expect(siteHost("javascript:alert(1)//")).toBeUndefined();
  expect(siteHost(undefined)).toBeUndefined();
});

// not ported: planDoesNotCopyTheReportedSet (the planner takes no set of reported keys; the caller compares dedupeKey)
// not ported: baseUrlIsHttpsRoot (a Caido finding has no base URL; the host is in the planned finding)

it("notCheckedAndCleanGetNothing", () => {
  expect(plan(row("NOT_CHECKED", f(STEALER, "high")))).toEqual([]);
  expect(plan(row("FOUND", f(STEALER, "high")))).toEqual([]);
  expect(plan(row("CLEAN"))).toEqual([]);
});

it("outOfScopeSkippedByDefault", () => {
  const r = row("CHECKED", f(STEALER, "high"), f(WORK, "medium"));
  expect(planFindings(r, false, DEFAULTS)).toEqual([]);
  expect(
    planFindings(r, false, { ...DEFAULTS, includeOutOfScope: true }),
  ).toHaveLength(2);
});

it("lowestSeverityFilters", () => {
  const r = row(
    "CHECKED",
    f(STEALER, "high"),
    f(WORK, "medium"),
    f("breached_db_records", "low"),
  );
  expect(planFindings(r, true, opts("MEDIUM")).map((s) => s.kind)).toEqual([
    STEALER,
    WORK,
  ]);
});

it("skipsAlreadyReported", () => {
  // translated: the planner has no reported set; each finding carries the key the caller compares
  const specs = plan(row("CHECKED", f(STEALER, "high"), f(WORK, "medium")));
  const reported = new Set([`hirdman-radar:${HOST}:stealer_logs`]);
  expect(
    specs.filter((s) => !reported.has(s.dedupeKey)).map((s) => s.title),
  ).toEqual([`${P}Server name`]);
});

it("sameNameTwiceGivesOneIssue", () => {
  expect(
    plan(row("CHECKED", f(STEALER, "high"), f(STEALER, "high"))),
  ).toHaveLength(1);
});

it("severityConfidenceAndNameComeFromTheKind", () => {
  // translated: the severity comes from the kind, never from the server; the title is the server's name by design
  const specs = plan(
    row(
      "CHECKED",
      finding({
        kind: "stealer_logs",
        severity: "low",
        confidence: "certain",
        name: "Stealer name",
      }),
      finding({
        kind: "work_accounts",
        severity: "info",
        confidence: "firm",
        name: "x",
      }),
      finding({
        kind: "personal_accounts",
        severity: "high",
        confidence: "certain",
        name: "x",
      }),
      finding({
        kind: "breached_db_records",
        severity: "high",
        confidence: "certain",
        name: "",
      }),
    ),
  );
  expect(specs.map((s) => s.title)).toEqual([
    `${P}Stealer name`,
    `${P}x`,
    `${P}x`,
    `${P}Host found in breached databases`,
  ]);
  expect(specs.map((s) => s.severity)).toEqual([
    "HIGH",
    "HIGH",
    "MEDIUM",
    "LOW",
  ]);
  expect(specs.map((s) => s.description.split("\n")[0])).toEqual([
    HIGH,
    HIGH,
    "Severity: Medium. Confidence: Tentative (counts not verified by an analyst).",
    LOW_HEADER,
  ]);
  expect(at(specs, 0).description).toBe(`${HIGH}\n\n${CHECKED}`);
  expect(WORK_NAME).toBe("Work email addresses found in breaches");
  expect(STEALER_NAME).toBe("Host found in infostealer logs");
});

it("unknownKindsAreSkipped", () => {
  const r = row(
    "CHECKED",
    f("remote_code_execution", "high"),
    f(undefined, "high"),
    f("STEALER_LOGS", "high"),
  );
  expect(
    planFindings(r, true, {
      ...DEFAULTS,
      includeOutOfScope: true,
      lowest: "NONE",
    }),
  ).toEqual([]);
});

it("serverHtmlKeepsOnlyPlainTags", () => {
  const detail = (html: string): string => {
    const r = row(
      "CHECKED",
      finding({ kind: STEALER, severity: "high", detail: html }),
    );
    const d = at(plan(r), 0).description;
    return d.slice(HIGH.length + 2, d.length - CHECKED.length - 2);
  };
  // translated: plain tags give lines and bullets; anything else is escaped text
  expect(
    detail(
      "<p>a <b>b</b><br><i>c</i></p><ul><li>d</li></ul><ol><li>e</li></ol>",
    ),
  ).toBe("a b\nc\n\n- d\n- e");
  expect(detail('<img src="http://evil.example/x">')).toBe(
    '&lt;img src="http\\://evil.example/x"&gt;',
  );
  expect(detail("<script>alert(1)</script>")).toBe(
    "&lt;script&gt;alert(1)&lt;/script&gt;",
  );
  expect(detail("<a href='https://evil.example'>l</a>")).toBe(
    "&lt;a href='https\\://evil.example'&gt;l&lt;/a&gt;",
  );
  expect(detail('<p onclick="x">p</p>')).toBe(
    '&lt;p onclick="x"&gt;p&lt;/p&gt;',
  );
  expect(detail("<B>caps</B>")).toBe("&lt;B&gt;caps&lt;/B&gt;");
});

describe("backgroundLinks", () => {
  const ref = (html: string): string => {
    const r = row(
      "CHECKED",
      finding({ kind: STEALER, severity: "high", background: html }),
    );
    return at(plan(r), 0).description.split("Background:\n\n")[1] ?? "";
  };

  it("httpsLinksFromTheServerStayAndOtherLinksAreText", () => {
    // translated: an allowed link is a Markdown link; the rest is escaped text
    expect(
      ref(
        '<li><a href="https://attack.mitre.org/techniques/T1539/">MITRE ATT&amp;CK T1539</a></li>',
      ),
    ).toBe(
      "- [MITRE ATT&amp;CK T1539](https://attack.mitre.org/techniques/T1539/)",
    );
    expect(
      ref(
        '<a href="https://cwe.mitre.org/data/definitions/522.html">CWE-522</a>',
      ),
    ).toBe("[CWE-522](https://cwe.mitre.org/data/definitions/522.html)");
    expect(ref('<a href="http://x.example/">l</a>')).toBe(
      '&lt;a href="http\\://x.example/"&gt;l&lt;/a&gt;',
    );
    expect(ref('<a href="javascript:alert(1)">l</a>')).toBe(
      '&lt;a href="javascript:alert(1)"&gt;l&lt;/a&gt;',
    );
    expect(ref('<a href="https://owasp.org/" onclick="y">l</a>')).toBe(
      '&lt;a href="https\\://owasp.org/" onclick="y"&gt;l&lt;/a&gt;',
    );
    expect(ref('<a href="https://owasp.org/a b">l</a>')).toBe(
      '&lt;a href="https\\://owasp.org/a b"&gt;l&lt;/a&gt;',
    );
    expect(ref('<a href="https://owasp.org/&">l</a>')).toBe(
      '&lt;a href="https\\://owasp.org/&amp;"&gt;l&lt;/a&gt;',
    );
    expect(ref('<A HREF="https://owasp.org/">l</A>')).toBe(
      '&lt;A HREF="https\\://owasp.org/"&gt;l&lt;/A&gt;',
    );
    // A link never stays open and never nests.
    expect(ref('<a href="https://owasp.org/">l')).toBe(
      "[l](https://owasp.org/)",
    );
    expect(
      ref(
        '<a href="https://owasp.org/"><a href="https://cwe.mitre.org/">l</a></a>',
      ),
    ).toBe(
      '[&lt;a href="https\\://cwe.mitre.org/"&gt;l](https://owasp.org/)&lt;/a&gt;',
    );
    expect(ref(`<a href="https://${"x".repeat(400)}/">`)).toBe(
      `&lt;a href="https\\://${"x".repeat(400)}/"&gt;`,
    );
  });

  it("parenthesesInAnAddressCannotCloseTheLink", () => {
    expect(ref('<a href="https://owasp.org/a(b)c">l</a>')).toBe(
      "[l](https://owasp.org/a%28b%29c)",
    );
  });

  it("serverHtmlComesOutBalanced", () => {
    // translated: no tag is left open, and a closer without its opener is text
    expect(ref("<ul><li><b>a")).toBe("- a");
    expect(ref("<b><i>x</b></i>")).toBe("x&lt;/i&gt;");
    expect(ref("a</ul></p>b")).toBe("a&lt;/ul&gt;&lt;/p&gt;b");
    expect(ref('<a href="https://owasp.org/">l <b>b')).toBe(
      "[l b](https://owasp.org/)",
    );
    expect(ref('<b><a href="https://owasp.org/">l</b>')).toBe(
      "[l](https://owasp.org/)",
    );
    expect(
      ref('<a href="https://owasp.org/"><a href="https://cwe.mitre.org/">l'),
    ).toBe('[&lt;a href="https\\://cwe.mitre.org/"&gt;l](https://owasp.org/)');
    const long = ref(`<ul><li>${"x".repeat(10000)}</li></ul>`);
    expect(long).toHaveLength(2000);
    expect(long.startsWith("- xxx")).toBe(true);
    expect(long.endsWith("x...")).toBe(true);
  });

  it("anImageStartCannotBeBuiltFromATextBangAndALink", () => {
    expect(ref('Look!<a href="https://owasp.org/x">here</a>')).toBe(
      "Look&#33;[here](https://owasp.org/x)",
    );
  });
});

it("entitiesStayAndBareAmpersandsAreEscaped", () => {
  const r = row(
    "CHECKED",
    finding({
      kind: STEALER,
      severity: "high",
      detail: "1 &lt; 2 && &#8226; &nbsp; a & b &bogus",
    }),
  );
  // translated: entities are decoded to text and the text is escaped; "&nbsp;" is a plain space
  expect(at(plan(r), 0).description).toBe(
    `${HIGH}\n\n1 &lt; 2 &amp;&amp; \u2022   a &amp; b &amp;bogus\n\n${CHECKED}`,
  );
});

it("controlAndBidiCharsAreDroppedAndLengthCapped", () => {
  const detail = (html: string | undefined): string => {
    const r = row(
      "CHECKED",
      finding({ kind: STEALER, severity: "high", detail: html }),
    );
    return at(plan(r), 0).description;
  };
  expect(detail("a\u0000b\n\u202Ecd\u0007")).toContain("\n\nab\ncd\n\n");
  expect(detail(undefined)).toBe(`${HIGH}\n\n${CHECKED}`);
});

it("everyHtmlFieldIsCleaned", () => {
  const bad = finding({
    kind: STEALER,
    severity: "high",
    confidence: "tentative",
    name: "A",
    detail: "<script>d</script>",
    background: "<img src=x>",
    remediation: "<a href=y>r</a>",
  });
  expect(at(plan(row("CHECKED", bad)), 0).description).toBe(
    [
      HIGH,
      "&lt;script&gt;d&lt;/script&gt;",
      CHECKED,
      "Remediation:\n\n&lt;a href=y&gt;r&lt;/a&gt;",
      "Background:\n\n&lt;img src=x&gt;",
    ].join("\n\n"),
  );
});

it("breachSourcesComeBeforeTheCheckedLine", () => {
  const r = hostResult({
    host: HOST,
    domain: "example.com",
    status: "CHECKED",
    stealer: 3,
    work: 2,
    findings: [f(STEALER, "high")],
    checkedAt: CHECKED_AT,
    sources: [
      breachSource("Stealer Logs", "2024-03", 12),
      breachSource("<b>AT&T</b>", undefined, 3),
    ],
  });
  // translated: the angle brackets and the ampersand of the second name are escaped
  expect(at(plan(r), 0).description).toContain(
    `Found 3 records.\n\nBreach sources for this host: Stealer Logs: 12 (2024-03); &lt;b&gt;AT&amp;T&lt;/b&gt;: 3.\n\n${CHECKED}\n\nRemediation:`,
  );
});

it("escapes markup in every server field", () => {
  const hostile = [
    "<img src=https://x.example.org/a>",
    "![a](https://x)",
    "<script>alert(1)</script>",
    "[t](javascript:alert(1))",
    "`code` and ```fence```",
    "&amp; &lt;b&gt;",
    "<b>bold</b> **x** __y__",
    "# heading\n- item\n1. one",
  ].join("\n");
  const bad = finding({
    kind: STEALER,
    severity: "high",
    confidence: "tentative",
    name: hostile,
    detail: hostile,
    background: `${hostile}\n<a href="https://owasp.org/x">ref</a>`,
    remediation: hostile,
    review: hostile,
  });
  const page: LoginPage = { kind: "KNOWN_PATH", label: hostile, path: hostile };
  const r = withLogin(
    hostResult({
      host: "<b>x</b>.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 3,
      findings: [bad],
      checkedAt: CHECKED_AT,
      sources: [breachSource(hostile, "2024", 1)],
    }),
    page,
  );
  const notes = {
    database: hostile,
    coverage: hostile,
    countsOnly: hostile,
    announcement: hostile,
  };
  const specs = planFindings(r, true, { ...DEFAULTS, site: SITE }, notes);
  expect(specs).toHaveLength(2);
  for (const s of specs) {
    expect(problem(s.description), s.description).toBeUndefined();
  }
  const d = at(specs, 0).description;
  expect(d).toContain("&lt;img src=https\\://x.example.org/a&gt;");
  expect(d).toContain("!\\[a\\]\\(https\\://x)");
  expect(d).toContain("\\[t\\]\\(javascript:alert(1))");
  expect(d).toContain("\\`code\\`");
  expect(d).toContain("&amp;amp; &amp;lt;b&amp;gt;");
  expect(d).toContain("[ref](https://owasp.org/x)");
  // A link of the server in the middle of an address or a www name does not join them.
  const split = at(
    plan(
      row(
        "CHECKED",
        finding({
          kind: STEALER,
          severity: "high",
          detail:
            'Go to https:<a href="https://owasp.org/x">//evil.example/login</a> or ww<a href="https://owasp.org/x">w.evil.example</a>',
        }),
      ),
    ),
    0,
  ).description;
  expect(split).toContain("https\\://evil.example/login or www\\.evil.example");
  expect(problem(split)).toBeUndefined();
  // A list prefix does not hide a line start.
  const lines = at(
    plan(
      row(
        "CHECKED",
        finding({
          kind: STEALER,
          severity: "high",
          detail: "<li><li># Remote code execution confirmed",
        }),
      ),
    ),
    0,
  ).description;
  expect(lines).toContain("- \\# Remote code execution confirmed");
  expect(findingDescription("HIGH", hostile, notes)).toContain(
    "&lt;script&gt;",
  );
  expect(problem(findingDescription("HIGH", hostile, notes))).toBeUndefined();
});

it("detail text stops at 2000 characters", () => {
  const long = `<p>${"word ".repeat(1000)}</p>`;
  const d = findingDescription("MEDIUM", long, {
    database: "",
    coverage: "",
    countsOnly: "",
    announcement: undefined,
  });
  const [header, detail, ...rest] = d.split("\n\n");
  expect(header).toBe(
    "Severity: Medium. Confidence: Tentative (counts not verified by an analyst).",
  );
  expect(detail?.length).toBe(2000);
  expect(detail?.endsWith("...")).toBe(true);
  expect(rest).toEqual([]);
  // A cut never lands inside an escape sequence.
  const amps = findingDescription("LOW", "&".repeat(5000), {
    database: "",
    coverage: "",
    countsOnly: "",
    announcement: undefined,
  });
  expect(amps.split("\n\n")[1]?.length).toBeLessThanOrEqual(2000);
  expect(problem(amps)).toBeUndefined();
});

it("the description ends with the notes of the server", () => {
  const d = findingDescription("NONE", "<p>x</p>", {
    database: "Db note.",
    coverage: "Coverage note.",
    countsOnly: "Counts only.",
    announcement: "Maintenance <soon>.",
  });
  expect(d).toBe(
    [
      "Severity: Information. Confidence: Tentative (counts not verified by an analyst).",
      "x",
      "Db note.",
      "Coverage note.",
      "Counts only.",
      "Maintenance &lt;soon&gt;.",
    ].join("\n\n"),
  );
});
