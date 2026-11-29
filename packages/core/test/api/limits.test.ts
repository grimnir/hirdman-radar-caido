import { expect, it } from "vitest";

import { ApiException, MAX_TEXT, oneLine, reply } from "../../src/index";

// not ported: onlyTwoHundredToTwoNinetyNineIsSuccess, anAnswerOfExactlyTheBodyCapIsRead (RadarClient, Task 3).
// theHourlyLimitWarningIsRecognized is ported in server-event.test.ts, next to ServerEvent.

it("an error body of exactly the cap still gives its message", () => {
  const start = '{"error":"';
  const end = '"}';
  const body =
    start + "bad" + " ".repeat(64 * 1024 - start.length - end.length - 3) + end;
  expect(body.length).toBe(64 * 1024);
  expect(ApiException.http(reply(400, {}, body)).serverMessage).toBe("bad");
  expect(
    ApiException.http(reply(400, {}, body + " ")).serverMessage,
  ).toBeUndefined();
});

it("no body gives no message", () => {
  const e = ApiException.http(reply(502, {}, ""));
  expect(e.serverMessage).toBeUndefined();
  expect(e.message).toBe("HTTP 502");
  expect(ApiException.http(reply(400, {}, '{"error":"bad"}')).message).toBe(
    "HTTP 400: bad",
  );
});

it("one line ends without a gap or a split pair", () => {
  const a = "a".repeat(MAX_TEXT - 1);
  expect(oneLine(a + " bcd")).toBe(a);
  expect(oneLine(a + "\u{1F600}")).toBe(a);
  expect(oneLine(a + "b")).toBe(a + "b");
});

it("api exceptions keep kind, status, retry-after and the blocked flag", () => {
  const e = ApiException.http(reply(429, { "Retry-After": " 7 " }, "<html>"));
  expect([e.kind, e.status, e.retryAfter, e.blocked]).toEqual([
    "http",
    429,
    7,
    false,
  ]);
  expect(
    ApiException.http(reply(429, { "Retry-After": "soon" }, "")).retryAfter,
  ).toBeUndefined();
  expect(ApiException.unreachable("refused").message).toBe(
    "No answer from the server: refused",
  );
  expect(ApiException.malformed("a\nb").message).toBe("Unexpected answer: a b");
  const b = ApiException.blocked("stopped");
  expect([b.kind, b.blocked, b.message]).toEqual([
    "malformed",
    true,
    "stopped",
  ]);
});
