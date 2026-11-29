export const JOB_STATES = [
  "WAITING",
  "RUNNING",
  "RETRYING",
  "DONE",
  "FAILED",
  "CANCELLED",
] as const;

export type JobState = (typeof JOB_STATES)[number];

export function jobStateFinished(state: JobState): boolean {
  return state === "DONE" || state === "FAILED" || state === "CANCELLED";
}
