import { expect, it } from "vitest";

import { ApiException, JobRunner, parseServerUrl } from "../../../src/index";
import { done, http, META, metaWith, page } from "../../fakes/fake-radar";

import { checks, Harness, hosts, MINUTE, SERVER } from "./harness";

const ORIGIN = parseServerUrl(SERVER).origin;

// metaIsAskedOncePerServerAndOldPluginIsReported: the old-plugin note is not ported, as Caido updates plugins from
// its store and min_plugin_version is not used; the rest of the case is.
it("meta is asked once per server", async () => {
  const t = new Harness();
  t.radar.metas.push({ ...META, minPluginVersion: "9.0.0" });
  t.radar.polls.push(page(1, true, done(0, 0)));
  t.radar.polls.push(page(1, true, done(0, 0)));
  await t.run(t.domainJob());
  await t.run(t.domainJob());
  expect(t.count("meta")).toBe(1);
  expect(t.errors).toEqual([]);
});

it("meta is asked again after an hour", async () => {
  const t = new Harness();
  t.radar.metas.push({ ...META, minPluginVersion: "9.0.0" });
  t.radar.metas.push({ ...metaWith(20), minPluginVersion: "9.0.0" });
  for (let i = 0; i < 3; i++) t.radar.polls.push(page(1, true, done(0, 0)));
  const r = t.runner();
  await r.run(t.domainJob());
  t.clock.tick(30 * MINUTE);
  await r.run(t.domainJob());
  expect(t.count("meta")).toBe(1);
  t.clock.tick(31 * MINUTE);
  await r.run(t.domainJob());
  expect(t.count("meta")).toBe(2);
  expect(t.gate.last()?.limits.maxHosts).toBe(20);
  expect(t.errors).toEqual([]);
});

/** A harness whose gate answered /meta (max_hosts 20) an hour and a minute ago. */
function afterAnHour(): Harness {
  const t = new Harness();
  t.gate.passed(ORIGIN, metaWith(20));
  t.clock.tick(61 * MINUTE);
  return t;
}

it("a failed hourly refresh keeps the old limits", async () => {
  // A server that fails /meta (an upgrade, a bad answer) while /jobs works must not fail every job.
  const t = afterAnHour();
  const r = t.runner();
  t.radar.metas.push(http(500, ""));
  const all = hosts(0, 30);
  t.radar.polls.push(page(21, true, ...checks(all.slice(0, 20)), done(20, 0)));
  t.radar.polls.push(page(11, true, ...checks(all.slice(20, 30)), done(10, 0)));
  const j = t.job("CHECK_HOSTS", undefined, all, false);
  await r.run(j);
  expect(j.state).toBe("DONE");
  // The old max_hosts.
  expect(t.radar.started.map((x) => x.hosts?.length)).toEqual([20, 10]);
  // One try, no retries.
  expect(t.count("meta")).toBe(1);
  expect(t.pauses.filter((p) => p !== JobRunner.POLL_PAUSE_MS)).toEqual([]);
  expect(t.events).toContain(
    "Hirdman Radar: the server's limits could not be asked again (HTTP 500); the last ones are used",
  );

  // The next jobs do not ask again at once, but a few minutes later.
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [],
    failedSources: [],
  });
  const find = t.job("FIND_SUBDOMAINS", "example.com", [], false);
  await r.run(find);
  expect(find.state).toBe("DONE");
  expect(t.count("meta")).toBe(1);
  t.clock.tick(5 * MINUTE);
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [],
    failedSources: [],
  });
  const again = t.job("FIND_SUBDOMAINS", "example.com", [], false);
  await r.run(again);
  expect(t.count("meta")).toBe(2);
  expect(again.state).toBe("DONE");
});

it("a malformed hourly refresh keeps the old limits for a subdomain search", async () => {
  const t = afterAnHour();
  t.radar.metas.push(ApiException.malformed("limits in /meta out of range"));
  t.radar.subdomainLists.push({
    domain: "example.com",
    subdomains: [{ host: "vpn.example.com", priority: 3 }],
    failedSources: [],
  });
  const find = t.job("FIND_SUBDOMAINS", "example.com", [], false);
  await t.run(find);
  expect(find.state).toBe("DONE");
  expect(t.gate.last()?.limits.maxHosts).toBe(20);
});

it("without an earlier answer a failing meta still fails the job", async () => {
  const t = new Harness();
  for (let i = 0; i < 5; i++) t.radar.metas.push(http(500, ""));
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(t.count("meta")).toBe(5);
});

it("a server that speaks another API version gets nothing more", async () => {
  // Caido: api_version other than 1 stops sending, as Burp did for a server it could not work with.
  const t = new Harness();
  t.radar.metas.push({ ...META, apiVersion: 2 });
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe(
    "Failed: The server's API changed. Update Hirdman Radar in Caido's plugin store.",
  );
  expect(t.radar.calls).toEqual(["meta"]);

  // The answer is kept, so the next job fails without asking again.
  const next = t.domainJob();
  await t.run(next);
  expect(next.state).toBe("FAILED");
  expect(t.radar.calls).toEqual(["meta"]);
});
