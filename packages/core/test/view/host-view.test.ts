import { describe, expect, it } from "vitest";

import {
  agoText,
  breachSource,
  type Finding,
  FULL_CHECK,
  FULL_CHECK_URL,
  fullCheckText,
  hostLines,
  type HostResult,
  hostResult,
  finding as makeFinding,
  MAX_REVIEW,
  suggestsFullCheck,
  withLogin,
} from "../../src/index";

const AT = Date.parse("2026-11-17T14:02:33Z");
const NOTE = "Counts only: no accounts, passwords, raw records or dumps.";
const MIN = 60_000;
const HOUR = 60 * MIN;

function finding(severity: string, name: string): Finding {
  return makeFinding({
    kind: `k-${name}`,
    severity,
    confidence: "tentative",
    name,
  });
}

function reviewed(severity: string, review: string | undefined): Finding {
  return makeFinding({
    kind: `k${severity}`,
    severity,
    confidence: "tentative",
    name: "N",
    review,
  });
}

function host(
  name: string,
  status: HostResult["status"],
  counts: [number, number, number, number],
  findings: Finding[],
  checkedAt: number | undefined,
  extra: Partial<Parameters<typeof hostResult>[0]> = {},
): HostResult {
  return hostResult({
    host: name,
    domain: "example.com",
    status,
    stealer: counts[0],
    work: counts[1],
    personal: counts[2],
    dbRecords: counts[3],
    findings,
    checkedAt,
    ...extra,
  });
}

describe("host view", () => {
  it("aHostWithLeaksShowsRiskCountsBreachAndFindings", () => {
    const r = host(
      "vpn.example.com",
      "CHECKED",
      [12, 3, 40, 7],
      [
        finding("medium", "Work accounts in leaks"),
        finding("high", "Host found in infostealer logs"),
        finding("odd", "Something else"),
      ],
      AT,
      {
        sources: [
          breachSource("Combo", "2024-03", 5),
          breachSource("Old", "2019", 1),
        ],
      },
    );
    expect(hostLines(r, AT)).toEqual([
      "vpn.example.com: High risk.",
      "Infostealer: 12. Work: 3. Host logins: 40. DB records: 7.",
      "Latest known breach: 2024-03.",
      "High: Host found in infostealer logs",
      "Medium: Work accounts in leaks",
      "Something else",
      `Checked 2026-11-17 14:02 UTC. ${NOTE}`,
    ]);
  });

  it("aLoginPageSeenInTrafficFollowsTheFirstLine", () => {
    const vpn = {
      kind: "KNOWN_PATH",
      label: "FortiGate SSL VPN",
      path: "/remote/login",
    } as const;
    const line =
      "Login page seen in traffic: FortiGate SSL VPN at /remote/login.";
    expect(
      hostLines(
        withLogin(host("a.example.com", "CLEAN", [0, 0, 0, 0], [], AT), vpn),
        AT,
      )[1],
    ).toBe(line);
    expect(
      hostLines(
        withLogin(
          host("c.example.com", "FOUND", [0, 0, 0, 0], [], undefined),
          vpn,
        ),
        AT,
      ),
    ).toEqual([
      "c.example.com was found as a subdomain of example.com and is not checked yet.",
      line,
    ]);
  });

  it("otherStatesSayWhatIsKnown", () => {
    expect(
      hostLines(host("a.example.com", "CLEAN", [0, 0, 0, 0], [], AT), AT),
    ).toEqual([
      "a.example.com: no leaks counted.",
      "Infostealer: 0. Work: 0. Host logins: 0. DB records: 0.",
      `Checked 2026-11-17 14:02 UTC. ${NOTE}`,
    ]);
    expect(
      hostLines(host("b.example.com", "NOT_CHECKED", [0, 0, 0, 0], [], AT), AT),
    ).toEqual([
      "b.example.com could not be checked.",
      "Last tried 2026-11-17 14:02 UTC.",
    ]);
    expect(
      hostLines(
        host("c.example.com", "FOUND", [0, 0, 0, 0], [], undefined),
        AT,
      ),
    ).toEqual([
      "c.example.com was found as a subdomain of example.com and is not checked yet.",
    ]);
    expect(
      hostLines(
        host(
          "d.example.com",
          "CHECKED",
          [0, 0, 1, 0],
          [finding("odd", "Odd")],
          undefined,
        ),
        AT,
      ),
    ).toEqual([
      "d.example.com: leaks counted.",
      "Infostealer: 0. Work: 0. Host logins: 1. DB records: 0.",
      "Odd",
      NOTE,
    ]);
  });

  it("aSavedResultFromTheServerSaysHowOldItIs", () => {
    const saved = host("a.example.com", "CLEAN", [0, 0, 0, 0], [], AT, {
      replayed: true,
    });
    expect(hostLines(saved, AT + 200 * MIN)[2]).toBe(
      `Checked 3 h ago (saved result), 2026-11-17 14:02 UTC. ${NOTE}`,
    );
    expect(agoText(5_000)).toBe("1 min ago");
    expect(agoText(59 * MIN)).toBe("59 min ago");
    expect(agoText(47 * HOUR)).toBe("47 h ago");
    expect(agoText(48 * HOUR)).toBe("2 days ago");
  });

  it("theFullCheckLineIsOnlyForHostsInInfostealerLogs", () => {
    expect(
      suggestsFullCheck(
        host(
          "a.example.com",
          "CHECKED",
          [2, 0, 0, 0],
          [finding("high", "Host found in infostealer logs")],
          AT,
        ),
      ),
    ).toBe(true);
    expect(
      suggestsFullCheck(
        host(
          "a.example.com",
          "CHECKED",
          [0, 3, 0, 0],
          [finding("high", "Work")],
          AT,
        ),
      ),
    ).toBe(false);
    expect(
      suggestsFullCheck(
        host("a.example.com", "NOT_CHECKED", [2, 0, 0, 0], [], AT),
      ),
    ).toBe(false);
    expect(FULL_CHECK_URL).toBe(
      "https://hirdman.pro/?utm_source=caido&utm_medium=plugin&utm_content=editor",
    );
  });

  it("theFullCheckLineIsTheServersReviewOfTheMostSevereFinding", () => {
    const r = host(
      "a.example.com",
      "CHECKED",
      [2, 0, 0, 0],
      [
        reviewed("low", "Low review."),
        reviewed("high", "High review."),
        reviewed("medium", "Medium review."),
      ],
      AT,
    );
    expect(fullCheckText(r)).toBe("High review.");
  });

  it("withoutAReviewTheFullCheckLineStaysAsItWas", () => {
    const none = host(
      "a.example.com",
      "CHECKED",
      [2, 0, 0, 0],
      [reviewed("high", undefined)],
      AT,
    );
    expect(fullCheckText(none)).toBe(FULL_CHECK);
    const blank = host(
      "a.example.com",
      "CHECKED",
      [2, 0, 0, 0],
      [reviewed("high", "  ")],
      AT,
    );
    expect(fullCheckText(blank)).toBe(FULL_CHECK);
    // A finding without a line does not hide the line of a less severe one.
    const second = host(
      "a.example.com",
      "CHECKED",
      [2, 0, 0, 0],
      [reviewed("high", undefined), reviewed("low", "Low review.")],
      AT,
    );
    expect(fullCheckText(second)).toBe("Low review.");
  });

  it("theReviewIsOneShortPlainLine", () => {
    const r = host(
      "a.example.com",
      "CHECKED",
      [2, 0, 0, 0],
      [reviewed("high", `<b>See</b>\n${"x".repeat(400)}`)],
      AT,
    );
    const text = fullCheckText(r);
    expect(text).toHaveLength(MAX_REVIEW);
    expect(text.startsWith("<b>See</b> xxx"), text).toBe(true);
    expect(text).not.toContain("\n");
  });
});
