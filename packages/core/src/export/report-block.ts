import type { BreachSource, Finding } from "../api/events";
import { siteUrl } from "../issues/planner";
import {
  hasLeaks,
  type HostResult,
  hostRisk,
  latestBreach,
} from "../model/host-result";
import { compareRisk, riskLabel, riskOfSeverity } from "../model/risk";

import { escapeForReport } from "./markdown";

/** Also the notice of each JSON Lines record. */
export const COUNTS_ONLY = "Counts only, records not verified";

/** "2026-11-18 09:30", in UTC. */
function at(ms: number): string {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function counted(r: HostResult, lines: string[]): void {
  const risk = hostRisk(r);
  if (!hasLeaks(r)) {
    lines.push("No leaks counted");
  } else if (risk !== "NONE") {
    lines.push(`Risk: ${riskLabel(risk)}`);
  }
  lines.push(
    `Infostealer: ${r.stealer}. Work: ${r.work}. Host logins: ${r.personal}. DB records: ${r.dbRecords}${
      r.wholeDomain ? " (whole domain)" : ""
    }.`,
  );
  const breach = latestBreach(r);
  if (breach !== undefined) {
    lines.push(`Latest known breach: ${escapeForReport(breach)}`);
  }
  if (hasLeaks(r)) {
    const byRisk = [...r.findings].sort((a, b) =>
      compareRisk(riskOfSeverity(b.severity), riskOfSeverity(a.severity)),
    );
    lines.push(`Findings: ${byRisk.map(findingText).join("; ")}`);
  }
  if (r.sources.length > 0) {
    lines.push(`Breach sources: ${r.sources.map(sourceText).join("; ")}`);
  }
  if (r.login !== undefined) {
    lines.push(
      `Login page seen in traffic: ${escapeForReport(r.login.label)} at ${escapeForReport(r.login.path)}`,
    );
  }
  if (r.checkedAt !== undefined) {
    lines.push(
      `Checked ${at(r.checkedAt)} UTC${r.replayed ? " (saved result)" : ""}`,
    );
  }
}

function findingText(f: Finding): string {
  const risk = riskOfSeverity(f.severity);
  const name = escapeForReport(f.name);
  return risk === "NONE" ? name : `${riskLabel(risk)}: ${name}`;
}

function sourceText(s: BreachSource): string {
  return `${escapeForReport(s.name)}${
    s.date === undefined ? "" : ` (${escapeForReport(s.date)})`
  }: ${s.count}`;
}

/**
 * One host as a block of plain Markdown for a report tool: no HTML, counts only. The reviewer's triage note and status are
 * never part of it. `site` is the radar site for the link to the domain's latest scan, or undefined.
 */
export function hostReportBlock(
  r: HostResult,
  site: string | undefined,
): string {
  const lines: string[] = [];
  switch (r.status) {
    case "FOUND":
      lines.push("Not checked yet");
      break;
    case "NOT_CHECKED":
      lines.push(
        `Could not be checked${r.checkedAt === undefined ? "" : `, last tried ${at(r.checkedAt)} UTC`}`,
      );
      break;
    case "CHECKED":
    case "CLEAN":
      counted(r, lines);
      break;
  }
  lines.push(COUNTS_ONLY);
  const url = siteUrl(r.domain, site);
  if (url !== undefined) {
    lines.push(
      `Latest scan of ${escapeForReport(r.domain)} and its subdomains: ${url}`,
    );
  }
  return `### ${escapeForReport(r.host)}\n\n${lines.map((l) => `- ${l}\n`).join("")}`;
}

/** The blocks of the hosts, a blank line between; "" for none. */
export function reportBlock(
  rows: readonly HostResult[],
  site?: string,
): string {
  return rows.map((r) => hostReportBlock(r, site)).join("\n");
}
