import { describe, expect, it } from "vitest";

import {
  breachSource,
  DOMAIN_HISTORY_EMPTY,
  escapeForReport,
  historyEntry,
  historyWith,
  type HostResult,
  hostResult,
  finding as makeFinding,
  markdownSummary,
  previous,
  PREVIOUS_FIRST,
  SUMMARY_NOTES,
  withPrevious,
} from "../../src/index";

// Ported from ResultsSummaryTest. The scan site is an example host.

const NOW = Date.parse("2026-11-17T21:30:00Z");
const SITE = "https://scan.example.org";
const DAY = 86_400_000;

function f(severity: string) {
  return makeFinding({
    kind: "k",
    severity,
    confidence: "tentative",
    name: "N",
    detail: "",
    background: "",
    remediation: "",
  });
}

function checked(
  host: string,
  severity: string,
  stealer: number,
  work: number,
  personal: number,
  db: number,
  date: string | undefined,
): HostResult {
  return hostResult({
    host,
    domain: "example.com",
    status: "CHECKED",
    stealer,
    work,
    personal,
    dbRecords: db,
    findings: [f(severity)],
    checkedAt: NOW,
    sources: date === undefined ? [] : [breachSource("S", date, 1)],
  });
}

function plain(
  host: string,
  status: "CLEAN" | "NOT_CHECKED" | "FOUND",
  at: number | undefined,
): HostResult {
  return hostResult({ host, domain: "example.com", status, checkedAt: at });
}

const rows: HostResult[] = [
  checked("mail.example.com", "medium", 0, 0, 5, 0, undefined),
  plain("dev.example.com", "CLEAN", NOW),
  checked("vpn.example.com", "high", 12, 3, 40, 7, "2024-03"),
  plain("old.example.com", "NOT_CHECKED", NOW),
];

describe("results summary", () => {
  it("summaryListsTheHostsWithLeaksForAReport", () => {
    expect(markdownSummary("example.com", rows, SITE, NOW))
      .toBe(`## Hirdman Radar: example.com

4 hosts, 2 with leaks, 1 failed. Hirdman Radar summary, 2026-11-17 (UTC). Checks run 2026-11-17 (UTC).

| Host | Risk | Infostealer | Work | Host logins | DB records | Latest breach |
|---|---|---|---|---|---|---|
| vpn.example.com | High | 12 | 3 | 40 | 7 | 2024-03 |
| mail.example.com | Medium | 0 | 0 | 5 | 0 |  |

Host logins are credentials for a site on the host, whoever they belong to: for a public service, its users.

Top sources: S (2024-03): 1 host, 1 record. One record may count for several hosts.

Counts only: no accounts, passwords, raw records or dumps. Partial check: about a third of a full HIRDMAN review. A full review shows which accounts and devices are affected and whether the passwords still work.

Latest scan of example.com and its subdomains: ${SITE}/?domain=example.com
`);
  });

  it("aHistoryOfTwoChecksAddsOneTrendLine", () => {
    const h = [
      historyEntry(NOW - 90 * DAY, 4, 1, 0, 4, 0, 1, 20),
      historyEntry(NOW, 4, 2, 1, 12, 3, 5, 49),
    ].reduce(historyWith, DOMAIN_HISTORY_EMPTY);
    const md = markdownSummary("example.com", rows, undefined, NOW, h);
    expect(md).toContain(
      "\nTrend over 2 checks, 2026-08-19 to 2026-11-17 (UTC): Infostealer 4 → 12, Work 0 → 3, " +
        "Host logins 1 → 5, DB records 20 → 49.\n",
    );
    expect(md.split("Trend over").length - 1).toBe(1);
    expect(markdownSummary("example.com", rows, undefined, NOW)).not.toContain(
      "Trend over",
    );
    expect(
      markdownSummary(
        "example.com",
        rows,
        undefined,
        NOW,
        historyWith(DOMAIN_HISTORY_EMPTY, h.entries[1]!),
      ),
    ).not.toContain("Trend over");
  });

  it("sourceNamesFromTheServerAreEscapedForMarkdown", () => {
    const odd = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      findings: [f("low")],
      checkedAt: NOW,
      sources: [
        breachSource("<b>X</b> [l](http://evil.example.net)", undefined, 1),
      ],
    });
    const md = markdownSummary("example.com", [odd], undefined, NOW);
    expect(md).toContain(
      "Top sources: \\<b\\>X\\</b\\> \\[l\\]\\(http:\\/\\/evil.example.net\\): 1 host, 1 record.",
    );
  });

  it("bareUrlsAndAddressesInServerTextAreDefusedAgainstAutolinks", () => {
    const e = escapeForReport(
      "see http://evil.example.net/x and WWW.evil.example.net or a@evil.example.net",
    );
    expect(e).not.toContain("http://");
    expect(e.toLowerCase()).not.toContain("www.");
    expect(e).not.toContain("a@");
    expect(escapeForReport("plain text 12")).toBe("plain text 12");
  });

  it("noSourcesGiveNoTopSourcesLine", () => {
    expect(
      markdownSummary(
        "example.com",
        [checked("a.example.com", "low", 1, 0, 0, 0, undefined)],
        undefined,
        NOW,
      ),
    ).not.toContain("Top sources");
  });

  function reviewed(
    host: string,
    severity: string,
    review: string | undefined,
  ) {
    return hostResult({
      host,
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      findings: [
        makeFinding({
          kind: "k",
          severity,
          confidence: "tentative",
          name: "N",
          detail: "",
          background: "",
          remediation: "",
          review,
        }),
      ],
      checkedAt: NOW,
    });
  }

  it("theReviewLineComesOnceFromTheMostSevereHostAndReplacesTheBuiltInSentence", () => {
    const md = markdownSummary(
      "example.com",
      [
        reviewed("a.example.com", "low", "Low line."),
        reviewed("b.example.com", "high", "High line."),
        reviewed("c.example.com", "high", "Other high line."),
      ],
      undefined,
      NOW,
    );
    expect(md).toContain(
      "Partial check: about a third of a full HIRDMAN review. High line.\n",
    );
    expect(md.split("High line.").length - 1, md).toBe(1);
    expect(md).not.toContain("Low line.");
    expect(md).not.toContain("Other high line.");
    expect(md).not.toContain("A full review shows");
    // Hosts without a review keep the built-in sentence.
    const none = markdownSummary(
      "example.com",
      [reviewed("a.example.com", "high", undefined)],
      undefined,
      NOW,
    );
    expect(none).toContain(SUMMARY_NOTES);
  });

  it("withoutLeaksOrASiteTheSummaryIsShort", () => {
    const clean = [plain("dev.example.com", "CLEAN", NOW)];
    expect(markdownSummary("example.com", clean, undefined, NOW))
      .toBe(`## Hirdman Radar: example.com

1 host, 0 with leaks. Hirdman Radar summary, 2026-11-17 (UTC). Checks run 2026-11-17 (UTC).

No leaks were counted for the checked hosts.

Counts only: no accounts, passwords, raw records or dumps. Partial check: about a third of a full HIRDMAN review. A full review shows which accounts and devices are affected and whether the passwords still work.
`);
  });

  it("theSummaryNamesTheRangeOfTheCheckDatesAndHowManyAreOverAWeekOld", () => {
    const recent = plain("a.example.com", "CLEAN", NOW);
    const old = plain(
      "b.example.com",
      "CLEAN",
      Date.parse("2026-11-03T08:00:00Z"),
    );
    const older = plain(
      "c.example.com",
      "CLEAN",
      Date.parse("2026-10-30T08:00:00Z"),
    );
    const failed = plain(
      "d.example.com",
      "NOT_CHECKED",
      Date.parse("2026-01-01T00:00:00Z"),
    );
    const found = plain("e.example.com", "FOUND", undefined);
    const md = markdownSummary(
      "example.com",
      [recent, old, older, failed, found],
      undefined,
      NOW,
    );
    expect(md).toContain(
      "Checks run 2026-10-30 to 2026-11-17 (UTC). 2 hosts were last checked more than 7 days ago.\n",
    );
    // A failed try and a host never checked are not part of the range.
    expect(md).not.toContain("2026-01-01");
    const one = markdownSummary("example.com", [recent, old], undefined, NOW);
    expect(one).toContain(
      "Checks run 2026-11-03 to 2026-11-17 (UTC). 1 host was last checked more than 7 days ago.\n",
    );
    const none = markdownSummary(
      "example.com",
      [found, failed],
      undefined,
      NOW,
    );
    expect(none).not.toContain("Checks run");
  });

  it("aRecheckListsTheChangesSinceThePreviousCheck", () => {
    const before = NOW - DAY;
    const rechecked = [
      withPrevious(
        checked("vpn.example.com", "high", 15, 3, 40, 7, undefined),
        previous(3, 3, 41, 7, before),
      ),
      withPrevious(
        checked("mail.example.com", "medium", 0, 0, 5, 0, undefined),
        PREVIOUS_FIRST,
      ),
      withPrevious(
        checked("same.example.com", "medium", 0, 0, 5, 0, undefined),
        previous(0, 0, 5, 0, before),
      ),
      withPrevious(plain("dev.example.com", "CLEAN", NOW), PREVIOUS_FIRST),
    ];
    const md = markdownSummary("example.com", rechecked, undefined, NOW);
    expect(md).toContain(`Since the previous check:

- mail.example.com: new (first check)
- vpn.example.com: Infostealer +12, Host logins -1

Counts only:`);
  });

  it("aRecheckWithoutChangesSaysSo", () => {
    const same = [
      withPrevious(
        checked("vpn.example.com", "high", 3, 0, 0, 0, undefined),
        previous(3, 0, 0, 0, NOW - 60_000),
      ),
    ];
    expect(markdownSummary("example.com", same, undefined, NOW)).toContain(
      "\n\nSince the previous check: no changes in the counts.\n\nCounts only:",
    );
  });

  it("aFirstScanHasNoChangesSection", () => {
    const first = [
      withPrevious(
        checked("vpn.example.com", "high", 3, 0, 0, 0, undefined),
        PREVIOUS_FIRST,
      ),
    ];
    expect(markdownSummary("example.com", first, undefined, NOW)).not.toContain(
      "Since the previous check",
    );
  });

  // Added for Caido (Review Focus 4): Burp wrote hosts, the domain, the latest breach and the review line as they came.
  it("server and target text in the summary never becomes markup", () => {
    const odd = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      findings: [
        makeFinding({
          kind: "k",
          severity: "high",
          confidence: "tentative",
          name: "N",
          review: "See <b>this</b> [x](http://evil.example.net) | now",
        }),
      ],
      checkedAt: NOW,
      sources: [breachSource("S", "2024-03", 1)],
    });
    const hostile = { ...odd, host: "a_b.example.com" };
    const md = markdownSummary("example.com", [hostile], undefined, NOW);
    expect(md).not.toMatch(/(?<!\\)</);
    expect(md).not.toContain("[x](");
    expect(md).toContain("a\\_b.example.com");
  });
});
