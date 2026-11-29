import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

import {
  ApiException,
  type Check,
  checkedAt,
  isChecked,
  type JobEvent,
  type Meta,
  parseEvent,
  parseJobPage,
  parseJson,
  parseMeta,
  parseSubdomainList,
  reply,
  wasReplayed,
} from "../../src/index";

import { PAGE, SUBDOMAINS } from "./samples";

// The parsers against the examples of the server's API document (test/fixtures/api-v1): every example is read, a
// field a newer server adds changes nothing, and a field the document calls optional may be missing.

type Json = Record<string, unknown>;

const DIR = path.join(__dirname, "..", "fixtures", "api-v1");

/** Fields the document says an older server does not send. */
const OPTIONAL = new Set([
  "scanned_at",
  "replayed",
  "review",
  "hosts_left",
  "announcement",
  "latest_plugin_version",
  "release_url",
  "acceptable_use",
  "code",
]);

function fixtures(): Map<string, Json> {
  const all = new Map<string, Json>();
  for (const f of readdirSync(DIR)
    .filter((n) => n.endsWith(".json"))
    .sort()) {
    all.set(
      f.replace(".json", ""),
      JSON.parse(readFileSync(path.join(DIR, f), "utf8")) as Json,
    );
  }
  return all;
}

function deepCopy<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** What the plugin makes of one example: the parsed value, comparable with toEqual. */
function parse(name: string, json: Json): unknown {
  const body = JSON.stringify(json);
  switch (name) {
    case "get-api-v1-meta":
      return parseMeta(parseJson(body));
    case "get-api-v1-subdomains-domain-x-rescan-true":
      return parseSubdomainList(parseJson(body));
    case "get-api-v1-jobs-id-after-n": {
      const page = parseJobPage(parseJson(body));
      return [
        page.next,
        page.done,
        ...page.events.map((e) => [e.seq, e.event, parseEvent(e)]),
      ];
    }
    case "check-events-in-api-v1":
      return parseEvent({ seq: 1, event: "subdomain_check", data: json });
    case "errors-and-retries": {
      const e = ApiException.http(reply(429, {}, body));
      return [e.kind, e.status, String(e.serverMessage)];
    }
    default:
      throw new Error(
        `a new example in the document: add it to contract.test.ts parse: ${name}`,
      );
  }
}

function isCheck(v: unknown): v is Check {
  return (
    typeof v === "object" &&
    v !== null &&
    (v as { type?: unknown }).type === "check"
  );
}

function isMeta(v: unknown): v is Meta {
  return typeof v === "object" && v !== null && "keyName" in v;
}

/** What must not depend on an optional field: the parse with the optional values left out. */
function shape(parsed: unknown): unknown {
  if (parsed === undefined) return "DROPPED";
  if (isCheck(parsed)) {
    return [
      parsed.root,
      parsed.domain,
      parsed.hcCorpFound,
      parsed.hcOriginFound,
      parsed.dbEmailCount,
      parsed.dbUrlCount,
      parsed.stealerCount,
      isChecked(parsed),
      parsed.breachSources,
      parsed.findings.map((f) => [
        String(f.kind),
        String(f.severity),
        String(f.name),
        String(f.detail),
        String(f.background),
        String(f.remediation),
      ]),
    ];
  }
  if (isMeta(parsed)) {
    return [
      parsed.apiVersion,
      parsed.minPluginVersion,
      parsed.keyName,
      parsed.limits.maxHosts,
      parsed.limits.hostsPerSec,
      parsed.limits.hostsPerHour,
      parsed.notes.database,
      parsed.notes.coverage,
      parsed.notes.countsOnly,
    ];
  }
  if (Array.isArray(parsed)) return parsed.map(shape);
  return parsed;
}

/** What a newer server may add: one of every JSON type, the structured ones holding objects too. */
function future(): unknown[] {
  return [
    "text",
    42,
    1.5,
    true,
    null,
    [1, "a", null, { k: 1 }],
    { k: { n: 1 } },
  ];
}

/** Adds x_future to every object, the ones inside arrays and inside other objects included. */
function addFuture(e: unknown, value: unknown): void {
  if (Array.isArray(e)) {
    e.forEach((child) => {
      addFuture(child, value);
    });
  } else if (typeof e === "object" && e !== null) {
    const o = e as Json;
    Object.values(o).forEach((child) => {
      addFuture(child, value);
    });
    o["x_future"] = deepCopy(value);
  }
}

/** Every object that holds an optional field, in a fixed order. */
function holders(e: unknown, out: Json[]): void {
  if (Array.isArray(e)) {
    e.forEach((child) => {
      holders(child, out);
    });
  } else if (typeof e === "object" && e !== null) {
    const o = e as Json;
    if (Object.keys(o).some((k) => OPTIONAL.has(k))) out.push(o);
    Object.values(o).forEach((child) => {
      holders(child, out);
    });
  }
}

/** A missing optional field reads as "not sent", not as zero or as a broken event. */
function effect(field: string, parsed: unknown): void {
  const now = Date.parse("2026-11-26T00:00:00Z");
  const asCheck = (): Check => {
    if (!isCheck(parsed)) throw new Error("not a check");
    return parsed;
  };
  const asMeta = (): Meta => parsed as Meta;
  switch (field) {
    case "hosts_left":
      expect(asMeta().limits.hostsLeft).toBeUndefined();
      break;
    case "announcement":
      expect(asMeta().notes.announcement).toBeUndefined();
      break;
    case "latest_plugin_version":
      expect(asMeta().latestPluginVersion).toBeUndefined();
      break;
    case "release_url":
      expect(asMeta().releaseUrl).toBeUndefined();
      break;
    case "replayed":
      expect(wasReplayed(asCheck())).toBe(false);
      break;
    case "scanned_at":
      expect(checkedAt(asCheck(), now)).toBe(now);
      break;
    case "review":
      expect(asCheck().findings[0]?.review).toBeUndefined();
      break;
    default:
      break;
  }
}

it("every example of the document is read by the plugin", () => {
  const all = fixtures();
  expect(all.size, [...all.keys()].join(", ")).toBe(5);
  for (const [name, json] of all) {
    const parsed = parse(name, json);
    expect(parsed, name).not.toBeUndefined();
    expect(shape(parsed), `${name} was dropped`).not.toBe("DROPPED");
  }
});

it("the examples say what the plugin reads", () => {
  const all = fixtures();
  const get = (n: string): Json => {
    const j = all.get(n);
    if (j === undefined) throw new Error(n);
    return j;
  };
  const meta = parse("get-api-v1-meta", get("get-api-v1-meta")) as Meta;
  expect(meta.limits).toEqual({
    maxHosts: 50,
    hostsPerSec: 1.5,
    hostsPerHour: 300,
    hostsLeft: 300,
  });
  expect(meta.latestPluginVersion).toBe("0.2.0");
  expect(meta.notes.announcement).toBe("Checks are slower today.");
  const c = parse(
    "check-events-in-api-v1",
    get("check-events-in-api-v1"),
  ) as Check;
  expect(c.domain).toBe("vpn.example.com");
  expect(isChecked(c)).toBe(true);
  expect(wasReplayed(c)).toBe(false);
  expect(c.stealerCount).toBe(4);
  expect(c.findings[0]?.kind).toBe("stealer_logs");
  const page = parseJobPage(get("get-api-v1-jobs-id-after-n"));
  expect(page.next).toBe(2);
  expect(page.done).toBe(false);
  expect(page.events.map((e: JobEvent) => e.event)).toEqual([
    "queued",
    "scan_started",
  ]);
  expect(parseEvent(page.events[0] as JobEvent)).toEqual({
    type: "queued",
    position: 1,
    etaSec: 40,
  });
  expect(parseEvent(page.events[1] as JobEvent)).toEqual({
    type: "scan_started",
    hosts: undefined,
    cached: false,
  });
  expect(
    parse(
      "get-api-v1-subdomains-domain-x-rescan-true",
      get("get-api-v1-subdomains-domain-x-rescan-true"),
    ),
  ).toEqual({
    domain: "example.com",
    subdomains: [
      { host: "vpn.example.com", priority: 3 },
      { host: "blog.example.com", priority: 0 },
    ],
    failedSources: ["crtsh"],
  });
  expect(parse("errors-and-retries", get("errors-and-retries"))).toEqual([
    "http",
    429,
    "hourly limit without a key: 300 hosts per hour",
  ]);
});

it("a field a newer server adds changes nothing", () => {
  for (const [name, json] of fixtures()) {
    const expected = parse(name, json);
    future().forEach((value, i) => {
      const extended = deepCopy(json);
      addFuture(extended, value);
      expect(JSON.stringify(extended)).toContain("x_future");
      expect(parse(name, extended), `${name} with x_future #${i}`).toEqual(
        expected,
      );
    });
  }
});

it("every optional field may be missing one at a time", () => {
  const seen = new Set<string>();
  for (const [name, json] of fixtures()) {
    const baseline = parse(name, json);
    const hs: Json[] = [];
    holders(json, hs);
    for (const [h, holder] of hs.entries()) {
      for (const field of OPTIONAL) {
        if (!(field in holder)) continue;
        seen.add(field);
        const cut = deepCopy(json);
        const copies: Json[] = [];
        holders(cut, copies);

        delete copies[h]?.[field];
        const without = parse(name, cut);
        expect(shape(without), `${name} without ${field}`).toEqual(
          shape(baseline),
        );
        effect(field, without);
      }
    }
  }
  // A field no example holds would pass without a check.
  expect([...seen].sort()).toEqual([...OPTIONAL].sort());
});

it("the plugin's own samples are the document's examples", () => {
  const all = fixtures();
  expect(all.get("get-api-v1-jobs-id-after-n")).toEqual(JSON.parse(PAGE));
  expect(all.get("get-api-v1-subdomains-domain-x-rescan-true")).toEqual(
    JSON.parse(SUBDOMAINS),
  );
});

it("the source note holds the hash of the document", () => {
  const note = readFileSync(path.join(DIR, "SOURCE.txt"), "utf8");
  expect(note.split("\n").some((l) => /^sha256 [0-9a-f]{64}$/.test(l))).toBe(
    true,
  );
});
