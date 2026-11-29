import { expect, it } from "vitest";

import { ServerUrlError } from "../../../src/index";
import { done, page, rootCheck } from "../../fakes/fake-radar";

import { BAD_SERVER, Harness, options, SERVER } from "./harness";

it("settings that cannot be read fail the job instead of the worker", async () => {
  const t = new Harness();
  const j = t.domainJob();
  const left = await t.run(j, {
    options: () => {
      throw new Error("settings gone");
    },
  });
  expect(left).toEqual([]);
  expect(j.state).toBe("FAILED");
  expect(j.status).toMatch(/^Failed: Unexpected error/);
  expect(j.status).toBe(
    "Failed: Unexpected error. Details are in Caido's plugin logs.",
  );
  expect(t.errors[0]).toContain("settings gone");
});

// not ported: runOptionsComeFromTheSettings - RunOptions is a plain record the backend fills from its settings (Task 18).

it("invalid server url fails", async () => {
  const t = new Harness();
  t.opts = options({ serverUrl: "http://radar.example.org" });
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(`${BAD_SERVER} Server URL must start with https://`);
  expect(t.radar.calls).toEqual([]);
});

it("server problem fails even with a server", async () => {
  const t = new Harness();
  t.opts = options({ serverUrl: "https://radar.example.org/path" });
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(`${BAD_SERVER} Server URL must not contain a path`);
  expect(t.radar.calls).toEqual([]);
});

it("unexpected error fails the job", async () => {
  // Nothing scripted for the poll: the fake throws, as a bug would.
  const t = new Harness();
  const j = t.domainJob();
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.status).toMatch(/^Failed: Unexpected error/);
  expect(t.errors).toHaveLength(1);
  expect(t.errors[0]).toMatch(
    /^Hirdman Radar: unexpected error in example.com: .*no scripted poll/s,
  );
});

// The client comes from the same settings snapshot as the run.

it("the client is made for the server of the run", async () => {
  const t = new Harness();
  t.radar.polls.push(page(2, true, rootCheck("example.com"), done(0, 0)));
  const j = t.domainJob();
  await t.run(j);
  expect(t.asked.filter((a) => a.startsWith("radar "))).toEqual([
    `radar p1 ${SERVER}`,
  ]);
  expect(j.state).toBe("DONE");
});

it("no client for the server fails instead of throwing", async () => {
  const t = new Harness();
  t.radarFor = () => {
    throw new ServerUrlError("Server URL is not valid");
  };
  const j = t.domainJob();
  await t.run(j);
  expect(j.status).toBe(`${BAD_SERVER} Server URL is not valid`);
  expect(t.errors).toEqual([]);
});
