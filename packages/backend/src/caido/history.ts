import type { GraphQLSDK, ProjectsSDK, RequestsSDK } from "caido:utils";
import { hasHighlightColor, normalize } from "core";

import { requestColor, setRequestColor } from "./graphql";

/** The part of Caido's SDK the history marks use. */
export interface HistorySdk {
  readonly projects: Pick<ProjectsSDK, "getCurrent">;
  readonly requests: Pick<RequestsSDK, "query">;
  readonly graphql: GraphQLSDK;
}

/**
 * What the plugin reads and writes in Caido's HTTP History, port of the Caido side of Java's ProxyHighlight and
 * HostTraffic: a row's colour, and whether a host has traffic. Nothing is sent anywhere.
 */
export class HistoryMarks {
  constructor(private readonly sdk: HistorySdk) {}

  /**
   * Gives the request the colour, unless it has a colour already (the user's stays) or `projectId` is not the current
   * project: Caido reads and writes request ids in the current project only, so the project is asked right before the
   * read and again right before the write. A request the project no longer holds is left alone.
   */
  async color(
    requestId: string,
    color: string,
    projectId: string,
  ): Promise<void> {
    if (!(await this.isCurrent(projectId))) return;
    const now = await requestColor(this.sdk.graphql, requestId);
    if (now === undefined || hasHighlightColor(now)) return;
    if (!(await this.isCurrent(projectId))) return;
    await setRequestColor(this.sdk.graphql, requestId, color);
  }

  /**
   * The hosts Caido holds an answered request for, in the current project; Burp asked its site map the same. A request
   * without a response, such as the plugin's own GET / record, is no traffic. Only normalized host names are looked up,
   * so the filter needs no escaping; Caido keeps hosts in lower case.
   */
  async trafficFor(hosts: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const host of hosts) {
      if (normalize(host) !== host) continue;
      const page = await this.sdk.requests
        .query()
        .filter(`req.host.eq:"${host}" and resp.code.gt:0`)
        .first(1)
        .execute();
      if (page.items.length > 0) out.add(host);
    }
    return out;
  }

  private async isCurrent(projectId: string): Promise<boolean> {
    return (await this.sdk.projects.getCurrent())?.getId() === projectId;
  }
}
