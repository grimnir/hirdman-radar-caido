import type { Finding } from "../api/events";
import { EXPORT_NOTE } from "../export/export";
import {
  hasLeaks,
  hostChecked,
  type HostResult,
  hostRisk,
  latestBreach,
  review,
} from "../model/host-result";
import {
  compareRisk,
  type Risk,
  riskLabel,
  riskOfSeverity,
} from "../model/risk";

import { utcMinute } from "./columns";

/** Shown under a host with infostealer records; the link is tagged so visits from the editor can be told apart. */
export const FULL_CHECK =
  "A full HIRDMAN check names the affected devices and whether sessions still work.";
export const FULL_CHECK_URL =
  "https://hirdman.pro/?utm_source=caido&utm_medium=plugin&utm_content=editor";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The server's review line of the host's most severe finding, or the built-in line when the server sent none. */
export function fullCheckText(r: HostResult): string {
  return review(r) ?? FULL_CHECK;
}

/** Whether the full-check line belongs under this host. */
export function suggestsFullCheck(r: HostResult): boolean {
  return hostChecked(r) && r.stealer > 0;
}

/** "12 min ago", "3 h ago", "4 days ago". */
export function agoText(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / MINUTE_MS));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(ms / HOUR_MS);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(ms / DAY_MS)} days ago`;
}

function checkedLine(r: HostResult, nowMs: number): string {
  if (r.checkedAt === undefined) return "";
  const at = `${utcMinute(r.checkedAt)} UTC. `;
  if (!r.replayed) return `Checked ${at}`;
  return `Checked ${agoText(nowMs - r.checkedAt)} (saved result), ${at}`;
}

function verdict(r: HostResult): string {
  if (!hasLeaks(r)) return "no leaks counted.";
  const risk = hostRisk(r);
  return risk === "NONE" ? "leaks counted." : `${riskLabel(risk)} risk.`;
}

function findingLine(f: Finding): string {
  const risk = riskOfSeverity(f.severity);
  const name = f.name ?? "";
  return risk === "NONE" ? name : `${riskLabel(risk)}: ${name}`;
}

/** One host's row as plain lines. `nowMs` dates a saved result the server gave instead of a new check. */
export function hostLines(r: HostResult, nowMs: number): string[] {
  const out: string[] = [];
  switch (r.status) {
    case "FOUND":
      out.push(
        `${r.host} was found as a subdomain of ${r.domain} and is not checked yet.`,
      );
      break;
    case "NOT_CHECKED":
      out.push(`${r.host} could not be checked.`);
      if (r.checkedAt !== undefined) {
        out.push(`Last tried ${utcMinute(r.checkedAt)} UTC.`);
      }
      break;
    case "CHECKED":
    case "CLEAN": {
      out.push(`${r.host}: ${verdict(r)}`);
      // Named as the table's columns.
      out.push(
        `Infostealer: ${r.stealer}. Work: ${r.work}. Host logins: ${r.personal}. DB records: ${r.dbRecords}.`,
      );
      const latest = latestBreach(r);
      if (latest !== undefined) out.push(`Latest known breach: ${latest}.`);
      const rank = (f: Finding): Risk => riskOfSeverity(f.severity);
      [...r.findings]
        .sort((a, b) => compareRisk(rank(b), rank(a)))
        .forEach((f) => out.push(findingLine(f)));
      out.push(checkedLine(r, nowMs) + EXPORT_NOTE);
      break;
    }
  }
  if (r.login !== undefined) {
    out.splice(
      1,
      0,
      `Login page seen in traffic: ${r.login.label} at ${r.login.path}.`,
    );
  }
  return out;
}
