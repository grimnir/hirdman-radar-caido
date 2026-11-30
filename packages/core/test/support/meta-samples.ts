import type { Limits, Meta } from "../../src/index";

/** Limits as the Java tests wrote them: max hosts, hosts per second, hosts per hour and, when known, hosts left. */
export function limits(
  maxHosts: number,
  hostsPerSec: number,
  hostsPerHour: number,
  hostsLeft?: number,
): Limits {
  return { maxHosts, hostsPerSec, hostsPerHour, hostsLeft };
}

interface MetaParts {
  readonly min?: string;
  readonly limits?: Limits;
  readonly countsOnly?: string;
  readonly announcement?: string;
  readonly latest?: string;
  readonly releaseUrl?: string;
}

export function metaOf(p: MetaParts = {}): Meta {
  return {
    apiVersion: 1,
    minPluginVersion: p.min ?? "",
    keyName: "anonymous",
    limits: p.limits ?? limits(50, 1.5, 0),
    notes: {
      database: "db",
      coverage: "cov",
      countsOnly: p.countsOnly ?? "Counts only, from the server.",
      announcement: p.announcement,
    },
    latestPluginVersion: p.latest,
    releaseUrl: p.releaseUrl,
  };
}

/** The server answer of the Java TestRadar. */
export const META: Meta = metaOf({
  min: "0.1.0",
  limits: limits(50, 1.5, 300),
});
export const LIMITS_LINE =
  "Free limits: up to 50 hosts per check and 300 per hour from your address.";
