import { int, type JsonObject, obj, optInt, optNum, optStr } from "./json";

/** `hostsPerHour` 0 means no hourly limit; `hostsLeft` is undefined with a key or from an older server. */
export interface Limits {
  readonly maxHosts: number;
  readonly hostsPerSec: number;
  readonly hostsPerHour: number;
  readonly hostsLeft: number | undefined;
}

/** `announcement`: an optional one-line note from the server, such as a planned outage. */
export interface Notes {
  readonly database: string;
  readonly coverage: string;
  readonly countsOnly: string;
  readonly announcement: string | undefined;
}

/**
 * GET /api/v1/meta: API version, the caller's limits and the notes every finding ends with. `latestPluginVersion`
 * and `releaseUrl` are optional: an older server does not send them.
 */
export interface Meta {
  readonly apiVersion: number;
  readonly minPluginVersion: string;
  readonly keyName: string;
  readonly limits: Limits;
  readonly notes: Notes;
  readonly latestPluginVersion: string | undefined;
  readonly releaseUrl: string | undefined;
}

function parseLimits(o: JsonObject): Limits {
  return {
    maxHosts: optInt(o, "max_hosts") ?? 0,
    hostsPerSec: optNum(o, "hosts_per_sec") ?? 0,
    hostsPerHour: optInt(o, "hosts_per_hour") ?? 0,
    hostsLeft: optInt(o, "hosts_left"),
  };
}

function parseNotes(o: JsonObject): Notes {
  return {
    database: optStr(o, "database") ?? "",
    coverage: optStr(o, "coverage") ?? "",
    countsOnly: optStr(o, "counts_only") ?? "",
    announcement: optStr(o, "announcement"),
  };
}

/** The /meta answer; a missing limits or notes object is malformed. */
export function parseMeta(json: unknown): Meta {
  const o = obj(json, "meta");
  return {
    apiVersion: int(o, "api_version"),
    minPluginVersion: optStr(o, "min_plugin_version") ?? "",
    keyName: optStr(o, "key_name") ?? "",
    limits: parseLimits(obj(o["limits"], "limits")),
    notes: parseNotes(obj(o["notes"], "notes")),
    latestPluginVersion: optStr(o, "latest_plugin_version"),
    releaseUrl: optStr(o, "release_url"),
  };
}
