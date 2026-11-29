import { expect, it } from "vitest";

import { type JobEvent, JobRunner } from "../../../src/index";
import { done, ev, metaWith, page, rootCheck } from "../../fakes/fake-radar";

import { checks, Harness, hosts, MINUTE, started } from "./harness";

// Limits against a server that floods the project.

it("a domain job takes at most a thousand rows", async () => {
  const t = new Harness();
  const many = hosts(0, JobRunner.MAX_ROWS + 1);
  t.radar.polls.push(page(2000, false, ...checks(many)));
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe("Failed: Unexpected answer from the server");
  expect(t.store.all()).toHaveLength(JobRunner.MAX_ROWS);
  expect(t.radar.deleted).toEqual(["j1"]);
  expect(t.errors).toContain(
    "Hirdman Radar: example.com: the server sent checks of more than 1000 hosts",
  );
});

/** A check whose four findings each carry the longest texts the plugin keeps. */
function heavyCheck(host: string): JobEvent {
  const f = [
    "stealer_logs",
    "work_accounts",
    "personal_accounts",
    "breached_db_records",
  ]
    .map(
      (kind) =>
        `{"kind":"${kind}","severity":"high","name":"n","detail":"${"d".repeat(2000)}","background":"${"b".repeat(10_000)}","remediation":"${"r".repeat(10_000)}"}`,
    )
    .join(",");
  return ev(
    "subdomain_check",
    `{"domain":"${host}","stealer_count":4,"hc_checked":true,"findings":[${f}]}`,
  );
}

it("a job keeps at most sixteen megabytes of finding texts", async () => {
  // About 88,000 characters per host: 16 MB is over after the 191st of them.
  const t = new Harness();
  t.radar.polls.push(page(300, false, ...hosts(0, 300).map(heavyCheck)));
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe("Failed: Unexpected answer from the server");
  expect(t.store.all()).toHaveLength(190);
  expect(t.radar.deleted).toEqual(["j1"]);
  expect(t.errors).toContain(
    "Hirdman Radar: example.com: the server sent more than 16 MB of finding texts",
  );
});

it("repeated kinds do not count against the text budget", async () => {
  // Four repeats of one kind are one finding: 300 hosts of 22,000 characters stay far under 16 MB.
  const t = new Harness();
  const one =
    '{"kind":"stealer_logs","severity":"high","name":"n","detail":"d"}';
  const events = hosts(0, 300).map((h) =>
    ev(
      "subdomain_check",
      `{"domain":"${h}","stealer_count":4,"hc_checked":true,"findings":[${one},${one},${one},${one}]}`,
    ),
  );
  t.radar.polls.push(page(300, true, ...events, done(300, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(t.store.all()[0]?.findings).toHaveLength(1);
});

it("a host job may have more rows than the limit if it asked for them", async () => {
  const t = new Harness();
  const many = hosts(0, JobRunner.MAX_ROWS + 50);
  t.radar.metas.push({ ...metaWith(400, 3, 0), keyName: "key" });
  for (let i = 0; i < many.length; i += 400) {
    const part = many.slice(i, i + 400);
    t.radar.polls.push(
      page(part.length + 1, true, ...checks(part), done(part.length, 0)),
    );
  }
  const j = t.job("CHECK_HOSTS", undefined, many, false);
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(t.store.all()).toHaveLength(many.length);
});

it("a server job ends after two hours", async () => {
  // Each pause moves the clock; a server that never says done is stopped.
  const t = new Harness();
  t.onPause = () => t.clock.tick(30 * MINUTE);
  for (let i = 0; i < 10; i++) {
    t.radar.polls.push(
      page(i + 1, false, ev("progress", '{"checked":1,"total":2}')),
    );
  }
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe("Failed: Unexpected answer from the server");
  expect(t.radar.pollAfters).toHaveLength(5);
  expect(t.errors).toContain(
    "Hirdman Radar: example.com: the server job ran over 2 hours",
  );
});

it("too many empty pages in a row end the job", async () => {
  const t = new Harness();
  for (let i = 0; i < JobRunner.MAX_EMPTY_PAGES; i++) {
    t.radar.polls.push(page(0, false));
  }
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe("Failed: Unexpected answer from the server");
  expect(t.radar.pollAfters).toHaveLength(JobRunner.MAX_EMPTY_PAGES);
});

it("an event resets the empty page count", async () => {
  const t = new Harness();
  for (let i = 0; i < JobRunner.MAX_EMPTY_PAGES - 1; i++) {
    t.radar.polls.push(page(0, false));
  }
  t.radar.polls.push(page(1, false, started()));
  for (let i = 0; i < JobRunner.MAX_EMPTY_PAGES - 1; i++) {
    t.radar.polls.push(page(1, false));
  }
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("DONE");
});
