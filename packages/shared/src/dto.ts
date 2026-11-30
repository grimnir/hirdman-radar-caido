import type {
  DomainCard,
  DomainHistory,
  HostResult,
  JobKind,
  JobState,
  LoginPage,
  Merged,
  Meta,
  Options,
  RowMarks,
  ServerLine,
} from "core";

// What the backend sends the page. Plain JSON data only: Caido carries it over its RPC, so a field that is undefined
// arrives missing. The page builds its texts from these with core's view functions.

/** One host's row: the result as saved, and what Caido knows about the host; the page makes its RowView of both. */
export interface RowDto {
  readonly result: HostResult;
  readonly marks: RowMarks;
}

/** "radar:rows": the rows of a project that changed since the last event, as they are now, and the hosts removed. */
export interface RowsDelta {
  readonly projectId: string;
  readonly rows: readonly RowDto[];
  readonly removed: readonly string[];
}

/** A domain's card from its last scan and the history of its last checks, for the lines above the table. */
export interface DomainDto {
  readonly domain: string;
  readonly card?: DomainCard;
  readonly history: DomainHistory;
}

/** One plugin job as the jobs strip shows it; `name` is the kind and label ("Find and check: example.com"). */
export interface JobDto {
  readonly id: number;
  readonly kind: JobKind;
  readonly name: string;
  readonly state: JobState;
  readonly status: string;
  /** Queued by the plugin itself (traffic, re-check). */
  readonly automatic: boolean;
}

/** "radar:jobs": the jobs of the current project, and how many run for other projects. */
export interface JobsDto {
  readonly jobs: readonly JobDto[];
  readonly otherProjectJobs: number;
}

/** "radar:meta": the server line and the server's /meta answer, missing until it answered. */
export interface MetaDto {
  readonly line: ServerLine;
  readonly meta?: Meta;
}

/** "radar:project": the current Caido project, missing while there is none, and its Private switch. */
export interface ProjectDto {
  readonly projectId?: string;
  readonly private: boolean;
}

/** Findings that wait until their project is the current one again. */
export interface PendingProject {
  readonly projectId: string;
  readonly projectName?: string;
  readonly findings: number;
}

/** "radar:pending": every project with findings waiting. */
export interface PendingDto {
  readonly projects: readonly PendingProject[];
}

/** Everything the page shows for the current project, asked for on load and after a project change. */
export interface Snapshot {
  readonly project: ProjectDto;
  readonly rows: readonly RowDto[];
  readonly domains: readonly DomainDto[];
  readonly jobs: JobsDto;
  readonly meta: MetaDto;
  readonly options: Options;
  readonly pending: PendingDto;
  readonly pluginVersion: string;
}

/** The files of the Export menu: JSON, CSV, JSON Lines, the three target lists and the Markdown summary. */
export type ExportKind =
  "json" | "csv" | "jsonl" | "hosts" | "urls" | "login-pages" | "summary";

/** The Copy items of the row menu. */
export type CopyKind = "hosts" | "csv" | "report" | "urls";

/**
 * What an import did: how many hosts the file had, how they merged, and what a newer file had that this version skipped
 * (`notes` names the first few of `skipped`); or why the file was refused, in words for the user.
 */
export type ImportResult =
  | {
      readonly kind: "imported";
      readonly hosts: number;
      readonly merged: Merged;
      readonly skipped: number;
      readonly notes: readonly string[];
    }
  | { readonly kind: "refused"; readonly reason: string };

/** The saved request and response of a host's login page, for the read-only Login page tab. */
export interface LoginExchange {
  readonly page: LoginPage;
  readonly request: string;
  readonly response?: string;
}

/** What the "Hirdman Radar" request view tab shows of a host in the table. */
export type HostFactsDto = RowDto;
