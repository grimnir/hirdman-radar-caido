import type { HostResult } from "../model/host-result";

/**
 * The shown rows as lists for the user's own tools (nuclei, httpx, ffuf): the plugin only writes the files and sends
 * nothing to the hosts.
 */
export const HOSTS_FILE = "hosts.txt";
export const URLS_FILE = "urls.txt";
export const LOGIN_PAGES_FILE = "login-pages.txt";

export interface TargetLists {
  /** One host name per line. */
  readonly hosts: string;
  /** One https://host/ per line. */
  readonly urls: string;
  /** https://host and the path of the login page seen in traffic, for the rows that have one. */
  readonly loginPages: string;
}

function root(r: HostResult): string {
  return `https://${r.host}`;
}

function lines(
  rows: readonly HostResult[],
  line: (r: HostResult) => string,
): string {
  return rows.length === 0 ? "" : `${rows.map(line).join("\n")}\n`;
}

export function targetLists(rows: readonly HostResult[]): TargetLists {
  return {
    hosts: lines(rows, (r) => r.host),
    urls: lines(rows, (r) => `${root(r)}/`),
    loginPages: lines(
      rows.filter((r) => r.login !== undefined),
      (r) => {
        const path = r.login?.path ?? "/";
        return root(r) + (path.startsWith("/") ? path : `/${path}`);
      },
    ),
  };
}
