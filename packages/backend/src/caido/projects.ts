import type { GraphQLSDK, ProjectsSDK } from "caido:utils";

import type { BackendSDK } from "../types";

import { projectIds } from "./graphql";

/** Caido's projects as the plugin sees them: the current one, its changes and the list. */
export interface CaidoProjects {
  /** The id of the current project; undefined while none is open. */
  currentId(): Promise<string | undefined>;
  /** Hears each change of the current project; undefined when none is open. */
  onChange(cb: (id: string | undefined) => void): void;
  /** The ids of every project Caido lists. */
  listIds(): Promise<string[]>;
}

/** The part of Caido's SDK the projects use. */
interface ProjectsSdk {
  readonly projects: Pick<ProjectsSDK, "getCurrent">;
  readonly events: Pick<BackendSDK["events"], "onProjectChange">;
  readonly graphql: GraphQLSDK;
}

export function caidoProjects(sdk: ProjectsSdk): CaidoProjects {
  return {
    currentId: async () => (await sdk.projects.getCurrent())?.getId(),
    onChange: (cb) => {
      sdk.events.onProjectChange((_sdk, project) => {
        cb(project === null ? undefined : project.getId());
      });
    },
    listIds: () => projectIds(sdk.graphql),
  };
}
