import { limitsAgain, QUIET_HOSTS } from "core";

import type { Radar } from "./radar-state";

/**
 * Port of Java RadarTab.checkStale: the hosts the stale filter shows are checked again. A few go at once; more wait for
 * a question with this hour's allowance, asked afresh. Nothing is asked or sent in a Private project.
 */
export async function checkStale(
  radar: Radar,
  hosts: readonly string[],
): Promise<void> {
  if (radar.state.private || hosts.length === 0) return;
  const send = (): void => {
    void radar.attempt("The hosts could not be checked", () =>
      radar.sdk.backend.checkHosts([...hosts], true),
    );
  };
  if (hosts.length <= QUIET_HOSTS) {
    send();
    return;
  }
  const limits = await radar.limitsNow();
  // Private may have been ticked while the limits were on their way.
  if (radar.state.private) return;
  radar.confirm(limitsAgain(hosts.length, limits), send);
}
