import type { ApiException } from "../api/api-exception";

import * as StatusText from "./status-text";

export type RetryWait = "BACKOFF" | "RATE_LIMIT" | "HOURLY_LIMIT" | "BUSY";

/** `countsAsAttempt` is false for rate limits: waiting for them does not use up attempts. */
export interface Retry {
  readonly outcome: "retry";
  readonly afterMs: number;
  readonly countsAsAttempt: boolean;
  readonly kind: RetryWait;
  readonly reason: string;
}

export interface Fail {
  readonly outcome: "fail";
  readonly reason: string | undefined;
}

export type RetryDecision = Retry | Fail;

const MAX_BACKOFF_RETRY_AFTER_MS = 2 * 60_000;
const RATE_LIMIT_BUDGET_MS = 70 * 60_000;
/** The server cancels a job nobody polls for 60 s, so a poll never waits longer than this. */
const MAX_POLL_WAIT_MS = 45_000;
/** Tries of a poll whose answer could not be read; polling again with the same cursor loses nothing. */
export const MALFORMED_POLL_ATTEMPTS = 3;
export const MALFORMED = "Unexpected answer from the server";

const BACKOFF_SECONDS = [2, 4, 8, 16, 30] as const;

/**
 * What to do after a failed call: wait and try again, or give up with a reason for the user. `attemptsUsed` counts
 * the failed tries before this one; the try that just failed is number `attemptsUsed + 1`, and `maxAttempts` tries
 * are made at most. `poll`: the call reads a live server job, so its waits are capped and an unreadable answer is
 * tried again. `waitedOn429Ms` is how long the job already waited on rate limits. `directTls` is the Direct connection
 * setting: only then does "Cannot reach" name the certificate check.
 */
export function decideRetry(
  e: ApiException,
  attemptsUsed: number,
  maxAttempts: number,
  waitedOn429Ms: number,
  serverHost: string,
  random: () => number,
  poll: boolean,
  directTls = false,
): RetryDecision {
  if (e.blocked) {
    return fail(e.message);
  }
  if (e.kind === "malformed") {
    return poll
      ? backoff(
          e,
          attemptsUsed,
          Math.min(maxAttempts, MALFORMED_POLL_ATTEMPTS),
          random,
          MALFORMED,
          MALFORMED,
          poll,
        )
      : fail(MALFORMED);
  }
  if (e.kind === "unreachable") {
    return backoff(
      e,
      attemptsUsed,
      maxAttempts,
      random,
      "Server unreachable",
      StatusText.cannotReach(serverHost, directTls),
      poll,
    );
  }
  const status = e.status;
  if (status === 429) {
    return rateLimit(e, waitedOn429Ms, poll);
  }
  if (status === 401) {
    return fail(StatusText.notTakingChecks());
  }
  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (status >= 520 && status <= 524)
  ) {
    const reason = `Server unavailable (HTTP ${status})`;
    return backoff(e, attemptsUsed, maxAttempts, random, reason, reason, poll);
  }
  return fail(
    e.serverMessage !== undefined && e.serverMessage !== ""
      ? e.serverMessage
      : `HTTP ${status}`,
  );
}

function fail(reason: string | undefined): Fail {
  return { outcome: "fail", reason };
}

function backoff(
  e: ApiException,
  attemptsUsed: number,
  maxAttempts: number,
  random: () => number,
  reason: string,
  finalReason: string,
  poll: boolean,
): RetryDecision {
  if (attemptsUsed + 1 >= maxAttempts) {
    return fail(finalReason);
  }
  let afterMs: number;
  if (e.retryAfter === undefined) {
    const base =
      BACKOFF_SECONDS[
        Math.min(Math.max(attemptsUsed, 0), BACKOFF_SECONDS.length - 1)
      ] ?? 30;
    afterMs = Math.round(base * 1000 * (0.8 + 0.4 * random()));
  } else {
    const ms = e.retryAfter * 1000;
    afterMs =
      ms > MAX_BACKOFF_RETRY_AFTER_MS
        ? MAX_BACKOFF_RETRY_AFTER_MS
        : atLeastASecond(ms);
  }
  return {
    outcome: "retry",
    afterMs: capped(afterMs, poll),
    countsAsAttempt: true,
    kind: "BACKOFF",
    reason,
  };
}

function capped(afterMs: number, poll: boolean): number {
  return poll && afterMs > MAX_POLL_WAIT_MS ? MAX_POLL_WAIT_MS : afterMs;
}

function rateLimit(
  e: ApiException,
  waitedOn429Ms: number,
  poll: boolean,
): RetryDecision {
  const msg = e.serverMessage ?? "";
  let kind: RetryWait;
  let reason: string;
  let fallbackMs: number;
  if (msg.startsWith("hourly limit without a key")) {
    kind = "HOURLY_LIMIT";
    reason = "Hourly limit reached";
    fallbackMs = 60_000;
  } else if (msg.startsWith("too many active jobs")) {
    kind = "BUSY";
    reason = "Busy with other jobs from your address";
    fallbackMs = 30_000;
  } else {
    kind = "RATE_LIMIT";
    reason = "Rate limited by the server";
    fallbackMs = 60_000;
  }
  const afterMs = capped(
    e.retryAfter === undefined
      ? fallbackMs
      : atLeastASecond(e.retryAfter * 1000),
    poll,
  );
  if (waitedOn429Ms + afterMs > RATE_LIMIT_BUDGET_MS) {
    return fail("Rate limited by the server for over 70 minutes");
  }
  return { outcome: "retry", afterMs, countsAsAttempt: false, kind, reason };
}

function atLeastASecond(ms: number): number {
  return ms < 1000 ? 1000 : ms;
}
