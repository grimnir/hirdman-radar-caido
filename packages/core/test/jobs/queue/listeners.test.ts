import { afterEach, expect, it } from "vitest";

import { type Clock, type Job, JobQueue, JobRunner } from "../../../src/index";
import { check, done, hang, page, rootCheck } from "../../fakes/fake-radar";
import { flush } from "../runner/harness";

import { closeQueues, list, P, QueueHarness, until } from "./harness";

afterEach(closeQueues);

const LISTENER = "Hirdman Radar: a Jobs list update failed: Error: listener";

it("a listener that throws does not stop the queue", async () => {
  // Caido: Burp's listener was a Swing hand-off that never threw; here it is the push to the frontend.
  const t = new QueueHarness();
  let thrown = false;
  const q = t.queue({}, (j) => {
    if (!thrown && j.status === "Waiting for Find and check: b.example.com") {
      thrown = true;
      throw new Error("listener");
    }
  });
  const { release } = await t.holdWorker(q);
  const b = q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  const c = q.submit("FIND_AND_CHECK", "c.example.com", [], false, P);
  t.radar.polls.push(page(1, true, rootCheck("b.example.com"), done(0, 0)));
  t.radar.polls.push(page(1, true, rootCheck("c.example.com"), done(0, 0)));
  release();
  await until(() => b.state === "DONE" && c.state === "DONE");
  expect(thrown).toBe(true);
  t.radar.subdomainLists.push(list("d.example.com", "x.d.example.com"));
  const find = q.submit("FIND_SUBDOMAINS", "d.example.com", [], false, P);
  await until(() => find.state === "DONE");
  expect(t.errors.filter((e) => e.startsWith(LISTENER))).toHaveLength(1);
  await q.shutdown();
});

it("a listener that always throws still lets an added job start", async () => {
  const t = new QueueHarness();
  const q = t.queue({}, () => {
    throw new Error("listener");
  });
  t.radar.polls.push(page(1, true, check("x.example.com", true), done(1, 0)));
  const j = q.submit("CHECK_HOSTS", undefined, ["x.example.com"], false, P);
  await until(() => j.state === "DONE");
  expect(t.errors.length).toBeGreaterThan(0);
  expect(t.errors.every((e) => e.startsWith(LISTENER))).toBe(true);
  await q.shutdown();
});

it("an event log that throws does not keep the next job from starting", async () => {
  const t = new QueueHarness();
  const q = t.queue({
    events: () => {
      throw new Error("event log");
    },
  });
  t.radar.polls.push(page(1, true, check("x.example.com", true), done(1, 0)));
  const first = q.submit("CHECK_HOSTS", undefined, ["x.example.com"], false, P);
  const second = q.submit("SAVED_SCAN", "y.example.com", [], false, P);
  await until(() => first.state !== "WAITING" && second.state !== "WAITING");
  await until(() => !q.busy());
  await q.shutdown();
});

it("a re-check whose wait fails is let go and logged", async () => {
  // A sleep that fails for another reason than a cancel must not leave the re-check held for good.
  const t = new QueueHarness();
  const inner = t.queueClock;
  const broken: Clock = {
    now: () => inner.now(),
    sleep: (ms, signal) =>
      ms === 10_000
        ? // eslint-disable-next-line compat/compat -- runs in Node
          Promise.reject(new Error("clock broke"))
        : inner.sleep(ms, signal),
  };
  const q = new JobQueue(t.runner({ clock: broken }), () => undefined, broken);
  t.radar.polls.push(
    page(
      2,
      true,
      rootCheck("a.example.com"),
      check("x.a.example.com", false),
      done(1, 1),
    ),
  );
  t.radar.polls.push(page(1, true, check("x.a.example.com", true), done(1, 0)));
  q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => q.jobs().length === 2 && q.jobs()[1]?.state === "DONE");
  expect(
    t.errors.some((e) =>
      e.startsWith(
        "Hirdman Radar: the re-check wait failed: Error: clock broke",
      ),
    ),
  ).toBe(true);
  await q.shutdown();
});

it("a delete that rejects neither escapes a cancel nor makes shutdown reject", async () => {
  // Only possible if a JobRunner change lets it throw; the queue still starts no promise that rejects unhandled.
  const t = new QueueHarness("manual");
  class Rejecting extends JobRunner {
    override deleteCancelled(_job: Job, _timeoutMs: number): Promise<void> {
      // eslint-disable-next-line compat/compat -- runs in Node
      return Promise.reject(new Error("delete broke"));
    }
  }
  const q = new JobQueue(
    new Rejecting(t.deps({ clock: t.queueClock })),
    () => undefined,
    t.queueClock,
  );
  t.radar.polls.push(hang(page(1, true, done(0, 0))));
  t.radar.polls.push(hang(page(1, true, done(0, 0))));
  const first = q.submit("CHECK_HOSTS", undefined, ["x.example.com"], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  q.cancel(first);
  q.submit("CHECK_HOSTS", undefined, ["y.example.com"], false, P);
  await until(() => t.radar.calls.includes("poll j2 0"));
  // Resolves without the clock moving, so the budget plays no part.
  await q.shutdown();
  await flush();
  expect(t.errors.filter((e) => e.includes("delete broke"))).toHaveLength(2);
});
