import { describe, expect, it } from "vitest";

import {
  breachSource,
  hostReportBlock,
  hostResult,
  finding as makeFinding,
  reportBlock,
  triage,
  withLogin,
  withPrevious,
  withTriage,
} from "../../src/index";

// Ported from ReportBlockTest.

const AT = Date.parse("2026-11-18T09:30:00Z");
const SITE = "https://scan.example.org";

function f(name: string, severity: string) {
  return makeFinding({
    kind: `kind-${name}`,
    severity,
    confidence: "firm",
    name,
    detail: "<p>Found <b>3</b> records.</p>",
    background: "<p>Why.</p>",
    remediation: "<p>Fix.</p>",
  });
}

const vpn = hostResult({
  host: "vpn.example.com",
  domain: "example.com",
  status: "CHECKED",
  stealer: 12,
  work: 3,
  personal: 1,
  dbRecords: 40,
  findings: [
    f("Infostealer records linked to host", "high"),
    f("Host logins", "medium"),
  ],
  checkedAt: AT,
  sources: [
    breachSource("Stealer Logs", "2024-03", 12),
    breachSource("Collection One", undefined, 3),
  ],
  login: {
    kind: "KNOWN_PATH",
    label: "FortiGate SSL VPN",
    path: "/remote/login",
  },
});

describe("report block", () => {
  it("oneHostIsOneMarkdownBlockWithTheCountsSourcesLoginPageAndDate", () => {
    expect(hostReportBlock(vpn, SITE)).toBe(`### vpn.example.com

- Risk: High
- Infostealer: 12. Work: 3. Host logins: 1. DB records: 40.
- Latest known breach: 2024-03
- Findings: High: Infostealer records linked to host; Medium: Host logins
- Breach sources: Stealer Logs (2024-03): 12; Collection One: 3
- Login page seen in traffic: FortiGate SSL VPN at /remote/login
- Checked 2026-11-18 09:30 UTC
- Counts only, records not verified
- Latest scan of example.com and its subdomains: ${SITE}/?domain=example.com
`);
  });

  it("aSavedResultIsMarkedAndNoSiteGivesNoLink", () => {
    const text = hostReportBlock(
      withPrevious(withLogin(vpn, undefined), undefined),
      undefined,
    );
    expect(text).not.toContain("Login page");
    expect(text).not.toContain("scan");
    const saved = hostResult({
      host: "vpn.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      checkedAt: AT,
      replayed: true,
    });
    expect(hostReportBlock(saved, undefined)).toContain(
      "- Checked 2026-11-18 09:30 UTC (saved result)\n",
    );
  });

  it("theTriageNoteAndStatusNeverGoIn", () => {
    const marked = withTriage(vpn, triage("REPORTED", "Secret client remark"));
    const text = hostReportBlock(marked, undefined);
    expect(text).not.toContain("Secret");
    expect(text.toLowerCase()).not.toContain("reported");
    expect(text).toBe(hostReportBlock(vpn, undefined));
  });

  it("thereIsNoHtmlAndServerTextCannotMakeMarkdownOrTags", () => {
    const odd = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      findings: [f("<b>Bold</b> [x](http://evil.example.net) *it*", "low")],
      checkedAt: AT,
      sources: [breachSource("<img src=x> _a_ | b", undefined, 1)],
    });
    const text = hostReportBlock(odd, undefined);
    expect(/(?<!\\)</s.test(text), text).toBe(false);
    expect(text).not.toContain("[x](");
    expect(text).toContain("\\<b\\>Bold");
  });

  it("hostsThatWereNotCheckedSaySoInsteadOfCounts", () => {
    const found = hostResult({
      host: "new.example.com",
      domain: "example.com",
      status: "FOUND",
    });
    expect(hostReportBlock(found, undefined)).toBe(
      "### new.example.com\n\n- Not checked yet\n- Counts only, records not verified\n",
    );
    const failed = hostResult({
      host: "old.example.com",
      domain: "example.com",
      status: "NOT_CHECKED",
      checkedAt: AT,
    });
    expect(hostReportBlock(failed, undefined)).toContain(
      "- Could not be checked, last tried 2026-11-18 09:30 UTC\n",
    );
  });

  it("severalHostsAreSeparatedByABlankLine", () => {
    const text = reportBlock([vpn, vpn], undefined);
    expect(text.split("### vpn").length - 1).toBe(2);
    expect(text).toContain("not verified\n\n### vpn");
    expect(reportBlock([], undefined)).toBe("");
  });

  it("aCleanHostSaysNoLeaksWereCounted", () => {
    const clean = hostResult({
      host: "www.example.com",
      domain: "example.com",
      status: "CLEAN",
      checkedAt: AT,
    });
    const text = hostReportBlock(clean, undefined);
    expect(text).toContain("- No leaks counted\n");
    expect(text).not.toContain("Risk");
  });
});
