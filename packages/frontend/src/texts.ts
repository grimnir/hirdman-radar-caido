import { SCOPE_REQUESTS_LEFT_OUT } from "core";
import type { ProjectDto } from "shared";

/*
 * The page's texts that are not core's: Burp's RadarTab, ServerStatus and Link texts with the replacement table, and
 * the lines for the Caido-only failures (the Private switch and the settings live in the plugin's database, not in a
 * project file). These differ from Burp on purpose because the replaced text would be false in Caido:
 * - the savingFails tip: Caido has no project file whose save could fail, so it names the save of the results.
 * - SETTINGS_TIP: Caido has no settings window; the link opens the settings on the plugin page.
 *
 * not ported: Burp's "TLS verification is off" warning beside the server line (ServerStatus.java:41, 90-94). In Caido the
 * default send path has no certificate check, which is the owner's chosen default, so a permanent
 * warning on every default install would carry no signal.
 */

const LOGS = "Details are in Caido's plugin logs.";

/** The server line's button when asking /meta again may help. */
export const TRY_AGAIN = "Try again";

/** The link to the settings beside the texts that name them, as Burp's Link.settings. */
export const OPEN_SETTINGS = "Open settings";

/** The tip of every "Open settings" link. */
export const SETTINGS_TIP = "Opens Hirdman Radar > Settings.";

/** The tip of the version label in the footer: Burp's full text, with the right-click that copies the diagnostics. */
export const VERSION_TIP =
  "Plugin version. Right-click to copy diagnostics for a problem report.";

/** Shown on the plugin page after a project change while Caido's scope is unset, until Caido reports a scope change. */
export const SCOPE_RELOAD_NOTE =
  "Caido has no scope set for this project. If you pick a scope after switching projects, " +
  "you may need to reload Caido's page before Hirdman Radar sees it.";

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

/*
 * The results table and the panels around it: Burp's RadarTab, DetailsPane and LoginViewer texts with the replacement
 * table. These differ from Burp on purpose, or have no Burp source:
 * - EMPTY: Caido's entry points are its request menus, not Burp's "Target, Proxy, Repeater or Logger".
 * - the login page texts name Caido's stored requests, not Burp's site map and proxy history.
 * - SEARCH_TIP names the shortcut by platform: "Cmd+F" or "Ctrl+F".
 */

/** The label before the Show chooser. */
export const SHOW_LABEL = "Show";

/** The label before the search box. */
export const SEARCH_LABEL = "Search";

/** The search box's placeholder. */
export const SEARCH_PLACEHOLDER = "host or host:vpn stealer>0";

/** The "Show all" button of the empty state, which clears the filter and the search. */
export const SHOW_ALL = "Show all";

/** The search box's tip: its words, and the key that jumps to it. */
export function searchTip(mac: boolean): string {
  return (
    "Part of a host name, or words that must all match: host:vpn stealer>0 work>=10 scope:in scope:out login:any " +
    "status:failed type:remote breach>=2025. Compare with > >= < <= =. Stealer and work need a checked host; " +
    "breach is the year of the latest breach. Case does not matter. Works together with Show. " +
    `${mac ? "Cmd" : "Ctrl"}+F jumps here.`
  );
}

/** Nothing in the table yet. */
export const EMPTY =
  "No results yet. Enter a domain above, or right-click a request in Caido and choose Plugins > Hirdman Radar.";

/** No domain is shown and a job is on its way. */
export const WORKING = "Results appear here as hosts are checked.";

/** What the table says in place of the rows: why there are none, or undefined while there are some. */
export function emptyText(
  domain: string | undefined,
  filterLabel: string,
  filterIsAll: boolean,
  shown: number,
  total: number,
  anyStored: boolean,
  working: boolean,
  search: string,
): string | undefined {
  if (shown > 0) return undefined;
  if (total > 0) {
    const what =
      search === ""
        ? `"${filterLabel}"`
        : filterIsAll
          ? "the search"
          : `"${filterLabel}" and the search`;
    return `No hosts match ${what}. ${total === 1 ? "1 host" : `${total} hosts`} in total.`;
  }
  if (working) {
    return domain === undefined
      ? WORKING
      : `Results for ${domain} appear here as hosts are checked.`;
  }
  return anyStored && domain !== undefined
    ? `No results for ${domain}.`
    : EMPTY;
}

/** Above the table when leaks of hosts out of Caido's scope get no findings. */
export function outOfScope(n: number): string {
  const head =
    n === 1
      ? "1 host with leaks is out of Caido's scope, so it gets no findings. Add it"
      : `${n} hosts with leaks are out of Caido's scope, so they get no findings. Add them`;
  return `${head} to scope, or tick "Include out-of-scope hosts" in Hirdman Radar > Settings.`;
}

/** Under the table: the subdomains of a scanned domain that no check has reached. */
export function restLine(n: number, domain: string): string {
  return `${n === 1 ? "1 subdomain" : `${n} subdomains`} of ${domain} ${n === 1 ? "is" : "are"} not checked yet.`;
}

/** The "Check them" button of the rest line. */
export const CHECK_THEM = "Check them";

/** The question before "Check them" sends more than a few hosts; `allowance` is core's limitsAllowance text. */
export function restQuestion(
  n: number,
  domain: string,
  allowance: string,
): string {
  return `Check ${n === 1 ? "1 subdomain" : `${n} subdomains`} of ${domain} that ${n === 1 ? "is" : "are"} not checked yet?${allowance}`;
}

/** The tip of the overview of all domains. */
export const OVERVIEW_TIP =
  "Double-click a domain, or press Enter, to open it.";

/** The summary of the overview of all domains, as Burp's OverviewPane.summary. */
export function overviewSummary(
  domains: number,
  hosts: number,
  leaks: number,
): string {
  return `${domains === 1 ? "1 domain" : `${domains} domains`}, ${hosts === 1 ? "1 host" : `${hosts} hosts`}, ${leaks} with leaks`;
}

/** The details panel's hint for the Login page tab. */
export const LOGIN_SEARCH_LABEL = "Search the response";

/** What the Login page tab says instead of the page. */
export const LOGIN_PICK = "Select a host to see its login page.";
export const LOGIN_NONE = "No login page was seen for this host.";
export const LOGIN_LOOKING =
  "Looking for the login page among Caido's requests...";
export const LOGIN_NOT_FOUND =
  "Caido holds no stored request and response for this login page. Nothing is sent to the host; browse to the page " +
  "through Caido, then press Look again.";
export const LOGIN_FAILED =
  "The login page could not be looked up. Press Look again to try once more.";
export const LOOK_AGAIN = "Look again";
export const LOOK_AGAIN_TIP =
  "Forget what was found for this host and look in Caido again. Nothing is sent to the host.";

/** The done line's button that closes it. */
export const CLOSE = "Close";

/** The Login page tab's response pane when the stored request has no response. */
export const LOGIN_NO_RESPONSE = "No response is stored for this request.";

/** The login page request and response panes' headings. */
export const LOGIN_REQUEST = "Request";
export const LOGIN_RESPONSE = "Response";

/** What the response pane marks, as Burp's LoginViewer.SEARCH. */
export const LOGIN_SEARCH = "password";

/*
 * The toolbar, the domain chooser and the Jobs strip: Burp's RadarTab, JobsPanel and ScopeCheck texts with the
 * replacement table. These differ from Burp on purpose, or have no Burp source:
 * - the domain field's placeholder, and the "in other projects" line of the Jobs strip: Burp has one project file, Caido
 *   keeps jobs of several projects.
 * - SCOPE_READING and the scope questions name HTTP History where Burp's name the site map.
 * - Remove finished: the backend removes all finished jobs of the project at once, so there is no Remove button on a
 *   single job.
 *
 * not ported: the "Burp issues" column and filter are hidden in Burp's Community Edition, which has no issues. Caido
 * always has findings, so the Findings column and the "Leaks + Caido findings" filter are always shown.
 * not ported: the hover text of a host check in the Jobs strip (its first 20 hosts): the job the page gets has no host
 * list, and its name says how many hosts it checks.
 * not ported: the progress is the job's status text ("Checking 3 of 10, about 4 s left"); the page gets no counts to
 * draw a bar from.
 */

/** The domain field's label and placeholder. */
export const DOMAIN_LABEL = "Domain";
export const DOMAIN_PLACEHOLDER = "domain or URL";

/** The toolbar's buttons. */
export const FIND_LABEL = "Find subdomains";
export const CHECK_LABEL = "Find and check";
export const SAVED_LABEL = "Show saved scan";
export const RESCAN_LABEL = "Rescan";
export const SCOPE_LABEL = "Check in-scope hosts";
export const SCOPE_READING = "Reading HTTP History...";

export const FIND_TIP =
  "List the subdomains of the domain without checking them. Sends only the domain name to the radar server.";
export const CHECK_TIP =
  "Find the subdomains of the domain and check them for leaks. Sends the domain name to the radar server; a repeat " +
  "check also sends the subdomains that are new or not checked in the last 24 h.";
export const SAVED_TIP =
  "Show the server's last saved scan of the domain, up to 7 days old, without checking anything now. It takes no hosts " +
  "from your hourly limit. Sends only the domain name to the radar server.";
export const RESCAN_TIP =
  "Scan the domain again instead of sending only its new subdomains and failed checks. A domain is rescanned at most " +
  "once an hour; until then the saved scan is shown. Hosts checked in the last 24 h are not checked again. Unticks " +
  "itself once the job is queued.";
export const SCOPE_TIP =
  "Check the hosts of Caido's requests that are in the selected scope. Asks first; sends only host names.";

/** Under the domain field: a host was typed, and its registrable domain is offered. */
export function isHost(host: string, base: string): string {
  return `${host} is a host. Scan ${base} instead?`;
}
export const scanBase = (base: string): string => `Scan ${base}`;

/** The label before the domain chooser above the table, as Burp's header. */
export const RESULTS_LABEL = "Results";

/** The stale filter's button: the hosts it lists are checked again. */
export const STALE_TIP =
  "Check the hosts listed again: their last check is more than 7 days old. Sends their names to the radar server and " +
  "uses hosts of your hourly limit.";
export const staleLabel = (n: number): string =>
  n > 0 ? `Check again (${n})` : "Check again";

/** What "Check in-scope hosts" asks and says; `plan` is the backend's answer. */
interface ScopePlanTexts {
  readonly hosts: number;
  readonly recent: number;
  readonly internal: number;
  readonly hostsLeft?: number;
  readonly requestsLeftOut?: true;
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function internalNote(n: number): string {
  return n === 0
    ? ""
    : ` ${plural(n, "internal host name")} (such as .local or .corp) ${n === 1 ? "is" : "are"} not sent.`;
}

const LEFT_OUT = ` ${SCOPE_REQUESTS_LEFT_OUT}`;

export function scopeQuestion(p: ScopePlanTexts): string {
  let q = `Check ${plural(p.hosts, "in-scope host")} from HTTP History for leaks?`;
  if (p.recent > 0) {
    q += ` ${plural(p.recent, "host")} checked in the last 24 h ${p.recent === 1 ? "is" : "are"} skipped.`;
  }
  q += internalNote(p.internal);
  if (p.hostsLeft !== undefined) {
    q += ` Your address can check ${plural(p.hostsLeft, "more host")} this hour${p.hostsLeft < p.hosts ? "; the rest continue when the limit refills." : "."}`;
  }
  return p.requestsLeftOut === true ? q + LEFT_OUT : q;
}

export function scopeNothing(p: ScopePlanTexts): string {
  let s: string;
  if (p.recent === 0 && p.internal === 0) {
    s = "No in-scope host names in HTTP History.";
  } else if (p.recent === 0) {
    s = "No public in-scope host names in HTTP History.";
  } else {
    s = `Nothing to check: ${plural(p.recent, "in-scope host")} ${p.recent === 1 ? "was" : "were"} checked in the last 24 h.`;
  }
  s += internalNote(p.internal);
  return p.requestsLeftOut === true ? s + LEFT_OUT : s;
}

/** The Jobs strip. */
export const JOBS_TITLE = "Jobs";
export const REMOVE_FINISHED = "Remove finished";
export const JOB_CANCEL = "Cancel";
export const JOB_RETRY_NOW = "Retry now";
export const JOB_STOP = "Stop";
export const JOB_RETRY = "Retry";
export const otherProjectJobs = (n: number): string =>
  `${plural(n, "job")} in other projects`;

/*
 * The row menu and its dialogs: Burp's RadarTab, TriageDialog and BurpRepeater texts with the replacement table. These
 * differ from Burp on purpose, or have no Burp source:
 * - the Replay tip and line name Replay and "Caido had no stored request" where Burp names Repeater and its stores.
 * - SEND_FILES and its tip, and the line after it, have no Burp source: Burp's Intruder payload sets become a file in
 *   Caido's Files.
 * - "Create findings for selected hosts" is core's label; Burp's says "issues".
 *
 * differs from Burp on purpose: Burp's F2 opens the triage dialog on a Triage cell. The table has no cell focus, so F2 with
 * the table focused opens it for the selected rows, as "Triage and note..." in the menu does.
 * not ported: the Send mnemonic (S) of the Send / Cancel dialog; Cancel keeps the keyboard and Escape cancels.
 */

/** The menu item Burp has no row for: the selected hosts as a text file in Caido's Files. */
export const SEND_FILES = "Send hosts to Files";
export const SEND_FILES_TIP =
  "Saves the host names, one per line, as a text file in Files. Automate takes it as a payload list. Nothing is sent.";

export const REPLAY_TIP = "Nothing is sent until you click Send in Replay";
export const REPORT_TIP =
  "One Markdown block per selected host for a report: counts, sources, login page and check date. The triage note is " +
  "not included.";

/** The line after "Send login page to Replay"; `built` are the hosts whose request Replay got new. */
export function replayLine(
  opened: number,
  cut: number,
  built: readonly string[],
): string {
  if (opened === 0 && cut === 0) {
    return "Hirdman Radar: none of the selected hosts has a login page";
  }
  let line = `Hirdman Radar: opened ${plural(opened, "login page")} in Replay, nothing was sent`;
  if (cut > 0) {
    line += `. ${cut} more were not opened, send fewer at a time`;
  }
  if (built.length > 0) {
    const listed = built.slice(0, 5).join(", ");
    const more = built.length > 5 ? ` and ${built.length - 5} more` : "";
    line += `. Caido had no stored request for ${listed}${more}, so Replay has ${built.length === 1 ? "a new one" : "new ones"}`;
  }
  return line;
}

/** The line after "Send hosts to Files". */
export function filesLine(hosts: number, name: string): string {
  return `Hirdman Radar: saved ${plural(hosts, "host")} in Files as ${name}`;
}

/** The line after "Create findings for selected hosts"; `outOfScope` is the hint about hosts left out, or "". */
export function findingsLine(
  created: number,
  hosts: number,
  outOfScopeHint: string,
): string {
  return `Hirdman Radar: created ${plural(created, "finding")} for ${plural(hosts, "host")}${outOfScopeHint === "" ? "" : `. ${outOfScopeHint}`}`;
}

/** Remove / Cancel with Cancel as the default: a removed check costs a server check to get back. */
export const REMOVE = "Remove";
export const removeQuestion = (n: number): string =>
  `Remove ${plural(n, "host")} from the results?`;

/** The triage dialog. */
export const TRIAGE_STATUS_LABEL = "Status";
export const TRIAGE_OK = "OK";
export const triageTitle = (hosts: number): string =>
  hosts === 1 ? "Triage" : `Triage of ${hosts} hosts`;
export const triageNoteLabel = (single: boolean): string =>
  single ? "Note, kept in this project only" : "Each host keeps its own note.";
export const triageCounter = (n: number, max: number): string =>
  `${n} of ${max}`;

/*
 * Caido-wide entry points. Burp's names stay (RadarMenu, RadarHotKeys); Caido has no submenus, so the "Find subdomains
 * and check for leaks" list of domains becomes the one command for the domain of the first host. Burp's "Show in
 * Hirdman Radar tab" is "Show in Hirdman Radar": Caido's page is not a tab.
 */
export const CMD_CHECK = "Check hosts for leaks";
export const CMD_FIND = "Find and check domain of this host";
export const CMD_SHOW = "Show in Hirdman Radar";
export const CMD_IMPORT = "Import JSON";
export const CMD_SETTINGS = "Hirdman Radar settings";
export const CMD_PRIVATE = "Private project";

/** Why a command that sends host names did nothing; Burp's RadarHotKeys.PRIVATE. */
export const PRIVATE_REFUSED =
  "Private project: nothing is sent to the radar server.";

/**
 * Caido has no current project: the page says so up front, the buttons that act for a project carry it as their
 * tooltip, and a command that starts a check shows it in a toast.
 */
export const NO_PROJECT_HINT =
  "Open or create a project in Caido (Projects page) to use Hirdman Radar.";

/** A check command got no host name to send (nothing selected, or only IP addresses). */
export const NO_HOSTS = "No host name to check in the selection.";

/** The command that checks the domain of a host, once the job is queued. */
export const findQueued = (domain: string): string =>
  `Hirdman Radar: find and check of ${domain} is queued.`;

/** The Private project command's toast. */
export const privateNow = (on: boolean): string =>
  on
    ? "Private project is on: nothing is sent to the radar server."
    : "Private project is off.";

/** The request view mode's label, as Burp's "Hirdman Radar" editor tab. */
export const VIEW_LABEL = "Hirdman Radar";
/** The view mode's buttons and notes, from Burp's RadarEditor. */
export const VIEW_CHECK = "Check this host";
export const VIEW_CHECK_TIP =
  "Sends this host to the radar server now, even if it was checked in the last 24 h.";
export const VIEW_PRIVATE =
  "Private project is ticked in the Hirdman Radar page, so nothing is sent to the server.";
export const VIEW_QUEUED =
  "Queued. The result shows here and in the Hirdman Radar page.";
export const VIEW_SHOW = "Show in Hirdman Radar";

/** The site map indicator's description. */
export const siteMapNote = (risk: "HIGH" | "MEDIUM"): string =>
  `Hirdman Radar: ${risk === "HIGH" ? "high" : "medium"} risk`;

/** A command ran before the opened project's results arrived: whether it is Private is not known yet. */
export const NOT_LOADED =
  "Hirdman Radar has not loaded this project yet. Try again in a moment.";

/*
 * Export and import. Burp's Export menu, with the differences Caido makes: a file is saved by the browser (or in
 * Caido's Files) with no dialog, so the items have no "..."; "Copy summary" is the Markdown summary saved as a file; the
 * three target lists are three saves, as the browser has no folder to write to.
 */
export const EXPORT_LABEL = "Export";
export const EXPORT_JSON = "JSON";
export const EXPORT_CSV = "CSV";
export const EXPORT_JSONL = "JSON Lines";
export const EXPORT_TARGETS = "Targets";
export const EXPORT_SUMMARY = "Markdown summary";
export const EXPORT_DIAGNOSTICS = "Copy diagnostics";
export const IMPORT_JSON = "Import JSON";
export const EXPORT_TARGETS_TIP =
  "Saves hosts.txt, urls.txt and login-pages.txt for your own tools. Nothing is sent to the hosts.";
export const EXPORT_SUMMARY_TIP =
  "The whole domain as Markdown for a report, whatever the filter; in All domains, every domain under one title.";

/** The file is saved; `route` says where it went. */
export const savedLine = (name: string, route: "download" | "files"): string =>
  route === "files"
    ? `Saved ${name} in Caido's Files.`
    : `Saved ${name} with the browser's download.`;

/** Burp's ExportActions.EXPORT_FAILED, with Caido's logs. */
export const EXPORT_FAILED = `Could not save the export. ${LOGS}`;

export const DIAGNOSTICS_COPIED = "Diagnostics copied.";

/** Burp's ExportActions.IMPORT_ONLY. */
const IMPORT_ONLY = " Only a JSON export of Hirdman Radar can be imported.";

export const importRefused = (name: string, why: string): string =>
  `Could not import ${name}: ${why}.${IMPORT_ONLY}`;
export const importUnreadable = (name: string): string =>
  `Could not read ${name}. ${LOGS}`;

/** A file imported in pieces stopped part way: how many of its hosts went in before the piece that failed. */
export const importStopped = (
  name: string,
  done: number,
  total: number,
  why: string,
): string =>
  `Import of ${name} stopped: ${done} of ${plural(total, "host")} ${done === 1 ? "was" : "were"} imported before a piece failed (${why}). ` +
  "The rest was not imported. Nothing was sent to the radar server.";

/** Port of ExportActions.importedText; `notes` are the first few of what a newer file had that this version skipped. */
export function importedText(
  name: string,
  m: { added: number; updated: number; kept: number; full: number },
  skipped: number,
  notes: readonly string[],
): string {
  const parts: string[] = [];
  if (m.added > 0) parts.push(plural(m.added, "new host"));
  if (m.updated > 0) parts.push(`${m.updated} updated with a newer check`);
  if (m.kept > 0) {
    parts.push(`${m.kept} kept (the project's check is as new or newer)`);
  }
  if (m.full > 0) {
    parts.push(
      `${m.full} left out (the project holds as many hosts as it can)`,
    );
  }
  const more = skipped - notes.length;
  const list = notes.join("; ") + (more > 0 ? `; and ${more} more` : "");
  return (
    `Imported ${name}: ${parts.length === 0 ? "no hosts" : parts.join(", ")}. Nothing was sent to the radar server.` +
    (skipped > 0 ? ` Skipped as unknown to this version: ${list}.` : "")
  );
}
