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
  /** Items of one group sit together; Java's menu has a separator between groups. */
  readonly group: number;
}

/**
 * The row menu of the results table, in the order and with the labels of the Burp extension's row menu, with the
 * replacements only (Repeater is Replay, issues are findings) and without the items the design leaves out. "Check the
 * most important" takes its count from `importantText` once the limits are known.
 */
export const ROW_MENU: readonly RowMenuItem[] = [
  { id: "check", label: "Check selected hosts", group: 0 },
  { id: "check-top", label: importantText(0), group: 0 },
  { id: "check-again", label: "Check again", group: 0 },
  { id: "recheck-failed", label: "Re-check failed", group: 0 },
  // Java's "Add selected to scope" is left out: the plugin never changes Caido's scope (hard rule).
  // Java's "Add selected to site map" is left out: Caido has no add-to-Sitemap (design 2).
  { id: "send-login-to-replay", label: "Send login page to Replay", group: 1 },
  {
    id: "create-findings",
    label: "Create findings for selected hosts",
    group: 1,
  },
  { id: "copy-hosts", label: "Copy hosts", group: 2 },
  { id: "copy-csv", label: "Copy as CSV", group: 2 },
  { id: "copy-report", label: "Copy for report", group: 2 },
  { id: "copy-urls", label: "Copy as URLs", group: 2 },
  { id: "triage", label: "Triage and note...", group: 3 },
  { id: "triage-status", label: "Set triage status", group: 3 },
  { id: "remove", label: "Remove from results", group: 4 },
];
