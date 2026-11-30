import type { ProjectDto } from "shared";

/*
 * The page's texts that are not core's: Burp's RadarTab, ServerStatus and Link texts with the replacement table, and
 * the lines for the Caido-only failures (the Private switch and the settings live in the plugin's database, not in a
 * project file). These differ from Burp on purpose because the replaced text would be false in Caido:
 * - the savingFails tip: Caido has no project file whose save could fail, so it names the save of the results.
 * - SETTINGS_TIP: Caido has no settings window; the link opens the settings on the plugin page.
 * - VERSION_TIP: Burp's "Right-click to copy diagnostics for a problem report." comes back with that right-click.
 *
 * not ported: Burp's "TLS verification is off" warning beside the server line (ServerStatus.java:41, 90-94). Caido's
 * `directTls` is off by default, and off means the request goes through Caido and its certificate handling, so the
 * warning would show for every default install and say nothing true.
 */

const LOGS = "Details are in Caido's plugin logs.";

/** The server line's button when asking /meta again may help. */
export const TRY_AGAIN = "Try again";

/** The link to the settings beside the texts that name them, as Burp's Link.settings. */
export const OPEN_SETTINGS = "Open settings";

/** The tip of every "Open settings" link. */
export const SETTINGS_TIP = "Opens Hirdman Radar > Settings.";

/** The tip of the version label in the footer. */
export const VERSION_TIP = "Plugin version.";

/** The first-run notice: what leaves Caido, shown until "Got it". */
export const NOTICE: readonly string[] = [
  "Hirdman Radar sends the domains and host names you pick to the radar server and gets back counts only. " +
    "Requests, responses, cookies and paths from your project stay in Caido.",
  "New in-scope hosts from traffic are sent only if you turn that on in Hirdman Radar > Settings.",
  'For a project whose host names must not leave Caido, tick "Private project" at the bottom of this page.',
];

/** The notice's button. */
export const GOT_IT = "Got it";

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

/** Above the settings when the saved ones could not be read at start: only a changed setting is written. */
export const SETTINGS_LOAD_FAILED =
  "The saved settings could not be read, so the defaults are shown. A setting changed here replaces its saved " +
  `value. ${LOGS}`;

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
