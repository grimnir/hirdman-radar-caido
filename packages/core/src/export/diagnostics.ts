import { parseServerUrl } from "../api/connection";
import { oneLine } from "../api/text";
import { type Risk, riskLabel } from "../model/risk";

/**
 * What the diagnostics block needs; plain values, so the text is built without Caido. Versions, the OS, the setting flags and
 * counts only: never a domain, host, file path, user name, key or project name, and the Server URL only as default or
 * custom (`serverIsDefault`, from `isDefaultServer`).
 *
 * Burp's own facts (its build number, its edition and whether the extension came from the BApp Store or a jar) have no Caido
 * counterpart: Caido installs plugins from its store, so those lines are gone. "Verify TLS" is gone too: the plugin sends its
 * requests through Caido and has no such setting. The Java line is the OS line.
 */
export interface DiagnosticsFacts {
  readonly caidoVersion: string;
  readonly pluginVersion: string;
  readonly os: string;
  readonly serverIsDefault: boolean;
  readonly createFindingsAutomatically: boolean;
  readonly includeOutOfScope: boolean;
  readonly lowestSeverity: Risk;
  readonly addToSitemap: boolean;
  readonly watchTraffic: boolean;
  readonly recheckNotChecked: boolean;
  readonly attempts: number;
  readonly alwaysRescan: boolean;
  readonly privateProject: boolean;
  readonly rows: number;
  readonly jobs: number;
  /** Projects that still hold results of the plugin but are no longer open in Caido. */
  readonly orphanProjects: number;
}

function flag(on: boolean): string {
  return on ? "on" : "off";
}

/** Whether the Server URL setting names the same server as the default; a URL that does not parse is a custom one. */
export function isDefaultServer(
  serverUrl: string,
  defaultUrl: string,
): boolean {
  try {
    return (
      parseServerUrl(serverUrl).origin === parseServerUrl(defaultUrl).origin
    );
  } catch {
    return false;
  }
}

/** The block "Copy diagnostics" puts on the clipboard for a problem report. */
export function diagnostics(f: DiagnosticsFacts): string {
  return `${[
    "Hirdman Radar diagnostics",
    `Plugin: ${oneLine(f.pluginVersion)}`,
    `Caido: ${oneLine(f.caidoVersion)}`,
    `OS: ${oneLine(f.os)}`,
    `Server URL: ${f.serverIsDefault ? "default" : "custom"}`,
    `Create findings automatically: ${flag(f.createFindingsAutomatically)}`,
    `Include out-of-scope hosts: ${flag(f.includeOutOfScope)}`,
    `Lowest severity: ${riskLabel(f.lowestSeverity)}`,
    `Add subdomains to the Sitemap: ${flag(f.addToSitemap)}`,
    `Check new hosts from traffic: ${flag(f.watchTraffic)}`,
    `Re-check hosts that could not be checked: ${flag(f.recheckNotChecked)}`,
    `Attempts: ${f.attempts}`,
    `Always rescan: ${flag(f.alwaysRescan)}`,
    `Private project: ${flag(f.privateProject)}`,
    `Results: ${f.rows} rows, ${f.jobs} jobs`,
    `Orphan projects: ${f.orphanProjects}`,
  ].join("\n")}\n`;
}
