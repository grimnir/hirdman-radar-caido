import { isPublic, normalize } from "../model/host-names";

/** A host checked this recently is not sent again by "Check in-scope hosts". */
const RECENT_MS = 24 * 60 * 60_000;

/**
 * Caido's port only: Burp walked its whole site map, while HTTP History is read in pages inside Caido's backend, so one
 * check reads at most this many requests. Every in-scope host found is listed; the server's hourly limit paces them.
 */
export const SCOPE_MAX_REQUESTS = 50_000;

/** The line the question ends with when HTTP History held more than SCOPE_MAX_REQUESTS requests. */
export const SCOPE_REQUESTS_LEFT_OUT =
  "Only the first 50,000 requests of HTTP History were read; hosts seen only in later requests are not listed.";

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
