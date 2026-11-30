import type { DefinePluginPackageSpec } from "@caido/sdk-shared";

import type { RadarApi } from "./api";
import type { RadarEvents } from "./events";

export type { RadarApi } from "./api";
export type {
  CopyKind,
  DomainDto,
  DomainsDelta,
  ExportKind,
  HostFactsDto,
  ImportResult,
  JobDto,
  JobsDto,
  LoginExchange,
  MetaDto,
  PendingDto,
  PendingProject,
  ProjectDto,
  RowDto,
  RowsDelta,
  ScopeCheckDto,
  Snapshot,
} from "./dto";
export type { RadarEvents } from "./events";

export type Spec = DefinePluginPackageSpec<{
  manifestId: "hirdman-radar";
  api: RadarApi;
  events: {
    [K in keyof RadarEvents]: (payload: RadarEvents[K]) => void;
  };
}>;
