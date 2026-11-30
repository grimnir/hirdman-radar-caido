import { oneLine } from "../api/text";
import { count } from "../jobs/status-text";

/**
 * The jobs strip's line for findings that wait for their project (design 6.3): Caido writes findings only into the
 * open project, so those of a job that ran in another one are made once it is open again. `ifInScope` findings wait
 * for their host's scope as well and may never be made, so with any of them the count is "up to".
 */
export function pendingText(
  findings: number,
  projectName: string | undefined,
  ifInScope = 0,
): string {
  const name = projectName === undefined ? "" : oneLine(projectName);
  const all = findings + ifInScope;
  const verb = all === 1 ? "waits" : "wait";
  const counted = count(all, "finding");
  return `${ifInScope > 0 ? `Up to ${counted}` : counted} ${verb} until ${name === "" ? "another project" : name} is open`;
}
