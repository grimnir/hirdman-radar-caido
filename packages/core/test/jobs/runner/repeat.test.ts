import { expect, it } from "vitest";

import {
  jobRequestOfDomain,
  jobRequestOfHosts,
  StatusText,
} from "../../../src/index";
import { check, done, http, page, rootCheck } from "../../fakes/fake-radar";

import { Harness, hosts, HOUR, MINUTE, options, subdomains } from "./harness";

const REPEAT_DONE =
  "Done: 2 hosts, 0 with leaks. Only new subdomains and failed checks were sent. Tick Rescan to scan again.";

it("a repeat checks only new and failed hosts", async () => {
  const t = new Harness();
  t.checkedAgo("example.com", true, HOUR);
  t.checkedAgo("vpn.example.com", true, HOUR);
  t.checkedAgo("old.example.com", false, HOUR);
  t.store.found("example.com", ["blog.example.com"]);
  t.radar.subdomainLists.push(
    subdomains("vpn.example.com", "blog.example.com", "new.example.com"),
  );
  t.radar.polls.push(
    page(
      2,
      true,
      check("new.example.com", true),
      check("old.example.com", true),
      done(2, 0),
    ),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(t.radar.calls).toContain("subdomains example.com false");
  expect(t.radar.started).toEqual([
    jobRequestOfHosts(["new.example.com", "old.example.com"]),
  ]);
  expect(j.status).toBe(REPEAT_DONE);
  expect(t.statuses.some((s) => s.startsWith("Checking 2 of 2"))).toBe(true);
  expect(t.store.host("blog.example.com")?.status).toBe("FOUND");
});

it("a repeat lists new subdomains even if the check fails", async () => {
  const t = new Harness();
  t.checkedAgo("example.com", true, HOUR);
  t.radar.subdomainLists.push(subdomains("new.example.com"));
  t.radar.starts.push(http(401, '{"error":"unauthorized"}'));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(t.store.host("new.example.com")?.status).toBe("FOUND");
});

it("a repeat with nothing new sends no check", async () => {
  const t = new Harness();
  t.checkedAgo("example.com", true, HOUR);
  t.checkedAgo("vpn.example.com", true, 2 * HOUR);
  t.store.found("example.com", ["blog.example.com"]);
  t.radar.subdomainLists.push(
    subdomains("vpn.example.com", "blog.example.com"),
  );
  const j = t.domainJob();
  expect(await t.run(j)).toEqual([]);
  expect(t.radar.started).toEqual([]);
  expect(j.state).toBe("DONE");
  expect(j.status).toBe(StatusText.nothingNew("example.com"));
  expect(t.events).toContain(
    `Hirdman Radar: ${StatusText.nothingNew("example.com")}`,
  );
  // A finished domain check still moves the history.
  expect(t.store.history("example.com").entries).toHaveLength(1);
});

it("rescan scans the domain even with fresh rows", async () => {
  const t = new Harness();
  t.checkedAgo("example.com", true, HOUR);
  t.radar.polls.push(page(1, true, rootCheck("example.com"), done(0, 0)));
  await t.run(t.job("FIND_AND_CHECK", "example.com", [], true));
  expect(t.radar.started).toEqual([jobRequestOfDomain("example.com", true)]);
  // Only the list a scan asks for afterwards, for priorities.
  expect(t.callsStarting("subdomains")).toEqual([
    "subdomains example.com false",
  ]);
});

it("always rescan scans the domain even with fresh rows", async () => {
  const t = new Harness();
  t.checkedAgo("example.com", true, HOUR);
  t.opts = options({ alwaysRescan: true });
  t.radar.polls.push(page(1, true, rootCheck("example.com"), done(0, 0)));
  await t.run(t.domainJob());
  expect(t.radar.started).toEqual([jobRequestOfDomain("example.com", true)]);
});

it("a domain without fresh rows is scanned", async () => {
  const t = new Harness();
  t.checkedAgo("example.com", false, MINUTE);
  t.store.found("example.com", ["blog.example.com"]);
  t.radar.polls.push(page(1, true, rootCheck("example.com"), done(0, 0)));
  await t.run(t.domainJob());
  expect(t.radar.started).toEqual([jobRequestOfDomain("example.com", false)]);
});

it("a domain with checks older than a day is scanned", async () => {
  // A full scan refreshes them in one job; hosts the server checked in the last day cost nothing.
  const t = new Harness();
  t.checkedAgo("example.com", true, HOUR);
  t.checkedAgo("vpn.example.com", true, 25 * HOUR);
  t.radar.polls.push(page(1, true, rootCheck("example.com"), done(0, 0)));
  await t.run(t.domainJob());
  expect(t.radar.started).toEqual([jobRequestOfDomain("example.com", false)]);
});

it("a first domain check after a host check scans the domain", async () => {
  // A row from a host check is not a scan of the domain.
  const t = new Harness();
  t.checkedAgo("vpn.example.com", true, HOUR);
  t.radar.polls.push(page(1, true, rootCheck("example.com"), done(0, 0)));
  await t.run(t.domainJob());
  expect(t.radar.started).toEqual([jobRequestOfDomain("example.com", false)]);
  expect(t.callsStarting("subdomains")).toEqual([
    "subdomains example.com false",
  ]);
});

it("a repeat with more than one server check scans the domain instead", async () => {
  // One scan instead of many host checks; the server reuses its saved host results.
  const t = new Harness();
  t.checkedAgo("example.com", true, HOUR);
  t.radar.subdomainLists.push(subdomains(...hosts(0, 51)));
  t.radar.polls.push(page(1, true, rootCheck("example.com"), done(0, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(t.radar.started).toEqual([jobRequestOfDomain("example.com", false)]);
  expect(j.status).toBe("Done: 1 host, 0 with leaks");
});

it("subdomain lists keep only names under the domain", async () => {
  const t = new Harness();
  t.radar.subdomainLists.push(
    subdomains(
      "a.example.com",
      "evil.example.org",
      "example.com.evil.example.org",
    ),
  );
  await t.run(t.job("FIND_SUBDOMAINS", "example.com", [], false));
  expect(t.store.all().map((r) => r.host)).toEqual(["a.example.com"]);

  // The repeat path sends only new names under the domain.
  t.checkedAgo("example.com", true, HOUR);
  t.checkedAgo("a.example.com", true, HOUR);
  t.radar.subdomainLists.push(
    subdomains("a.example.com", "new.example.com", "other.example.org"),
  );
  t.radar.polls.push(page(1, true, check("new.example.com", true), done(1, 0)));
  await t.run(t.domainJob());
  expect(t.radar.started).toEqual([jobRequestOfHosts(["new.example.com"])]);
});
