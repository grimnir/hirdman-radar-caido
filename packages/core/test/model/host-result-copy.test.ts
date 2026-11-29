import { expect, it } from "vitest";

import {
  breachSource,
  changeText,
  check as checkOf,
  finding,
  type HostResult,
  hostResult,
  previous,
  ResultStore,
  withLogin,
  withPrevious,
  withPriority,
  withTriage,
} from "../../src/index";
import { finding as finding_ } from "../support/store-samples";

const T = Date.parse("2026-11-17T10:00:00Z");

/** Every field set to something other than its default. */
const FULL: HostResult = hostResult({
  host: "example.com",
  domain: "example.com",
  status: "CHECKED",
  stealer: 1,
  work: 2,
  personal: 3,
  dbRecords: 4,
  findings: [
    finding({
      kind: "stealer",
      severity: "high",
      confidence: "tentative",
      name: "Name stealer",
      detail: "<p>d</p>",
      background: "<p>b</p>",
      remediation: "<p>r</p>",
    }),
  ],
  checkedAt: T,
  sources: [breachSource("S", "2024", 1)],
  login: { kind: "PASSWORD_FORM", label: "Password form", path: "/login" },
  replayed: true,
  previous: previous(1, 1, 1, 1, T - 60_000, true),
  wholeDomain: true,
  priority: 3,
  triage: { status: "DONE", note: "n" },
});

it("theFixtureSetsEveryField", () => {
  for (const [name, v] of Object.entries(FULL)) {
    const empty =
      v === undefined || v === false || (Array.isArray(v) && v.length === 0);
    expect(empty, name).toBe(false);
  }
});

it("everyWithMethodKeepsTheFieldsItDoesNotChange", () => {
  const withers: Record<string, (r: HostResult, v: never) => HostResult> = {
    login: withLogin,
    previous: withPrevious,
    priority: withPriority,
    triage: withTriage,
  };
  for (const [field, wither] of Object.entries(withers)) {
    const same = FULL[field as keyof HostResult] as never;
    expect(wither(FULL, same), field).toEqual(FULL);
  }
  expect(Object.keys(withers).length).toBeGreaterThanOrEqual(3);
});

it("each with helper changes only its own field", () => {
  const login = {
    kind: "KNOWN_PATH" as const,
    label: "Citrix Gateway",
    path: "/vpn/index.html",
  };
  expect(withLogin(FULL, login)).toEqual({ ...FULL, login });
  expect(withLogin(FULL, undefined).login).toBeUndefined();
  expect(withPriority(FULL, 1)).toEqual({ ...FULL, priority: 1 });
  expect(withTriage(FULL, { status: "NEW", note: "" }).triage.status).toBe(
    "NEW",
  );
  expect(withPrevious(FULL, undefined)).toEqual({
    ...FULL,
    previous: undefined,
  });
});

it("aRootWithALoginPageKeepsItsMarkThroughScansAndNotes", () => {
  const s = new ResultStore();
  const scan = (db: number, rootCheck: boolean, at: number, unit = 0) =>
    s.apply(
      "example.com",
      checkOf({
        root: rootCheck,
        domain: "example.com",
        dbEmailCount: db,
        hcChecked: true,
        findings: [finding_("breached_db_records", "low")],
      }),
      at + unit,
    )!;
  scan(11850, true, T);
  s.noteLogin("example.com", {
    kind: "PASSWORD_FORM",
    label: "Password form",
    path: "/login",
  });
  expect(s.host("example.com")!.wholeDomain).toBe(true);
  // A second domain scan, then a host check of the same name.
  scan(11900, true, T, 60_000);
  const scanned = s.host("example.com")!;
  expect(scanned.wholeDomain).toBe(true);
  expect(changeText(scanned)).toBe("DB records +50");
  const host = scan(150, false, T, 120_000);
  expect(host.wholeDomain).toBe(false);
  expect(changeText(host)).toBe("");
});

it("aNotedLoginKeepsThePriority", () => {
  const s = new ResultStore();
  s.found(
    "example.com",
    ["vpn.example.com"],
    new Map([["vpn.example.com", 3]]),
  );
  s.noteLogin("vpn.example.com", {
    kind: "PASSWORD_FORM",
    label: "Password form",
    path: "/login",
  });
  expect(s.host("vpn.example.com")!.priority).toBe(3);
});
