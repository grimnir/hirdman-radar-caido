import { afterEach, expect, it } from "vitest";

import { ApiException, JobQueue, type Radar } from "../../../src/index";
import {
  check,
  done,
  FakeRadar,
  hang,
  page,
  rootCheck,
} from "../../fakes/fake-radar";
import { flush, options } from "../runner/harness";

import { closeQueues, P, QueueHarness, until } from "./harness";

afterEach(closeQueues);

it("cancel deletes server job and starts next without waiting for the answer", async () => {
  const t = new QueueHarness();
  const held = hang(page(1, false, check("x.a.example.com", true)));
  t.radar.polls.push(held);
  t.radar.polls.push(page(1, true, rootCheck("b.example.com"), done(0, 0)));
  const q = t.queue();
  const first = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  const second = q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  q.cancel(first);
  expect(first.state).toBe("CANCELLED");
  expect(first.status).toBe("Cancelled");
  await until(() => t.radar.deleted.includes("j1"));
  // The first poll still hangs: the queue does not wait for its answer.
  await until(() => second.state === "DONE");
  held.release();
  await flush();
  expect(first.state).toBe("CANCELLED");
  // A cancelled job writes no rows.
  expect(t.store.host("x.a.example.com")).toBeUndefined();
});

it("cancel deletes on the server the job was created on", async () => {
  const t = new QueueHarness();
  const other = new FakeRadar();
  let current: Radar = t.radar;
  t.radarFor = () => current;
  const held = hang(page(1, false, check("x.a.example.com", true)));
  t.radar.polls.push(held);
  const q = t.queue({}, () => undefined);
  const first = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  // The Server URL changes while the job runs.
  current = other;
  q.cancel(first);
  await until(() => t.radar.deleted.includes("j1"));
  expect(other.deleted).toEqual([]);
  held.release();
});

it("a cancel reports the server job running until its delete settles, then not running exactly once", async () => {
  // Caido: the queue takes the server job off the run and reports it not running only once its delete is done, as
  // every other delete does, so a reload in between still finds the id in the saved running list.
  const t = new QueueHarness();
  t.radar.deleteHang = hang(undefined);
  const held = hang(page(1, true, check("x.example.com", true), done(1, 0)));
  t.radar.polls.push(held);
  const q = t.queue();
  const j = q.submit("CHECK_HOSTS", undefined, ["x.example.com"], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  expect(t.serverJobs).toEqual(["p1 j1 true"]);
  q.cancel(j);
  expect(j.serverJob).toBeUndefined();
  expect(t.radar.deleted).toEqual(["j1"]);
  expect(t.radar.deleteTimeouts).toEqual([JobQueue.CANCEL_DELETE_TIMEOUT_MS]);
  expect(JobQueue.CANCEL_DELETE_TIMEOUT_MS).toBe(10_000);
  await until(() => !q.busy());
  await flush();
  // The run has unwound; the delete still hangs, so the job still counts as running.
  expect(t.serverJobs).toEqual(["p1 j1 true"]);
  t.radar.deleteHang.release();
  held.release();
  await flush();
  expect(t.serverJobs).toEqual(["p1 j1 true", "p1 j1 false"]);
  expect(t.radar.deleted).toEqual(["j1"]);
});

it("a cancel whose delete times out reports the server job not running exactly once", async () => {
  const t = new QueueHarness();
  let fail = (): void => undefined;
  const r = t.radar;
  t.radarFor = () => ({
    meta: () => r.meta(),
    subdomains: (d, rescan) => r.subdomains(d, rescan),
    latest: (d, age) => r.latest(d, age),
    startJob: (req) => r.startJob(req),
    poll: (id, after) => r.poll(id, after),
    deleteJob: (id) => {
      r.deleted.push(id);
      // eslint-disable-next-line compat/compat -- runs in Node
      return new Promise<void>((_, reject) => {
        fail = () => reject(ApiException.unreachable("timed out"));
      });
    },
  });
  const held = hang(page(1, true, check("x.example.com", true), done(1, 0)));
  t.radar.polls.push(held);
  const q = t.queue();
  const j = q.submit("CHECK_HOSTS", undefined, ["x.example.com"], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  q.cancel(j);
  await until(() => !q.busy());
  await flush();
  expect(t.serverJobs).toEqual(["p1 j1 true"]);
  fail();
  await flush();
  expect(t.serverJobs).toEqual(["p1 j1 true", "p1 j1 false"]);
  // A timeout is an ApiException: it is expected and not logged.
  expect(t.errors).toEqual([]);
  held.release();
});

it("a cancel sends no delete when the job's project is Private", async () => {
  // Private was ticked while the poll hung: nothing more goes out, not even the delete. Another project's switch
  // does not count.
  const t = new QueueHarness();
  const heldPrivate = hang(
    page(1, true, check("x.example.com", true), done(1, 0)),
  );
  const heldOpen = hang(
    page(1, true, check("y.example.com", true), done(1, 0)),
  );
  t.radar.polls.push(heldPrivate);
  const q = t.queue();
  const off = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["x.example.com"],
    false,
    "p2",
  );
  await until(() => t.radar.calls.includes("poll j1 0"));
  t.byProject.set("p2", options({ privateProject: true }));
  q.cancel(off);
  await until(() => !q.busy());
  expect(t.radar.deleted).toEqual([]);
  expect(t.serverJobs).toEqual(["p2 j1 true", "p2 j1 false"]);

  t.radar.polls.push(heldOpen);
  const on = q.submit("CHECK_HOSTS", undefined, ["y.example.com"], false, "p3");
  await until(() => t.radar.calls.includes("poll j2 0"));
  q.cancel(on);
  expect(t.radar.deleted).toEqual(["j2"]);
  heldPrivate.release();
  heldOpen.release();
});

it("a cancel sends no delete when the job's settings cannot be read", async () => {
  const t = new QueueHarness();
  let unreadable = false;
  const held = hang(page(1, true, check("x.example.com", true), done(1, 0)));
  t.radar.polls.push(held);
  const q = t.queue({
    options: () => {
      if (unreadable) throw new Error("the settings cannot be read");
      return t.opts;
    },
  });
  const j = q.submit("CHECK_HOSTS", undefined, ["x.example.com"], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  unreadable = true;
  q.cancel(j);
  await until(() => !q.busy());
  expect(j.state).toBe("CANCELLED");
  expect(t.radar.deleted).toEqual([]);
  expect(t.serverJobs).toEqual(["p1 j1 true", "p1 j1 false"]);
  held.release();
});

it("a cancel's delete that fails in an unexpected way is only logged", async () => {
  const t = new QueueHarness();
  const r = t.radar;
  t.radarFor = () => ({
    meta: () => r.meta(),
    subdomains: (d, rescan) => r.subdomains(d, rescan),
    latest: (d, age) => r.latest(d, age),
    startJob: (req) => r.startJob(req),
    poll: (id, after) => r.poll(id, after),
    // eslint-disable-next-line compat/compat -- runs in Node
    deleteJob: () => Promise.reject(new Error("socket closed")),
  });
  const held = hang(page(1, true, check("x.example.com", true), done(1, 0)));
  t.radar.polls.push(held);
  const q = t.queue();
  const j = q.submit("CHECK_HOSTS", undefined, ["x.example.com"], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  q.cancel(j);
  await until(() => !q.busy());
  await flush();
  expect(t.errors).toEqual([
    "Hirdman Radar: the server job could not be deleted: socket closed",
  ]);
  expect(t.serverJobs).toEqual(["p1 j1 true", "p1 j1 false"]);
  held.release();
});
