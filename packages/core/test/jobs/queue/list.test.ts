import { afterEach, expect, it } from "vitest";

import { type Job, JobQueue, JobRunner } from "../../../src/index";
import { done, hang, http, page, rootCheck } from "../../fakes/fake-radar";
import { options } from "../runner/harness";

import { closeQueues, P, QueueHarness, until } from "./harness";

afterEach(closeQueues);

const CRASHED = "Failed: Unexpected error. Details are in Caido's plugin logs.";

it("only the newest finished jobs are kept", async () => {
  // The traffic watcher queues a job a minute; a list that only grows slowed the Jobs strip over a long session.
  const t = new QueueHarness();
  t.opts = options({ serverUrl: "" });
  // The list as the last change reported it: a pruned list is reported too.
  let seen = 0;
  const q = t.queue({}, () => {
    seen = q.jobs().length;
  });
  const all: Job[] = [];
  for (let i = 0; i < JobQueue.KEEP_FINISHED + 5; i++) {
    all.push(
      q.submit("CHECK_HOSTS", undefined, [`h${i}.example.com`], false, P),
    );
  }
  await until(() => all.every((j) => j.state === "FAILED"));
  await until(() => q.jobs().length === JobQueue.KEEP_FINISHED);
  expect(q.jobs()).toEqual(all.slice(5));
  expect(seen).toBe(50);
  expect(JobQueue.KEEP_FINISHED).toBe(50);
  expect(all[0]?.status).toMatch(
    /^Failed: Server URL in Hirdman Radar > Settings is not valid\./,
  );
});

it("the same job is queued once", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  const { job: first, release } = await t.holdWorker(q);
  expect(q.submit("FIND_AND_CHECK", "Hold.example.com", [], true, P)).toBe(
    first,
  );
  const hosts = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["a.b.example.com", "c.b.example.com"],
    false,
    P,
  );
  expect(
    q.submit(
      "CHECK_HOSTS",
      undefined,
      ["c.b.example.com", "a.b.example.com"],
      false,
      P,
    ),
  ).toBe(hosts);
  expect(q.jobs()).toEqual([first, hosts]);
  expect(t.queueEvents()).toEqual([
    "Hirdman Radar: queued leak check for hold.example.com",
    "Hirdman Radar: leak check for hold.example.com is already in the queue",
    "Hirdman Radar: queued leak check of 2 hosts",
    "Hirdman Radar: leak check of 2 hosts is already in the queue",
  ]);
  q.cancel(hosts);
  release();
});

it("check again is not swallowed by a plain check", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  const { release } = await t.holdWorker(q);
  const plain = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["a.b.example.com"],
    false,
    P,
  );
  const forced = q.checkAgain(["a.b.example.com"], P);
  expect(forced).not.toBe(plain);
  expect(plain.force).toBe(false);
  expect(forced.force).toBe(true);
  expect(forced.kind).toBe("CHECK_HOSTS");
  expect(q.checkAgain(["a.b.example.com"], P)).toBe(forced);
  expect(q.jobs()).toHaveLength(3);
  q.cancel(plain);
  q.cancel(forced);
  release();
});

it("a cancelled job does not block the same one", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  const { release } = await t.holdWorker(q);
  const waiting = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["a.b.example.com"],
    false,
    P,
  );
  q.cancel(waiting);
  const again = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["a.b.example.com"],
    false,
    P,
  );
  expect(again).not.toBe(waiting);
  expect(again.state).toBe("WAITING");
  q.cancel(again);
  release();
});

it("cancel while waiting never runs", async () => {
  const t = new QueueHarness();
  const held = hang(page(1, true, rootCheck("a.example.com"), done(0, 0)));
  t.radar.polls.push(held);
  const q = t.queue();
  const first = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  const second = q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  q.cancel(second);
  held.release();
  await until(() => first.state === "DONE");
  await t.drain(q);
  expect(t.radar.started).toHaveLength(1);
  expect(second.state).toBe("CANCELLED");
  expect(t.radar.deleted).toEqual([]);
});

it("retry only failed and remove only finished", async () => {
  const t = new QueueHarness();
  t.radar.starts.push(http(401, '{"error":"unauthorized"}'));
  const held = hang(page(1, true, rootCheck("a.example.com"), done(0, 0)));
  t.radar.polls.push(held);
  const q = t.queue();
  const j = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => j.state === "FAILED");
  q.retry(j);
  await until(
    () => j.state === "RUNNING" && t.radar.calls.includes("poll j2 0"),
  );
  q.remove(j);
  // A running job stays.
  expect(q.jobs()).toEqual([j]);
  q.retry(j);
  held.release();
  await until(() => j.state === "DONE");
  await t.drain(q);
  // Retry of a running job does nothing.
  expect(t.radar.started).toHaveLength(2);
  q.remove(j);
  expect(q.jobs()).toEqual([]);
});

it("remove finished keeps waiting and running jobs", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  t.radar.polls.push(page(1, true, rootCheck("a.example.com"), done(0, 0)));
  const finished = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => finished.state === "DONE");
  const { job: running, release } = await t.holdWorker(q);
  const waiting = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["x.b.example.com"],
    false,
    P,
  );
  const before = t.changes;
  q.removeFinished();
  expect(q.jobs()).toEqual([running, waiting]);
  expect(t.changes).toBeGreaterThan(before);
  q.cancel(waiting);
  release();
});

it("retry now skips the wait", async () => {
  // A 30 s pause on a clock that never moves: Retry now must end it.
  const t = new QueueHarness("manual");
  t.radar.starts.push(http(503, "", { "Retry-After": "30" }));
  t.radar.polls.push(page(1, true, rootCheck("a.example.com"), done(0, 0)));
  const q = t.queue();
  const j = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => j.state === "RETRYING");
  const at = t.manual.now();
  q.retryNow(j);
  await until(() => j.state === "DONE");
  expect(t.manual.now()).toBe(at);
  expect(t.radar.started).toHaveLength(2);
});

it("retry now ignores a job that is not retrying", async () => {
  const t = new QueueHarness();
  const held = hang(page(1, false, rootCheck("a.example.com")));
  t.radar.polls.push(held);
  t.radar.polls.push(page(2, true, done(0, 0)));
  const q = t.queue();
  const j = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  q.retryNow(j);
  // The pause between pages is not cut short.
  expect(j.wakePending()).toBe(false);
  held.release();
  await until(() => j.state === "DONE");
  expect(t.sleeps).toEqual([JobRunner.POLL_PAUSE_MS]);
});

it("an error in a run fails the job and the worker goes on", async () => {
  // An Error used to end the only worker silently, leaving every job waiting.
  const t = new QueueHarness();
  let crash = true;
  t.radarFor = () => {
    if (crash) {
      crash = false;
      throw new RangeError("deep");
    }
    return t.radar;
  };
  const q = t.queue({}, () => undefined);
  t.radar.polls.push(page(1, true, rootCheck("b.example.com"), done(0, 0)));
  const first = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  const second = q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  await until(() => second.state === "DONE");
  expect(first.state).toBe("FAILED");
  expect(first.status).toBe(CRASHED);
  expect(
    t.errors.some((e) =>
      e.startsWith(
        "Hirdman Radar: unexpected error in a.example.com: RangeError: deep",
      ),
    ),
  ).toBe(true);
});

it("a run that rejects fails the job and the worker goes on", async () => {
  // Caido: JobRunner.run never rejects; the queue still guards its worker as Burp caught every Throwable.
  const t = new QueueHarness();
  class Broken extends JobRunner {
    override async run(job: Job): Promise<string[]> {
      if (job.domain === "a.example.com") throw new RangeError("deep");
      return super.run(job);
    }
  }
  const q = new JobQueue(
    new Broken(t.deps({ clock: t.queueClock })),
    () => undefined,
    t.queueClock,
  );
  t.radar.polls.push(page(1, true, rootCheck("b.example.com"), done(0, 0)));
  const first = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  const second = q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  await until(() => second.state === "DONE");
  expect(first.state).toBe("FAILED");
  expect(first.status).toBe(CRASHED);
  expect(
    t.errors.some((e) =>
      e.startsWith(
        "Hirdman Radar: unexpected error in a.example.com: RangeError: deep",
      ),
    ),
  ).toBe(true);
  await q.shutdown();
});

it("a run that rejects fails the job even when its crash cannot be logged", async () => {
  const t = new QueueHarness();
  class Broken extends JobRunner {
    override run(): Promise<string[]> {
      // eslint-disable-next-line compat/compat -- runs in Node
      return Promise.reject(new RangeError("deep"));
    }

    override crashed(): void {
      throw new Error("the logs are gone");
    }
  }
  const q = new JobQueue(
    new Broken(t.deps({ clock: t.queueClock })),
    () => undefined,
    t.queueClock,
  );
  const first = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  const second = q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  await until(() => second.state === "FAILED");
  expect(first.status).toBe(CRASHED);
  expect(second.status).toBe(CRASHED);
  await q.shutdown();
});

it("to send leaves out the hosts checked in the last 24 hours of the job's project", () => {
  // Caido: Burp's toSend, for the "more than 50" question, asked of the project the check is for.
  const t = new QueueHarness();
  t.checkedAgo("old.example.com", true, 25 * 60 * 60_000);
  t.checkedAgo("new.example.com", true, 60_000);
  const q = t.queue();
  expect(
    q.toSend(["old.example.com", "new.example.com", "x.example.com"], "p2"),
  ).toEqual(["old.example.com", "x.example.com"]);
  expect(t.asked).toEqual(["store p2"]);
});
