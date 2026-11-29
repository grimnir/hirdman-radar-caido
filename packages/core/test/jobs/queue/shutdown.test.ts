import { afterEach, expect, it } from "vitest";

import { check, done, hang, http, page } from "../../fakes/fake-radar";
import { flush, options } from "../runner/harness";

import { closeQueues, list, P, QueueHarness, until } from "./harness";

afterEach(closeQueues);

it("shutdown cancels the jobs of both workers", async () => {
  const t = new QueueHarness("manual");
  const q = t.queue();
  const { job: check, release } = await t.holdWorker(q);
  const heldList = hang(list("a.example.com", "x.a.example.com"));
  t.radar.subdomainLists.push(heldList);
  const find = q.submit("FIND_SUBDOMAINS", "a.example.com", [], false, P);
  await until(() => t.radar.calls.includes("subdomains a.example.com false"));
  // Resolves without the clock moving: it does not wait for the hanging calls.
  await q.shutdown();
  expect(check.state).toBe("CANCELLED");
  expect(find.state).toBe("CANCELLED");
  expect(t.radar.deleted).toContain("j1");
  release();
  heldList.release();
  // Both workers end.
  await until(() => !q.busy());
  expect(t.store.domain("a.example.com")).toEqual([]);
});

it("shutdown returns within two seconds while poll hangs", async () => {
  const t = new QueueHarness("manual");
  const held = hang(
    page(2, true, check("x.a.example.com", true, "high"), done(1, 0)),
  );
  t.radar.polls.push(held);
  const q = t.queue();
  const j = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => t.radar.calls.includes("poll j1 0"));
  const before = t.changes;
  // The clock never moves here, so the shutdown cannot have waited on its budget.
  await q.shutdown();
  expect(t.radar.deleted).toContain("j1");
  expect(j.state).toBe("CANCELLED");
  // not ported: Burp's "interrupted" call; a Caido request cannot be interrupted, its answer is dropped.
  held.release();
  await until(() => !q.busy());
  expect(t.store.all()).toEqual([]);
  const late = q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  await flush();
  expect(late.state).toBe("WAITING");
  expect(t.radar.started).toHaveLength(1);
  expect(t.changes).toBe(before);
});

it("await stopped waits for the workers the requests and a cancels delete", async () => {
  // One job hangs in its poll, a cancelled one in the delete of its server job. Caido: Burp's awaitStopped is part
  // of shutdown(), which waits for the workers and the unload deletes for two seconds at most. A cancel's delete
  // cannot be interrupted, so it is no longer waited for: it runs on to its own timeout.
  const t = new QueueHarness("manual");
  t.radar.polls.push(hang(page(2, true, done(0, 0))));
  t.radar.polls.push(hang(page(2, true, done(0, 0))));
  const q = t.queue();
  const cancelled = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["x.a.example.com"],
    false,
    P,
  );
  await until(() => t.radar.calls.includes("poll j1 0"));
  t.radar.deleteHang = hang(undefined);
  expect(cancelled.serverJob).toBeDefined();
  q.cancel(cancelled);
  expect(t.radar.calls).toContain("delete j1");
  const hanging = q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  await until(() => t.radar.calls.some((c) => c.startsWith("poll j2")));
  let ended = false;
  const stopping = q.shutdown().then(() => {
    ended = true;
  });
  await flush();
  expect(t.radar.deleted).toEqual(["j1", "j2"]);
  // The unload delete of j2 hangs: the shutdown waits for it, up to its budget.
  expect(ended).toBe(false);
  expect(q.busy()).toBe(false);
  await t.manual.advance(1999);
  expect(ended).toBe(false);
  await t.manual.advance(1);
  await stopping;
  expect(ended).toBe(true);
  expect(hanging.state).toBe("CANCELLED");
  // Both deletes still hang: both server jobs still count as running.
  expect(t.serverJobs).toEqual(["p1 j1 true", "p1 j2 true"]);
  // not ported: Burp's "delete interrupted"; a Caido request runs to its own timeout, the queue no longer waits.
  t.radar.deleteHang.release();
  await flush();
  expect(t.serverJobs).toEqual([
    "p1 j1 true",
    "p1 j2 true",
    "p1 j1 false",
    "p1 j2 false",
  ]);
});

it("nothing is reported after shutdown", async () => {
  const t = new QueueHarness();
  t.radar.starts.push(http(401, '{"error":"unauthorized"}'));
  const q = t.queue();
  const j = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  await until(() => j.state === "FAILED");
  await q.shutdown();
  await until(() => !q.busy());
  const before = t.changes;
  const logged = t.events.length;
  q.retry(j);
  q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  await flush();
  expect(t.changes).toBe(before);
  expect(t.events).toHaveLength(logged);
  expect(t.radar.started).toHaveLength(1);
});

it("shutdown sends no delete for a job of a Private project", async () => {
  // Caido: the unload delete follows the same rule as a cancel's.
  const t = new QueueHarness("manual");
  t.radar.polls.push(hang(page(2, true, done(0, 0))));
  const q = t.queue();
  const j = q.submit("CHECK_HOSTS", undefined, ["x.example.com"], false, "p2");
  await until(() => t.radar.calls.includes("poll j1 0"));
  t.byProject.set("p2", options({ privateProject: true }));
  await q.shutdown();
  expect(j.state).toBe("CANCELLED");
  expect(t.radar.deleted).toEqual([]);
  // No delete to wait for: not running at once, and only once after the run has unwound.
  expect(t.serverJobs).toEqual(["p2 j1 true", "p2 j1 false"]);
  await until(() => !q.busy());
  expect(t.serverJobs).toEqual(["p2 j1 true", "p2 j1 false"]);
});
