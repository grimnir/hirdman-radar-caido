import { afterEach, expect, it } from "vitest";

import { check as checkOf } from "../../../src/index";
import { check, done, hang, page, rootCheck } from "../../fakes/fake-radar";
import { flush } from "../runner/harness";

import { closeQueues, list, P, QueueHarness, until } from "./harness";

afterEach(closeQueues);

it("runs one job at a time", async () => {
  const t = new QueueHarness();
  const held = hang(page(1, true, rootCheck("a.example.com"), done(0, 0)));
  t.radar.polls.push(held);
  t.radar.polls.push(page(1, true, rootCheck("b.example.com"), done(0, 0)));
  const q = t.queue();
  const first = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  const second = q.submit("FIND_AND_CHECK", "b.example.com", [], false, P);
  await until(
    () => first.state === "RUNNING" && t.radar.calls.includes("poll j1 0"),
  );
  expect(second.state).toBe("WAITING");
  expect(second.status).toBe("Waiting for Find and check: a.example.com");
  held.release();
  await until(() => second.state === "DONE");
  expect(first.state).toBe("DONE");
  expect(q.jobs()).toEqual([first, second]);
});

it("a subdomain search does not wait for a running check", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  const { job: check, release } = await t.holdWorker(q);
  t.radar.subdomainLists.push(list("b.example.com", "x.b.example.com"));
  const find = q.submit("FIND_SUBDOMAINS", "b.example.com", [], false, P);
  await until(() => find.state === "DONE");
  expect(check.state).toBe("RUNNING");
  // A subdomain search starts no server job.
  expect(t.radar.started).toHaveLength(1);
  release();
  await until(() => check.state === "DONE");
});

it("subdomain searches run one at a time", async () => {
  const t = new QueueHarness();
  const held = hang(list("a.example.com", "x.a.example.com"));
  t.radar.subdomainLists.push(held);
  t.radar.subdomainLists.push(list("b.example.com", "x.b.example.com"));
  const q = t.queue();
  const first = q.submit("FIND_SUBDOMAINS", "a.example.com", [], false, P);
  await until(() => t.radar.calls.includes("subdomains a.example.com false"));
  const second = q.submit("FIND_SUBDOMAINS", "b.example.com", [], false, P);
  await flush();
  expect(second.state).toBe("WAITING");
  expect(second.status).toBe("Waiting for Find subdomains: a.example.com");
  held.release();
  await until(() => second.state === "DONE");
  expect(first.state).toBe("DONE");
});

it("a host check does not wait for a subdomain search", async () => {
  const t = new QueueHarness();
  const held = hang(list("a.example.com", "x.a.example.com"));
  t.radar.subdomainLists.push(held);
  const q = t.queue();
  const find = q.submit("FIND_SUBDOMAINS", "a.example.com", [], false, P);
  await until(() => t.radar.calls.includes("subdomains a.example.com false"));
  expect(q.busy()).toBe(true);
  t.radar.polls.push(page(1, true, check("x.b.example.com", true), done(1, 0)));
  const hosts = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["x.b.example.com"],
    false,
    P,
  );
  await until(() => hosts.state === "DONE");
  expect(find.state).toBe("RUNNING");
  // Busy while either worker runs a job.
  expect(q.busy()).toBe(true);
  held.release();
  await until(() => find.state === "DONE");
  await until(() => !q.busy());
});

it("runs at most one job of each lane, so at most two at once and one server job", async () => {
  // Caido: the lane rule of Burp's two workers, checked on one async worker loop.
  const t = new QueueHarness();
  const q = t.queue();
  const { job: check, release } = await t.holdWorker(q);
  const heldList = hang(list("a.example.com", "x.a.example.com"));
  t.radar.subdomainLists.push(heldList);
  const find = q.submit("FIND_SUBDOMAINS", "a.example.com", [], false, P);
  const otherFind = q.submit("FIND_SUBDOMAINS", "b.example.com", [], false, P);
  const otherCheck = q.submit("FIND_AND_CHECK", "c.example.com", [], false, P);
  const saved = q.submit("SAVED_SCAN", "d.example.com", [], false, P);
  await until(() => t.radar.calls.includes("subdomains a.example.com false"));
  await flush();
  const running = q.jobs().filter((j) => j.state === "RUNNING");
  expect(running).toEqual([check, find]);
  expect(t.radar.started).toHaveLength(1);
  for (const j of [otherFind, otherCheck, saved])
    expect(j.state).toBe("WAITING");
  for (const j of [otherFind, otherCheck, saved, check, find]) q.cancel(j);
  release();
  heldList.release();
  await until(() => !q.busy());
});

it("manual checks go before traffic checks", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  const { release } = await t.holdWorker(q);
  const traffic = q.checkFromTraffic(["t.b.example.com"], P);
  const manual = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["m.b.example.com"],
    false,
    P,
  );
  const domain = q.submit("FIND_AND_CHECK", "c.example.com", [], false, P);
  expect(traffic.status).toBe("Waiting for Find and check: hold.example.com");
  expect(manual.status).toBe("Waiting for Find and check: hold.example.com");
  t.radar.polls.push(page(1, true, check("m.b.example.com", true), done(1, 0)));
  t.radar.polls.push(page(1, true, rootCheck("c.example.com"), done(0, 0)));
  t.radar.polls.push(page(1, true, check("t.b.example.com", true), done(1, 0)));
  release();
  await until(() => traffic.state === "DONE");
  expect(manual.state).toBe("DONE");
  expect(domain.state).toBe("DONE");
  // Manual first, in order.
  expect(t.startedNames()).toEqual([
    "hold.example.com",
    "m.b.example.com",
    "c.example.com",
    "t.b.example.com",
  ]);
});

it("traffic checks run in the order they came", async () => {
  // Caido: Burp's rule "in the order they came within each", for the plugin's own jobs.
  const t = new QueueHarness();
  const q = t.queue();
  const { release } = await t.holdWorker(q);
  const first = q.checkFromTraffic(["t1.b.example.com"], P);
  const second = q.checkFromTraffic(["t2.b.example.com"], P);
  t.radar.polls.push(
    page(1, true, check("t1.b.example.com", true), done(1, 0)),
  );
  t.radar.polls.push(
    page(1, true, check("t2.b.example.com", true), done(1, 0)),
  );
  release();
  await until(() => first.state === "DONE" && second.state === "DONE");
  expect(t.startedNames()).toEqual([
    "hold.example.com",
    "t1.b.example.com",
    "t2.b.example.com",
  ]);
});

it("a paused queue names no running job in the status of waiting ones", async () => {
  // Caido: Burp's rule "until the next job starts (none while paused), no job is named as the one they wait for".
  const t = new QueueHarness();
  const q = t.queue();
  const { job: first, release } = await t.holdWorker(q);
  const waiting = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["w.b.example.com"],
    false,
    P,
  );
  expect(waiting.status).toBe("Waiting for Find and check: hold.example.com");
  q.pause();
  release();
  await until(() => first.state === "DONE" && !q.busy());
  expect(waiting.state).toBe("WAITING");
  expect(waiting.status).toBe("Waiting in plugin queue");
  q.cancel(waiting);
});

it("a manual request for a waiting traffic check moves it forward", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  const { release } = await t.holdWorker(q);
  const traffic = q.checkFromTraffic(["t.b.example.com"], P);
  const other = q.checkFromTraffic(["o.b.example.com"], P);
  const manual = q.submit(
    "CHECK_HOSTS",
    undefined,
    ["u.b.example.com"],
    false,
    P,
  );
  expect(
    q.submit("CHECK_HOSTS", undefined, ["o.b.example.com"], false, P),
  ).toBe(other);
  t.radar.polls.push(page(1, true, check("o.b.example.com", true), done(1, 0)));
  t.radar.polls.push(page(1, true, check("u.b.example.com", true), done(1, 0)));
  t.radar.polls.push(page(1, true, check("t.b.example.com", true), done(1, 0)));
  release();
  await until(() => traffic.state === "DONE");
  expect(manual.state).toBe("DONE");
  // Asked for by the user, it keeps its place in the list and goes before the traffic check queued earlier.
  expect(t.startedNames()).toEqual([
    "hold.example.com",
    "o.b.example.com",
    "u.b.example.com",
    "t.b.example.com",
  ]);
});

it("a saved scan does not wait for a running check and starts no server job", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  const { job: check, release } = await t.holdWorker(q);
  const saved = q.submit("SAVED_SCAN", "b.example.com", [], false, P);
  await until(() => saved.state === "DONE");
  expect(check.state).toBe("RUNNING");
  expect(t.radar.started).toHaveLength(1);
  expect(saved.status).toBe(
    "No saved scan of b.example.com in the last 7 days. Nothing was checked.",
  );
  expect(saved.displayName()).toBe("Saved scan: b.example.com");
  release();
  await until(() => check.state === "DONE");
});

it("a paused queue starts no saved scan", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  q.pause();
  const saved = q.submit("SAVED_SCAN", "a.example.com", [], false, P);
  await flush();
  expect(saved.state).toBe("WAITING");
  expect(t.radar.calls).toEqual([]);
  q.resume();
  await until(() => saved.state === "DONE");
  expect(t.radar.calls).toEqual(["latest a.example.com 7d"]);
});

it("a saved scan and a check of the same domain are different jobs", () => {
  const t = new QueueHarness();
  const q = t.queue();
  q.pause();
  const saved = q.submit("SAVED_SCAN", "a.example.com", [], false, P);
  const check = q.submit("FIND_AND_CHECK", "a.example.com", [], false, P);
  expect(check).not.toBe(saved);
  expect(q.submit("SAVED_SCAN", "a.example.com", [], false, P)).toBe(saved);
});

it("a paused queue starts no subdomain search", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  q.pause();
  t.radar.subdomainLists.push(list("a.example.com", "x.a.example.com"));
  const find = q.submit("FIND_SUBDOMAINS", "a.example.com", [], false, P);
  await flush();
  expect(find.state).toBe("WAITING");
  expect(t.radar.calls).toEqual([]);
  q.resume();
  await until(() => find.state === "DONE");
});

it("a paused queue keeps jobs waiting until it resumes", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  q.pause();
  t.store.apply(
    undefined,
    checkOf({ root: false, domain: "a.example.com", hcChecked: true }),
    t.queueClock.now(),
  );
  const job = q.submit("CHECK_HOSTS", undefined, ["a.example.com"], false, P);
  await flush();
  expect(job.state).toBe("WAITING");
  // A check asked for while paused is kept.
  expect(q.jobs()).toEqual([job]);
  expect(t.radar.calls).toEqual([]);
  q.resume();
  await until(() => job.state === "DONE");
});

it("busy while a job runs", async () => {
  const t = new QueueHarness();
  const q = t.queue();
  expect(q.busy()).toBe(false);
  const { job: first, release } = await t.holdWorker(q);
  expect(q.busy()).toBe(true);
  release();
  await until(() => first.state === "DONE");
  await until(() => !q.busy());
});

it("each job runs as the project it was asked for", async () => {
  // Caido: one queue serves every project; the runner reads the settings and store of the job's project.
  const t = new QueueHarness();
  const q = t.queue();
  q.pause();
  t.radar.polls.push(page(1, true, check("x.example.com", true), done(1, 0)));
  const j = q.submit("CHECK_HOSTS", undefined, ["x.example.com"], false, "p2");
  const traffic = q.checkFromTraffic(["y.example.com"], "p3");
  const again = q.checkAgain(["z.example.com"], "p4");
  expect([j.projectId, traffic.projectId, again.projectId]).toEqual([
    "p2",
    "p3",
    "p4",
  ]);
  q.cancel(traffic);
  q.cancel(again);
  q.resume();
  await until(() => j.state === "DONE");
  expect(t.asked).toContain("options p2");
  expect(t.asked).toContain("store p2");
  expect(t.asked.some((a) => a.includes(P))).toBe(false);
});
