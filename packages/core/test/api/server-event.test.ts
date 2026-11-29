import { expect, it } from "vitest";

import {
  breachSource,
  type Check,
  check,
  checkedAt,
  checkTextChars,
  type DbStats,
  type ErrorEvent,
  finding,
  HOURLY_LIMIT,
  isChecked,
  isHourlyLimit,
  type JobEvent,
  MalformedEvent,
  onePerKind,
  parseEvent,
  type ScanStarted,
  type ServerEvent,
  wasReplayed,
} from "../../src/index";

// The check event from the server's API reference, verbatim.
const CHECK = `{
  "domain": "vpn.example.com",
  "hc_corp_found": 4,
  "hc_origin_found": 0,
  "db_email_count": 12,
  "db_url_count": 3,
  "source": "burp",
  "breach_sources": [{"name": "Stealer Logs", "count": 4}],
  "stealer_count": 4,
  "hc_checked": true,
  "findings": [
    {
      "kind": "stealer_logs",
      "severity": "high",
      "confidence": "tentative",
      "name": "Infostealer records linked to host",
      "detail": "<p>…</p>",
      "background": "<p>…</p>",
      "remediation": "<p>…</p>"
    }
  ]
}`;

function event(name: string, data: string): JobEvent {
  return { seq: 1, event: name, data: JSON.parse(data) as unknown };
}

function parse(name: string, data: string): ServerEvent {
  const e = parseEvent(event(name, data));
  if (e === undefined) throw new Error(`${name} was ignored`);
  return e;
}

function parseCheck(name: string, data: string): Check {
  return parse(name, data) as Check;
}

const empty = {
  kind: undefined,
  severity: undefined,
  confidence: undefined,
  name: undefined,
  detail: undefined,
  background: undefined,
  remediation: undefined,
};

it("check event with findings", () => {
  const c = parseCheck("subdomain_check", CHECK);
  expect(c.domain).toBe("vpn.example.com");
  expect(c.stealerCount).toBe(4);
  expect(c.hcCorpFound).toBe(4);
  expect(c.hcOriginFound).toBe(0);
  expect(c.dbEmailCount).toBe(12);
  expect(c.dbUrlCount).toBe(3);
  expect(isChecked(c)).toBe(true);
  expect(c.root).toBe(false);
  expect(c.findings).toHaveLength(1);
  const f = c.findings[0];
  expect(f?.kind).toBe("stealer_logs");
  expect(f?.severity).toBe("high");
  expect(f?.confidence).toBe("tentative");
  expect(f?.name).toBe("Infostealer records linked to host");
  expect(f?.remediation).toBe("<p>…</p>");
});

it("check time, replay and review are read", () => {
  const data = CHECK.replace(
    '"hc_checked": true,',
    '"hc_checked": true, "scanned_at": "2026-11-20T14:05:31Z", "replayed": true,',
  ).replace(
    '"remediation": "<p>…</p>"',
    '"remediation": "<p>…</p>", "review": "A full review\\nshows more."',
  );
  const c = parseCheck("subdomain_check", data);
  const now = Date.parse("2026-11-20T18:00:00Z");
  expect(checkedAt(c, now)).toBe(Date.parse("2026-11-20T14:05:31Z"));
  expect(wasReplayed(c)).toBe(true);
  expect(c.findings[0]?.review).toBe("A full review shows more.");
});

it("an older server or an odd time means now", () => {
  const now = Date.parse("2026-11-20T18:00:00Z");
  const old = parseCheck("subdomain_check", CHECK);
  expect(checkedAt(old, now)).toBe(now);
  expect(wasReplayed(old)).toBe(false);
  expect(old.findings[0]?.review).toBeUndefined();
  for (const at of ["yesterday", "2026-11-21T00:00:00Z", ""]) {
    const c = parseCheck(
      "subdomain_check",
      `{"domain":"a.example.com","scanned_at":"${at}"}`,
    );
    expect(checkedAt(c, now), at).toBe(now);
  }
  const offset = parseCheck(
    "subdomain_check",
    '{"domain":"a.example.com","scanned_at":"2026-11-20T16:00:00+02:00"}',
  );
  expect(checkedAt(offset, now)).toBe(Date.parse("2026-11-20T14:00:00Z"));
});

it("missing hc checked means not checked", () => {
  const c = parseCheck("subdomain_check", '{"domain":"a.example.com"}');
  expect(isChecked(c)).toBe(false);
  expect(c.findings).toEqual([]);
});

it("hc checked false is not checked", () => {
  const c = parseCheck(
    "subdomain_check",
    '{"domain":"a.example.com","hc_checked":false}',
  );
  expect(isChecked(c)).toBe(false);
});

it("domain check is root", () => {
  const c = parseCheck("domain_check", CHECK);
  expect(c.root).toBe(true);
  expect(c.domain).toBe("vpn.example.com");
  expect(c.findings).toHaveLength(1);
});

it("cached scan started", () => {
  const cached = parse(
    "scan_started",
    '{"cached":"true","domain":"example.com","mode":"basic","scan_id":"x"}',
  ) as ScanStarted;
  expect(cached.cached).toBe(true);

  const fresh = parse(
    "scan_started",
    '{"scan_id":"x","hosts":2}',
  ) as ScanStarted;
  expect(fresh.cached).toBe(false);
  expect(fresh.hosts).toBe(2);
});

it("queued, progress and done", () => {
  expect(parse("queued", '{"position":2,"eta_sec":40}')).toEqual({
    type: "queued",
    position: 2,
    etaSec: 40,
  });
  expect(parse("progress", '{"checked":37,"total":120}')).toEqual({
    type: "progress",
    checked: 37,
    total: 120,
  });
  expect(
    parse(
      "done",
      '{"total_subdomains":120,"unchecked_hosts":3,"duration_sec":81.5}',
    ),
  ).toEqual({ type: "done", totalSubdomains: 120, uncheckedHosts: 3 });
});

it("service warning names its service", () => {
  expect(
    parse(
      "service_warning",
      '{"service":"hourly_limit","message":"Hourly host limit without a key reached"}',
    ),
  ).toEqual({
    type: "service_warning",
    service: "hourly_limit",
    message: "Hourly host limit without a key reached",
  });
});

it("the hourly limit warning is recognized", () => {
  const w = (service: string) =>
    ({ type: "service_warning", service, message: "m" }) as const;
  expect(isHourlyLimit(w(HOURLY_LIMIT))).toBe(true);
  expect(isHourlyLimit(w("other"))).toBe(false);
});

it("unknown event ignored", () => {
  expect(parseEvent(event("subdomains_found", '{"total":5}'))).toBeUndefined();
});

it("broken data throws", () => {
  expect(() => parseEvent(event("progress", '"x"'))).toThrow(MalformedEvent);
  expect(() => parseEvent(event("progress", '{"checked":"many"}'))).toThrow(
    MalformedEvent,
  );
  expect(() => parseEvent({ seq: 1, event: "done", data: undefined })).toThrow(
    MalformedEvent,
  );
  expect(() => parseEvent({ seq: 1, event: "done", data: null })).toThrow(
    MalformedEvent,
  );
});

it("error message is one line", () => {
  const data = JSON.stringify({ message: `a\r\nb\t${"x".repeat(400)}` });
  const e = parse("error", data) as ErrorEvent;
  expect(e.message.startsWith("a b")).toBe(true);
  expect(e.message).not.toMatch(/[\r\n\t]/);
  expect(e.message).toHaveLength(300);
});

// not ported: findingsOfOneKindShareTheirTexts: it checks Java string interning (assertSame); JS strings have no
//   identity to share.

it("check carries breach sources with plain dates", () => {
  const c = parseCheck(
    "subdomain_check",
    `{"domain":"a.example.com","hc_checked":true,"breach_sources":[
      {"name":"Stealer Logs","date":"2024-03-15T00:00:00Z","count":4},
      {"name":"Old\\nList","date":"soon","count":-2},
      {"name":"Y","date":"2012"},
      null]}`,
  );
  expect(c.breachSources).toEqual([
    breachSource("Stealer Logs", "2024-03-15", 4),
    breachSource("Old List", undefined, 0),
    breachSource("Y", "2012", 0),
  ]);
  expect(
    parseCheck("subdomain_check", '{"domain":"a.example.com"}').breachSources,
  ).toEqual([]);
});

it("finding texts are cut before they are kept", () => {
  const big = "x".repeat(20_000);
  const f = finding({
    kind: "stealer",
    severity: "high",
    confidence: "firm",
    name: "n".repeat(1000),
    detail: big,
    background: big,
    remediation: big,
  });
  expect(f.name).toHaveLength(300);
  expect(f.detail).toHaveLength(2000);
  expect(f.background).toHaveLength(10_000);
  expect(f.remediation).toHaveLength(10_000);
  const none = finding({});
  expect(none.name).toBeUndefined();
  expect(none.detail).toBeUndefined();
  const named = (name: string) =>
    finding({
      kind: "k",
      severity: "s",
      confidence: "c",
      name,
      detail: "d",
      background: "b",
      remediation: "r",
    });
  expect(named("short").name).toBe("short");
  expect(named("n".repeat(299)).name).toBe("n".repeat(299));
  expect(named("n".repeat(300)).name).toBe("n".repeat(300));
});

it("one per kind keeps the first and drops nulls", () => {
  const f = (kind: string, severity: string, name: string) =>
    finding({
      kind,
      severity,
      confidence: "c",
      name,
      detail: "d",
      background: "b",
      remediation: "r",
    });
  const a = f("stealer_logs", "high", "A");
  const b = f("stealer_logs", "low", "B");
  const c = f("new_kind", "low", "C");
  expect(onePerKind([a, undefined, b, c, b])).toEqual([a, c]);
  expect(onePerKind(undefined)).toEqual([]);
});

it("findings without a kind are kept unless identical", () => {
  const a = finding({ ...empty, severity: "high", confidence: "c", name: "A" });
  const b = finding({ ...empty, severity: "low", confidence: "c", name: "B" });
  const withKind = finding({
    kind: "work",
    severity: "low",
    confidence: "c",
    name: "C",
    detail: "d",
    background: "b",
    remediation: "r",
  });
  const sameKind = finding({
    kind: "work",
    severity: "low",
    confidence: "c",
    name: "D",
    detail: "d",
    background: "b",
    remediation: "r",
  });
  const aCopy = finding({
    ...empty,
    severity: "high",
    confidence: "c",
    name: "A",
  });
  expect(onePerKind([a, b, aCopy, withKind, sameKind])).toEqual([
    a,
    b,
    withKind,
  ]);
});

it("a check counts the texts it will keep", () => {
  const a = finding({
    kind: "k1",
    severity: "high",
    confidence: "c",
    name: "n",
    detail: "dd",
    background: "bbb",
    remediation: "r",
  });
  const again = finding({
    kind: "k1",
    severity: "high",
    confidence: "c",
    name: "n",
    detail: "d".repeat(500),
    background: "b",
    remediation: "r",
  });
  const c = check({
    root: false,
    domain: "a.example.com",
    hcChecked: true,
    findings: [a, again],
  });
  expect(checkTextChars(c)).toBe(2 + 4 + 1 + 1 + 2 + 3 + 1);
});

it("db stats keeps what the server sends and tolerates less", () => {
  expect(
    parse(
      "db_stats",
      '{"domain":"example.com","email_count":120,"url_count":45,"total":165,"risk":"high"}',
    ),
  ).toEqual({
    type: "db_stats",
    domain: "example.com",
    emailCount: 120,
    urlCount: 45,
    total: 165,
    risk: "high",
  });
  expect(parse("db_stats", "{}")).toEqual({
    type: "db_stats",
    domain: undefined,
    emailCount: undefined,
    urlCount: undefined,
    total: undefined,
    risk: undefined,
  });
  expect((parse("db_stats", '{"risk":"  high \\n"}') as DbStats).risk).toBe(
    "high",
  );
  expect(
    (parse("db_stats", `{"risk":"${"x".repeat(300)}"}`) as DbStats).risk,
  ).toHaveLength(20);
  expect((parse("db_stats", '{"risk":"  "}') as DbStats).risk).toBeUndefined();
});
