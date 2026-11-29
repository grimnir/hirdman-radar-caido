import { expect, it } from "vitest";

import {
  breachSource,
  changeText,
  checkedBefore,
  finding,
  FRESH_FOR_MS,
  freshAt,
  hostResult,
  type HostResult,
  type HostStatus,
  hostWithoutCounts,
  latestBreach,
  newSinceLastCheck,
  previous,
  PREVIOUS_FIRST,
  review,
  STALE_AFTER_MS,
  typeLabel,
} from "../../src/index";

const NOW = Date.parse("2026-11-18T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

function row(status: HostStatus, checkedAt: number | undefined): HostResult {
  return hostResult({
    host: "a.example.com",
    domain: "example.com",
    status,
    checkedAt,
  });
}

it("onlyASuccessfulCheckOfTheLast24HoursIsFresh", () => {
  expect(freshAt(row("CHECKED", NOW - 23 * HOUR), NOW)).toBe(true);
  expect(freshAt(row("CLEAN", NOW - MINUTE), NOW)).toBe(true);
  expect(freshAt(row("CLEAN", NOW - 25 * HOUR), NOW)).toBe(false);
  expect(freshAt(row("NOT_CHECKED", NOW - MINUTE), NOW)).toBe(false);
  expect(freshAt(row("FOUND", undefined), NOW)).toBe(false);
  expect(freshAt(row("CLEAN", undefined), NOW)).toBe(false);
  expect(FRESH_FOR_MS).toBe(24 * HOUR);
});

it("aRowKeepsOneFindingPerKindAndTheFirstWins", () => {
  const f = (kind: string, severity: string, name: string) =>
    finding({
      kind,
      severity,
      confidence: "tentative",
      name,
      detail: "d",
      background: "b",
      remediation: "r",
    });
  const first = f("stealer_logs", "high", "First");
  const again = f("stealer_logs", "low", "Again");
  const other = f("work_accounts", "high", "Work");
  const future = f("a_new_kind", "info", "New");
  const r = hostResult({
    host: "a.example.com",
    domain: "example.com",
    status: "CHECKED",
    findings: [first, again, other, again, future],
    checkedAt: NOW,
  });
  expect(r.findings).toEqual([first, other, future]);
});

it("aRowKeepsAtMostTenFindings", () => {
  // The contract has four kinds; a server that sends thousands must not flood the findings and the project.
  const many = Array.from({ length: 50 }, (_, i) =>
    finding({ kind: `kind${i}`, severity: "high", name: `F${i}` }),
  );
  const r = hostResult({
    host: "a.example.com",
    domain: "example.com",
    status: "CHECKED",
    findings: many,
    checkedAt: NOW,
  });
  expect(r.findings.map((f) => f.name)).toEqual([
    "F0",
    "F1",
    "F2",
    "F3",
    "F4",
    "F5",
    "F6",
    "F7",
    "F8",
    "F9",
  ]);
  // A project file may hold a missing finding; it is dropped, not kept for the findings to trip on.
  const first = many.slice(0, 1);
  expect(
    hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CHECKED",
      findings: [undefined, ...first],
      checkedAt: NOW,
    }).findings,
  ).toEqual(first);
});

it("a row keeps at most ten sources and drops unnamed ones", () => {
  const sources = [
    breachSource(undefined, "2024", 1),
    breachSource("", "2024", 1),
    ...Array.from({ length: 12 }, (_, i) =>
      breachSource(`S${i}`, undefined, 1),
    ),
  ];
  const r = hostResult({
    host: "a.example.com",
    domain: "example.com",
    status: "CHECKED",
    sources,
  });
  expect(r.sources.map((s) => s.name)).toEqual(
    Array.from({ length: 10 }, (_, i) => `S${i}`),
  );
});

it("a priority outside 0 to 3 is dropped", () => {
  const p = (priority: number | undefined) =>
    hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "FOUND",
      priority,
    }).priority;
  expect(p(3)).toBe(3);
  expect(p(0)).toBe(0);
  expect(p(4)).toBeUndefined();
  expect(p(-1)).toBeUndefined();
  expect(p(1.5)).toBeUndefined();
  expect(
    typeLabel(
      hostResult({ host: "h", domain: "d", status: "FOUND", priority: 3 }),
    ),
  ).toBe("Remote access");
  expect(typeLabel(row("FOUND", undefined))).toBe("");
});

it("changeText compares against the previous check", () => {
  const base = {
    host: "a.example.com",
    domain: "example.com",
    status: "CHECKED" as const,
    checkedAt: NOW,
  };
  const prev = previous(1, 1, 2, 10, NOW - HOUR);
  const r = hostResult({
    ...base,
    stealer: 13,
    work: 1,
    personal: 1,
    dbRecords: 10,
    previous: prev,
  });
  expect(changeText(r)).toBe("Infostealer +12, Host logins -1");
  expect(newSinceLastCheck(r)).toBe(true);
  const first = hostResult({ ...base, stealer: 2, previous: PREVIOUS_FIRST });
  expect(changeText(first)).toBe("new");
  expect(changeText(hostResult({ ...base, previous: PREVIOUS_FIRST }))).toBe(
    "",
  );
  expect(changeText(hostResult(base))).toBe("");
  // A domain scan root and a host check do not compare DB records.
  const whole = hostResult({
    ...base,
    dbRecords: 99,
    previous: previous(0, 0, 0, 1, NOW - HOUR, true),
  });
  expect(changeText(whole)).toBe("");
});

it("review picks the line of the most severe finding and cuts it", () => {
  const long = "x".repeat(300);
  const r = hostResult({
    host: "a.example.com",
    domain: "example.com",
    status: "CHECKED",
    findings: [
      finding({ kind: "a", severity: "low", review: "low one" }),
      finding({ kind: "b", severity: "high", review: long }),
      finding({ kind: "c", severity: "high", review: "later high" }),
    ],
  });
  expect(review(r)).toBe("x".repeat(200));
  expect(review(row("CHECKED", NOW))).toBeUndefined();
});

it("latestBreach, checkedBefore and the staleness window", () => {
  const r = hostResult({
    host: "a.example.com",
    domain: "example.com",
    status: "CHECKED",
    checkedAt: NOW - 8 * 24 * HOUR,
    sources: [
      breachSource("A", "2019", 1),
      breachSource("B", "2024-03", 1),
      breachSource("C", undefined, 1),
    ],
  });
  expect(latestBreach(r)).toBe("2024-03");
  expect(latestBreach(row("CHECKED", NOW))).toBeUndefined();
  expect(checkedBefore(r, NOW - STALE_AFTER_MS)).toBe(true);
  expect(checkedBefore(row("NOT_CHECKED", 0), NOW)).toBe(false);
  expect(
    hostWithoutCounts("h.example.com", "example.com", "FOUND", undefined),
  ).toMatchObject({ stealer: 0, findings: [], checkedAt: undefined });
});
