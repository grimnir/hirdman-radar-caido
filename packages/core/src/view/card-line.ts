import { type DomainCard, domainCardLine } from "../model/domain-card";
import { type DomainHistory, historyTrend } from "../model/domain-history";
import type { HostResult } from "../model/host-result";
import { sourcesLine, topSources } from "../model/source-stats";

/**
 * The domain's card from its last scan, with the trend of the last checks and the top sources under it, each on a line of
 * its own; "" when there is nothing to say. `rows` are all the domain's rows, whatever the filter.
 */
export function cardLine(
  domain: string,
  rows: readonly HostResult[],
  card: DomainCard | undefined,
  history: DomainHistory,
): string {
  return [
    card === undefined ? "" : domainCardLine(card, domain),
    historyTrend(history),
    sourcesLine(topSources(rows)),
  ]
    .filter((l) => l !== "")
    .join("\n");
}
