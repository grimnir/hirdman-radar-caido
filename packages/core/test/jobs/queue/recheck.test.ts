import { afterEach, expect, it } from "vitest";

import { type Job, JobQueue, JobRunner } from "../../../src/index";
import { check, done, hang, page, rootCheck } from "../../fakes/fake-radar";
import { flush } from "../runner/harness";

import { closeQueues, P, QueueHarness, until } from "./harness";

afterEach(closeQueues);

const DELAY = JobRunner.RECHECK_DELAY_MS;

it("a pending recheck waits in the list and can be cancelled", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const recheck = await t.pendingRecheck(q);
  expect(recheck.state).toBe("WAITING");
  expect(recheck.status).toBe("Retry at 09:02");
  await t.drain(q);
  // A held re-check is not taken before its time.
  expect(recheck.state).toBe("WAITING");
  q.cancel(recheck);
  const sleeps = t.sleeps.length;
  await t.manual.advance(DELAY);
  // A cancelled re-check is not looked at again.
  expect(t.sleeps).toHaveLength(sleeps);
  await t.drain(q);
  expect(recheck.state).toBe("CANCELLED");
  expect(t.radar.started).toHaveLength(1);
});

it("a recheck runs when its time comes", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const recheck = await t.pendingRecheck(q);
  t.radar.polls.push(page(1, true, check("x.a.example.com", true), done(1, 0)));
  await t.manual.advance(DELAY - 1);
  expect(recheck.state).toBe("WAITING");
  expect(recheck.status).toBe("Retry at 09:02");
  await t.manual.advance(1);
  await until(() => recheck.state === "DONE");
  expect(t.radar.started).toHaveLength(2);
});

it("a recheck goes when the wall clock says so", async () => {
  // After the machine slept, the timers are behind; the wall clock decides.
  const t = new QueueHarness("manual");
  const q = t.queue();
  const recheck = await t.pendingRecheck(q);
  expect(t.sleeps.every((ms) => ms <= 10_000)).toBe(true);
  t.radar.polls.push(page(1, true, check("x.a.example.com", true), done(1, 0)));
  await flush();
  expect(recheck.state).toBe("WAITING");
  t.manual.jump(DELAY);
  // The wall clock is looked at every ten seconds of timer time.
  await t.manual.advance(10_000);
  await until(() => recheck.state === "DONE");
});

it("a held recheck does not hold back the same check asked now", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const recheck = await t.pendingRecheck(q);
  // Scripted before the submit: the worker may poll at once.
  t.radar.polls.push(page(1, true, check("x.a.example.com", true), done(1, 0)));
  const now = q.submit("CHECK_HOSTS", undefined, ["x.a.example.com"], false, P);
  expect(now).not.toBe(recheck);
  await until(() => now.state === "DONE");
  expect(recheck.state).toBe("WAITING");
});

it("shutdown drops a pending recheck", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const recheck = await t.pendingRecheck(q);
  await q.shutdown();
  expect(recheck.state).toBe("CANCELLED");
  // Burp closed its timer here; the re-check's wait ends with the cancel, so time moving on runs nothing.
  await t.manual.advance(DELAY);
  await until(() => !q.busy());
  expect(t.radar.started).toHaveLength(1);
});

it("not checked are rechecked once after two minutes", async () => {
  const t = new QueueHarness();
  t.radar.polls.push(
    page(
      2,
      true,
      rootCheck("a.example.com"),
      check("x.a.example.com", false),
      done(1, 1),
    ),
  );
  t.radar.polls.push(
    page(1, true, check("x.a.example.com", false), done(1, 1)),
  );
  const q = t.queue();
  const j = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => q.jobs().length === 2 && q.jobs()[1]?.state === "DONE");
  const recheck = q.jobs()[1] as Job;
  expect(recheck.label()).toBe("Re-check failed");
  expect(recheck.hosts).toEqual(["x.a.example.com"]);
  expect(recheck.projectId).toBe(P);
  expect(t.sleeps.reduce((a, b) => a + b, 0)).toBe(2 * 60_000);
  expect(t.events.filter((e) => e.includes("queued"))).toEqual([
    "Hirdman Radar: queued leak check for a.example.com",
    "Hirdman Radar: queued re-check of 1 host",
  ]);
  await t.drain(q);
  expect(q.jobs()).toHaveLength(2);
  expect(j.state).toBe("DONE");
});

it("a recheck belongs to the project of the job it came from", async () => {
  // Caido: the queue serves every project; the re-check sends as, and writes to, the job's own project.
  const t = new QueueHarness("manual");
  const q = t.queue();
  t.radar.polls.push(
    page(2, true, check("x.a.example.com", false), done(1, 1)),
  );
  const j = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["x.a.example.com"],
    false,
    "p2",
  );
  await until(() => j.state === "DONE" && q.jobs().length === 2);
  const recheck = q.jobs()[1] as Job;
  expect(recheck.projectId).toBe("p2");
  t.asked.length = 0;
  t.radar.polls.push(page(1, true, check("x.a.example.com", true), done(1, 0)));
  await t.manual.advance(DELAY);
  await until(() => recheck.state === "DONE");
  expect(t.asked).toContain("options p2");
  expect(t.asked.every((a) => a.includes("p2"))).toBe(true);
});

it("no recheck is scheduled after shutdown", async () => {
  const t = new QueueHarness("manual");
  t.radar.polls.push(
    page(
      2,
      true,
      rootCheck("a.example.com"),
      check("x.a.example.com", false),
      done(1, 1),
    ),
  );
  // Unload lands right as the job finishes, before the worker schedules its re-check.
  const queue: JobQueue = t.queue({}, (j) => {
    if (j.state === "DONE") void queue.shutdown();
  });
  const j = queue.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => j.state === "DONE");
  await until(() => !queue.busy());
  await t.manual.advance(DELAY);
  expect(queue.jobs()).toEqual([j]);
  expect(t.radar.started).toHaveLength(1);
  // Burp's timer got no task: the only wait is the shutdown's own budget.
  expect(t.sleeps).toEqual([JobQueue.SHUTDOWN_BUDGET_MS]);
});

/** Runs a domain job in which `host` fails on the server; resolves when the job is done. */
async function rescanWithFailed(
  t: QueueHarness,
  q: JobQueue,
  ...hosts: string[]
): Promise<void> {
  t.radar.polls.push(
    page(
      1 + hosts.length,
      true,
      rootCheck("a.example.com"),
      ...hosts.map((h) => check(h, false)),
      done(1, hosts.length),
    ),
  );
  const j = q.submit("FIND_AND_CHECK", "a.example.com", [], true, P);
  await until(() => j.state === "DONE");
  await until(() => !q.busy());
}

const rechecks = (q: JobQueue): Job[] => q.jobs().filter((j) => j.recheck);

it("a second rescan with the same failed hosts keeps one waiting recheck", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const first = await t.pendingRecheck(q);
  await rescanWithFailed(t, q, "x.a.example.com");
  expect(rechecks(q)).toEqual([first]);
  expect(first.state).toBe("WAITING");
});

it("a finished recheck gives way to the one a later rescan queues", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const first = await t.pendingRecheck(q);
  t.radar.polls.push(
    page(1, true, check("x.a.example.com", false), done(1, 1)),
  );
  await t.manual.advance(DELAY);
  await until(() => first.state === "DONE");
  await until(() => !q.busy());
  await rescanWithFailed(t, q, "x.a.example.com");
  const now = rechecks(q);
  expect(now).toHaveLength(1);
  expect(now[0]).not.toBe(first);
  expect(now[0]?.state).toBe("WAITING");
});

it("a failed recheck gives way to a new one for the same hosts", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const first = await t.pendingRecheck(q);
  first.update("FAILED", "Failed");
  await rescanWithFailed(t, q, "x.a.example.com");
  expect(rechecks(q)).toHaveLength(1);
  expect(rechecks(q)[0]).not.toBe(first);
});

it("a cancelled recheck stays and the new one is added beside it", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const first = await t.pendingRecheck(q);
  q.cancel(first);
  await rescanWithFailed(t, q, "x.a.example.com");
  const now = rechecks(q);
  expect(now).toHaveLength(2);
  expect(now[0]).toBe(first);
  expect(now[0]?.state).toBe("CANCELLED");
  expect(now[1]?.state).toBe("WAITING");
});

it("a different failed host set gets its own recheck", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const first = await t.pendingRecheck(q);
  await rescanWithFailed(t, q, "y.a.example.com");
  const now = rechecks(q);
  expect(now).toHaveLength(2);
  expect(now[0]).toBe(first);
  expect(now[1]?.hosts).toEqual(["y.a.example.com"]);
});

it("a recheck for the same hosts in another project is kept apart", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  await t.pendingRecheck(q);
  t.radar.polls.push(
    page(2, true, check("x.a.example.com", false), done(1, 1)),
  );
  const j = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["x.a.example.com"],
    false,
    "p2",
  );
  await until(() => j.state === "DONE");
  await until(() => rechecks(q).length === 2);
  expect(rechecks(q).map((r) => r.projectId)).toEqual([P, "p2"]);
});

it("a recheck that fails again spawns no other", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const first = await t.pendingRecheck(q);
  t.radar.polls.push(
    page(1, true, check("x.a.example.com", false), done(1, 1)),
  );
  await t.manual.advance(DELAY);
  await until(() => first.state === "DONE");
  await until(() => !q.busy());
  await t.manual.advance(DELAY);
  expect(rechecks(q)).toEqual([first]);
  expect(t.radar.started).toHaveLength(2);
});

/** P's re-check is released and waits behind a running job; returns it and the release of that job. */
async function releasedAndWaiting(t: QueueHarness, q: JobQueue) {
  const first = await t.pendingRecheck(q);
  const hold = await t.holdWorker(q);
  await t.manual.advance(DELAY);
  await until(() => !first.held);
  expect(first.state).toBe("WAITING");
  return { first, hold };
}

it("a waiting recheck of one project does not swallow the recheck of another", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const { first, hold } = await releasedAndWaiting(t, q);
  // p2's job ends and asks for a re-check of the same host while P's is released and waiting.
  (
    q as unknown as { scheduleRecheck(h: string[], p: string): void }
  ).scheduleRecheck(["x.a.example.com"], "p2");
  const now = rechecks(q);
  expect(now).toHaveLength(2);
  expect(now[0]).toBe(first);
  expect(now[1]?.projectId).toBe("p2");
  hold.release();
});

it("a check the user asks for in another project is not folded into a waiting job", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const { first, hold } = await releasedAndWaiting(t, q);
  const mine = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["x.a.example.com"],
    false,
    "p2",
  );
  expect(mine).not.toBe(first);
  expect(mine.projectId).toBe("p2");
  // The same project still gets the job already waiting.
  expect(
    q.submit("CHECK_HOSTS", undefined, ["x.a.example.com"], false, P),
  ).toBe(first);
  hold.release();
});

const askRecheck = (q: JobQueue, host: string, project: string): void =>
  (
    q as unknown as { scheduleRecheck(h: string[], p: string): void }
  ).scheduleRecheck([host], project);

it("a recheck that is running blocks a new one for the same hosts", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const first = await t.pendingRecheck(q);
  const running = hang(
    page(1, true, check("x.a.example.com", true), done(1, 0)),
  );
  t.radar.polls.push(running);
  await t.manual.advance(DELAY);
  await until(() => first.state === "RUNNING");
  askRecheck(q, "x.a.example.com", P);
  expect(rechecks(q)).toEqual([first]);
  running.release();
  await until(() => first.state === "DONE");
});

it("a failed recheck that is removed is not woken or reported by its late release", async () => {
  const t = new QueueHarness("manual");
  const reported: Job[] = [];
  const q = t.queue({}, (j) => {
    reported.push(j);
  });
  const first = await t.pendingRecheck(q);
  first.update("FAILED", "Failed");
  await rescanWithFailed(t, q, "x.a.example.com");
  expect(q.jobs()).not.toContain(first);
  const seen = reported.filter((j) => j === first).length;
  // The old re-check's delay ends now; nothing about it is reported again, and it stays failed.
  await t.manual.advance(DELAY);
  await t.drain(q);
  expect(reported.filter((j) => j === first)).toHaveLength(seen);
  expect(first.state).toBe("FAILED");
});

it("a recheck that is retrying blocks a new one for the same hosts", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const first = await t.pendingRecheck(q);
  first.update("RETRYING", "Retrying");
  askRecheck(q, "x.a.example.com", P);
  expect(rechecks(q)).toEqual([first]);
});
