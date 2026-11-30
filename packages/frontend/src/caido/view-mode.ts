import { normalize } from "core";

import RequestViewTab from "@/components/RequestViewTab.vue";
import type { Radar } from "@/state/radar-state";
import { VIEW_LABEL } from "@/texts";

/**
 * The "Hirdman Radar" tab of Caido's request views (HTTP History, Replay, Sitemap, Automate and Findings), as Burp's
 * RadarEditor: a read-only view of the host's row, offered only for hosts the table has a row for.
 */
export function registerViewMode(radar: Radar): void {
  const sdk = radar.sdk;
  const options = {
    label: VIEW_LABEL,
    view: { component: RequestViewTab, props: { radar } },
    when: (request: { host: string }): boolean => {
      const host = normalize(request.host);
      return host !== undefined && radar.state.rows.has(host);
    },
  } as never;
  // Replay and Intercept views are writable and the others read-only; the tab reads only the request's host.
  sdk.httpHistory.addRequestViewMode(options);
  sdk.replay.addRequestViewMode(options);
  sdk.sitemap.addRequestViewMode(options);
  sdk.automate.addRequestViewMode(options);
  sdk.findings.addRequestViewMode(options);
}
