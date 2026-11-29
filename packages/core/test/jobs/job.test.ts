import { expect, it } from "vitest";

import { Job, type JobKind, type JobState } from "../../src/index";
import { TestClock } from "../fakes/test-clock";

const START = Date.parse("2026-11-26T10:00:00Z");

function job(
  kind: JobKind,
  onChange: (j: Job) => void,
  clock = new TestClock(START),
  hosts: string[] = [],
  domain: string | undefined = undefined,
): Job {
  return new Job(
    {
      kind,
      projectId: "p1",
      domain,
      hosts,
      rescan: false,
      recheck: false,
      onChange,
    },
    clock,
  );
}

it("an update that changes nothing tells no one", () => {
  let changes = 0;
  const j = job(
    "FIND_AND_CHECK",
    () => changes++,
    new TestClock(START),
    [],
    "example.com",
  );
  j.update("RUNNING", "Checking 1 of 3");
  j.update("RUNNING", "Checking 1 of 3");
  expect(changes).toBe(1);
  j.update("RUNNING", "Checking 2 of 3");
  j.update("DONE" satisfies JobState, "Checking 2 of 3");
  expect(changes).toBe(3);
});

it("a pause ends when the wall clock passes its end", async () => {
  // The clock jumps on, as after the machine slept; the pause looks at it every ten seconds.
  const clock = new TestClock(START);
  const j = job("CHECK_HOSTS", () => undefined, clock, ["a.example.com"]);
  let ended = false;
  const p = j.pause(60 * 60_000).then(() => {
    ended = true;
  });
  await clock.advance(59 * 60_000);
  expect(ended).toBe(false);
  await clock.advance(2 * 60_000);
  await p;
  expect(ended).toBe(true);
});

it("a pause ends when the monotonic time passes its end", async () => {
  // A wall clock set back must not make the wait longer.
  const clock = new TestClock(START);
  const j = job("CHECK_HOSTS", () => undefined, clock, ["a.example.com"]);
  let ended = false;
  const p = j.pause(100).then(() => {
    ended = true;
  });
  clock.jump(-60 * 60_000);
  await clock.advance(99);
  expect(ended).toBe(false);
  await clock.advance(1);
  await p;
  expect(ended).toBe(true);
});

it("a pause ends after the wall clock jumps past its end", async () => {
  // The machine slept: the monotonic time stood still, the wall clock went on.
  const clock = new TestClock(START);
  const j = job("CHECK_HOSTS", () => undefined, clock, ["a.example.com"]);
  let ended = false;
  const p = j.pause(60 * 60_000).then(() => {
    ended = true;
  });
  await clock.advance(10_000);
  expect(ended).toBe(false);
  clock.jump(61 * 60_000);
  await clock.advance(10_000);
  await p;
  expect(ended).toBe(true);
});

it("a pause is not made longer by a wall clock set back", async () => {
  const clock = new TestClock(START);
  const j = job("CHECK_HOSTS", () => undefined, clock, ["a.example.com"]);
  let ended = false;
  const p = j.pause(60_000).then(() => {
    ended = true;
  });
  await clock.advance(10_000);
  clock.jump(-10 * 60_000);
  await clock.advance(49_000);
  expect(ended).toBe(false);
  await clock.advance(1_000);
  await p;
  expect(ended).toBe(true);
});

it("a short pause ends when its time has passed", async () => {
  const clock = new TestClock(START);
  const j = job("CHECK_HOSTS", () => undefined, clock, ["a.example.com"]);
  let ended = false;
  const p = j.pause(100).then(() => {
    ended = true;
  });
  await clock.advance(99);
  expect(ended).toBe(false);
  await clock.advance(1);
  await p;
  expect(ended).toBe(true);
});

it("a wake ends the pause at once, also when it comes before the pause", async () => {
  const clock = new TestClock(START);
  const j = job("CHECK_HOSTS", () => undefined, clock, ["a.example.com"]);
  const p = j.pause(60 * 60_000);
  await clock.advance(0);
  j.wake();
  await p;
  expect(j.wakePending()).toBe(false);
  j.wake();
  expect(j.wakePending()).toBe(true);
  await j.pause(60 * 60_000);
  expect(j.wakePending()).toBe(false);
});

it("cancelling aborts the signal and ends the pause", async () => {
  const clock = new TestClock(START);
  const changes: string[] = [];
  const j = job("CHECK_HOSTS", (x) => changes.push(x.state), clock, [
    "a.example.com",
  ]);
  const p = j.pause(60 * 60_000);
  expect(j.signal.aborted).toBe(false);
  expect(j.markCancelled(true)).toBe(true);
  await p;
  expect(j.signal.aborted).toBe(true);
  expect(j.state).toBe("CANCELLED");
  expect(j.status).toBe("Cancelled");
  expect(changes).toEqual(["CANCELLED"]);
  expect(j.markCancelled(true)).toBe(false);
  j.update("RUNNING", "late answer");
  expect(j.state).toBe("CANCELLED");
});

it("a finished job cannot be cancelled and a failed one can be reset", () => {
  const j = job(
    "FIND_SUBDOMAINS",
    () => undefined,
    new TestClock(START),
    [],
    "example.com",
  );
  j.update("FAILED", "Failed: x");
  expect(j.resetForRetry()).toBe(true);
  expect(j.state).toBe("WAITING");
  expect(j.status).toBe("Waiting in plugin queue");
  expect(j.resetForRetry()).toBe(false);
  j.update("DONE", "Done");
  expect(j.markCancelled(true)).toBe(false);
});

it("a retry gets a fresh signal", () => {
  const j = job(
    "FIND_SUBDOMAINS",
    () => undefined,
    new TestClock(START),
    [],
    "example.com",
  );
  j.update("FAILED", "Failed: x");
  const before = j.signal;
  j.resetForRetry();
  expect(j.signal).not.toBe(before);
  expect(j.signal.aborted).toBe(false);
  j.markCancelled(false);
  expect(j.signal.aborted).toBe(true);
  expect(before.aborted).toBe(false);
});

it("hosts are normalized and de-duplicated, ids and the project are kept", () => {
  const a = job("CHECK_HOSTS", () => undefined, new TestClock(START), [
    "A.Example.com.",
    "a.example.com",
    "not a host",
    "b.example.com",
  ]);
  const b = job(
    "FIND_AND_CHECK",
    () => undefined,
    new TestClock(START),
    [],
    "Example.COM",
  );
  expect(a.hosts).toEqual(["a.example.com", "b.example.com"]);
  expect(b.domain).toBe("example.com");
  expect(a.projectId).toBe("p1");
  expect(b.id).toBeGreaterThan(a.id);
  expect(a.label()).toBe("2 hosts");
  expect(b.label()).toBe("example.com");
  expect(a.displayName()).toBe("Check hosts: 2 hosts");
});

it("a held job stays out of the worker until released", () => {
  let changes = 0;
  const j = job("CHECK_HOSTS", () => changes++, new TestClock(START), [
    "a.example.com",
  ]);
  expect(j.release()).toBe(false);
  j.hold("Retry at 09:07");
  expect(j.held).toBe(true);
  expect(j.showWaiting("x")).toBe(false);
  expect(j.release()).toBe(true);
  expect(j.status).toBe("Waiting in plugin queue");
  expect(changes).toBe(1);
  expect(j.showWaiting("Waiting for x")).toBe(true);
  expect(j.showWaiting("Waiting for x")).toBe(false);
});
