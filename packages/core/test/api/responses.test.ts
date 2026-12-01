import { expect, it } from "vitest";

import {
  arr,
  int,
  jobRequestJson,
  jobRequestOfDomain,
  jobRequestOfHosts,
  MalformedAnswer,
  MalformedEvent,
  obj,
  oneLine,
  optInt,
  optStr,
  parseJobPage,
  parseJson,
  parseMeta,
  parseSavedScan,
  parseSubdomainList,
  savedChecks,
  str,
} from "../../src/index";

import { META, PAGE, SUBDOMAINS } from "./samples";

it("meta parses", () => {
  const m = parseMeta(parseJson(META));
  expect(m.apiVersion).toBe(1);
  expect(m.minPluginVersion).toBe("0.1.0");
  expect(m.keyName).toBe("anonymous");
  expect(m.limits).toEqual({
    maxHosts: 50,
    hostsPerSec: 1.5,
    hostsPerHour: 300,
    hostsLeft: undefined,
  });
  expect(m.notes.countsOnly.startsWith("Counts only")).toBe(true);
  expect(m.notes.coverage.startsWith("The automated check")).toBe(true);
});

it("meta hosts left is read when sent", () => {
  const m = parseMeta(
    parseJson(
      META.replace(
        '"hosts_per_hour": 300',
        '"hosts_per_hour": 300, "hosts_left": 120',
      ),
    ),
  );
  expect(m.limits).toEqual({
    maxHosts: 50,
    hostsPerSec: 1.5,
    hostsPerHour: 300,
    hostsLeft: 120,
  });
  expect(parseMeta(parseJson(META)).limits.hostsLeft).toBeUndefined();
});

it("meta with a wrong type or no limits is malformed", () => {
  expect(() => parseMeta(parseJson('{"api_version":"1"}'))).toThrow(
    MalformedAnswer,
  );
  expect(() => parseMeta(parseJson('{"api_version":1}'))).toThrow(
    MalformedAnswer,
  );
});

it("job page parses", () => {
  const p = parseJobPage(parseJson(PAGE));
  expect(p.events).toHaveLength(2);
  expect(p.next).toBe(2);
  expect(p.done).toBe(false);
  expect(p.events[0]?.event).toBe("queued");
  expect(p.events[0]?.seq).toBe(1);
  expect((p.events[0]?.data as { eta_sec: number }).eta_sec).toBe(40);
});

it("empty job page has no events", () => {
  const p = parseJobPage(parseJson('{"next":7,"done":true}'));
  expect(p.events).toEqual([]);
  expect(p.done).toBe(true);
});

it("subdomains parse", () => {
  const s = parseSubdomainList(parseJson(SUBDOMAINS));
  expect(s.domain).toBe("example.com");
  expect(s.subdomains).toEqual([
    { host: "vpn.example.com", priority: 3 },
    { host: "blog.example.com", priority: 0 },
  ]);
  expect(s.failedSources).toEqual(["crtsh"]);
});

it("job request json", () => {
  expect(jobRequestJson(jobRequestOfDomain("example.com", true))).toBe(
    '{"domain":"example.com","rescan":true}',
  );
  expect(jobRequestJson(jobRequestOfDomain("example.com", false))).toBe(
    '{"domain":"example.com","rescan":false}',
  );
  expect(jobRequestJson(jobRequestOfHosts(["a", "b"]))).toBe(
    '{"hosts":["a","b"]}',
  );
  expect(jobRequestJson(jobRequestOfHosts(["a", "b"], true))).toBe(
    '{"hosts":["a","b"],"rescan":true}',
  );
  expect(jobRequestJson(jobRequestOfHosts(["a"], false))).toBe(
    '{"hosts":["a"]}',
  );
});

it("a saved scan replays its root check and then every subdomain check", () => {
  const s = parseSavedScan(
    parseJson(`{
      "domain": "example.com", "status": "done", "scanned_at": "2026-11-20T14:00:00Z",
      "db_stats": {"email_count": 3, "risk": "high"},
      "domain_check": {"domain": "example.com", "hc_checked": true},
      "subdomains": [
        {"domain": "a.example.com", "scanned_at": "2026-11-19T10:00:00Z"},
        null,
        {"domain": "b.example.com"}
      ],
      "subdomain_limit": {"count": 2, "discovered": 9},
      "summary": {"total_subdomains": 2, "unchecked_hosts": 0}
    }`),
  );
  expect(s.dbStats?.emailCount).toBe(3);
  expect(s.subdomainLimit).toEqual({
    type: "subdomain_limit",
    count: 2,
    discovered: 9,
  });
  expect(s.summary?.totalSubdomains).toBe(2);
  const cs = savedChecks(s);
  expect(cs.map((c) => [c.domain, c.root, c.replayed, c.scannedAt])).toEqual([
    ["example.com", true, true, "2026-11-20T14:00:00Z"],
    ["a.example.com", false, true, "2026-11-19T10:00:00Z"],
    ["b.example.com", false, true, "2026-11-20T14:00:00Z"],
  ]);
  expect(savedChecks(parseSavedScan(parseJson("{}")))).toEqual([]);
});

it("one line handles short text", () => {
  expect(oneLine("  plain ")).toBe("plain");
  expect(oneLine("a\u0000\u001b\u0085b")).toBe("a b");
  // Bidi overrides could make a server string read differently in Caido.
  expect(oneLine("evil\u202Etxt.exe")).toBe("evil txt.exe");
});

it("the json readers take known fields strictly and ignore unknown ones", () => {
  const o = obj(
    parseJson('{"a":"x","n":3,"extra":[1],"nil":null,"list":["p",null,"q"]}'),
  );
  expect(str(o, "a")).toBe("x");
  expect(int(o, "n")).toBe(3);
  expect(optStr(o, "nil")).toBeUndefined();
  expect(optInt(o, "missing")).toBeUndefined();
  expect(arr(o, "list")).toEqual(["p", "q"]);
  expect(arr(o, "missing")).toEqual([]);
});

it("a wrong type in a known field is malformed", () => {
  const o = obj(parseJson('{"a":1,"n":1.5,"s":"3","list":{}}'));
  expect(() => str(o, "a")).toThrow(MalformedAnswer);
  expect(() => int(o, "n")).toThrow(MalformedAnswer);
  expect(() => int(o, "s")).toThrow(MalformedAnswer);
  expect(() => arr(o, "list")).toThrow(MalformedAnswer);
  expect(() => str(o, "gone")).toThrow("field gone is missing");
});

it("text that is not an object or not JSON is malformed", () => {
  expect(() => parseJson("<html>")).toThrow(MalformedAnswer);
  expect(() => obj(parseJson("[1]"))).toThrow(MalformedAnswer);
  expect(() => obj(parseJson("null"))).toThrow(MalformedAnswer);
});

it("a malformed event names the event and its number on one line", () => {
  expect(new MalformedEvent("queued", 4, "bad\nposition").message).toBe(
    "Malformed queued event #4: bad position",
  );
});
