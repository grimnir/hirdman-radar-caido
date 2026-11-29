import { beforeEach, expect, it } from "vitest";

import { LateAnswer } from "../../../src/jobs/runner";

// Every order of the call ending and the wait being abandoned hands a late answer over exactly once.

let given: string[];
let late: LateAnswer<string>;

beforeEach(() => {
  given = [];
  late = new LateAnswer<string>((v) => given.push(v));
});

it("an answer that came just before the wait was abandoned is handed over", () => {
  // The call returned and saw no abandon yet; the run had not taken the answer when the cancel came.
  late.answered("j9");
  // Nothing while the run still waits for it.
  expect(given).toEqual([]);
  late.abandon();
  expect(given).toEqual(["j9"]);
});

it("an answer that comes after the wait was abandoned is handed over", () => {
  late.abandon();
  expect(given).toEqual([]);
  late.answered("j9");
  expect(given).toEqual(["j9"]);
});

it("an answer is handed over once", () => {
  late.abandon();
  late.answered("j9");
  late.abandon();
  late.answered("j9");
  expect(given).toEqual(["j9"]);
});

it("a call that was not abandoned hands nothing over", () => {
  late.answered("j9");
  expect(given).toEqual([]);
});
