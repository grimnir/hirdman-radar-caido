import { summary } from "../jobs/status-text";
import { hasLeaks, type HostResult } from "../model/host-result";

/**
 * "3 hosts, 1 with leaks, 2 not checked yet, 1 failed" for the whole domain, whatever the filter; "" while no domain is
 * shown. `rows` are all the domain's rows.
 */
export function summaryLine(
  domain: string | undefined,
  rows: readonly HostResult[],
): string {
  if (domain === undefined) return "";
  const leaks = rows.filter(hasLeaks).length;
  const notCheckedYet = rows.filter((r) => r.status === "FOUND").length;
  const failed = rows.filter((r) => r.status === "NOT_CHECKED").length;
  return summary(rows.length, leaks, notCheckedYet, failed);
}
