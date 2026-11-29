import { expect, it } from "vitest";

import { ApiException, parseServerUrl } from "../../../src/index";
import { check, done, metaWith, page, rootCheck } from "../../fakes/fake-radar";

import {
  Harness,
  limit,
  MINUTE,
  OFF,
  OFF_MID_JOB,
  options,
  SERVER,
  started,
} from "./harness";

const PRIVATE = options({ privateProject: true });

it("a project turned off fails the job before any request", async () => {
  const t = new Harness();
  t.opts = PRIVATE;
  const j = t.domainJob();
  expect(await t.run(j)).toEqual([]);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe(OFF);
  // No client is even made.
  expect(t.asked.filter((a) => a.startsWith("radar "))).toEqual([]);
  expect(t.errors).toEqual([]);
});

it("a private project sends no refresh", async () => {
  const t = new Harness();
  t.gate.passed(parseServerUrl(SERVER).origin, metaWith(20));
  t.clock.tick(61 * MINUTE);
  t.opts = PRIVATE;
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(OFF);
  expect(t.radar.calls).toEqual([]);
});

it("private project ticked mid job sends nothing more", async () => {
  const t = new Harness();
  t.radar.polls.push(page(3, false, started()));
  t.radar.polls.push(page(4, true, done(0, 0)));
  // The pause between polls is where the user ticks the switch.
  t.onPause = () => {
    t.opts = PRIVATE;
  };
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe(OFF_MID_JOB);
  expect(t.radar.calls).toEqual([
    "meta",
    'start {"domain":"example.com","rescan":false}',
    "poll j1 0",
  ]);
});

it("private project ticked during the last page lists nothing more", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(4, true, rootCheck("example.com"), limit(), done(0, 0)),
  );
  t.store.addCheckListener(() => {
    t.opts = PRIVATE;
  });
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(OFF_MID_JOB);
  expect(t.callsStarting("subdomains")).toEqual([]);
});

it("a private project deletes nothing on failure", async () => {
  const t = new Harness();
  t.radar.polls.push(page(3, false, started()));
  t.onPause = () => {
    t.opts = PRIVATE;
  };
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(OFF_MID_JOB);
  expect(t.radar.deleted).toEqual([]);
});

it("a private project ticked during the scan sends no priority request", async () => {
  const t = new Harness();
  t.radar.polls.push(
    page(
      3,
      true,
      rootCheck("example.com"),
      check("vpn.example.com", true),
      done(1, 0),
    ),
  );
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [{ host: "vpn.example.com", priority: 3 }],
    failedSources: [],
  });
  const j = t.domainJob();
  await t.run(j, {
    options: () =>
      t.radar.calls.some((c) => c.startsWith("poll")) ? PRIVATE : options(),
  });
  expect(j.state).toBe("DONE");
  expect(t.callsStarting("subdomains")).toEqual([]);
  expect(t.store.host("vpn.example.com")?.priority).toBeUndefined();
});

// Caido: Private is a setting of each project, and a job keeps the project it was started in.

it("checks Private for the job's project, not the current one", async () => {
  const t = new Harness();
  t.byProject.set("p2", PRIVATE);
  t.byProject.set("p1", options());
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  const open = t.domainJob("p1");
  await t.run(open);
  expect(open.state).toBe("DONE");

  const calls = t.radar.calls.length;
  const closed = t.domainJob("p2");
  await t.run(closed);
  expect(closed.status).toBe(OFF);
  expect(t.radar.calls).toHaveLength(calls);
  // Every settings read of the second run was for its own project.
  const reads = t.asked.filter((a) => a.startsWith("options "));
  expect(
    reads.slice(reads.lastIndexOf("options p1") + 1).length,
  ).toBeGreaterThan(0);
  expect(new Set(reads.slice(reads.lastIndexOf("options p1") + 1))).toEqual(
    new Set(["options p2"]),
  );
});

it("stops before the next request when Private is ticked for the job's project", async () => {
  const t = new Harness();
  t.byProject.set("p1", options());
  t.byProject.set("p2", options());
  t.radar.polls.push(page(3, false, started()));
  t.radar.polls.push(page(4, true, done(0, 0)));
  // Another project going Private changes nothing; the job's own project stops it before the next poll.
  let pauses = 0;
  t.onPause = () => {
    pauses++;
    t.byProject.set("p2", PRIVATE);
    if (pauses === 1) t.byProject.set("p1", PRIVATE);
  };
  const j = t.domainJob("p1");
  await t.run(j);
  expect(j.status).toBe(OFF_MID_JOB);
  expect(t.radar.calls.slice(-1)).toEqual(["poll j1 0"]);

  // The job of the other project is not stopped by p1.
  t.byProject.set("p1", PRIVATE);
  t.byProject.set("p2", options());
  t.radar.polls.length = 0;
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  const other = t.domainJob("p2");
  await t.run(other);
  expect(other.state).toBe("DONE");
});

it("a request the transport refuses as Private ends the job before anything was sent", async () => {
  // The transport looks at Private itself; its refusal reads like the switch, never like a server failure.
  const t = new Harness();
  t.radar.metas.push(
    ApiException.blocked("Private project: request not sent", "private"),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe(OFF);
  expect(t.pauses).toEqual([]);
  expect(t.count("meta")).toBe(1);
});

it("a request the transport refuses as Private ends the job mid job", async () => {
  const t = new Harness();
  t.radar.polls.push(page(3, false, started()));
  t.radar.polls.push(
    ApiException.blocked("Private project: request not sent", "private"),
  );
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(OFF_MID_JOB);
  // Not retried, and nothing more is sent: not even a delete.
  expect(t.radar.pollAfters).toEqual([0, 3]);
  expect(t.radar.deleted).toEqual([]);
});
