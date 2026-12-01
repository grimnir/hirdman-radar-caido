import { expect, it } from "vitest";

import {
  check as checkOf,
  domainCardLine,
  type JobEvent,
  jobRequestOfDomain,
} from "../../../src/index";
import { check, done, ev, http, page, rootCheck } from "../../fakes/fake-radar";

import { Harness, options, SAVED, sec, started } from "./harness";

it("domain job fills store and ends done", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      false,
      started(),
      rootCheck("example.com"),
      check("vpn.example.com", true, "high"),
    ),
  );
  t.radar.polls.push(page(4, true, done(1, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(j.status).toBe("Done: 2 hosts, 1 with leaks");
  expect(t.store.domain("example.com").map((r) => r.host)).toEqual([
    "example.com",
    "vpn.example.com",
  ]);
  expect(t.pauses).toEqual([sec(2)]);
  expect(t.radar.calls).toEqual([
    "meta",
    'start {"domain":"example.com","rescan":false}',
    "poll j1 0",
    "poll j1 3",
    "subdomains example.com false",
  ]);
  expect(t.events).toContain(
    "Hirdman Radar: finished example.com, 2 hosts, 1 with leaks",
  );
  expect(t.statuses).toContain("Finding subdomains");
});

it("saved scan is named when rescan was asked", async () => {
  const t = new Harness();
  const cached = ev(
    "scan_started",
    '{"cached":"true","domain":"example.com","mode":"basic","scan_id":"x"}',
  );
  t.radar.polls.push(
    page(3, true, cached, rootCheck("example.com"), done(0, 0)),
  );
  const asked = t.job("FIND_AND_CHECK", "example.com", [], true);
  await t.run(asked);
  expect(asked.status).toBe(`Done: 1 host, 0 with leaks${SAVED}`);
  expect(t.radar.started[0]).toEqual(jobRequestOfDomain("example.com", true));

  // Without rows the plain job scans again instead of taking the repeat path.
  t.store.remove(["example.com"]);
  t.radar.polls.push(
    page(3, true, cached, rootCheck("example.com"), done(0, 0)),
  );
  const plain = t.domainJob();
  await t.run(plain);
  expect(plain.status).toBe("Done: 1 host, 0 with leaks");
});

it("always rescan asks for a fresh scan", async () => {
  const t = new Harness();
  t.opts = options({ alwaysRescan: true });
  t.radar.polls.push(page(1, true, rootCheck("example.com"), done(0, 0)));
  await t.run(t.domainJob());
  expect(t.radar.started[0]).toEqual(jobRequestOfDomain("example.com", true));
});

it("find subdomains fills found", async () => {
  const t = new Harness();
  t.radar.subdomainLists.push(http(503, "", { "Retry-After": "30" }));
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [
      { host: "vpn.example.com", priority: 3 },
      { host: "dev.example.com", priority: 1 },
      { host: "blog.example.com", priority: 0 },
    ],
    failedSources: [],
  });
  const j = t.job("FIND_SUBDOMAINS", "example.com", [], false);
  await t.run(j);
  expect(t.pauses).toEqual([sec(30)]);
  expect(t.store.domain("example.com").map((r) => r.host)).toEqual([
    "vpn.example.com",
    "dev.example.com",
    "blog.example.com",
  ]);
  expect(t.store.all().every((r) => r.status === "FOUND")).toBe(true);
  expect(j.state).toBe("DONE");
  expect(j.status).toBe("Done: 3 hosts");
  expect(t.events).toContain("Hirdman Radar: finished example.com, 3 hosts");
});

it("always rescan applies to subdomain search", async () => {
  const t = new Harness();
  t.opts = options({ alwaysRescan: true });
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [],
    failedSources: [],
  });
  await t.run(t.job("FIND_SUBDOMAINS", "example.com", [], false));
  expect(t.radar.calls).toContain("subdomains example.com true");
});

it("found hosts are normalized and distinct", async () => {
  const t = new Harness();
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [
      { host: "vpn.example.com", priority: 3 },
      { host: "VPN.example.com.", priority: 3 },
      { host: "bad host", priority: 1 },
      { host: "dev.example.com", priority: 1 },
    ],
    failedSources: [],
  });
  const j = t.job("FIND_SUBDOMAINS", "example.com", [], false);
  await t.run(j);
  expect(j.status).toBe("Done: 2 hosts");
});

it("not checked host with a finding is no leak", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      true,
      rootCheck("example.com"),
      check("x.example.com", false, "high"),
      done(1, 1),
    ),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe("Done: 2 hosts, 0 with leaks, 1 failed");
});

const HOURLY_WARNING = ev(
  "service_warning",
  '{"service":"hourly_limit","message":"Hourly host limit without a key reached"}',
);

it("a scan cut by the hourly limit says so instead of failed", async () => {
  // Without a key a scan spends the hourly host limit; the server leaves the rest unchecked and warns once.
  const t = new Harness();
  t.radar.polls.push(
    page(
      5,
      true,
      rootCheck("example.com"),
      check("vpn.example.com", false),
      HOURLY_WARNING,
      check("mail.example.com", false),
      done(3, 2),
    ),
  );
  const j = t.domainJob();
  // Hosts after the warning were cut, not failed: no automatic re-check, which would only spend the next hour's limit.
  expect(await t.run(j)).toEqual([]);
  expect(j.status).toBe(
    "Done: 3 hosts, 0 with leaks, 1 not checked yet, 1 failed. Hourly limit reached: the rest are listed as Not checked yet.",
  );
  expect(t.store.host("vpn.example.com")?.status).toBe("NOT_CHECKED");
  expect(t.store.host("mail.example.com")?.status).toBe("FOUND");
});

it("a scan cut by the hourly limit and over the subdomain limit joins the two notes with one period", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      5,
      true,
      rootCheck("example.com"),
      check("vpn.example.com", false),
      HOURLY_WARNING,
      check("mail.example.com", false),
      ev(
        "subdomain_limit",
        '{"count":400,"discovered":403,"message":"Large perimeter"}',
      ),
      done(3, 2),
    ),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toContain("Not checked yet. Large perimeter");
  expect(j.status).not.toContain("..");
});

it("a host cut by the hourly limit keeps its earlier counts", async () => {
  const t = new Harness();
  t.store.apply(
    "example.com",
    checkOf({
      root: false,
      domain: "mail.example.com",
      hcCorpFound: 1,
      hcOriginFound: 2,
      dbEmailCount: 3,
      dbUrlCount: 4,
      stealerCount: 5,
      hcChecked: true,
    }),
    0,
  );
  const before = t.store.host("mail.example.com");
  t.radar.polls.push(
    page(
      4,
      true,
      rootCheck("example.com"),
      HOURLY_WARNING,
      check("mail.example.com", false),
      done(2, 1),
    ),
  );
  const j = t.domainJob();
  expect(await t.run(j)).toEqual([]);
  expect(t.store.host("mail.example.com")).toEqual(before);
  expect(j.status).toBe(
    "Done: 2 hosts, 0 with leaks, 1 not checked yet. Hourly limit reached: the rest are listed as Not checked yet.",
  );
});

it("other service warnings only count as silent sources", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      true,
      rootCheck("example.com"),
      ev(
        "service_warning",
        '{"service":"crtsh","message":"crt.sh did not answer"}',
      ),
      done(1, 0),
    ),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe("Done: 1 host, 0 with leaks");
  expect(j.silentSources).toBe(1);
});

it("each service that did not answer counts once and the hourly limit is not one", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      5,
      true,
      rootCheck("example.com"),
      ev(
        "service_warning",
        '{"service":"crtsh","message":"crt.sh did not answer"}',
      ),
      ev("service_warning", '{"service":"crtsh","message":"again"}'),
      ev(
        "service_warning",
        '{"service":"hourly_limit","message":"Hourly host limit"}',
      ),
      ev("service_warning", '{"service":"hc","message":"slow"}'),
      done(1, 0),
    ),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.silentSources).toBe(2);
  const quiet = t.domainJob();
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(1, 0)));
  await t.run(quiet);
  expect(quiet.silentSources).toBe(0);
});

const FOREIGN =
  "Hirdman Radar: the server answered for hosts this job did not ask about; they were ignored (";

it("a domain job keeps only the domain and its subdomains", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      5,
      true,
      rootCheck("example.com"),
      check("vpn.example.com", true),
      check("evil.example.org", true, "high"),
      check("notexample.com", true, "high"),
      ev(
        "subdomain_limit",
        '{"count":400,"discovered":403,"message":"Large perimeter"}',
      ),
      done(1, 0),
    ),
  );
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [
      "rest.example.com",
      "other.example.org",
      "Deep.Rest.Example.com",
    ].map((host) => ({ host, priority: 1 })),
    failedSources: [],
  });
  await t.run(t.domainJob());
  expect(
    t.store
      .all()
      .map((r) => r.host)
      .sort(),
  ).toEqual([
    "deep.rest.example.com",
    "example.com",
    "rest.example.com",
    "vpn.example.com",
  ]);
  expect(t.errors).toEqual([`${FOREIGN}evil.example.org)`]);
});

it("a domain scan leaves the card of its databases and subdomains", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      5,
      true,
      dbStats(),
      rootCheck("example.com"),
      check("vpn.example.com", true),
      ev(
        "subdomain_limit",
        '{"count":400,"discovered":403,"message":"Large perimeter"}',
      ),
      done(400, 0),
    ),
  );
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [{ host: "vpn.example.com", priority: 1 }],
    failedSources: [],
  });
  await t.run(t.domainJob());
  expect(domainCardLine(t.store.card("example.com")!, "example.com")).toBe(
    "example.com: 120 emails and 45 URLs in breached databases, risk High. 403 subdomains found, 400 checked.",
  );
});

function dbStats(): JobEvent {
  return ev(
    "db_stats",
    '{"domain":"example.com","email_count":120,"url_count":45,"total":165,"risk":"high"}',
  );
}

it("a server that sends no db stats or done gives a shorter card or none", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      true,
      rootCheck("example.com"),
      check("vpn.example.com", true),
      done(1, 0),
    ),
  );
  await t.run(t.domainJob());
  expect(domainCardLine(t.store.card("example.com")!, "example.com")).toBe(
    "example.com: 1 subdomain found, 1 checked.",
  );
  // A scan that says nothing keeps the card.
  t.store.remove(["vpn.example.com"]);
  t.radar.polls.push(page(2, true, rootCheck("example.com"), ev("done", "{}")));
  await t.run(t.job("FIND_AND_CHECK", "example.com", [], true));
  expect(domainCardLine(t.store.card("example.com")!, "example.com")).toBe(
    "example.com: 1 subdomain found, 1 checked.",
  );
});

it("a host check leaves the card alone", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(3, true, dbStats(), rootCheck("example.com"), done(5, 0)),
  );
  await t.run(t.domainJob());
  const before = t.store.card("example.com");
  t.radar.polls.push(page(2, true, check("a.example.com", true), done(1, 0)));
  await t.run(t.job("CHECK_HOSTS", undefined, ["a.example.com"], false));
  expect(t.store.card("example.com")).toEqual(before);
});

it("a finished domain check adds one point to the history and a host check does not", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      true,
      rootCheck("example.com"),
      check("vpn.example.com", true),
      done(2, 0),
    ),
  );
  await t.run(t.domainJob());
  expect(t.store.history("example.com").entries).toHaveLength(1);
  t.radar.polls.push(page(2, true, check("a.example.com", true), done(1, 0)));
  await t.run(t.job("CHECK_HOSTS", undefined, ["a.example.com"], false));
  expect(t.store.history("example.com").entries).toHaveLength(1);
});

it("a job started event of a domains job is ignored", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      4,
      true,
      ev("job_started", '{"domains":["example.com","example.org"]}'),
      started(),
      rootCheck("example.com"),
      done(0, 0),
    ),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(t.store.all()).toHaveLength(1);
  expect(t.errors).toEqual([]);
});
