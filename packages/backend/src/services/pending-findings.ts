import type { CaidoFindings } from "../caido/findings";

import type { ProjectSwitch } from "./project-state";
import type { Settings } from "./settings";

/**
 * Findings that wait for their project: when a project is open again, its pending findings are made, unless it is
 * Private (a switch not loaded yet counts as Private) or findings are not created automatically. Call drain after the
 * project's switch is loaded, and again when its Private switch is turned off. `inScope` answers for the open project
 * whether a host is in its scope, for the findings that waited for it.
 */
export class PendingFindings {
  constructor(
    private readonly findings: Pick<CaidoFindings, "drainPending">,
    private readonly privacy: Pick<ProjectSwitch, "isPrivate">,
    private readonly settings: Pick<Settings, "options">,
    private readonly inScope: (projectId: string, host: string) => boolean,
  ) {}

  /** Makes the project's pending findings when it may; returns how many were made. */
  async drain(projectId: string | undefined): Promise<number> {
    if (
      projectId === undefined ||
      this.privacy.isPrivate(projectId) ||
      !this.settings.options().autoFindings
    ) {
      return 0;
    }
    // Out-of-scope hosts included now: a finding that waited for its host's scope is made whatever the scope says.
    const all = this.settings.options().includeOutOfScope;
    return this.findings.drainPending(
      projectId,
      (host) => all || this.inScope(projectId, host),
    );
  }
}
