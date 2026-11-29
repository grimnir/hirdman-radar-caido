import { expect, it } from "vitest";

import { header, reply } from "../../src/index";

it("headers ignore case", () => {
  const r = reply(429, { "Retry-After": "7" }, undefined);
  expect(header(r, "retry-after")).toBe("7");
  expect(header(r, "RETRY-AFTER")).toBe("7");
  expect(r.body).toBe("");
  expect(header(r, "Location")).toBeUndefined();
});

it("the first of two equal header names wins", () => {
  const r = reply(200, { "X-A": "1", "x-a": "2" }, "b");
  expect(header(r, "x-a")).toBe("1");
  expect(r.body).toBe("b");
});
