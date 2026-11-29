import {
  type Check,
  type DbStats,
  type Done,
  parseCheck,
  parseDbStats,
  parseDone,
  parseOffsetDateTime,
  parseSubdomainLimit,
  savedCheck,
  type SubdomainLimit,
} from "./events";
import { arr, obj, optStr } from "./json";

/**
 * GET /api/v1/domain/latest: the last stored scan of a domain, replayed from history without a new check. It is the
 * result document of a domain job; every part is optional for a reader, so a server that sends less still works.
 */
export interface SavedScan {
  readonly domain: string | undefined;
  readonly status: string | undefined;
  readonly scannedAt: string | undefined;
  readonly dbStats: DbStats | undefined;
  readonly domainCheck: Check | undefined;
  readonly subdomains: readonly Check[];
  readonly subdomainLimit: SubdomainLimit | undefined;
  readonly summary: Done | undefined;
}

function part<T>(
  o: Record<string, unknown>,
  key: string,
  read: (p: Record<string, unknown>) => T,
): T | undefined {
  const v = o[key];
  return v === undefined || v === null ? undefined : read(obj(v, key));
}

export function parseSavedScan(json: unknown): SavedScan {
  const o = obj(json, "saved scan");
  return {
    domain: optStr(o, "domain"),
    status: optStr(o, "status"),
    scannedAt: optStr(o, "scanned_at"),
    dbStats: part(o, "db_stats", parseDbStats),
    domainCheck: part(o, "domain_check", (p) => parseCheck(p, true)),
    subdomains: arr(o, "subdomains").map((c) =>
      parseCheck(obj(c, "subdomain check"), false),
    ),
    subdomainLimit: part(o, "subdomain_limit", parseSubdomainLimit),
    summary: part(o, "summary", parseDone),
  };
}

/** When the scan finished in milliseconds, or undefined when the server did not say or said something odd. */
export function scanFinishedAt(s: SavedScan): number | undefined {
  return s.scannedAt === undefined
    ? undefined
    : parseOffsetDateTime(s.scannedAt);
}

/**
 * The root domain's check and then every subdomain's, as replays: the root is marked as the root, a check without a
 * time of its own gets the time the scan finished.
 */
export function savedChecks(s: SavedScan): Check[] {
  const out: Check[] = [];
  if (s.domainCheck !== undefined) {
    out.push(savedCheck(s.domainCheck, true, s.scannedAt));
  }
  for (const c of s.subdomains) {
    out.push(savedCheck(c, false, s.scannedAt));
  }
  return out;
}
