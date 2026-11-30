import type { ProjectDto } from "shared";

// The texts of the page's footer that are not core's: Burp's RadarTab texts with the replacement table, and the lines
// for the Caido-only failures (the Private switch and the settings live in the plugin's database, not in a project file).

const LOGS = "Details are in Caido's plugin logs.";

/** The Private project checkbox. */
export const PRIVATE_LABEL =
  "Private project: send nothing to the radar server";

/** The Private project tip; it names the server of the current Server URL. */
export function privateTip(serverHost: string | undefined): string {
  return (
    "For engagements where host names must not leave Caido. While ticked, this project sends nothing to " +
    `${serverHost ?? "the radar server"}: no checks, no subdomain search, no traffic checks. Results already here ` +
    "stay. Other projects are not affected."
  );
}

/** While the snapshot of the current project has not arrived. */
export const LOADING = "Loading saved results...";

/** Above the settings when the saved ones could not be read at start: a change replaces them. */
export const SETTINGS_LOAD_FAILED =
  "The saved settings could not be read, so the defaults are shown. A change here replaces the saved settings. " +
  LOGS;

/** A problem of the current project's saved state, with its hover text when it has one. */
interface ProjectNote {
  readonly text: string;
  readonly tip?: string;
}

/** What the footer says about the current project's saved results and Private switch; empty when all is well. */
export function projectNotes(p: ProjectDto): ProjectNote[] {
  const notes: ProjectNote[] = [];
  if (p.loadFailed) {
    notes.push({ text: `Saved results could not be loaded. ${LOGS}` });
  }
  if (p.savingFails) {
    notes.push({
      text: "Results are not being saved to the project",
      tip:
        "Caido did not take the last save of the results: its disk may be read-only or full. Results checked " +
        `since then are lost when Caido closes. ${LOGS}`,
    });
  }
  if (p.switchLoadFailed) {
    notes.push({
      text: `The Private project switch could not be read, so this project sends nothing. ${LOGS}`,
    });
  }
  if (p.privateSaveFailed) {
    notes.push({
      text:
        "The Private project switch could not be saved; after a reload of the plugin the saved value counts. " +
        LOGS,
    });
  }
  return notes;
}
