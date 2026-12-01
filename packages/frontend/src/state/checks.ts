import {
  freshAt,
  importantCount,
  limitsAgain,
  limitsAllowance,
  NONE_LEFT,
  QUIET_HOSTS,
  sendQuestion,
} from "core";

import { messageOf } from "./errors";
import type { Radar } from "./radar-state";

import { restQuestion, scopeNothing, scopeQuestion } from "@/texts";

/** The toast when a host check was refused or could not be queued. */
const CHECK_FAILED = "The hosts could not be checked";

/** The hosts a plain check sends: those without a successful check in the last 24 h, as the queue counts them. */
function toSend(radar: Radar, hosts: readonly string[]): string[] {
  const now = radar.now();
  return hosts.filter((h) => {
    const r = radar.state.rows.get(h)?.result;
    return r === undefined || !freshAt(r, now);
  });
}

/** Goes ahead at once with a few hosts; more than QUIET_HOSTS wait for the question's Send. */
function sendOrAsk(
  radar: Radar,
  hosts: number,
  question: string,
  run: () => void,
): void {
  if (hosts > QUIET_HOSTS) radar.confirm(question, run);
  else run();
}

/**
 * Port of Java RadarTab.checkHosts and checkAgain: the question counts the hosts the check would send (all of them
 * for "again"). A Private project sends nothing, so nothing is asked and nothing is called.
 */
export function checkHosts(
  radar: Radar,
  hosts: readonly string[],
  again = false,
): void {
  if (radar.state.private || hosts.length === 0) return;
  const n = again ? hosts.length : toSend(radar, hosts).length;
  sendOrAsk(radar, n, sendQuestion(n), () => {
    void radar.attempt(CHECK_FAILED, () =>
      radar.sdk.backend.checkHosts([...hosts], again),
    );
  });
}

/**
 * Port of Java RadarTab.checkMostImportant: the limits are asked afresh, the count is worked out again from them and
 * is `NONE_LEFT` when this hour is used up. `available` is how many hosts are on offer; `send` queues the first `n` of
 * them. `queued` runs when the job was queued, not when the send was refused.
 */
export async function checkMostImportant(
  radar: Radar,
  available: number,
  send: (n: number) => Promise<unknown>,
  queued: () => void = () => undefined,
): Promise<void> {
  if (available <= 0 || radar.state.private) return;
  const limits = await radar.limitsNow();
  // Private may have been ticked while the limits were on their way.
  if (radar.state.private) return;
  const n = importantCount(limits, available);
  if (n <= 0) {
    radar.sdk.window.showToast(NONE_LEFT, { variant: "warning" });
    return;
  }
  sendOrAsk(radar, n, sendQuestion(n), () => {
    void radar
      .attempt(CHECK_FAILED, () => send(n))
      .then((ok) => {
        if (ok) queued();
      });
  });
}

/**
 * Port of Java RadarTab.checkRest: a few hosts go at once; more wait for a question with this hour's allowance, asked
 * afresh.
 */
export async function checkRest(
  radar: Radar,
  domain: string,
  hosts: readonly string[],
): Promise<void> {
  if (radar.state.private || hosts.length === 0) return;
  const send = (): void => {
    void radar.attempt(CHECK_FAILED, () =>
      radar.sdk.backend.checkHosts([...hosts], false),
    );
  };
  if (hosts.length <= QUIET_HOSTS) {
    send();
    return;
  }
  const limits = await radar.limitsNow();
  if (radar.state.private) return;
  radar.confirm(
    restQuestion(hosts.length, domain, limitsAllowance(hosts.length, limits)),
    send,
  );
}

/** Port of Java RadarTab.checkStale: the hosts the stale filter shows are checked again. */
export async function checkStale(
  radar: Radar,
  hosts: readonly string[],
): Promise<void> {
  if (radar.state.private || hosts.length === 0) return;
  const send = (): void => {
    void radar.attempt(CHECK_FAILED, () =>
      radar.sdk.backend.checkHosts([...hosts], true),
    );
  };
  if (hosts.length <= QUIET_HOSTS) {
    send();
    return;
  }
  const limits = await radar.limitsNow();
  if (radar.state.private) return;
  radar.confirm(limitsAgain(hosts.length, limits), send);
}

/**
 * Port of Java ScopeCheckButton: the plan is read first, and nothing is sent before the user agrees. The question is
 * always asked, however few hosts: the plan comes from requests the user did not pick. A Private project sends nothing,
 * so nothing is read either.
 */
export async function checkInScope(radar: Radar): Promise<void> {
  if (radar.state.private) return;
  let plan;
  try {
    plan = await radar.sdk.backend.checkInScope();
  } catch (e) {
    radar.sdk.window.showToast(
      `HTTP History could not be read: ${messageOf(e)}`,
      { variant: "error" },
    );
    return;
  }
  const texts = {
    hosts: plan.hosts.length,
    recent: plan.recent,
    internal: plan.internal,
    ...(plan.hostsLeft === undefined ? {} : { hostsLeft: plan.hostsLeft }),
    ...(plan.requestsLeftOut === true
      ? { requestsLeftOut: true as const }
      : {}),
  };
  if (plan.hosts.length === 0) {
    radar.sdk.window.showToast(scopeNothing(texts), { variant: "info" });
    return;
  }
  const hosts = [...plan.hosts];
  radar.confirm(scopeQuestion(texts), () => {
    void radar.attempt(CHECK_FAILED, () =>
      radar.sdk.backend.checkHosts(hosts, false),
    );
  });
}
