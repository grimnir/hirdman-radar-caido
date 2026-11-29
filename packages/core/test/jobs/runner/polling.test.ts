import { expect, it } from "vitest";

import { type JobPage, JobRunner, type Radar } from "../../../src/index";
import {
  done,
  error,
  ev,
  http,
  malformed,
  page,
  rootCheck,
  unreachable,
} from "../../fakes/fake-radar";

import { Harness, sec, started } from "./harness";

it("poll uses next as after", async () => {
  const t = new Harness();
  t.radar.polls.push(page(3, false, started()));
  t.radar.polls.push(page(7, false, rootCheck("example.com")));
  t.radar.polls.push(page(7, true, done(0, 0)));
  await t.run(t.domainJob());
  expect(t.radar.pollAfters).toEqual([0, 3, 7]);
});

it("poll failure retries same after", async () => {
  const t = new Harness();
  t.radar.polls.push(page(3, false, started()));
  t.radar.polls.push(unreachable());
  t.radar.polls.push(page(4, true, rootCheck("example.com"), done(0, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(t.radar.pollAfters).toEqual([0, 3, 3]);
  expect(j.state).toBe("DONE");
});

it("a recoverable error before the end of a job with its code does not break the run", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      4,
      true,
      started(),
      ev(
        "error",
        '{"message":"One subdomain source slow","recoverable":true,"code":"source_slow"}',
      ),
      rootCheck("example.com"),
      done(0, 0),
    ),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe("Failed: One subdomain source slow");
  expect(t.store.all()).toHaveLength(1);
  expect(t.errors).toEqual([]);
});

it("error then done fails without resume", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(2, true, error("All services unavailable"), done(0, 0)),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe("Failed: All services unavailable");
  expect(t.radar.started).toHaveLength(1);
});

it("malformed event is skipped", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(3, true, ev("progress", '"x"'), rootCheck("example.com"), done(0, 0)),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(t.errors).toHaveLength(1);
  expect(t.errors[0]).toMatch(/^Hirdman Radar: Malformed progress event/);
  expect(j.state).toBe("DONE");
});

it("malformed events are logged a few times per job", async () => {
  const t = new Harness();
  const bad = Array.from({ length: 10 }, () => ev("progress", '"x"'));
  t.radar.polls.push(
    page(12, true, ...bad, rootCheck("example.com"), done(0, 0)),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(t.errors).toHaveLength(4);
  expect(
    t.errors
      .slice(0, 3)
      .every((e) => e.startsWith("Hirdman Radar: Malformed progress event")),
  ).toBe(true);
  expect(t.errors[3]).toBe(
    "Hirdman Radar: more malformed events from the server were skipped without a note",
  );
  expect(j.state).toBe("DONE");
});

it("queue and progress show in status", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(1, false, ev("queued", '{"position":2,"eta_sec":40}')),
  );
  t.radar.polls.push(
    page(2, false, ev("progress", '{"checked":37,"total":120}')),
  );
  t.radar.polls.push(page(3, true, done(0, 0)));
  await t.run(t.domainJob());
  expect(t.statuses).toContain("Server queue: #2, about 40 s");
  expect(t.statuses).toContain("Checking 37 of 120, about 56 s left");
});

it("empty page is polled again after a pause", async () => {
  // A server that answers an empty page at once, again and again, must not get a request loop.
  const t = new Harness();
  t.radar.polls.push(page(0, false));
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  await t.run(t.domainJob());
  expect(t.pauses).toEqual([JobRunner.POLL_PAUSE_MS]);
  expect(t.radar.pollAfters).toEqual([0, 0]);
});

/** The radar, with every poll taking `tookMs` by the test clock, as a long poll the server holds. */
function pollsTaking(t: Harness, tookMs: number): Radar {
  const r = t.radar;
  return {
    meta: () => r.meta(),
    subdomains: (d, rescan) => r.subdomains(d, rescan),
    latest: (d, age) => r.latest(d, age),
    startJob: (req) => r.startJob(req),
    poll: (id, after): Promise<JobPage> => {
      t.clock.tick(tookMs);
      return r.poll(id, after);
    },
    deleteJob: (id, timeout) => r.deleteJob(id, timeout),
  };
}

it("an empty page the server held is followed by the next poll at once", async () => {
  // The server holds an empty page up to 20 s; the 2 s pause is owed only after a page with events.
  const t = new Harness();
  t.radar.polls.push(page(0, false));
  t.radar.polls.push(page(0, false));
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  t.radarFor = () => pollsTaking(t, sec(20));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(t.pauses).toEqual([]);
  expect(t.radar.pollAfters).toEqual([0, 0, 0]);
});

it("a page with events is followed by a pause however long it took", async () => {
  const t = new Harness();
  t.radar.polls.push(page(1, false, started()));
  t.radar.polls.push(page(0, false));
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  t.radarFor = () => pollsTaking(t, sec(5));
  await t.run(t.domainJob());
  expect(t.pauses).toEqual([JobRunner.POLL_PAUSE_MS]);
});

it("an empty page answered in under a second is followed by a pause", async () => {
  const t = new Harness();
  t.radar.polls.push(page(0, false));
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  t.radarFor = () => pollsTaking(t, 999);
  await t.run(t.domainJob());
  expect(t.pauses).toEqual([JobRunner.POLL_PAUSE_MS]);
});

// Polls of a live server job.

it("a poll waits at most forty five seconds", async () => {
  const t = new Harness();
  t.radar.polls.push(page(3, false, started()));
  t.radar.polls.push(http(503, "", { "Retry-After": "900" }));
  t.radar.polls.push(page(4, true, rootCheck("example.com"), done(0, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(t.pauses).toEqual([JobRunner.POLL_PAUSE_MS, sec(45)]);
  expect(j.state).toBe("DONE");
});

it("a malformed poll is polled again with the same cursor", async () => {
  const t = new Harness();
  t.radar.polls.push(page(3, false, started()));
  t.radar.polls.push(malformed());
  t.radar.polls.push(page(4, true, rootCheck("example.com"), done(0, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(t.radar.pollAfters).toEqual([0, 3, 3]);
  expect(j.state).toBe("DONE");
  expect(t.statuses).toContain(
    "Unexpected answer from the server. Retrying in 2 s, attempt 1 of 3.",
  );
});

it("three malformed polls fail and free the server slot", async () => {
  const t = new Harness();
  for (let i = 0; i < 3; i++) t.radar.polls.push(malformed());
  const j = t.domainJob();
  await t.run(j);
  expect(t.radar.pollAfters).toHaveLength(3);
  expect(j.status).toBe("Failed: Unexpected answer from the server");
  expect(t.radar.deleted).toEqual(["j1"]);
});

it("a malformed start still fails at once", async () => {
  const t = new Harness();
  t.radar.starts.push(malformed());
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe("Failed: Unexpected answer from the server");
  expect(t.radar.started).toHaveLength(1);
  expect(t.radar.deleted).toEqual([]);
});
