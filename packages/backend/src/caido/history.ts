import type { GraphQLSDK, ProjectsSDK, RequestsSDK } from "caido:utils";
import { hasHighlightColor, normalize } from "core";

import { requestColor, setRequestColor } from "./graphql";

/** The part of Caido's SDK the history marks use. */
export interface HistorySdk {
  readonly projects: Pick<ProjectsSDK, "getCurrent">;
  readonly requests: Pick<RequestsSDK, "query">;
  readonly graphql: GraphQLSDK;
}

/** How many requests one page of a host's history holds; a walk reads page after page. */
export const HISTORY_PAGE = 100;

/** One page of a host's answered requests: their ids, and the cursor of the next page, undefined after the last. */
interface HistoryPage {
  readonly ids: readonly string[];
  readonly next: string | undefined;
}

/**
 * The answered requests of a host. Only a normalized host name is put in the filter, so it needs no escaping; Caido
 * keeps hosts in lower case. A request without a response, such as the plugin's own GET / record, is left out.
 */
function hostFilter(host: string): string {
  return `req.host.eq:"${host}" and resp.code.gt:0`;
}

/**
 * What the plugin reads and writes in Caido's HTTP History, port of the Caido side of Java's ProxyHighlight, HistoryMarks
 * and HostTraffic: a request's colour, a host's requests page by page, and whether a host has traffic. Nothing is sent
 * anywhere.
 *
 * Not core's HistoryMarks, which only decides which hosts wait for a walk and when the next walk is due; this one does
 * the walk's Caido I/O. Every read and write here is checked against the project it is for.
 */
export class HistoryMarks {
  constructor(private readonly sdk: HistorySdk) {}

  /**
   * Gives the request the colour, unless it has a colour already (the user's stays) or `projectId` is not the current
   * project: Caido reads and writes request ids in the current project only, so the project is asked right before the
   * read and again right before the write. A request the project no longer holds is left alone.
   *
   * A small window remains (Task 29 note): a project switch between the second project check and the moment Caido
   * applies the write colours the request with the same id in the project just opened, as request ids repeat across
   * projects. Caido's API takes no project with the write, so the plugin cannot close it.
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
   * Whether Caido holds an answered request for the host in the project, as Burp asked its site map; at most one request
   * is loaded. Undefined when `projectId` is not the current project before or after the query: the answer would be
   * another project's.
   */
  async hasTraffic(
    host: string,
    projectId: string,
  ): Promise<boolean | undefined> {
    if (normalize(host) !== host) return false;
    if (!(await this.isCurrent(projectId))) return undefined;
    const page = await this.sdk.requests
      .query()
      .filter(hostFilter(host))
      .first(1)
      .execute();
    if (!(await this.isCurrent(projectId))) return undefined;
    return page.items.length > 0;
  }

  /**
   * One page of at most HISTORY_PAGE of the host's answered requests, after the cursor `after`; undefined when
   * `projectId` is not the current project before or after the query.
   */
  async requestsOf(
    host: string,
    projectId: string,
    after: string | undefined,
  ): Promise<HistoryPage | undefined> {
    if (normalize(host) !== host) return { ids: [], next: undefined };
    if (!(await this.isCurrent(projectId))) return undefined;
    let query = this.sdk.requests
      .query()
      .filter(hostFilter(host))
      .first(HISTORY_PAGE);
    if (after !== undefined) query = query.after(after);
    const page = await query.execute();
    if (!(await this.isCurrent(projectId))) return undefined;
    return {
      ids: page.items.map((item) => item.request.getId()),
      next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined,
    };
  }

  private async isCurrent(projectId: string): Promise<boolean> {
    return (await this.sdk.projects.getCurrent())?.getId() === projectId;
  }
}
