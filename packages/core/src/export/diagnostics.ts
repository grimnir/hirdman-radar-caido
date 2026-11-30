import { parseServerUrl } from "../api/connection";
import { oneLine } from "../api/text";
import { riskLabel } from "../model/risk";
import { DEFAULT_OPTIONS, type Options } from "../options";

/**
 * What the diagnostics block needs; plain values, so the text is built without Caido. Versions, the OS, the settings and
 * counts only: never a domain, host, file path, user name, key or project name, and the Server URL only as default or
 * custom, as Burp did.
 *
 * Burp's own facts (its build number, its edition and whether the extension came from the BApp Store or a jar) have no Caido
 * counterpart: Caido installs plugins from its store, so those lines are gone. Burp's "Verify TLS" line is the
 * "Direct connection" line, the setting that replaced it, and "Add subdomains to the site map" is gone with its setting.
 * The Java line is the OS line.
 */
export interface DiagnosticsFacts {
  readonly caidoVersion: string;
  readonly pluginVersion: string;
  readonly os: string;
  readonly options: Options;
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
  const o = f.options;
  return `${[
    "Hirdman Radar diagnostics",
    `Plugin: ${oneLine(f.pluginVersion)}`,
    `Caido: ${oneLine(f.caidoVersion)}`,
    `OS: ${oneLine(f.os)}`,
    `Server URL: ${isDefaultServer(o.serverUrl, DEFAULT_OPTIONS.serverUrl) ? "default" : "custom"}`,
    `Direct connection: ${flag(o.directTls)}`,
    `Create findings automatically: ${flag(o.autoFindings)}`,
    `Include out-of-scope hosts: ${flag(o.includeOutOfScope)}`,
    `Lowest severity: ${riskLabel(o.lowest)}`,
    `Check new hosts from traffic: ${flag(o.watchTraffic)}`,
    `Re-check hosts that could not be checked: ${flag(o.recheckNotChecked)}`,
    `Attempts: ${o.attempts}`,
    `Always rescan: ${flag(o.alwaysRescan)}`,
    `Private project: ${flag(f.privateProject)}`,
    `Results: ${f.rows} rows, ${f.jobs} jobs`,
    `Orphan projects: ${f.orphanProjects}`,
  ].join("\n")}\n`;
}
