import { describe, expect, it } from "vitest";

import { limitsAgain, limitsEstimate, limitsLine } from "../../src/index";
import { limits } from "../support/meta-samples";

describe("limits text", () => {
  it("freeLimitsLine", () => {
    expect(limitsLine(limits(50, 1.5, 300))).toBe(
      "Free limits: up to 50 hosts per check and 300 per hour from your address.",
    );
    expect(limitsLine(limits(400, 1.5, 0))).toBeUndefined();
    expect(limitsLine(undefined)).toBeUndefined();
  });

  it("theLineCountsTheHostsLeftWhenTheServerSaysSo", () => {
    expect(limitsLine(limits(50, 1.5, 300, 240))).toBe(
      "Free limits: 50 per check, 300 per hour; 240 left now, +5 a minute",
    );
    expect(limitsLine(limits(50, 1.5, 300, 0))).toBe(
      "Free limits: 50 per check, 300 per hour; 0 left now, +5 a minute",
    );
    expect(limitsLine(limits(50, 1.5, 100, 7))).toBe(
      "Free limits: 50 per check, 100 per hour; 7 left now, +1.7 a minute",
    );
    // No hosts_left (older server): the old line. No hourly limit (a key): no line.
    expect(limitsLine(limits(50, 1.5, 300, undefined))).toBe(
      "Free limits: up to 50 hosts per check and 300 per hour from your address.",
    );
    expect(limitsLine(limits(400, 1.5, 0, 12))).toBeUndefined();
  });

  it("theEstimateComparesTheHostsWithWhatIsLeft", () => {
    expect(limitsEstimate(120, limits(50, 1.5, 300, 240))).toBe(
      "Estimate: up to 120 hosts of the 240 left this hour.",
    );
    expect(limitsEstimate(1, limits(50, 1.5, 300, 1))).toBe(
      "Estimate: up to 1 host of the 1 left this hour.",
    );
    expect(limitsEstimate(300, limits(50, 1.5, 300, 40))).toBe(
      "Estimate: up to 300 hosts, but only 40 are left this hour; the rest stay Not checked yet.",
    );
    expect(limitsEstimate(0, limits(50, 1.5, 300, 40))).toBeUndefined();
    expect(limitsEstimate(10, limits(50, 1.5, 300, undefined))).toBeUndefined();
    expect(limitsEstimate(10, limits(400, 1.5, 0, 5))).toBeUndefined();
    expect(limitsEstimate(10, undefined)).toBeUndefined();
  });

  it("theQuestionForAnOldCheckSaysHowManyHostsTheHourAllows", () => {
    expect(limitsAgain(60, undefined)).toBe(
      "Check 60 hosts again? Their last check is more than 7 days old.",
    );
    expect(limitsAgain(60, limits(50, 1.5, 300, 120))).toBe(
      "Check 60 hosts again? Their last check is more than 7 days old. Your address can check 120 more hosts this hour.",
    );
    // "keep Burp open" becomes "keep Caido open".
    expect(limitsAgain(700, limits(50, 1.5, 300, 120))).toBe(
      "Check 700 hosts again? Their last check is more than 7 days old. Your address can check 120 more hosts this hour and 300 an hour after that, so this takes about 2 h; keep Caido open.",
    );
    expect(limitsAgain(60, limits(50, 1.5, 300))).toBe(
      "Check 60 hosts again? Their last check is more than 7 days old.",
    );
    expect(limitsAgain(1, undefined)).toBe(
      "Check 1 host again? Their last check is more than 7 days old.",
    );
  });
});
