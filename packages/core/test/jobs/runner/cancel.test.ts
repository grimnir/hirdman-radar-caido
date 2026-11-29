import { expect, it } from "vitest";

import {
  type JobRequest,
  type Radar,
  radarClient,
  reply,
  type SendRequest,
  type Transport,
} from "../../../src/index";
import { check, done, hang, page, rootCheck } from "../../fakes/fake-radar";

import { flush, Harness, SERVER } from "./harness";

it("cancelled run reports nothing", async () => {
  const t = new Harness();
  const j = t.domainJob();
  j.markCancelled(false);
  t.radarFor = () => {
    throw new Error("boom");
  };
  await t.run(j);
  expect(t.events).toEqual([]);
  expect(t.errors).toEqual([]);
  expect(j.state).toBe("CANCELLED");
});

/** The fake radar, with `startJob` replaced. */
function withStart(
  t: Harness,
  startJob: (r: JobRequest) => Promise<string>,
): Radar {
  const r = t.radar;
  return {
    meta: () => r.meta(),
    subdomains: (d, rescan) => r.subdomains(d, rescan),
    latest: (d, age) => r.latest(d, age),
    startJob,
    poll: (id, after) => r.poll(id, after),
    deleteJob: (id, timeout) => r.deleteJob(id, timeout),
  };
}

it("cancel during start deletes the new server job", async () => {
  const t = new Harness();
  const j = t.domainJob();
  t.radarFor = () =>
    withStart(t, async (req) => {
      const id = await t.radar.startJob(req);
      j.markCancelled(false);
      return id;
    });
  await t.run(j);
  await flush();
  expect(t.radar.deleted).toEqual(["j1"]);
  expect(t.radar.pollAfters).toEqual([]);
  expect(t.events).toEqual([]);
});

it("a cancel just after the start answered deletes the new server job", async () => {
  // The id came before the cancel, so the queue may have missed it: the run deletes the job itself.
  const t = new Harness();
  const j = t.domainJob();
  await t.run(j, {
    serverJob: (projectId, id, running) => {
      t.serverJobs.push(`${projectId} ${id} ${running}`);
      if (running) j.markCancelled(false);
    },
  });
  expect(t.radar.deleted).toEqual(["j1"]);
  expect(t.radar.pollAfters).toEqual([]);
  expect(t.serverJobs).toEqual(["p1 j1 true", "p1 j1 false"]);
});

it("job cancelled at the end asks no recheck", async () => {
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
  // Cancels once the last page's checks are in, before the run reaches its end.
  const j = t.domainJob();
  t.store.addCheckListener((row) => {
    if (row.host === "x.example.com") j.markCancelled(false);
  });
  expect(await t.run(j)).toEqual([]);
  expect(j.state).toBe("CANCELLED");
  expect(t.events).toEqual([]);
});

// A cancel does not wait for the answer of the request in flight.

it("a cancel ends the wait for a hanging poll", async () => {
  const t = new Harness();
  const held = hang(page(1, true, rootCheck("example.com"), done(0, 0)));
  t.radar.polls.push(held);
  const j = t.domainJob();
  let ended = false;
  const run = t.run(j).then(() => {
    ended = true;
  });
  await flush();
  expect(t.radar.calls).toContain("poll j1 0");
  expect(ended).toBe(false);
  j.markCancelled(false);
  await flush();
  expect(ended).toBe(true);
  await run;
  // The answer that comes later is dropped.
  held.release();
  await flush();
  expect(t.store.all()).toEqual([]);
});

it("a start left behind by a cancel is deleted when its id comes", async () => {
  const t = new Harness();
  const held = hang("j9");
  t.radar.starts.push(held);
  const j = t.domainJob();
  const run = t.run(j);
  await flush();
  expect(t.radar.calls.some((c) => c.startsWith("start "))).toBe(true);
  j.markCancelled(false);
  await run;
  expect(t.radar.deleted).toEqual([]);
  held.release();
  await flush();
  expect(t.radar.deleted).toEqual(["j9"]);
});

it("a cancel during the start lets the answer come and deletes the job", async () => {
  // A cancel must not drop a start in flight: the server has already made the job, which would keep a slot and spend
  // the hourly limit. The real client's answer still comes, and the job is deleted.
  const sent: string[] = [];
  let answer = (): void => undefined;
  // eslint-disable-next-line compat/compat -- runs in Node
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let inStart = false;
  const transport: Transport = {
    async send(req: SendRequest) {
      const path = /^https:\/\/[^/]+([^?]*)/.exec(req.url)?.[1] ?? "";
      sent.push(`${req.method} ${path}`);
      if (path.endsWith("/meta")) {
        return reply(
          200,
          {},
          '{"api_version":1,"min_plugin_version":"0.1.0","key_name":"anonymous","limits":{"max_hosts":50,"hosts_per_sec":1.5,"hosts_per_hour":300},"notes":{"database":"d","coverage":"c","counts_only":"o"}}',
        );
      }
      if (req.method === "POST") {
        inStart = true;
        await answered;
        return reply(202, {}, '{"job_id":"j9"}');
      }
      return reply(204, {}, "");
    },
  };
  const t = new Harness();
  const client = radarClient({
    serverUrl: SERVER,
    transport,
    version: "0.3.0",
    projectId: "p1",
  });
  t.radarFor = () => client;
  const j = t.domainJob();
  const run = t.run(j);
  await flush();
  expect(inStart).toBe(true);
  j.markCancelled(false);
  // The cancel does not wait for the answer.
  await run;
  answer();
  await flush();
  expect(sent).toContain("DELETE /api/v1/jobs/j9");
});
