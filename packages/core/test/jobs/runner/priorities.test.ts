import { expect, it } from "vitest";

import { hostChecked, StatusText } from "../../../src/index";
import { check, done, ev, http, page, rootCheck } from "../../fakes/fake-radar";

import { Harness, limit, SAVED, subdomains } from "./harness";

it("a large perimeter lists the rest as not checked yet", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      4,
      true,
      rootCheck("example.com"),
      check("vpn.example.com", true),
      limit(),
      done(1, 0),
    ),
  );
  t.radar.subdomainLists.push(
    subdomains("vpn.example.com", "rest1.example.com", "rest2.example.com"),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(
    "Done: 2 hosts, 0 with leaks. Large perimeter: the 400 most important of 403 subdomains were checked; the rest are listed as Not checked yet.",
  );
  expect(t.events).toContain(
    "Hirdman Radar: large perimeter of example.com: the 400 most important of 403 subdomains were checked; the rest are listed as Not checked yet.",
  );
  expect(t.store.host("rest1.example.com")?.status).toBe("FOUND");

  // A repeat leaves the rest for the user to select.
  t.radar.subdomainLists.push(
    subdomains("vpn.example.com", "rest1.example.com", "rest2.example.com"),
  );
  const again = t.domainJob();
  await t.run(again);
  expect(t.radar.started).toHaveLength(1);
  expect(again.status).toBe(StatusText.nothingNew("example.com"));
});

it("a saved large scan keeps one full stop between the tails", async () => {
  const t = new Harness();
  const cached = ev(
    "scan_started",
    '{"cached":"true","domain":"example.com","mode":"basic","scan_id":"x"}',
  );
  t.radar.polls.push(
    page(4, true, cached, rootCheck("example.com"), limit(), done(0, 0)),
  );
  t.radar.subdomainLists.push(subdomains("rest1.example.com"));
  const j = t.job("FIND_AND_CHECK", "example.com", [], true);
  await t.run(j);
  expect(j.status).toBe(
    `Done: 1 host, 0 with leaks${SAVED} Large perimeter: the 400 most important of 403 subdomains were checked; the rest are listed as Not checked yet.`,
  );
});

it("a failed list of the rest does not fail the scan", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(3, true, rootCheck("example.com"), limit(), done(0, 0)),
  );
  t.radar.subdomainLists.push(http(503, ""));
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(
    "Done: 1 host, 0 with leaks. Large perimeter: the 400 most important of 403 subdomains were checked.",
  );
  expect(t.callsStarting("subdomains")).toHaveLength(1);
  expect(
    t.events.some((e) =>
      e.startsWith(
        "Hirdman Radar: subdomains of example.com left unchecked by the scan could not be listed",
      ),
    ),
  ).toBe(true);
});

it("a subdomain search keeps the priority of every host", async () => {
  const t = new Harness();
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [
      { host: "vpn.example.com", priority: 3 },
      { host: "VPN.example.com.", priority: 1 },
      { host: "blog.example.com", priority: 0 },
      { host: "x.example.com", priority: undefined },
    ],
    failedSources: [],
  });
  await t.run(t.job("FIND_SUBDOMAINS", "example.com", [], false));
  expect(t.store.host("vpn.example.com")?.priority).toBe(3);
  expect(t.store.host("blog.example.com")?.priority).toBe(0);
  expect(t.store.host("x.example.com")?.priority).toBeUndefined();
});

it("the rest of a large scan gets its priority from the list already asked", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      4,
      true,
      rootCheck("example.com"),
      check("vpn.example.com", true),
      limit(),
      done(1, 0),
    ),
  );
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [
      { host: "vpn.example.com", priority: 3 },
      { host: "sso.example.com", priority: 3 },
      { host: "blog.example.com", priority: 0 },
    ],
    failedSources: [],
  });
  await t.run(t.domainJob());
  expect(t.callsStarting("subdomains")).toEqual([
    "subdomains example.com false",
  ]);
  expect(t.store.host("sso.example.com")?.priority).toBe(3);
  expect(t.store.host("blog.example.com")?.priority).toBe(0);
  // The host the scan checked got its priority too, and keeps its check.
  expect(t.store.host("vpn.example.com")?.priority).toBe(3);
  expect(hostChecked(t.store.host("vpn.example.com")!)).toBe(true);
});

it("a repeat check takes priorities from the list it asks for", async () => {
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
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [
      { host: "vpn.example.com", priority: 2 },
      { host: "new.example.com", priority: 3 },
    ],
    failedSources: [],
  });
  t.radar.polls.push(page(2, true, check("new.example.com", true), done(1, 0)));
  await t.run(t.domainJob());
  expect(t.store.host("new.example.com")?.priority).toBe(3);
  expect(t.store.host("vpn.example.com")?.priority).toBe(2);
});

it("a scan without a limit asks once for the priorities of its rows", async () => {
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
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [{ host: "vpn.example.com", priority: 3 }],
    failedSources: [],
  });
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(t.store.host("vpn.example.com")?.priority).toBe(3);
  expect(t.callsStarting("subdomains")).toHaveLength(1);
  expect(hostChecked(t.store.host("vpn.example.com")!)).toBe(true);
});

it("an unscripted subdomain list fails loudly", async () => {
  // Only the one list after a domain scan has a default answer; any other call must be scripted.
  const t = new Harness();
  const j = t.job("FIND_SUBDOMAINS", "example.com", [], false);
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(t.errors[0]).toContain("no scripted answer");
});

it("a failed priority list does not fail the scan", async () => {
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
  t.radar.subdomainLists.push(http(503, "", { "Retry-After": "30" }));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(j.status).toBe("Done: 2 hosts, 0 with leaks");
  expect(t.store.host("vpn.example.com")?.priority).toBeUndefined();
  expect(
    t.events.some((e) =>
      e.includes(
        "priority of the subdomains of example.com could not be asked",
      ),
    ),
  ).toBe(true);
  // No waiting for a list nobody needs.
  expect(t.pauses).toEqual([]);
});
