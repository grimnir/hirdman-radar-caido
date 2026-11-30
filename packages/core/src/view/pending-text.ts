import { oneLine } from "../api/text";
import { count } from "../jobs/status-text";

/**
 * The jobs strip's line for findings that wait for their project (design 6.3): Caido writes findings only into the
 * open project, so those of a job that ran in another one are made once it is open again.
 */
export function pendingText(
  findings: number,
  projectName: string | undefined,
): string {
  const name = projectName === undefined ? "" : oneLine(projectName);
  const verb = findings === 1 ? "waits" : "wait";
  return `${count(findings, "finding")} ${verb} until ${name === "" ? "another project" : name} is open`;
}
