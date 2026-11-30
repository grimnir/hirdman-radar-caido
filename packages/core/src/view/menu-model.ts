import { normalize } from "../model/host-names";

import { importantText } from "./done-line";
import { parentDomains } from "./parent-domains";

const MAX_DOMAINS = 8;

/** What the context menu offers for the selected hosts. IPs and invalid names are dropped: the server takes names only. */
export interface MenuModel {
  readonly findDomains: readonly string[];
  readonly checkHosts: readonly string[];
  readonly checkLabel: string | undefined;
}

export function menuModel(
  rawHosts: readonly (string | undefined)[],
): MenuModel {
  const hosts = [
    ...new Set(
      rawHosts
        .map((h) => normalize(h))
        .filter((h): h is string => h !== undefined),
    ),
  ];
  const domains = new Set<string>();
  for (const h of hosts) {
    for (const d of parentDomains(h)) domains.add(d);
  }
  let checkLabel: string | undefined;
  if (hosts.length === 1) checkLabel = `Check ${hosts[0]} for leaks`;
  else if (hosts.length > 1) {
    checkLabel = `Check ${hosts.length} selected hosts for leaks`;
  }
  return {
    findDomains: [...domains].slice(0, MAX_DOMAINS),
    checkHosts: hosts,
    checkLabel,
  };
}

export interface RowMenuItem {
  readonly id: string;
  readonly label: string;
}

/**
 * The row menu of the results table, in order. "Check the most important" takes its count from `importantText` once the
 * limits are known. Burp's Repeater is Replay and its issues are findings.
 */
export const ROW_MENU: readonly RowMenuItem[] = [
  { id: "check", label: "Check" },
  { id: "check-again", label: "Check again" },
  { id: "check-top", label: importantText(0) },
  { id: "create-findings", label: "Create findings" },
  { id: "send-login-to-replay", label: "Send login page to Replay" },
  { id: "triage", label: "Triage and note..." },
  { id: "triage-status", label: "Set triage status" },
  { id: "copy-report", label: "Copy for report" },
  { id: "copy-csv", label: "Copy as CSV" },
  { id: "copy-urls", label: "Copy as URLs" },
  { id: "remove", label: "Remove from results" },
];
