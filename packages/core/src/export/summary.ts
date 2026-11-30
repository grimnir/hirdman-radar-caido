import { escapeMarkdown } from "../issues/finding-text";
import { siteUrl } from "../issues/planner";
import { count, summary } from "../jobs/status-text";
import {
  DOMAIN_HISTORY_EMPTY,
  type DomainHistory,
  historyTrend,
} from "../model/domain-history";
import {
  changeText,
  checkedBefore,
  hasLeaks,
  hostChecked,
  type HostResult,
  hostRisk,
  latestBreach,
  previousIsFirst,
  review,
  STALE_AFTER_MS,
} from "../model/host-result";
import { compareRisk, riskLabel } from "../model/risk";
import { sourcesLine, topSources } from "../model/source-stats";

import { EXPORT_NOTE } from "./export";
import { escapeForReport } from "./markdown";

/** A domain's results as a short Markdown block to paste into a report: totals, hosts with leaks, the notes. */
const PARTIAL = `${EXPORT_NOTE} Partial check: about a third of a full HIRDMAN review.`;
const FULL_REVIEW =
  "A full review shows which accounts and devices are affected and whether the passwords still work.";
export const SUMMARY_NOTES = `${PARTIAL} ${FULL_REVIEW}`;
/** A public service's host counts its users' logins, not the company's. */
export const HOST_LOGINS_NOTE =
  "Host logins are credentials for a site on the host, whoever they belong to: for a public service, its users.";
/** Note under the table when a row's DB records count a whole domain. */
export const WHOLE_DOMAIN_NOTE =
  "DB records marked (whole domain) count the domain and all its subdomains, so they are not comparable with the DB records of a single host.";

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

// Target and server text goes through the core Markdown escape: Burp wrote host names, the domain, the latest breach and the
// server's review line as they came, and a report tool could read them as markup. A checked host name changes only where it
// holds "_".
const text = escapeMarkdown;

/** What changed since the previous check, only when some host was checked before: a first scan is all new. */
function changes(rows: readonly HostResult[]): string {
  if (
    !rows.some(
      (r) =>
        hostChecked(r) &&
        r.previous !== undefined &&
        !previousIsFirst(r.previous),
    )
  ) {
    return "";
  }
  const changed = rows
    .filter((r) => changeText(r) !== "")
    .sort((a, b) => compareText(a.host, b.host));
  if (changed.length === 0) {
    return "Since the previous check: no changes in the counts.\n\n";
  }
  let b = "Since the previous check:\n\n";
  for (const r of changed) {
    const first = r.previous !== undefined && previousIsFirst(r.previous);
    b += `- ${text(r.host)}: ${first ? "new (first check)" : changeText(r)}\n`;
  }
  return `${b}\n`;
}

/** " Checks run 2026-11-01 to 2026-11-17 (UTC). 2 hosts were last checked more than 7 days ago.", or "" without a check. */
function checkDates(rows: readonly HostResult[], nowMs: number): string {
  let first: number | undefined;
  let last: number | undefined;
  for (const r of rows) {
    const at = r.checkedAt;
    if (hostChecked(r) && at !== undefined) {
      first = first === undefined || at < first ? at : first;
      last = last === undefined || at > last ? at : last;
    }
  }
  if (first === undefined || last === undefined) return "";
  const days =
    day(first) === day(last) ? day(first) : `${day(first)} to ${day(last)}`;
  const cutoff = nowMs - STALE_AFTER_MS;
  const stale = rows.filter((r) => checkedBefore(r, cutoff)).length;
  return ` Checks run ${days} (UTC).${
    stale === 0
      ? ""
      : ` ${count(stale, "host")} ${stale === 1 ? "was" : "were"} last checked more than 7 days ago.`
  }`;
}

/**
 * The Markdown summary of a domain: with a line on how the totals moved over the domain's last checks, and one on the
 * sources most hosts name. `nowMs` is the time of the summary.
 */
export function markdownSummary(
  domain: string,
  rows: readonly HostResult[],
  site: string | undefined,
  nowMs: number,
  history: DomainHistory = DOMAIN_HISTORY_EMPTY,
): string {
  const notCheckedYet = rows.filter((r) => r.status === "FOUND").length;
  const failed = rows.filter((r) => r.status === "NOT_CHECKED").length;
  const leaks = rows
    .filter(hasLeaks)
    .sort(
      (a, b) =>
        compareRisk(hostRisk(b), hostRisk(a)) || compareText(a.host, b.host),
    );
  let b = `## Hirdman Radar: ${text(domain)}\n\n${summary(rows.length, leaks.length, notCheckedYet, failed)}. Hirdman Radar summary, ${day(nowMs)} (UTC).${checkDates(rows, nowMs)}\n\n`;
  if (leaks.length === 0) {
    b += "No leaks were counted for the checked hosts.\n\n";
  } else {
    b +=
      "| Host | Risk | Infostealer | Work | Host logins | DB records | Latest breach |\n|---|---|---|---|---|---|---|\n";
    for (const r of leaks) {
      b += `| ${text(r.host)} | ${riskLabel(hostRisk(r))} | ${r.stealer} | ${r.work} | ${r.personal} | ${r.dbRecords}${
        r.wholeDomain ? " (whole domain)" : ""
      } | ${text(latestBreach(r) ?? "")} |\n`;
    }
    b += `\n${HOST_LOGINS_NOTE}\n\n`;
    if (leaks.some((r) => r.wholeDomain)) b += `${WHOLE_DOMAIN_NOTE}\n\n`;
  }
  b += changes(rows);
  const trend = historyTrend(history);
  if (trend !== "") b += `${trend}\n\n`;
  const sources = sourcesLine(topSources(rows), escapeForReport);
  if (sources !== "") b += `${sources}\n\n`;
  // One review line for the document: the server's, from the most severe host, or the built-in sentence.
  let line = FULL_REVIEW;
  for (const r of leaks) {
    const v = review(r);
    if (v !== undefined) {
      line = text(v);
      break;
    }
  }
  b += `${PARTIAL} ${line}\n`;
  const url = siteUrl(domain, site);
  if (url !== undefined) {
    b += `\nLatest scan of ${text(domain)} and its subdomains: ${url}\n`;
  }
  return b;
}
