import { describe, expect, it } from "vitest";

import {
  attackBand,
  attackPoints,
  attackReasons,
  BREACH_UNKNOWN,
  breachDay,
  cutoffDay,
  type HostResult,
  hostResult,
  isRecentBreach,
  type LoginKind,
  type LoginPage,
} from "../../src/index";

function host(
  stealer: number,
  work: number,
  personal: number,
  login: LoginPage | undefined,
  priority: number | undefined,
): HostResult {
  return hostResult({
    host: "h.example.com",
    domain: "example.com",
    status: "CHECKED",
    stealer,
    work,
    personal,
    checkedAt: 0,
    login,
    priority,
  });
}

function page(kind: LoginKind, label = "Label"): LoginPage {
  return { kind, label, path: "/" };
}

const FORTI = page("KNOWN_PATH", "FortiGate SSL VPN");

function day(y: number, m: number, d: number): number {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return t.getTime() / 86_400_000;
}

describe("attack order", () => {
  it("eachSignalAddsItsPoints", () => {
    expect(attackPoints(host(0, 0, 0, undefined, undefined), false)).toBe(0);
    expect(attackPoints(host(0, 0, 0, FORTI, undefined), false)).toBe(3);
    expect(
      attackPoints(host(0, 0, 0, page("FEDERATED"), undefined), false),
    ).toBe(3);
    expect(
      attackPoints(host(0, 0, 0, page("HTTP_AUTH"), undefined), false),
    ).toBe(2);
    expect(
      attackPoints(host(0, 0, 0, page("PASSWORD_FORM"), undefined), false),
    ).toBe(1);
    expect(attackPoints(host(1, 0, 0, undefined, undefined), false)).toBe(3);
    expect(attackPoints(host(0, 1, 0, undefined, undefined), false)).toBe(2);
    expect(attackPoints(host(0, 0, 1, undefined, undefined), false)).toBe(1);
    expect(attackPoints(host(0, 0, 0, undefined, undefined), true)).toBe(1);
  });

  it("remoteAccessAndSignOnProductsScoreThreeAndOtherProductsTwo", () => {
    for (const label of [
      "AD FS sign-in",
      "Outlook on the web",
      "Exchange admin center",
      "FortiGate SSL VPN",
      "Cisco AnyConnect VPN",
      "Ivanti Connect Secure VPN",
      "Palo Alto GlobalProtect VPN",
      "Citrix Gateway",
      "F5 BIG-IP APM",
      "Keycloak sign-in",
      "Remote Desktop Web Access",
      "CAS sign-in",
      "SonicWall SSL VPN",
      "Sophos",
      "Check Point",
      "VMware Horizon",
    ]) {
      expect(
        attackPoints(
          host(0, 0, 0, page("KNOWN_PATH", label), undefined),
          false,
        ),
        label,
      ).toBe(3);
    }
    for (const label of [
      "WordPress login",
      "GitLab",
      "Jira",
      "Confluence",
      "Jenkins",
      "Zimbra",
    ]) {
      expect(
        attackPoints(
          host(0, 0, 0, page("KNOWN_PATH", label), undefined),
          false,
        ),
        label,
      ).toBe(2);
    }
    // A label the table does not know is an other product.
    expect(
      attackPoints(host(0, 0, 0, page("KNOWN_PATH"), undefined), false),
    ).toBe(2);
    for (const label of [
      "Microsoft Entra ID sign-in",
      "Okta sign-in",
      "Google sign-in",
    ]) {
      expect(
        attackPoints(host(0, 0, 0, page("FEDERATED", label), undefined), false),
        label,
      ).toBe(3);
    }
  });

  it("onlyTheTopServerPriorityCounts", () => {
    expect(attackPoints(host(0, 0, 0, undefined, 3), false)).toBe(2);
    expect(attackPoints(host(0, 0, 0, undefined, 2), false)).toBe(0);
    expect(attackPoints(host(0, 0, 0, undefined, 0), false)).toBe(0);
  });

  it("theBestPossibleHostScoresTwelve", () => {
    expect(attackPoints(host(5, 5, 5, FORTI, 3), true)).toBe(12);
  });

  it("bandsHaveTheirEdges", () => {
    expect(attackBand(0)).toBe("P4");
    expect(attackBand(1)).toBe("P3");
    expect(attackBand(3)).toBe("P3");
    expect(attackBand(4)).toBe("P2");
    expect(attackBand(6)).toBe("P2");
    expect(attackBand(7)).toBe("P1");
    expect(attackBand(12)).toBe("P1");
  });

  it("reasonsNameWhatScored", () => {
    const h = host(
      12,
      0,
      0,
      { kind: "KNOWN_PATH", label: "FortiGate SSL VPN", path: "/remote/login" },
      3,
    );
    expect(attackReasons(h, false)).toBe(
      "login page seen: FortiGate SSL VPN, 12 infostealer records, remote access host",
    );
    expect(attackReasons(host(1, 2, 3, undefined, undefined), true)).toBe(
      "1 infostealer record, 2 work email records, 3 host login records, breach in the last 12 months",
    );
    expect(attackReasons(host(0, 0, 0, undefined, 1), false)).toBe("");
    expect(
      attackReasons(
        host(0, 0, 0, page("HTTP_AUTH", "HTTP Basic sign-in"), undefined),
        false,
      ),
    ).toBe("HTTP auth seen: HTTP Basic sign-in");
    expect(
      attackReasons(host(0, 0, 0, page("PASSWORD_FORM"), undefined), false),
    ).toBe("password form seen");
  });

  it("breachDatesCountToTheLastDayTheyMayMean", () => {
    expect(breachDay("2025")).toBe(day(2025, 12, 31));
    expect(breachDay("2024-02")).toBe(day(2024, 2, 29));
    expect(breachDay("2024-03-21")).toBe(day(2024, 3, 21));
    for (const bad of [
      undefined,
      "",
      "x",
      "2024-13",
      "2024-02-30",
      "24-01",
      "2024/01",
      "2024-1",
      "20240321",
      " 2024",
    ]) {
      expect(breachDay(bad), String(bad)).toBe(BREACH_UNKNOWN);
    }
  });

  it("recentMeansNotOlderThanTheCutoffMonths", () => {
    const today = Date.UTC(2026, 10, 28);
    const cutoff = cutoffDay(today, 12);
    expect(cutoff).toBe(day(2025, 11, 28));
    expect(isRecentBreach(breachDay("2025-11-28"), cutoff)).toBe(true);
    expect(isRecentBreach(breachDay("2025-11-27"), cutoff)).toBe(false);
    // A month or a year date may mean its last day.
    expect(isRecentBreach(breachDay("2025-11"), cutoff)).toBe(true);
    expect(isRecentBreach(breachDay("2025"), cutoff)).toBe(true);
    expect(isRecentBreach(breachDay("2024"), cutoff)).toBe(false);
    expect(isRecentBreach(BREACH_UNKNOWN, cutoff)).toBe(false);
    expect(isRecentBreach(breachDay("2027-01-01"), cutoff)).toBe(true);
  });
});
