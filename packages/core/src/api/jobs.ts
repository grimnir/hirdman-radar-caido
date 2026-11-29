import { MalformedAnswer } from "./errors";
import type { JobEvent } from "./events";
import { arr, int, obj, optBool, optInt, optStr, str } from "./json";

/** A poll answer: events after the cursor, the next cursor, and whether the job has ended. */
export interface JobPage {
  readonly events: readonly JobEvent[];
  readonly next: number;
  readonly done: boolean;
}

/** `priority` is 3 (mail, remote access, identity) to 0 (the rest); undefined from a server that does not send it. */
export interface Subdomain {
  readonly host: string;
  readonly priority: number | undefined;
}

/** GET /api/v1/subdomains: discovered hosts, most important first. */
export interface SubdomainList {
  readonly domain: string;
  readonly subdomains: readonly Subdomain[];
  readonly failedSources: readonly string[];
}

/**
 * Body of POST /api/v1/jobs: a domain scan or a host check, never both. For hosts, `rescan` skips the server's
 * shared 24-hour results; it is sent only when set, as older servers knew it for domains only.
 */
export interface JobRequest {
  readonly domain: string | undefined;
  readonly rescan: boolean;
  readonly hosts: readonly string[] | undefined;
}

function parseJobEvent(v: unknown): JobEvent {
  const o = obj(v, "event");
  return {
    seq: optInt(o, "seq") ?? 0,
    event: optStr(o, "event") ?? "",
    data: o["data"] ?? undefined,
  };
}

export function parseJobPage(json: unknown): JobPage {
  const o = obj(json, "job page");
  return {
    events: arr(o, "events").map(parseJobEvent),
    next: int(o, "next"),
    done: optBool(o, "done") ?? false,
  };
}

export function parseSubdomainList(json: unknown): SubdomainList {
  const o = obj(json, "subdomain list");
  return {
    domain: optStr(o, "domain") ?? "",
    subdomains: arr(o, "subdomains").map((v) => {
      const s = obj(v, "subdomain");
      return { host: str(s, "host"), priority: optInt(s, "priority") };
    }),
    failedSources: arr(o, "failed_sources").map((v) => {
      if (typeof v !== "string") {
        throw new MalformedAnswer(
          "failed_sources holds something but a string",
        );
      }
      return v;
    }),
  };
}

export function jobRequestOfDomain(
  domain: string,
  rescan: boolean,
): JobRequest {
  return { domain, rescan, hosts: undefined };
}

export function jobRequestOfHosts(
  hosts: readonly string[],
  rescan = false,
): JobRequest {
  return { domain: undefined, rescan, hosts: [...hosts] };
}

/** The request body: `rescan` for hosts only when true. */
export function jobRequestJson(r: JobRequest): string {
  if (r.domain !== undefined) {
    return JSON.stringify({ domain: r.domain, rescan: r.rescan });
  }
  return JSON.stringify(
    r.rescan ? { hosts: r.hosts, rescan: true } : { hosts: r.hosts },
  );
}
