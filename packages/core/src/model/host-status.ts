export const HOST_STATUSES = [
  /** Found as a subdomain, never checked. */
  "FOUND",
  "CHECKED",
  "CLEAN",
  /** The account check did not run: counts are unknown, never shown as clean. */
  "NOT_CHECKED",
] as const;

export type HostStatus = (typeof HOST_STATUSES)[number];

const CODES: Record<HostStatus, string> = {
  FOUND: "found",
  CHECKED: "leaks",
  CLEAN: "clean",
  NOT_CHECKED: "failed",
};

const LABELS: Record<HostStatus, string> = {
  FOUND: "Not checked yet",
  CHECKED: "Checked (leaks found)",
  CLEAN: "Checked (nothing found)",
  NOT_CHECKED: "Check failed",
};

/** The name in the JSON export; it stays when the label is reworded. */
export function hostStatusCode(s: HostStatus): string {
  return CODES[s];
}

export function hostStatusLabel(s: HostStatus): string {
  return LABELS[s];
}
