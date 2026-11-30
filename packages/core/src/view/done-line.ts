import type { Job } from "../jobs/job";
import { count, isNoSavedScan } from "../jobs/status-text";
import { hasLeaks, type HostResult } from "../model/host-result";

import type { ViewLink } from "./view-link";

/** What the done line reads of a job; a Job has all of it, and so does the page's copy of one. */
export type DoneJob = Pick<
  Job,
  "id" | "kind" | "state" | "domain" | "status" | "silentSources"
>;

/** "Check the most important", or with the count when more than one host. */
export function importantText(n: number): string {
  return n <= 1 ? "Check the most important" : `Check the ${n} most important`;
}

export function doneLineText(
  domain: string | undefined,
  withLeaks: number,
  hosts: number,
): string {
  return `Done: ${domain}, ${withLeaks} of ${count(hosts, "host")} with leaks.`;
}

const FRESH_TIP = (domain: string): string =>
  `Check ${domain} now. Sends the domain name to the radar server. Hosts checked in the` +
  " last 24 h are not sent again, so rows from a saved scan under a day old stay and only new or" +
  " failed subdomains are checked. Tick Rescan and use Find and check to scan again.";

/**
 * The result of the last finished domain check or saved scan, kept above the Jobs strip until closed: a scan can take
 * minutes. After a domain check it offers up to three next steps as links: show the hosts with a login page and leaks,
 * check the hosts not checked yet, and find again after a source did not answer. A link only does what its button
 * elsewhere does, with the same questions; nothing is sent from here.
 */
export class DoneLine {
  visible = false;
  text = "";
  /** The next steps after a domain check. */
  links: readonly ViewLink[] = [];
  /** After a saved scan: "Fresh check", or "Find and check" when there was none. */
  fresh: ViewLink | undefined;
  private readonly seen = new Set<number>();

  get hasLinks(): boolean {
    return this.links.length > 0;
  }

  /**
   * Shows a domain check or saved scan that has finished since the last call; `rows` gives a domain's rows. `allowed` says
   * how many of this many hosts one check may send now (0 while the limits are not known).
   */
  show(
    jobs: readonly DoneJob[],
    rows: (domain: string) => readonly HostResult[],
    allowed: (hosts: number) => number = () => 0,
  ): void {
    for (const j of jobs) {
      const domainJob = j.kind === "FIND_AND_CHECK" || j.kind === "SAVED_SCAN";
      if (!domainJob || j.state !== "DONE" || this.seen.has(j.id)) continue;
      this.seen.add(j.id);
      if (j.kind === "FIND_AND_CHECK") {
        const r = j.domain === undefined ? [] : rows(j.domain);
        this.text = doneLineText(j.domain, r.filter(hasLeaks).length, r.length);
        this.offer(j.domain, r, j.silentSources, allowed);
        this.fresh = undefined;
        this.visible = true;
      } else {
        // Nothing was checked: the line says so, and a real check is one click away.
        this.text = j.status;
        this.offer(j.domain, [], 0, allowed);
        if (j.domain !== undefined) {
          this.fresh = {
            label: isNoSavedScan(j.status) ? "Find and check" : "Fresh check",
            action: "fresh-check",
            tip: FRESH_TIP(j.domain),
            domain: j.domain,
          };
        }
        this.visible = true;
      }
    }
  }

  /** The links the finished check calls for, replacing the earlier ones. */
  private offer(
    domain: string | undefined,
    rows: readonly HostResult[],
    silent: number,
    allowed: (hosts: number) => number,
  ): void {
    const links: ViewLink[] = [];
    if (domain !== undefined) {
      const logins = rows.filter(
        (r) => hasLeaks(r) && r.login !== undefined,
      ).length;
      const notChecked = rows.filter((r) => r.status === "FOUND").length;
      if (logins > 0) {
        links.push({
          label: `${logins}${logins === 1 ? " with a login page" : " with login pages"}: show`,
          action: "show-login-leaks",
          tip: `Shows the hosts of ${domain} with leaks and a login page seen in traffic.`,
          domain,
        });
      }
      // Only when every one of them fits what is left this hour; the Rest panel offers the rest.
      if (notChecked > 0 && allowed(notChecked) >= notChecked) {
        links.push({
          label: `${notChecked} not checked: ${importantText(notChecked).toLowerCase()}`,
          action: "check-top",
          tip: "Sends the host names to the radar server, with the usual question when there are many.",
          domain,
          count: notChecked,
        });
      }
      if (silent > 0) {
        links.push({
          label: `${silent}${silent === 1 ? " source didn't answer" : " sources didn't answer"}: find again with Rescan`,
          action: "rescan-domain",
          tip:
            `Shows ${domain} and ticks Rescan. The saved list of subdomains is reused; Rescan asks the sources again.` +
            " Nothing is sent until you start the search.",
          domain,
        });
      }
    }
    this.links = links;
  }

  /** A job for the hosts offered is queued: the link has done its work. */
  importantQueued(): void {
    this.links = this.links.filter((l) => l.action !== "check-top");
  }

  close(): void {
    this.visible = false;
  }
}
