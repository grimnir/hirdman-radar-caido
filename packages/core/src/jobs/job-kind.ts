export const JOB_KINDS = [
  "FIND_SUBDOMAINS",
  "FIND_AND_CHECK",
  "CHECK_HOSTS",
  /** The server's last stored scan of a domain: one GET, nothing is checked and no hosts of the hourly limit are used. */
  "SAVED_SCAN",
] as const;

export type JobKind = (typeof JOB_KINDS)[number];

const LABELS: Readonly<Record<JobKind, string>> = {
  FIND_SUBDOMAINS: "Find subdomains",
  FIND_AND_CHECK: "Find and check",
  CHECK_HOSTS: "Check hosts",
  SAVED_SCAN: "Saved scan",
};

export function jobKindLabel(kind: JobKind): string {
  return LABELS[kind];
}
