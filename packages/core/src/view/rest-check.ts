import type { Limits } from "../api/meta";
import type { HostResult } from "../model/host-result";

import { QUIET_HOSTS } from "./send-confirm";

/** What "Check the most important" says when the hour's hosts are used up. */
export const NONE_LEFT =
  "Your address has no hosts left to check this hour. Try again later.";

/**
 * The hosts of the rows that are only found, port of Java RestCheck.ordered: the server's most important first (3 mail
 * and remote access down to 0, a row without a priority last), then hosts in scope, then by name.
 */
export function restHosts(
  rows: readonly HostResult[],
  inScope: (host: string) => boolean,
): string[] {
  const rank = (r: HostResult): number => r.priority ?? -1;
  return rows
    .filter((r) => r.status === "FOUND")
    .map((r) => ({ r, scope: inScope(r.host) }))
    .sort(
      (a, b) =>
        rank(b.r) - rank(a.r) ||
        Number(b.scope) - Number(a.scope) ||
        (a.r.host < b.r.host ? -1 : a.r.host > b.r.host ? 1 : 0),
    )
    .map(({ r }) => r.host);
}

/**
 * How many hosts "Check the most important" sends, port of Java RestCheck.important: what the address can check this
 * hour, at most max_hosts, and no more than `available`. Without limits the keyless batch of 50 is assumed. Zero when
 * the hour's hosts are used up.
 */
export function importantCount(
  limits: Limits | undefined,
  available: number,
): number {
  if (limits === undefined) return Math.min(QUIET_HOSTS, available);
  const left = limits.hostsLeft ?? limits.maxHosts;
  return Math.max(0, Math.min(left, limits.maxHosts, available));
}
