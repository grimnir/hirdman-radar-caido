import { expect, it } from "vitest";

import {
  ApiException,
  decideRetry,
  reply,
  type RetryDecision,
} from "../../src/index";

const HOST = "scan.example.com";
const OFFLINE =
  "Cannot reach scan.example.com. The plugin needs internet access, directly or through Caido's upstream proxy.";
const MALFORMED = "Unexpected answer from the server";

const unreachable = (): ApiException =>
  ApiException.unreachable("Connection refused");

function http(
  status: number,
  body: string,
  ...headers: string[]
): ApiException {
  const h: Record<string, string> =
    headers.length === 2
      ? { [headers[0] as string]: headers[1] as string }
      : {};
  return ApiException.http(reply(status, h, body));
}

const sec = (n: number): number => n * 1000;
const min = (n: number): number => n * 60_000;

function decide(
  e: ApiException,
  used: number,
  max = 5,
  waited429Ms = 0,
  random = 0.5,
): RetryDecision {
  return decideRetry(e, used, max, waited429Ms, HOST, () => random, false);
}

function decidePoll(e: ApiException, used: number, max: number): RetryDecision {
  return decideRetry(e, used, max, 0, HOST, () => 0.5, true);
}

const retry = (d: RetryDecision) => {
  if (d.outcome !== "retry") throw new Error("expected a retry");
  return d;
};

it("backoff sequence", () => {
  const expected = [2, 4, 8, 16, 30, 30, 30, 30, 30, 30];
  expected.forEach((s, used) => {
    const r = retry(decide(unreachable(), used, 20));
    expect(r.afterMs).toBe(sec(s));
    expect(r.kind).toBe("BACKOFF");
    expect(r.countsAsAttempt).toBe(true);
    expect(r.reason).toBe("Server unreachable");
  });
});

it("jitter bounds", () => {
  expect(retry(decide(unreachable(), 0, 5, 0, 0)).afterMs).toBe(1600);
  expect(retry(decide(unreachable(), 0, 5, 0, 1)).afterMs).toBe(2400);
});

const OFFLINE_DIRECT =
  "Cannot reach scan.example.com. The plugin needs internet access, directly or through Caido's upstream proxy. Behind a proxy that re-signs HTTPS, turn off Direct connection with certificate check in Hirdman Radar > Settings.";

it("the certificate check is named only with Direct connection on", () => {
  const e = unreachable();
  expect(decideRetry(e, 5, 5, 0, HOST, () => 0.5, false, true)).toEqual({
    outcome: "fail",
    reason: OFFLINE_DIRECT,
  });
  expect(decideRetry(e, 5, 5, 0, HOST, () => 0.5, false, false)).toEqual({
    outcome: "fail",
    reason: OFFLINE,
  });
  const r = retry(decideRetry(e, 0, 5, 0, HOST, () => 0.5, false, true));
  expect(r.reason).toBe("Server unreachable");
});

it("exhausted unreachable fails", () => {
  expect(decide(unreachable(), 5, 5)).toEqual({
    outcome: "fail",
    reason: OFFLINE,
  });
  // The fifth failed try is the last one: four pauses, then Failed.
  expect(decide(unreachable(), 4, 5)).toEqual({
    outcome: "fail",
    reason: OFFLINE,
  });
  expect(retry(decide(unreachable(), 3, 5)).kind).toBe("BACKOFF");
});

it("gateway codes retry and then fail", () => {
  for (const code of [500, 502, 503, 504, 520, 521, 522, 523, 524]) {
    const r = retry(decide(http(code, "<html>bad gateway</html>"), 0));
    expect(r.reason).toBe(`Server unavailable (HTTP ${code})`);
    expect(decide(http(code, ""), 4)).toEqual({
      outcome: "fail",
      reason: `Server unavailable (HTTP ${code})`,
    });
  }
});

it("http 503 uses Retry-After", () => {
  expect(
    decide(
      http(
        503,
        '{"error":"server is busy, try again later"}',
        "Retry-After",
        "30",
      ),
      0,
    ),
  ).toEqual({
    outcome: "retry",
    afterMs: sec(30),
    countsAsAttempt: true,
    kind: "BACKOFF",
    reason: "Server unavailable (HTTP 503)",
  });
});

it("backoff Retry-After is capped at two minutes", () => {
  expect(retry(decide(http(503, "", "Retry-After", "900"), 0)).afterMs).toBe(
    sec(120),
  );
});

it("hourly limit waits Retry-After", () => {
  const e = http(
    429,
    '{"error":"hourly limit without a key: 300 hosts per hour"}',
    "Retry-After",
    "2400",
  );
  expect(decide(e, 4)).toEqual({
    outcome: "retry",
    afterMs: sec(2400),
    countsAsAttempt: false,
    kind: "HOURLY_LIMIT",
    reason: "Hourly limit reached",
  });
});

it("busy waits thirty seconds", () => {
  const e = http(
    429,
    '{"error":"too many active jobs from this address (max 2)"}',
  );
  expect(decide(e, 0)).toEqual({
    outcome: "retry",
    afterMs: sec(30),
    countsAsAttempt: false,
    kind: "BUSY",
    reason: "Busy with other jobs from your address",
  });
});

it("other rate limit waits Retry-After or sixty seconds", () => {
  expect(decide(http(429, '{"error":"rate limit exceeded"}'), 0)).toEqual({
    outcome: "retry",
    afterMs: sec(60),
    countsAsAttempt: false,
    kind: "RATE_LIMIT",
    reason: "Rate limited by the server",
  });
  expect(retry(decide(http(429, "", "Retry-After", "9"), 0)).afterMs).toBe(
    sec(9),
  );
});

it("a zero Retry-After waits one second", () => {
  // The server can send 0; without a floor the job retried in a tight loop and the 429 budget never grew.
  expect(retry(decide(http(429, "", "Retry-After", "0"), 0)).afterMs).toBe(
    1000,
  );
  expect(retry(decide(http(503, "", "Retry-After", "0"), 0)).afterMs).toBe(
    1000,
  );
});

it("http 429 budget is seventy minutes", () => {
  const e = http(429, "{}", "Retry-After", "120");
  expect(decide(e, 0, 5, min(69))).toEqual({
    outcome: "fail",
    reason: "Rate limited by the server for over 70 minutes",
  });
  expect(retry(decide(e, 0, 5, min(68))).kind).toBe("RATE_LIMIT");
});

it("http 401 fails", () => {
  expect(decide(http(401, '{"error":"unauthorized"}'), 0)).toEqual({
    outcome: "fail",
    reason: "The radar server is not taking checks right now. Try again later.",
  });
});

it("http 400 shows server text", () => {
  expect(decide(http(400, '{"error":"invalid host: a b"}'), 0)).toEqual({
    outcome: "fail",
    reason: "invalid host: a b",
  });
});

it("other statuses fail with the code", () => {
  expect(decide(http(302, ""), 0)).toEqual({
    outcome: "fail",
    reason: "HTTP 302",
  });
  expect(decide(http(413, "Request Entity Too Large"), 0)).toEqual({
    outcome: "fail",
    reason: "HTTP 413",
  });
});

it("malformed fails", () => {
  expect(decide(ApiException.malformed("x"), 0)).toEqual({
    outcome: "fail",
    reason: MALFORMED,
  });
});

it("a poll waits at most forty-five seconds", () => {
  // The server cancels a job nobody polls for 60 s.
  expect(
    retry(decidePoll(http(503, "", "Retry-After", "900"), 0, 5)).afterMs,
  ).toBe(sec(45));
  expect(
    retry(decidePoll(http(429, "", "Retry-After", "3600"), 0, 5)).afterMs,
  ).toBe(sec(45));
  expect(
    decidePoll(
      http(429, '{"error":"hourly limit without a key: 300 hosts per hour"}'),
      0,
      5,
    ),
  ).toEqual({
    outcome: "retry",
    afterMs: sec(45),
    countsAsAttempt: false,
    kind: "HOURLY_LIMIT",
    reason: "Hourly limit reached",
  });
  expect(
    retry(decidePoll(http(429, "", "Retry-After", "9"), 0, 5)).afterMs,
  ).toBe(sec(9));
});

it("a malformed poll is tried three times at most", () => {
  const e = ApiException.malformed("x");
  expect(decidePoll(e, 0, 5)).toEqual({
    outcome: "retry",
    afterMs: sec(2),
    countsAsAttempt: true,
    kind: "BACKOFF",
    reason: MALFORMED,
  });
  expect(retry(decidePoll(e, 1, 5)).kind).toBe("BACKOFF");
  expect(decidePoll(e, 2, 5)).toEqual({ outcome: "fail", reason: MALFORMED });
  expect(decidePoll(e, 1, 2)).toEqual({ outcome: "fail", reason: MALFORMED });
});

it("malformed fails outside polls", () => {
  expect(decide(ApiException.malformed("x"), 0, 5)).toEqual({
    outcome: "fail",
    reason: MALFORMED,
  });
});

it("a blocked request fails with its reason even on a poll", () => {
  // Sending again would send the added headers again.
  const reason = "Caido added credentials to the radar request (Cookie).";
  const e = ApiException.blocked(reason, "altered");
  expect(decide(e, 0)).toEqual({ outcome: "fail", reason });
  expect(decidePoll(e, 0, 5)).toEqual({ outcome: "fail", reason });
});
