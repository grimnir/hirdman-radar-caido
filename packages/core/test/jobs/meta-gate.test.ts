import { expect, it } from "vitest";

import { type Meta, MetaGate, parseMeta } from "../../src/index";
import { META } from "../api/samples";
import { TestClock } from "../fakes/test-clock";

const PROD = "https://scan.example.com";
const LOCAL = "http://localhost:8090";
const START = Date.parse("2026-11-26T10:00:00Z");

const FAKE: Meta = parseMeta(JSON.parse(META));

it("first job needs meta", () => {
  const g = new MetaGate();
  expect(g.needsCheck(PROD)).toBe(true);
  expect(g.last()).toBeUndefined();
});

it("same server skips meta", () => {
  const g = new MetaGate();
  g.passed(PROD, FAKE);
  expect(g.needsCheck(PROD)).toBe(false);
  expect(g.last()).toEqual(FAKE);
});

it("changed server needs meta again", () => {
  const g = new MetaGate();
  g.passed(PROD, FAKE);
  expect(g.needsCheck(LOCAL)).toBe(true);
});

it("the answer is given only for its own server", () => {
  // A job must not take the limits of a server the user switched to meanwhile.
  const g = new MetaGate();
  g.passed(LOCAL, FAKE);
  expect(g.lastFor(PROD)).toBeUndefined();
  expect(g.lastFor(LOCAL)).toEqual(FAKE);
});

it("listeners hear new meta", () => {
  const g = new MetaGate();
  let calls = 0;
  g.addListener(() => calls++);
  g.passed(PROD, FAKE);
  expect(calls).toBe(1);
});

it("an answer older than an hour is asked again", async () => {
  // The server may lower its limits during a session; a job then asks /meta again.
  const clock = new TestClock(START);
  const g = new MetaGate(clock);
  g.passed(PROD, FAKE);
  await clock.advance(59 * 60_000);
  expect(g.fresh(PROD)).toEqual(FAKE);
  expect(g.needsCheck(PROD)).toBe(false);
  await clock.advance(60_000);
  expect(g.fresh(PROD)).toBeUndefined();
  expect(g.needsCheck(PROD)).toBe(true);
  expect(g.lastFor(PROD)).toEqual(FAKE);
  g.passed(PROD, FAKE);
  expect(g.fresh(PROD)).toEqual(FAKE);
});

it("a clock set back makes the answer old", async () => {
  const clock = new TestClock(START);
  const g = new MetaGate(clock);
  g.passed(PROD, FAKE);
  await clock.advance(-5 * 60_000);
  expect(g.fresh(PROD)).toBeUndefined();
});

it("a fresh answer is only for its own server", () => {
  const g = new MetaGate();
  g.passed(LOCAL, FAKE);
  expect(g.fresh(PROD)).toBeUndefined();
});

it("a failed refresh keeps the old answer for five minutes", async () => {
  const clock = new TestClock(START);
  const g = new MetaGate(clock);
  g.passed(PROD, FAKE);
  await clock.advance(61 * 60_000);
  g.refreshFailed(PROD);
  expect(g.fresh(PROD)).toEqual(FAKE);
  await clock.advance(5 * 60_000);
  expect(g.fresh(PROD)).toBeUndefined();
});

it("stops sending when api_version is not 1", () => {
  const g = new MetaGate();
  const text =
    "The server's API changed. Update Hirdman Radar in Caido's plugin store.";
  expect(g.apiVersionProblem({ ...FAKE, apiVersion: 2 })).toBe(text);
  expect(g.apiVersionProblem({ ...FAKE, apiVersion: 0 })).toBe(text);
  expect(g.apiVersionProblem(FAKE)).toBeUndefined();
});

it("ignores min_plugin_version", () => {
  // not ported: Caido updates plugins from its store (design 2); the plugin-version gate and the update notice are gone.
  const g = new MetaGate();
  expect(
    g.apiVersionProblem({
      ...FAKE,
      minPluginVersion: "99.0.0",
      latestPluginVersion: "99.0.0",
    }),
  ).toBeUndefined();
});
