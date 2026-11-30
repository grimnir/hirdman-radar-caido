import { isPublic, normalize } from "../model/host-names";

/** A host checked this recently is not sent again by "Check in-scope hosts". */
const RECENT_MS = 24 * 60 * 60_000;

/**
 * Caido's port only: Burp walked its whole site map, while HTTP History is read in pages inside Caido's backend, so one
 * check reads at most this many requests and lists at most this many hosts to send.
 */
export const SCOPE_MAX_REQUESTS = 50_000;
export const SCOPE_MAX_HOSTS = 10_000;

/** What a capped "Check in-scope hosts" left out: hosts to send beyond SCOPE_MAX_HOSTS, or requests beyond the read. */
export type ScopeLeftOut = "hosts" | "requests";

export const SCOPE_HOSTS_LEFT_OUT =
  "Only the first 10,000 hosts are listed. Hosts checked in the last 24 h are skipped, so the next check of in-scope hosts goes on with the rest.";
const SCOPE_REQUESTS_LEFT_OUT =
  "Only the first 50,000 requests of HTTP History were read; hosts seen only in later requests are not listed.";

/** The line the question of a capped check ends with. */
export function scopeLeftOutText(leftOut: readonly ScopeLeftOut[]): string {
  const parts: string[] = [];
  if (leftOut.includes("requests")) parts.push(SCOPE_REQUESTS_LEFT_OUT);
  if (leftOut.includes("hosts")) parts.push(SCOPE_HOSTS_LEFT_OUT);
  return parts.join(" ");
}

/** What "Check in-scope hosts" sends, how many in-scope hosts it skips as checked lately, and how many it never sends. */
export interface ScopeCheckPlan {
  readonly hosts: readonly string[];
  /** In-scope hosts checked within the last 24 h. */
  readonly recent: number;
  /** Internal names (.local, .corp and the like): the server cannot check them. */
  readonly internal: number;
}

/**
 * Port of Java ScopeCheck.plan: drops IPs, bad names and the radar server; internal names count as `internal`, hosts
 * checked within the last 24 h as `recent`. `lastChecked` gives the time of a host's last check, if any.
 */
export function scopeCheckPlan(
  raw: Iterable<string>,
  serverHost: string | undefined,
  lastChecked: (host: string) => number | undefined,
  nowMs: number,
): ScopeCheckPlan {
  const since = nowMs - RECENT_MS;
  const server = normalize(serverHost);
  const hosts: string[] = [];
  const seen = new Set<string>();
  let recent = 0;
  let internal = 0;
  for (const name of raw) {
    const h = normalize(name);
    if (h === undefined || seen.has(h)) continue;
    seen.add(h);
    if (h === server) continue;
    const at = lastChecked(h);
    if (!isPublic(h)) {
      internal++;
    } else if (at !== undefined && at > since) {
      recent++;
    } else {
      hosts.push(h);
    }
  }
  return { hosts, recent, internal };
}
