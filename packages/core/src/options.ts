import { parseServerUrl } from "./api/connection";
import { ServerUrlError } from "./api/errors";
import type { FindingOptions } from "./issues/planner";
import type { Risk } from "./model/risk";

/**
 * Plugin settings as one value, port of Java Options; read before every job. They are global: the per-project switch
 * "Private project" lives in ProjectSwitch, not here. Caido has no "Add discovered subdomains to the site map" (its
 * Sitemap takes no new entries), and Burp's "Verify TLS" became `directTls`, which sends to the Server URL with `fetch`.
 */
export interface Options {
  readonly serverUrl: string;
  readonly directTls: boolean;
  readonly autoFindings: boolean;
  readonly includeOutOfScope: boolean;
  readonly lowest: Risk;
  readonly watchTraffic: boolean;
  readonly highlight: boolean;
  readonly recheckNotChecked: boolean;
  readonly attempts: number;
  readonly alwaysRescan: boolean;
  readonly harvest: boolean;
}

export const MIN_ATTEMPTS = 1;
export const MAX_ATTEMPTS = 10;

/** The defaults, in the order the settings page shows them; the only place the default Server URL is written. */
export const DEFAULT_OPTIONS: Options = {
  serverUrl: "https://scan.hirdman.pro",
  directTls: false,
  autoFindings: true,
  includeOutOfScope: true,
  lowest: "LOW",
  watchTraffic: false,
  highlight: false,
  recheckNotChecked: true,
  attempts: 5,
  alwaysRescan: false,
  // On, like the login page check beside it, which has no switch: both only read what Caido already has.
  harvest: true,
};

/** The severities "Lowest severity to report" offers, highest first. */
export const LOWEST_LEVELS: readonly Risk[] = ["HIGH", "MEDIUM", "LOW"];

/** The line above the settings. */
export const SETTINGS_DESCRIPTION =
  "Only host names you choose leave Caido, to the Server URL below; tick Private project on the Hirdman Radar page " +
  "to send nothing for a project.";

/**
 * Each setting's name and the line under it, in the order of DEFAULT_OPTIONS: Burp's texts with the replacement table,
 * except these, which differ from Burp on purpose because the replaced text would be false or broken in Caido:
 * - serverUrl: the subdomain search, and every request with Direct connection on, bypasses Caido's upstream proxy.
 * - autoFindings: Caido findings do not go to the Sitemap, and "findings for the findings" did not read.
 * - lowest: "findings only for findings" did not read; the setting filters the server's results by severity.
 * SETTINGS_DESCRIPTION says "on the Hirdman Radar page", as "in the ... page" is not English.
 */
export const SETTING_LABELS: Readonly<
  Record<keyof Options, { readonly label: string; readonly info: string }>
> = {
  serverUrl: {
    label: "Server URL",
    info:
      "The server that checks hosts. Only domain and host names are sent, never to the target hosts. Requests go " +
      "through Caido's HTTP stack and its upstream proxy settings; the subdomain search, and every request when " +
      "Direct connection is on, goes to the Server URL directly. No account or API key is used.",
  },
  directTls: {
    label: "Direct connection with certificate check",
    info:
      "Off by default. Connect to the Server URL directly and check its TLS certificate. Caido's upstream proxy is not " +
      "used for these requests.",
  },
  autoFindings: {
    label: "Create findings automatically",
    info:
      "Create Caido findings for what the server reports for a checked host. Each finding name is created once per " +
      "host.",
  },
  includeOutOfScope: {
    label: "Include out-of-scope hosts",
    info: "Also create findings for hosts outside Caido's scope. The scope itself is never changed.",
  },
  lowest: {
    label: "Lowest severity to report",
    info: "Create Caido findings only for results of this severity or higher.",
  },
  watchTraffic: {
    label: "Check new in-scope hosts seen in traffic",
    info:
      "Off by default. Send the host names of new in-scope hosts seen in Caido's traffic to the server, in batches " +
      "every 60 seconds; a host checked in the last 24 hours is skipped. Requests, responses, cookies and paths stay " +
      "in Caido.",
  },
  highlight: {
    label: "Highlight hosts with leaks in HTTP History",
    info:
      "Mark HTTP History items of hosts with leaks. Local only: the mark comes from results already in Caido and " +
      "nothing is sent.",
  },
  recheckNotChecked: {
    label: "Re-check hosts that could not be checked",
    info: "Once, 2 minutes after a job ends, try again the hosts that could not be checked.",
  },
  attempts: {
    label: "Attempts when the server is unavailable",
    info: "How many times a request is tried when the server is unavailable, from 1 to 10.",
  },
  alwaysRescan: {
    label: "Always rescan",
    info:
      "Ask the server for a fresh check instead of its saved result, and on a repeat check send the whole domain " +
      "again, not only its new subdomains and failed checks. A domain is still scanned at most once an hour.",
  },
  harvest: {
    label: "Find subdomains in responses",
    info:
      "Look in the headers and the start of text responses Caido already has for new names under the domains in the " +
      "results table, and add them as Not checked yet, marked seen in responses. Nothing is sent, no host is " +
      "contacted; check the rows with the usual button.",
  },
};

/** Rounds toward zero and keeps the count within MIN_ATTEMPTS..MAX_ATTEMPTS, as Java's Math.clamp did. */
function clampAttempts(n: number): number {
  return Math.min(MAX_ATTEMPTS, Math.max(MIN_ATTEMPTS, Math.trunc(n)));
}

type Flag = {
  [K in keyof Options]: Options[K] extends boolean ? K : never;
}[keyof Options];

/**
 * Options from any value, such as saved settings or a change from the page: each known field of the right type replaces
 * the one in `base`, anything else keeps `base`'s. Attempts are clamped to 1..10 and "Lowest severity" takes only High,
 * Medium or Low. The Server URL is kept as typed; serverUrlProblem says whether it can be used.
 */
export function readOptions(
  raw: unknown,
  base: Options = DEFAULT_OPTIONS,
): Options {
  if (typeof raw !== "object" || raw === null) return base;
  const r = raw as Record<string, unknown>;
  const flag = (key: Flag): boolean => {
    const v = r[key];
    return typeof v === "boolean" ? v : base[key];
  };
  const attempts = r.attempts;
  return {
    serverUrl: typeof r.serverUrl === "string" ? r.serverUrl : base.serverUrl,
    directTls: flag("directTls"),
    autoFindings: flag("autoFindings"),
    includeOutOfScope: flag("includeOutOfScope"),
    lowest: LOWEST_LEVELS.find((l) => l === r.lowest) ?? base.lowest,
    watchTraffic: flag("watchTraffic"),
    highlight: flag("highlight"),
    recheckNotChecked: flag("recheckNotChecked"),
    attempts:
      typeof attempts === "number" && Number.isFinite(attempts)
        ? clampAttempts(attempts)
        : base.attempts,
    alwaysRescan: flag("alwaysRescan"),
    harvest: flag("harvest"),
  };
}

/** The Server URL's origin and host, or undefined when it cannot be used. */
function server(o: Options): { origin: string; host: string } | undefined {
  try {
    return parseServerUrl(o.serverUrl);
  } catch (e) {
    if (e instanceof ServerUrlError) return undefined;
    throw e;
  }
}

/**
 * The finding settings. The radar link (scheme://host[:port]) is there only when the Server URL can be used and the
 * project is not Private: a link with ?domain= would send the target to the radar when clicked in a report.
 */
export function findingOptions(
  o: Options,
  privateProject: boolean,
): FindingOptions {
  return {
    auto: o.autoFindings,
    includeOutOfScope: o.includeOutOfScope,
    lowest: o.lowest,
    site: privateProject ? undefined : server(o)?.origin,
  };
}

/** The server's host name, or undefined when the Server URL cannot be used. */
export function serverHost(o: Options): string | undefined {
  return server(o)?.host;
}

/** Why the Server URL cannot be used, or undefined when it can. */
export function serverUrlProblem(o: Options): string | undefined {
  try {
    parseServerUrl(o.serverUrl);
    return undefined;
  } catch (e) {
    if (e instanceof ServerUrlError) return e.message;
    throw e;
  }
}
