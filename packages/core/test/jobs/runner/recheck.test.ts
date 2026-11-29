import { expect, it } from "vitest";

import { JobRunner } from "../../../src/index";
import {
  check,
  done,
  error,
  http,
  page,
  rootCheck,
} from "../../fakes/fake-radar";

import { Harness, options } from "./harness";

it("returns not checked hosts for recheck", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      true,
      rootCheck("example.com"),
      check("x.example.com", false),
      done(1, 1),
    ),
  );
  const j = t.domainJob();
  expect(await t.run(j)).toEqual(["x.example.com"]);
  expect(j.status).toBe("Done: 2 hosts, 0 with leaks, 1 failed");

  t.radar.polls.push(page(1, true, check("x.example.com", false), done(1, 1)));
  const again = t.recheckJob(["x.example.com"]);
  expect(await t.run(again)).toEqual([]);
  expect(again.label()).toBe("Re-check failed");

  t.opts = options({ recheckNotChecked: false });
  t.radar.polls.push(page(3, true, check("x.example.com", false), done(1, 1)));
  expect(await t.run(t.domainJob())).toEqual([]);
});

it("failed job asks no recheck", async () => {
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
  expect(await t.run(j)).toEqual([]);
  expect(j.state).toBe("FAILED");
});

it("a job keeps its project id through retries and rechecks", async () => {
  // Caido: the project can change while a job waits or runs; the job's settings, rows and client stay with its own.
  const t = new Harness();
  t.radar.starts.push(http(400, '{"error":"bad"}'));
  const j = t.domainJob("p7");
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.resetForRetry()).toBe(true);
  expect(j.projectId).toBe("p7");

  t.radar.polls.push(
    page(
      3,
      true,
      rootCheck("example.com"),
      check("x.example.com", false),
      done(1, 1),
    ),
  );
  const left = await t.run(j);
  expect(j.state).toBe("DONE");
  expect(left).toEqual(["x.example.com"]);

  // The queue makes the re-check in the job's project.
  t.radar.polls.push(page(1, true, check("x.example.com", true), done(1, 0)));
  const again = t.recheckJob(left, j.projectId);
  await t.run(again);
  expect(again.state).toBe("DONE");

  const projects = new Set(t.asked.map((a) => a.split(" ")[1]));
  expect(projects).toEqual(new Set(["p7"]));
  expect(t.serverJobs.every((s) => s.startsWith("p7 "))).toBe(true);
});

it("a re-check waits two minutes", () => {
  expect(JobRunner.RECHECK_DELAY_MS).toBe(2 * 60_000);
});
