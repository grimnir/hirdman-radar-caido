import { expect, it } from "vitest";

import { jobRequestOfHosts, StatusText } from "../../../src/index";
import { check, done, http, page } from "../../fakes/fake-radar";
import { testJob } from "../../fakes/test-jobs";

import { checks, FOREIGN, Harness, hosts, HOUR, MINUTE } from "./harness";

it("hosts split into batches of max hosts", async () => {
  const t = new Harness();
  const all = hosts(0, 120);
  t.radar.polls.push(page(51, true, ...checks(all.slice(0, 50)), done(50, 0)));
  t.radar.polls.push(
    page(51, true, ...checks(all.slice(50, 100)), done(50, 0)),
  );
  t.radar.polls.push(
    page(21, true, ...checks(all.slice(100, 120)), done(20, 0)),
  );
  const j = t.job("CHECK_HOSTS", undefined, all, false);
  await t.run(j);
  expect(t.radar.started.map((r) => r.hosts?.length)).toEqual([50, 50, 20]);
  expect(t.radar.started[1]?.hosts).toEqual(all.slice(50, 100));
  expect(j.state).toBe("DONE");
  expect(j.status).toBe("Done: 120 hosts, 0 with leaks");
  expect(t.store.domains()).toEqual(["example.com"]);
  expect(j.label()).toBe("120 hosts");
});

it("job keeps only valid distinct hosts", () => {
  const t = new Harness();
  const j = t.job(
    "CHECK_HOSTS",
    undefined,
    ["A.example.com", "a.example.com.", "bad host", "10.0.0.1"],
    false,
  );
  expect(j.hosts).toEqual(["a.example.com"]);
  expect(j.label()).toBe("1 host");
});

it("fresh hosts are not sent", async () => {
  const t = new Harness();
  t.checkedAgo("a.example.com", true, HOUR);
  t.checkedAgo("b.example.com", true, 25 * HOUR);
  t.checkedAgo("c.example.com", false, MINUTE);
  t.radar.polls.push(
    page(
      2,
      true,
      check("b.example.com", true),
      check("c.example.com", true),
      done(2, 0),
    ),
  );
  const j = t.job(
    "CHECK_HOSTS",
    undefined,
    ["a.example.com", "b.example.com", "c.example.com"],
    false,
  );
  await t.run(j);
  expect(t.radar.started).toEqual([
    jobRequestOfHosts(["b.example.com", "c.example.com"]),
  ]);
  expect(j.status).toBe(
    "Done: 2 hosts, 0 with leaks. 1 host checked in the last 24 h was skipped.",
  );
  expect(t.statuses.some((s) => s.startsWith("Checking 2 of 2"))).toBe(true);
  expect(t.statuses.some((s) => s.includes(" of 3"))).toBe(false);
});

it("all fresh sends nothing", async () => {
  const t = new Harness();
  t.checkedAgo("a.example.com", true, HOUR);
  const j = t.job("CHECK_HOSTS", undefined, ["a.example.com"], false);
  expect(await t.run(j)).toEqual([]);
  expect(t.radar.calls).toEqual([]);
  expect(j.state).toBe("DONE");
  expect(j.status).toBe(StatusText.allFresh(1));
  expect(t.events).toContain(
    `Hirdman Radar: finished leak check of 1 host. ${StatusText.allFresh(1)}`,
  );
});

it("check again sends fresh hosts", async () => {
  const t = new Harness();
  t.checkedAgo("a.example.com", true, MINUTE);
  t.radar.polls.push(page(1, true, check("a.example.com", true), done(1, 0)));
  const j = t.job("CHECK_HOSTS", undefined, ["a.example.com"], false, {
    force: true,
  });
  await t.run(j);
  // Asked for by the user, so the server's shared 24-hour result is skipped too.
  expect(t.radar.started).toEqual([jobRequestOfHosts(["a.example.com"], true)]);
  expect(j.status).toBe("Done: 1 host, 0 with leaks");
});

it("automatic checks take the servers shared results", async () => {
  const t = new Harness();
  t.radar.polls.push(page(1, true, check("a.example.com", true), done(1, 0)));
  await t.run(t.job("CHECK_HOSTS", undefined, ["a.example.com"], false));
  expect(t.radar.started).toEqual([
    jobRequestOfHosts(["a.example.com"], false),
  ]);
  expect(t.radar.calls).toContain('start {"hosts":["a.example.com"]}');
});

it("a retried check again still skips the shared results", async () => {
  const t = new Harness();
  t.radar.starts.push(http(400, '{"error":"bad"}'));
  t.radar.polls.push(page(1, true, check("a.example.com", true), done(1, 0)));
  const j = t.job("CHECK_HOSTS", undefined, ["a.example.com"], false, {
    force: true,
  });
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.resetForRetry()).toBe(true);
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(t.callsStarting("start ")).toEqual([
    'start {"hosts":["a.example.com"],"rescan":true}',
    'start {"hosts":["a.example.com"],"rescan":true}',
  ]);
});

it("overlapping jobs send each host once", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      2,
      true,
      check("a.example.com", true),
      check("b.example.com", true),
      done(2, 0),
    ),
  );
  t.radar.polls.push(page(1, true, check("c.example.com", true), done(1, 0)));
  await t.run(
    t.job("CHECK_HOSTS", undefined, ["a.example.com", "b.example.com"], false),
  );
  await t.run(
    t.job("CHECK_HOSTS", undefined, ["b.example.com", "c.example.com"], false),
  );
  expect(t.radar.started).toEqual([
    jobRequestOfHosts(["a.example.com", "b.example.com"]),
    jobRequestOfHosts(["c.example.com"]),
  ]);
});

it("host job events name the host count", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      true,
      check("a.example.com", true, "high"),
      check("b.example.com", true),
      done(2, 0),
    ),
  );
  await t.run(
    t.job("CHECK_HOSTS", undefined, ["a.example.com", "b.example.com"], false),
  );
  expect(t.events).toEqual([
    "Hirdman Radar: finished leak check of 2 hosts, 1 with leaks",
  ]);

  t.events.length = 0;
  t.radar.polls.push(page(1, true, check("c.example.com", true), done(1, 0)));
  await t.run(t.recheckJob(["c.example.com"]));
  expect(t.events).toEqual([
    "Hirdman Radar: finished re-check of 1 host, 0 with leaks",
  ]);

  t.events.length = 0;
  t.radar.starts.push(http(401, '{"error":"unauthorized"}'));
  await t.run(
    t.job("CHECK_HOSTS", undefined, ["d.example.com", "e.example.com"], false),
  );
  expect(t.events).toEqual([
    "Hirdman Radar: leak check of 2 hosts failed: The radar server is not taking checks right now. Try again later.",
  ]);
});

it("queued event names the job", () => {
  const t = new Harness();
  const r = t.runner();
  r.queued(t.job("FIND_AND_CHECK", "Example.com", [], false));
  r.queued(t.job("FIND_SUBDOMAINS", "example.com", [], false));
  r.queued(t.job("CHECK_HOSTS", undefined, hosts(0, 7), false));
  r.queued(t.recheckJob(["a.example.com"]));
  r.queued(testJob("SAVED_SCAN", "example.com", [], "WAITING", "Waiting"));
  r.alreadyQueued(t.job("FIND_AND_CHECK", "example.com", [], false));
  expect(t.events).toEqual([
    "Hirdman Radar: queued leak check for example.com",
    "Hirdman Radar: queued subdomain search for example.com",
    "Hirdman Radar: queued leak check of 7 hosts",
    "Hirdman Radar: queued re-check of 1 host",
    "Hirdman Radar: queued saved scan of example.com",
    "Hirdman Radar: leak check for example.com is already in the queue",
  ]);
});

it("checks of hosts a host job did not send are dropped", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      true,
      check("a.example.com", true),
      check("login.example.net", true, "high"),
      check("b.example.com", true, "high"),
      done(1, 0),
    ),
  );
  const j = t.job("CHECK_HOSTS", undefined, ["a.example.com"], false);
  await t.run(j);
  expect(t.store.all().map((r) => r.host)).toEqual(["a.example.com"]);
  expect(t.errors).toEqual([`${FOREIGN}login.example.net)`]);
  expect(j.status).toBe("Done: 1 host, 0 with leaks");
});
