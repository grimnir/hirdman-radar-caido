import type { Radar } from "core";

import type { Log } from "../storage/db";
import type { Repo } from "../storage/repo";

/** How long the delete of a server job left running waits. */
const LEFT_DELETE_TIMEOUT_MS = 10_000;

const SAVE_FAILED = "Hirdman Radar: the running server jobs could not be saved";
const DELETE_FAILED =
  "Hirdman Radar: a server job left running could not be deleted";
const CLEAN_UP_FAILED =
  "Hirdman Radar: the server jobs left running could not be read";

interface ServerJobsDeps {
  readonly repo: Pick<
    Repo,
    "setProjectState" | "projectState" | "serverJobProjects"
  >;
  /** Loads the project's Private switch and says whether it is on. */
  isPrivate(projectId: string): Promise<boolean>;
  /** The client of the current Server URL, sending as the project. */
  radarFor(projectId: string): Radar;
  readonly log: Log;
}

/**
 * The server jobs that run, saved in each project's state, so the next load can delete what this one left running:
 * Caido has no unload event, so the plugin cannot delete them on its way out as Burp did.
 */
export class ServerJobs {
  private readonly live = new Map<string, Set<string>>();
  /** Ids a Private project left running: they stay listed until a load that may send deletes them. */
  private readonly left = new Map<string, readonly string[]>();

  constructor(private readonly deps: ServerJobsDeps) {}

  /** RunnerDeps.serverJob: a server job started or was let go of. */
  changed(projectId: string, serverJobId: string, running: boolean): void {
    let ids = this.live.get(projectId);
    if (ids === undefined) {
      ids = new Set();
      this.live.set(projectId, ids);
    }
    if (running) ids.add(serverJobId);
    else ids.delete(serverJobId);
    this.save(projectId);
  }

  /** Writes the project's whole list; the repo writes in order, so the last call's list is what stays. */
  private save(projectId: string): void {
    const ids = [
      ...new Set([
        ...(this.left.get(projectId) ?? []),
        ...(this.live.get(projectId) ?? []),
      ]),
    ];
    this.deps.repo
      .setProjectState(projectId, { runningServerJobs: ids })
      .catch((e: unknown) => {
        this.deps.log(SAVE_FAILED, e);
      });
  }

  /**
   * At start: for each project that lists server jobs and is not Private, one delete per job, whose failure is only
   * logged, then the list is cleared. A Private project sends nothing and keeps its list. Never rejects.
   */
  async cleanUp(): Promise<void> {
    let projects: string[];
    try {
      projects = await this.deps.repo.serverJobProjects();
    } catch (e) {
      this.deps.log(CLEAN_UP_FAILED, e);
      return;
    }
    for (const projectId of projects) {
      try {
        const live = this.live.get(projectId) ?? new Set();
        const left = (
          await this.deps.repo.projectState(projectId)
        ).runningServerJobs.filter((id) => !live.has(id));
        if (await this.deps.isPrivate(projectId)) {
          this.left.set(projectId, left);
          continue;
        }
        const radar = this.deps.radarFor(projectId);
        for (const id of left) {
          try {
            await radar.deleteJob(id, LEFT_DELETE_TIMEOUT_MS);
          } catch (e) {
            this.deps.log(DELETE_FAILED, e);
          }
        }
        this.left.delete(projectId);
        this.save(projectId);
      } catch (e) {
        this.deps.log(CLEAN_UP_FAILED, e);
      }
    }
  }
}
