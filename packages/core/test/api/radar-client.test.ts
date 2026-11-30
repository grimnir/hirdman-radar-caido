import { beforeEach, describe, expect, it } from "vitest";

import {
  ApiException,
  jobRequestOfDomain,
  jobRequestOfHosts,
  MAX_BODY,
  MAX_SUBDOMAINS,
  type Radar,
  radarClient,
  savedChecks,
  ServerUrlError,
  TOO_LARGE_MESSAGE,
} from "../../src/index";
import { FakeTransport } from "../fakes/fake-transport";

import { META, PAGE, SUBDOMAINS } from "./samples";

const SERVER = "https://scan.example.com";

let server: FakeTransport;
let client: Radar;

const make = (transport: FakeTransport, serverUrl = SERVER): Radar =>
  radarClient({ serverUrl, transport, version: "9.9.9", projectId: "p1" });

beforeEach(() => {
  server = new FakeTransport();
  client = make(server);
});

async function fails(call: () => Promise<unknown>): Promise<ApiException> {
  try {
    await call();
  } catch (e) {
    expect(e).toBeInstanceOf(ApiException);
    return e as ApiException;
  }
  throw new Error("expected the call to fail");
}

function metaWith(maxHosts: string, hostsPerSec: string): string {
  return `{"api_version":1,"limits":{"max_hosts":${maxHosts},"hosts_per_sec":${hostsPerSec},"hosts_per_hour":300},"notes":{}}`;
}

function subdomainsBody(n: number): string {
  const items = Array.from(
    { length: n },
    (_, i) => `{"host":"h${i}.example.com","priority":1}`,
  );
  return `{"domain":"example.com","subdomains":[${items.join(",")}]}`;
}

/** The shape of the document's /domain/latest example, with its ellipses filled in. */
const LATEST = `{"scan_id":"c0ffee","domain":"example.com","status":"completed","scanned_at":"2026-11-18T09:12:40Z","replayed":true,
 "db_stats":{"domain":"example.com","email_count":120,"url_count":45,"total":165,"risk":"high"},
 "domain_check":{"domain":"example.com","hc_checked":true,"db_email_count":9,"findings":[]},
 "subdomains":[{"domain":"vpn.example.com","hc_checked":true,"scanned_at":"2026-11-18T09:10:02Z","stealer_count":2,
   "findings":[{"kind":"stealer_logs","severity":"high","confidence":"tentative","name":"Host found in infostealer logs"}]}],
 "subdomain_limit":{"count":1,"discovered":212,"message":"x"},
 "summary":{"total_subdomains":1,"total_stealer_logs":9,"unchecked_hosts":0}}`;

describe("radar client", () => {
  it("client for the server url or an error", () => {
    expect(() => make(server, "https://scan.example.com/")).not.toThrow();
    expect(() => make(server, "http://scan.example.com")).toThrow(
      ServerUrlError,
    );
    expect(() => make(server, "")).toThrow(ServerUrlError);
  });

  it("sends user agent and no key", async () => {
    server.reply(200, META);
    const m = await client.meta();
    expect(m.limits.maxHosts).toBe(50);
    const r = server.requests()[0];
    expect(r?.method).toBe("GET");
    expect(r?.path).toBe("/api/v1/meta");
    expect(r?.headers["User-Agent"]).toBe("HirdmanRadarCaido/9.9.9");
    expect(r?.headers["Accept"]).toBe("application/json");
    expect(r?.url).toBe("https://scan.example.com/api/v1/meta");
  });

  it("meta reads the optional release fields", async () => {
    server.reply(
      200,
      '{"api_version":1,"limits":{"max_hosts":50,"hosts_per_sec":1.5,"hosts_per_hour":300},' +
        '"latest_plugin_version":"0.2.0","release_url":"https://example.org/r",' +
        '"notes":{"counts_only":"c","announcement":"Maintenance at 10:00 UTC"}}',
    );
    const m = await client.meta();
    expect(m.latestPluginVersion).toBe("0.2.0");
    expect(m.releaseUrl).toBe("https://example.org/r");
    expect(m.notes.announcement).toBe("Maintenance at 10:00 UTC");
    server.reply(200, META);
    const old = await client.meta();
    expect(old.latestPluginVersion).toBeUndefined();
    expect(old.releaseUrl).toBeUndefined();
    expect(old.notes.announcement).toBeUndefined();
  });

  it("meta without limits is malformed", async () => {
    server.reply(200, '{"api_version":1}');
    expect((await fails(() => client.meta())).kind).toBe("malformed");
    server.reply(200, '{"api_version":1,"limits":{"max_hosts":0},"notes":{}}');
    expect((await fails(() => client.meta())).kind).toBe("malformed");
  });

  it("subdomains encodes domain and rescan", async () => {
    server.reply(200, SUBDOMAINS).reply(200, SUBDOMAINS);
    expect(
      (await client.subdomains("example.com", false)).subdomains,
    ).toHaveLength(2);
    await client.subdomains("a&b=c.example.org", true);
    expect(server.requests()[0]?.path).toBe("/api/v1/subdomains");
    expect(server.requests()[0]?.query).toBe("domain=example.com");
    expect(server.requests()[1]?.query).toBe(
      "domain=a%26b%3Dc.example.org&rescan=true",
    );
  });

  it("start job posts domain", async () => {
    server.reply(202, '{"job_id":"j1"}');
    expect(
      await client.startJob(jobRequestOfDomain("example.com", false)),
    ).toBe("j1");
    const r = server.requests()[0];
    expect(r?.method).toBe("POST");
    expect(r?.path).toBe("/api/v1/jobs");
    expect(r?.body).toBe('{"domain":"example.com","rescan":false}');
    expect(r?.headers["Content-Type"]).toBe("application/json");
  });

  it("start job posts hosts", async () => {
    server.reply(202, '{"job_id":"j2"}');
    expect(
      await client.startJob(
        jobRequestOfHosts(["a.example.com", "b.example.com"]),
      ),
    ).toBe("j2");
    expect(server.requests()[0]?.body).toBe(
      '{"hosts":["a.example.com","b.example.com"]}',
    );
  });

  it("start job rejects odd job id", async () => {
    server.reply(202, '{"job_id":"../admin"}').reply(202, "{}");
    expect(
      (
        await fails(() =>
          client.startJob(jobRequestOfDomain("a.example.org", false)),
        )
      ).kind,
    ).toBe("malformed");
    expect(
      (
        await fails(() =>
          client.startJob(jobRequestOfDomain("a.example.org", false)),
        )
      ).kind,
    ).toBe("malformed");
  });

  it("poll sends after and parses page", async () => {
    server.reply(200, PAGE);
    const p = await client.poll("j1", 5);
    expect(server.requests()[0]?.path).toBe("/api/v1/jobs/j1");
    expect(server.requests()[0]?.query).toBe("after=5");
    expect(p.events).toHaveLength(2);
    expect(p.next).toBe(2);
    expect(p.done).toBe(false);
  });

  it("status 401 is http 401", async () => {
    server.reply(401, '{"error":"unauthorized"}');
    const e = await fails(() => client.meta());
    expect([e.kind, e.status]).toEqual(["http", 401]);
  });

  it("status 400 carries server message", async () => {
    server.reply(400, '{"error":"invalid host: a b"}');
    const e = await fails(() => client.startJob(jobRequestOfHosts(["a b"])));
    expect(e.status).toBe(400);
    expect(e.serverMessage).toBe("invalid host: a b");
  });

  it("status 429 carries retry after", async () => {
    server.reply(429, '{"error":"rate limit"}', { "Retry-After": "7" });
    const e = await fails(() => client.meta());
    expect(e.status).toBe(429);
    expect(e.retryAfter).toBe(7);
  });

  it("odd retry after is ignored", async () => {
    server.reply(429, "{}", { "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" });
    expect((await fails(() => client.meta())).retryAfter).toBeUndefined();
  });

  it("poll of unknown job is http 404", async () => {
    server.reply(404, '{"error":"job not found or expired"}');
    const e = await fails(() => client.poll("gone", 0));
    expect([e.kind, e.status, e.serverMessage]).toEqual([
      "http",
      404,
      "job not found or expired",
    ]);
  });

  it("status 502 is http 502", async () => {
    server.reply(502, "<html><body>Bad gateway</body></html>");
    const e = await fails(() => client.meta());
    expect(e.status).toBe(502);
    expect(e.serverMessage).toBeUndefined();
  });

  it("refused connection is unreachable", async () => {
    server.fail("network", "connection refused");
    const e = await fails(() => client.meta());
    expect([e.kind, e.status, e.blocked]).toEqual(["unreachable", 0, false]);
  });

  it("closed without answer is unreachable", async () => {
    server.dropConnections();
    expect((await fails(() => client.meta())).kind).toBe("unreachable");
  });

  it("a timeout is unreachable", async () => {
    server.fail("timeout", "no answer in 15 s");
    expect((await fails(() => client.meta())).kind).toBe("unreachable");
  });

  it("redirect is not followed", async () => {
    server.reply(302, "", {
      Location: "https://other.example.org/api/v1/meta",
    });
    const e = await fails(() => client.meta());
    expect([e.kind, e.status]).toEqual(["http", 302]);
    expect(server.requests()).toHaveLength(1);
  });

  it("malformed body is malformed", async () => {
    server.reply(200, "{");
    expect((await fails(() => client.meta())).kind).toBe("malformed");
  });

  it("oversized body is malformed", async () => {
    // Valid JSON, so only the size cap can refuse it.
    const meta = META.trim();
    server.reply(200, meta + " ".repeat(MAX_BODY + 1 - meta.length));
    const e = await fails(() => client.meta());
    expect([e.kind, e.message]).toEqual([
      "malformed",
      `Unexpected answer: ${TOO_LARGE_MESSAGE}`,
    ]);
  });

  it("server message is one line", async () => {
    server.reply(400, '{"error":"a\\nb"}');
    expect((await fails(() => client.meta())).serverMessage).toBe("a b");
  });

  it("delete accepts gone", async () => {
    server.reply(404, '{"error":"job not found or expired"}').reply(204, "");
    await client.deleteJob("j1", 2000);
    await client.deleteJob("j1", 2000);
    expect(server.requests()[0]?.method).toBe("DELETE");
    expect(server.requests()[0]?.path).toBe("/api/v1/jobs/j1");
  });

  it("delete reports other failures", async () => {
    server.reply(500, "oops");
    expect((await fails(() => client.deleteJob("j1", 2000))).status).toBe(500);
  });

  it("timeouts match the plan", async () => {
    server
      .reply(200, META)
      .reply(200, SUBDOMAINS)
      .reply(200, '{"job_id":"j1"}')
      .reply(200, PAGE)
      .reply(204, "")
      .reply(200, LATEST);
    await client.meta();
    await client.subdomains("example.com", false);
    await client.startJob(jobRequestOfDomain("example.com", false));
    await client.poll("j1", 0);
    await client.deleteJob("j1", 2000);
    await client.latest("example.com", "7d");
    expect(
      server
        .requests()
        .map((r) => `${r.method} ${r.path} ${r.timeoutMs / 1000}`),
    ).toEqual([
      "GET /api/v1/meta 15",
      "GET /api/v1/subdomains 75",
      "POST /api/v1/jobs 30",
      "GET /api/v1/jobs/j1 30",
      "DELETE /api/v1/jobs/j1 2",
      "GET /api/v1/domain/latest 30",
    ]);
  });

  it("an answer the transport refused as too large is malformed", async () => {
    server.fail("too-large", TOO_LARGE_MESSAGE);
    const e = await fails(() => client.meta());
    expect([e.kind, e.blocked]).toEqual(["malformed", false]);
  });

  it("the answer cap is eight megabytes", () => {
    expect(MAX_BODY).toBe(8 * 1024 * 1024);
    expect(TOO_LARGE_MESSAGE).toBe("answer larger than 8 MB");
  });

  it("lenient json is malformed", async () => {
    // Unquoted names, NaN, single quotes, comments and trailing data are not JSON.
    for (const body of [
      '{api_version:1,"limits":{"max_hosts":50,"hosts_per_sec":1.5}}',
      '{"api_version":1,"limits":{"max_hosts":50,"hosts_per_sec":NaN}}',
      '{\'api_version\':1,"limits":{"max_hosts":50,"hosts_per_sec":1.5}}',
      '{"api_version":1,/* c */"limits":{"max_hosts":50,"hosts_per_sec":1.5}}',
      '{"api_version":1,"limits":{"max_hosts":50,"hosts_per_sec":1.5}} {}',
    ]) {
      server.reply(200, body);
      expect((await fails(() => client.meta())).kind, body).toBe("malformed");
    }
    server.reply(202, "{job_id:j1}");
    expect(
      (
        await fails(() =>
          client.startJob(jobRequestOfDomain("a.example.org", false)),
        )
      ).kind,
    ).toBe("malformed");
  });

  it("meta limits out of range are malformed", async () => {
    for (const [hosts, rate] of [
      ["401", "1.5"],
      ["-1", "1.5"],
      ["50", "0"],
      ["50", "-2"],
      ["50", "1e400"],
    ] as const) {
      server.reply(200, metaWith(hosts, rate));
      expect((await fails(() => client.meta())).kind, `${hosts} ${rate}`).toBe(
        "malformed",
      );
    }
    server.reply(200, metaWith("400", "3")).reply(200, metaWith("1", "0.5"));
    expect((await client.meta()).limits.maxHosts).toBe(400);
    expect((await client.meta()).limits.maxHosts).toBe(1);
  });

  it("more than five thousand subdomains are malformed", async () => {
    server
      .reply(200, subdomainsBody(MAX_SUBDOMAINS + 1))
      .reply(200, subdomainsBody(MAX_SUBDOMAINS));
    expect(
      (await fails(() => client.subdomains("example.com", false))).kind,
    ).toBe("malformed");
    expect(
      (await client.subdomains("example.com", false)).subdomains,
    ).toHaveLength(MAX_SUBDOMAINS);
  });

  it.each([
    [
      "altered",
      "altered",
      "Caido added credentials to the radar request (Cookie).",
    ],
    ["blocked-private", "private", "Private project: nothing was sent."],
    [
      "blocked-host",
      "host",
      "The radar server is not on the allowed host list.",
    ],
  ] as const)(
    "a %s transport failure is blocked, not unreachable",
    async (failure, by, why) => {
      server.fail(failure, why);
      const e = await fails(() => client.meta());
      expect(e.blocked).toBe(true);
      expect(e.blockedBy).toBe(by);
      expect(e.kind).not.toBe("unreachable");
      expect(e.message).toBe(why);
    },
  );

  it("a request the plugin did not stop is not blocked", async () => {
    const e = await fails(() => client.poll("bad id", 0));
    expect([e.blocked, e.blockedBy]).toEqual([false, undefined]);
  });

  it("asks for gzip and sends no key", async () => {
    server.reply(200, META);
    await client.meta();
    expect(server.requests()[0]?.headers["Accept-Encoding"]).toBe("gzip");
  });

  it("an answer the transport cannot read is malformed not unreachable", async () => {
    server.fail(
      "unreadable",
      "answer compressed with br, which was not asked for",
    );
    const e = await fails(() => client.meta());
    expect(e.kind).toBe("malformed");
    expect(e.message).toContain("compressed with br");
  });

  it("latest asks for the stored scan without a key", async () => {
    server.reply(200, LATEST);
    const scan = await client.latest("example.com", "7d");
    const r = server.requests()[0];
    expect(r?.method).toBe("GET");
    expect(r?.path).toBe("/api/v1/domain/latest");
    expect(r?.query).toBe("domain=example.com&max_age=7d");
    expect(scan?.domain).toBe("example.com");
    expect(scan?.scannedAt).toBe("2026-11-18T09:12:40Z");
    expect(scan?.dbStats?.emailCount).toBe(120);
    expect(scan?.subdomainLimit?.discovered).toBe(212);
    expect(scan?.summary?.totalSubdomains).toBe(1);
  });

  it("the checks of a stored scan are replays with the root marked", async () => {
    server.reply(
      200,
      LATEST.replace(
        '"domain_check":{"domain":"example.com"',
        '"domain_check":{"root":false,"domain":"example.com"',
      ),
    );
    const scan = await client.latest("example.com", "7d");
    const checks = scan === undefined ? [] : savedChecks(scan);
    expect(checks).toHaveLength(2);
    expect(checks[0]?.root).toBe(true);
    expect(checks[0]?.scannedAt).toBe("2026-11-18T09:12:40Z");
    expect(checks[1]?.root).toBe(false);
    expect(checks[1]?.scannedAt).toBe("2026-11-18T09:10:02Z");
  });

  it("latest answers 404 as no saved scan and other errors as errors", async () => {
    server.reply(
      404,
      '{"error":"no stored scan of example.com in the last 7d"}',
    );
    expect(await client.latest("example.com", "7d")).toBeUndefined();
    server.reply(
      503,
      '{"error":"scan history does not answer","code":"unavailable"}',
      { "Retry-After": "30" },
    );
    expect((await fails(() => client.latest("example.com", "7d"))).status).toBe(
      503,
    );
    server.reply(429, '{"error":"rate"}', { "Retry-After": "10" });
    expect((await fails(() => client.latest("example.com", "7d"))).status).toBe(
      429,
    );
    server.reply(200, "[1]");
    expect((await fails(() => client.latest("example.com", "7d"))).kind).toBe(
      "malformed",
    );
  });

  it("a stored scan that says less still reads", async () => {
    server.reply(200, '{"domain":"example.com","status":"completed"}');
    const scan = await client.latest("example.com", "7d");
    expect(scan?.subdomains).toEqual([]);
    expect(scan?.scannedAt).toBeUndefined();
    server.reply(200, '{"scanned_at":"yesterday","subdomains":[null]}');
    expect((await client.latest("example.com", "7d"))?.scannedAt).toBe(
      "yesterday",
    );
  });

  it("never sends an X-API-Key header on any call", async () => {
    server
      .reply(200, META)
      .reply(200, SUBDOMAINS)
      .reply(200, LATEST)
      .reply(202, '{"job_id":"j1"}')
      .reply(200, PAGE)
      .reply(204, "");
    await client.meta();
    await client.subdomains("example.com", true);
    await client.latest("example.com", "7d");
    await client.startJob(jobRequestOfDomain("example.com", false));
    await client.poll("j1", 0);
    await client.deleteJob("j1", 2000);
    expect(server.requests()).toHaveLength(6);
    for (const r of server.requests()) {
      for (const name of Object.keys(r.headers)) {
        expect(name).not.toMatch(/^x-api-key$/i);
      }
    }
  });

  it("sends exactly the four allowed headers", async () => {
    server.reply(200, META).reply(202, '{"job_id":"j1"}');
    await client.meta();
    await client.startJob(jobRequestOfDomain("example.com", false));
    const names = server.requests().map((r) =>
      Object.keys(r.headers)
        .map((n) => n.toLowerCase())
        .sort(),
    );
    expect(names[0]).toEqual(["accept", "accept-encoding", "user-agent"]);
    expect(names[1]).toEqual([
      "accept",
      "accept-encoding",
      "content-type",
      "user-agent",
    ]);
  });

  it("passes the job's project id to the transport", async () => {
    server.reply(200, META).reply(204, "");
    await client.meta();
    await client.deleteJob("j1", 2000);
    expect(server.requests().map((r) => r.projectId)).toEqual(["p1", "p1"]);
  });
});
