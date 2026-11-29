import { expect, it } from "vitest";

import { jobRequestOfDomain, jobRequestOfHosts } from "../../../src/index";
import {
  check,
  done,
  error,
  ev,
  http,
  page,
  rootCheck,
} from "../../fakes/fake-radar";

import { checks, Harness, hosts, started, subdomains } from "./harness";

const GONE = '{"error":"job not found or expired"}';

it("lost domain job resumes with the hosts left", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      2,
      false,
      rootCheck("example.com"),
      check("vpn.example.com", true, "high"),
    ),
  );
  t.radar.polls.push(http(404, GONE));
  t.radar.subdomainLists.push(
    subdomains("vpn.example.com", "dev.example.com", "mail.example.com"),
  );
  t.radar.polls.push(
    page(
      3,
      true,
      check("dev.example.com", true),
      check("mail.example.com", true),
      done(2, 0),
    ),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(t.radar.started).toEqual([
    jobRequestOfDomain("example.com", false),
    jobRequestOfHosts(["dev.example.com", "mail.example.com"]),
  ]);
  expect(t.radar.calls).toContain("subdomains example.com false");
  expect(j.state).toBe("DONE");
  expect(j.status).toBe("Done: 4 hosts, 1 with leaks");
  expect(t.store.all()).toHaveLength(4);
  expect(t.events).toContain(
    "Hirdman Radar: example.com was interrupted on the server, resuming",
  );
  expect(t.radar.pollAfters).toEqual([0, 2, 0]);
});

it("lost domain job with everything checked ends done", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(2, true, rootCheck("example.com"), check("vpn.example.com", true)),
  );
  t.radar.subdomainLists.push(subdomains("vpn.example.com"));
  const j = t.domainJob();
  await t.run(j);
  expect(t.radar.started).toHaveLength(1);
  expect(j.status).toBe("Done: 2 hosts, 0 with leaks");
  expect(t.events.some((e) => e.includes("resuming"))).toBe(false);
});

it("resumed domain job is batched", async () => {
  const t = new Harness();
  const subs = hosts(0, 60);
  t.radar.polls.push(http(404, GONE));
  t.radar.subdomainLists.push(subdomains(...subs));
  const all = ["example.com", ...subs];
  t.radar.polls.push(page(50, true, ...checks(all.slice(0, 50)), done(50, 0)));
  t.radar.polls.push(page(11, true, ...checks(all.slice(50, 61)), done(11, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(t.radar.started.slice(1).map((r) => r.hosts?.length)).toEqual([
    50, 11,
  ]);
  expect(j.status).toBe("Done: 61 hosts, 0 with leaks");
});

it("resumed hosts are normalized and an error there fails", async () => {
  const t = new Harness();
  t.radar.polls.push(http(404, GONE));
  t.radar.subdomainLists.push(subdomains("DEV.example.com.", "bad host"));
  t.radar.polls.push(
    page(2, true, error("All services unavailable"), done(0, 0)),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(t.radar.started[1]).toEqual(
    jobRequestOfHosts(["example.com", "dev.example.com"]),
  );
  expect(j.status).toBe("Failed: All services unavailable");
});

it("an error event with recoverable and code is read like a plain one", async () => {
  // The newer server's error ends a job without done: the plugin resumes once, and the second loss fails with the
  // server's message. The event carries recoverable, a stable code and a field nobody knows yet.
  const t = new Harness();
  const data =
    '{"message":"the server is restarting: try again in a minute","recoverable":false,"code":"unavailable","x_future":{"a":[1]}}';
  t.radar.polls.push(page(2, true, started(), ev("error", data)));
  t.radar.subdomainLists.push(subdomains());
  t.radar.polls.push(page(2, true, ev("error", data)));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe(
    "Failed: the server is restarting: try again in a minute",
  );
  expect(t.radar.started).toHaveLength(2);
  // The event was read, not reported as malformed.
  expect(t.errors).toEqual([]);
});

it("job ended without done resumes remaining hosts", async () => {
  const t = new Harness();
  const names = ["a.example.com", "b.example.com", "c.example.com"];
  t.radar.polls.push(
    page(2, true, check("a.example.com", true), error("scan cancelled")),
  );
  t.radar.polls.push(
    page(
      3,
      true,
      check("b.example.com", true),
      check("c.example.com", true),
      done(2, 0),
    ),
  );
  const j = t.job("CHECK_HOSTS", undefined, names, false);
  await t.run(j);
  expect(t.radar.started).toEqual([
    jobRequestOfHosts(names),
    jobRequestOfHosts(["b.example.com", "c.example.com"]),
  ]);
  expect(j.state).toBe("DONE");
  expect(j.status).toBe("Done: 3 hosts, 0 with leaks");
});

it("second loss fails", async () => {
  const t = new Harness();
  t.radar.polls.push(page(1, true, error("scan cancelled")));
  t.radar.subdomainLists.push(subdomains());
  t.radar.polls.push(page(1, true, error("scan cancelled")));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe("Failed: scan cancelled");
  expect(t.radar.started).toHaveLength(2);
  expect(t.events).toContain(
    "Hirdman Radar: example.com failed: scan cancelled",
  );
});

it("second loss without error names the server", async () => {
  const t = new Harness();
  t.radar.polls.push(page(0, true));
  t.radar.subdomainLists.push(subdomains());
  t.radar.polls.push(http(404, GONE));
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe("Failed: The server stopped the job");
});

it("lost batch with every host checked is not resent", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(2, true, check("a.example.com", true), check("b.example.com", true)),
  );
  const j = t.job(
    "CHECK_HOSTS",
    undefined,
    ["a.example.com", "b.example.com"],
    false,
  );
  await t.run(j);
  expect(t.radar.started).toHaveLength(1);
  expect(j.status).toBe("Done: 2 hosts, 0 with leaks");
  expect(t.events.some((e) => e.includes("resuming"))).toBe(false);
});
