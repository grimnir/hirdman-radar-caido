import { expect, it } from "vitest";

import { deleteQuietly, JobRunner, type ServerJob } from "../../../src/index";
import {
  check,
  done,
  error,
  hang,
  http,
  page,
  rootCheck,
  unreachable,
} from "../../fakes/fake-radar";

import { flush, Harness, started } from "./harness";

it("a failed poll deletes the server job", async () => {
  const t = new Harness();
  for (let i = 0; i < 5; i++) t.radar.polls.push(unreachable());
  const j = t.domainJob();
  await t.run(j);
  await flush();
  expect(t.radar.deleted).toEqual(["j1"]);
  // A failed run frees its slot with a short delete.
  expect(t.radar.deleteTimeouts).toEqual([JobRunner.FAIL_DELETE_TIMEOUT_MS]);
  expect(j.serverJob).toBeUndefined();
});

it("a job the server ended is not deleted", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      true,
      check("x.example.com", false),
      error("scan cancelled"),
      done(1, 1),
    ),
  );
  const j = t.domainJob();
  await t.run(j);
  await flush();
  expect(j.state).toBe("FAILED");
  expect(t.radar.deleted).toEqual([]);
  expect(j.serverJob).toBeUndefined();
});

it("the server job is kept with its client while it runs", async () => {
  const t = new Harness();
  let live: ServerJob | undefined;
  const j = t.domainJob();
  t.radar.polls.push(page(1, false, started()));
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  t.onPause = () => {
    live = j.serverJob;
  };
  await t.run(j);
  expect(live).toEqual({ radar: t.radar, id: "j1" });
  // An ended server job needs no delete.
  expect(j.serverJob).toBeUndefined();
});

it("delete without a server does nothing", async () => {
  await expect(deleteQuietly(undefined, "j1", 1000)).resolves.toBeUndefined();
});

it("reports each server job id as running when created and not running when it ends, fails or is cancelled", async () => {
  // Caido has no unload event: the ids are kept so the next load can delete what is still running.
  // The rows of the first run make later domain jobs repeats, so those ask for a rescan.
  const t = new Harness();

  // Ends: the server said done.
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  await t.run(t.domainJob());
  expect(t.serverJobs).toEqual(["p1 j1 true", "p1 j1 false"]);

  // Lost: the server no longer knows it, and the resumed job ends.
  t.serverJobs.length = 0;
  t.radar.polls.push(http(404, '{"error":"job not found or expired"}'));
  t.radar.polls.push(page(1, true, check("a.example.com", true), done(1, 0)));
  await t.run(t.job("CHECK_HOSTS", undefined, ["a.example.com"], false));
  expect(t.serverJobs).toEqual([
    "p1 j2 true",
    "p1 j2 false",
    "p1 j3 true",
    "p1 j3 false",
  ]);

  // Fails: not running once its delete is done.
  t.serverJobs.length = 0;
  t.radar.deleteHang = hang(undefined);
  for (let i = 0; i < 5; i++) t.radar.polls.push(unreachable());
  const failing = t.job("FIND_AND_CHECK", "example.com", [], true);
  await t.run(failing);
  expect(failing.state).toBe("FAILED");
  expect(t.serverJobs).toEqual(["p1 j4 true"]);
  t.radar.deleteHang.release();
  await flush();
  expect(t.radar.deleted).toEqual(["j4"]);
  expect(t.serverJobs).toEqual(["p1 j4 true", "p1 j4 false"]);
  t.radar.deleteHang = undefined;

  // Cancelled: the queue deletes it; the run reports it once it lets go.
  t.serverJobs.length = 0;
  const held = hang(page(1, true, done(0, 0)));
  t.radar.polls.push(held);
  const cancelled = t.job("FIND_AND_CHECK", "example.com", [], true, {
    projectId: "p2",
  });
  const run = t.run(cancelled);
  await flush();
  expect(t.serverJobs).toEqual(["p2 j5 true"]);
  expect(cancelled.markCancelled(false)).toBe(true);
  await run;
  expect(t.serverJobs).toEqual(["p2 j5 true", "p2 j5 false"]);
  held.release();
  await flush();
  expect(t.serverJobs).toEqual(["p2 j5 true", "p2 j5 false"]);

  // Left behind by a cancel during its start: running when its id comes, not running once deleted.
  t.serverJobs.length = 0;
  const start = hang("j9");
  t.radar.starts.push(start);
  const late = t.job("FIND_AND_CHECK", "example.com", [], true);
  const lateRun = t.run(late);
  await flush();
  late.markCancelled(false);
  await lateRun;
  expect(t.serverJobs).toEqual([]);
  start.release();
  await flush();
  expect(t.serverJobs).toEqual(["p1 j9 true", "p1 j9 false"]);
  expect(t.radar.deleteTimeouts.slice(-1)).toEqual([
    JobRunner.DELETE_TIMEOUT_MS,
  ]);
});
