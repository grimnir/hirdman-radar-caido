import {
  type Check,
  type Finding,
  hostResult,
  type HostResult,
  type LoginPage,
  check as makeCheck,
  finding as makeFinding,
} from "../../src/index";

export const T1 = Date.parse("2026-11-17T10:00:00Z");
export const T2 = Date.parse("2026-11-17T11:00:00Z");
export const T3 = Date.parse("2026-11-17T12:00:00Z");

export const FORM: LoginPage = {
  kind: "PASSWORD_FORM",
  label: "Password form",
  path: "/login",
};
export const VPN: LoginPage = {
  kind: "KNOWN_PATH",
  label: "FortiGate SSL VPN",
  path: "/remote/login",
};

export function finding(kind: string, severity: string): Finding {
  return makeFinding({
    kind,
    severity,
    confidence: "tentative",
    name: `Name ${kind}`,
    detail: "<p>d</p>",
    background: "<p>b</p>",
    remediation: "<p>r</p>",
  });
}

/** A host check: 3 work, 40 host logins, 5 + 2 DB records; `checked` undefined is a check that did not run. */
export function check(
  host: string,
  checked: boolean | undefined,
  stealer: number,
  ...findings: Finding[]
): Check {
  return makeCheck({
    root: false,
    domain: host,
    hcCorpFound: 3,
    hcOriginFound: 40,
    dbEmailCount: 5,
    dbUrlCount: 2,
    stealerCount: stealer,
    hcChecked: checked,
    findings,
  });
}

/** `work`, `personal` and `db` are the hc_corp_found, hc_origin_found and db_email_count of the check. */
export function counts(
  host: string,
  stealer: number,
  work: number,
  personal: number,
  db: number,
): Check {
  return makeCheck({
    root: false,
    domain: host,
    hcCorpFound: work,
    hcOriginFound: personal,
    dbEmailCount: db,
    dbUrlCount: 0,
    stealerCount: stealer,
    hcChecked: true,
    findings: [finding("stealer_logs", "high")],
  });
}

export function failed(host: string): Check {
  return makeCheck({ root: false, domain: host, hcChecked: false });
}

export function row(
  host: string,
  stealer: number,
  checkedAt: number,
): HostResult {
  return hostResult({
    host,
    domain: "example.com",
    status: "CHECKED",
    stealer,
    findings: [finding("stealer_logs", "high")],
    checkedAt,
  });
}
