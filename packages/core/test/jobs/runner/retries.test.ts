import { expect, it } from "vitest";

import { JobRunner } from "../../../src/index";
import {
  done,
  http,
  META,
  metaWith,
  page,
  rootCheck,
  unreachable,
} from "../../fakes/fake-radar";

import {
  checks,
  Harness,
  hosts,
  HOUR,
  OFFLINE,
  options,
  sec,
  started,
} from "./harness";

it("unreachable start retries then fails", async () => {
  const t = new Harness();
  for (let i = 0; i < 5; i++) t.radar.starts.push(unreachable());
  const j = t.domainJob();
  await t.run(j);
  expect(t.pauses).toEqual([sec(2), sec(4), sec(8), sec(16)]);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe(`Failed: ${OFFLINE}`);
  expect(t.statuses).toContain(
    "Server unreachable. Retrying in 2 s, attempt 1 of 5.",
  );
  expect(t.events).toContain(`Hirdman Radar: example.com failed: ${OFFLINE}`);
});

it("failure events are marked", async () => {
  const t = new Harness();
  for (let i = 0; i < 5; i++) t.radar.starts.push(unreachable());
  await t.run(t.domainJob());
  expect(t.events.filter((e) => JobRunner.isFailure(e))).toEqual([
    `Hirdman Radar: example.com failed: ${OFFLINE}`,
  ]);
  expect(t.failures).toEqual([`Hirdman Radar: example.com failed: ${OFFLINE}`]);
  expect(
    JobRunner.isFailure(
      "Hirdman Radar: finished example.com, 3 hosts, 1 with leaks",
    ),
  ).toBe(false);
  expect(
    JobRunner.isFailure("Hirdman Radar: queued leak check for example.com"),
  ).toBe(false);
  expect(JobRunner.isFailure(undefined)).toBe(false);
});

it("attempts reset after a success", async () => {
  // Each success resets the count: four failed starts, then a failed first poll, then four more after a good page.
  const t = new Harness();
  for (let i = 0; i < 4; i++) t.radar.starts.push(unreachable());
  t.radar.polls.push(unreachable());
  t.radar.polls.push(page(1, false, started()));
  for (let i = 0; i < 4; i++) t.radar.polls.push(unreachable());
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("DONE");
});

const HOURLY = '{"error":"hourly limit without a key: 300 hosts per hour"}';

it("hourly limit waits and continues batches", async () => {
  const t = new Harness(Date.parse("2026-11-26T13:25:30Z"));
  const all = hosts(0, 60);
  t.radar.starts.push("j1");
  t.radar.starts.push(http(429, HOURLY, { "Retry-After": "2400" }));
  t.radar.starts.push("j2");
  t.radar.polls.push(page(51, true, ...checks(all.slice(0, 50)), done(50, 0)));
  t.radar.polls.push(page(11, true, ...checks(all.slice(50, 60)), done(10, 0)));
  const j = t.job("CHECK_HOSTS", undefined, all, false);
  await t.run(j);
  expect(t.statuses).toContain("Hourly limit reached. Continues at 14:05.");
  expect(t.pauses).toContain(sec(2400));
  expect(j.state).toBe("DONE");
  expect(t.store.all()).toHaveLength(60);
  expect(t.radar.started.map((r) => r.hosts?.length)).toEqual([50, 10, 10]);
});

it("http 401 fails without retry", async () => {
  const t = new Harness();
  t.radar.starts.push(http(401, '{"error":"unauthorized"}'));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe(
    "Failed: The radar server is not taking checks right now. Try again later.",
  );
  expect(t.radar.started).toHaveLength(1);
  expect(t.pauses).toEqual([]);
});

it("rate limit waits add up over the job", async () => {
  const t = new Harness();
  t.radar.starts.push(http(429, HOURLY, { "Retry-After": "3600" }));
  t.radar.starts.push(http(429, HOURLY, { "Retry-After": "3600" }));
  const j = t.domainJob();
  await t.run(j);
  expect(t.pauses).toEqual([HOUR]);
  expect(j.status).toBe(
    "Failed: Rate limited by the server for over 70 minutes",
  );
});

it("rate limit waits start afresh after progress", async () => {
  // A long host check waits for the hourly limit again and again; only waiting without progress ends it.
  const t = new Harness();
  const all = hosts(0, 150);
  t.radar.starts.push("j1");
  t.radar.starts.push(http(429, HOURLY, { "Retry-After": "3600" }));
  t.radar.starts.push("j2");
  t.radar.starts.push(http(429, HOURLY, { "Retry-After": "3600" }));
  t.radar.starts.push("j3");
  t.radar.polls.push(page(51, true, ...checks(all.slice(0, 50)), done(50, 0)));
  t.radar.polls.push(
    page(51, true, ...checks(all.slice(50, 100)), done(50, 0)),
  );
  t.radar.polls.push(
    page(51, true, ...checks(all.slice(100, 150)), done(50, 0)),
  );
  const j = t.job("CHECK_HOSTS", undefined, all, false);
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(t.pauses.filter((p) => p >= HOUR)).toEqual([HOUR, HOUR]);
  expect(t.store.all()).toHaveLength(150);
});

const TOO_MANY = '{"error":"too many hosts: 50 (max 20)","code":"bad_request"}';

it("too many hosts asks for the limits again and sends smaller batches", async () => {
  const t = new Harness();
  const all = hosts(0, 60);
  t.radar.metas.push(META);
  t.radar.metas.push(metaWith(20));
  t.radar.starts.push(http(400, TOO_MANY));
  t.radar.polls.push(page(21, true, ...checks(all.slice(0, 20)), done(20, 0)));
  t.radar.polls.push(page(21, true, ...checks(all.slice(20, 40)), done(20, 0)));
  t.radar.polls.push(page(21, true, ...checks(all.slice(40, 60)), done(20, 0)));
  const j = t.job("CHECK_HOSTS", undefined, all, false);
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(t.radar.started.map((r) => r.hosts?.length)).toEqual([50, 20, 20, 20]);
  expect(t.count("meta")).toBe(2);
  expect(t.gate.last()?.limits.maxHosts).toBe(20);
  expect(t.store.all()).toHaveLength(60);
  expect(t.events).toContain(
    "Hirdman Radar: the server refused 50 hosts in one check; it now takes 20 hosts at a time",
  );
});

it("too many hosts after the limits were asked again fails", async () => {
  // Once per job: a server that keeps refusing does not get a loop.
  const t = new Harness();
  const all = hosts(0, 60);
  t.radar.starts.push(http(400, TOO_MANY));
  t.radar.starts.push(http(400, TOO_MANY));
  const j = t.job("CHECK_HOSTS", undefined, all, false);
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(t.radar.started.map((r) => r.hosts?.length)).toEqual([50, 50]);
  expect(t.count("meta")).toBe(2);
});

it("another bad request does not ask for the limits", async () => {
  const t = new Harness();
  t.radar.starts.push(
    http(400, '{"error":"invalid host: a b","code":"bad_request"}'),
  );
  const j = t.job("CHECK_HOSTS", undefined, ["a.example.com"], false);
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(t.count("meta")).toBe(1);
  expect(t.radar.started).toHaveLength(1);
});

it("unreachable start names the certificate check only with Direct connection on", async () => {
  const t = new Harness();
  t.opts = options({ directTls: true });
  for (let i = 0; i < 5; i++) t.radar.starts.push(unreachable());
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(
    `Failed: ${OFFLINE} Behind a proxy that re-signs HTTPS, turn off Direct connection with certificate check in Hirdman Radar > Settings.`,
  );
});
